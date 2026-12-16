import { collectTimelineChronology } from '../../timeline/timeline-chronology-source';
import { MarkdownView, TFile, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { configuredMapsOwners, type MapsOwnerScope } from '../storage/maps-owner';
import { mapsChangeAffectsOwner, mapsChangeOnlyImageAssets } from '../storage/maps-storage';
import { configuredPathContains, normalizeConfiguredRoot } from '../../core/projects';
import { timelineEventItem, timelineManuscript, type TimelineEventItem, type TimelineMode, type TimelineProjectRef } from '../../timeline/timeline-view-model';
import { buildMapsHistory, type MapsEvent, type MapsHistory, type CharacterHistory, type MapsAnchor } from './maps-chronology';
import { readGeographyField, geographyType } from '../locations/geography';
import { resolveLoreType } from '../../lore/types/lore-type-identity';
import { projectLocation, projectTravel, travelAt, type ProjectedTravel, type SpatialContext, type SpatialLocation, type SpatialPosition } from '../rendering/maps-projection';
import type { TimelineRef } from '../../timeline/timeline-view-model';
import { filterPlotLoreCandidates } from '../../planning/plot-panel-model';
import { readLoreImages, resolveActiveLoreImage } from '../../lore/images/lore-images';
import { timelineParentTarget, type TimelineParentTarget } from './maps-timeline-presentation';
import { readTravelAssignments, travelLink, travelPropertyValue, travelReference, type TravelAssignment } from '../../timeline/timeline-travel';
import { readTimelineEventNote, timelineEventValue, updateTimelineEventProperties } from '../../timeline/events/timeline-event-edit';
import type { TimelineJourney } from './maps-timeline-journeys';
import type { FullDocumentSnapshot } from '../../lore/linking/lore-link-documents';
import type { TravelChoice } from '../../timeline/timeline-travel-endurance';
import { readTransportation, transportationChoice, transportationPropertyValue, TRANSPORTATION_LIMITS, type TransportationRecord } from '../../timeline/timeline-transportation';
import { STANDARD_TRAVEL_UNITS, travelUnits, type TravelUnits } from '../../timeline/calendar/calendar-duration';
import { projectAtlasLocation, type AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import type { ChronologyCalendar, TimelineCalendarView } from '../../timeline/calendar/calendar-chronology';
import { subscribeManuscriptExclusion } from '../../manuscript/manuscript-exclusion';

export interface MapsTimelineCharacterIssue { event: Pick<TimelineEventItem, 'path' | 'title' | 'project'>; character: TimelineRef; reason: string; }
export interface MapsTimelineModel { events: MapsEvent[]; projects: TimelineProjectRef[]; spatial: SpatialContext; images: ReadonlyMap<string, string>; message: string; characterIssues: MapsTimelineCharacterIssue[]; assignments?: ReadonlyMap<string, unknown>; atlas?: AtlasJourneyMap;
	/** Custom calendars only: the display calendar World time is on, its choices and exclusions. */
	calendar?: ChronologyCalendar; }
/** What one journey write starts from, captured before its first await. */
interface JourneyFiles { model: MapsTimelineModel; generation: number; source: TFile; destination: TFile; }
/** Per enabled leaf only. Uses existing scope, metadata/link cache, scene order and Lore readers, never a vault index. */
export class MapsTimelineSource {
	private unsubscribers: (() => void)[] = [];
	private timer: number | null = null;
	private generation = 0;
	private disposed = false;
	private active = true;
	private dirty = false;
	private signature = '';
	private histories = new Map<string, MapsHistory>();
	private positions = new Map<string, SpatialPosition>();
	private travels = new Map<CharacterHistory, ProjectedTravel[]>();
	private yields = new Map<number, () => void>();
	private sceneCache = new Map<string, ReturnType<typeof timelineManuscript>>();
	private eventRoots: string[] = [];
	private sceneRoots: string[] = [];
	private lorePaths = new Set<string>();
	private unresolvedLinks = false;
	private imagePaths = new Set<string>();
	private parents = new Map<string, TimelineParentTarget>();
	/** The placer of the accepted model's display calendar, so a route save re-reads Event facts on the same scale. */
	private calendarView: TimelineCalendarView | null = null;
	model: MapsTimelineModel | null = null;
	/** Destination Event path → raw `saga-journey-travel`. Kept out of the model and its signature: it never reaches derivation, routing or geometry caches. */
	transportation: ReadonlyMap<string, unknown> = new Map();
	/** The owner's units for travel times. */
	travelUnits: TravelUnits = STANDARD_TRAVEL_UNITS;
	private travelSignature = '';
	get current(): boolean { return this.active && !this.disposed && !this.dirty && this.model !== null; }
	constructor(private app: App, private plugin: SagaPlugin, private ownerKind: string, private ownerId: string, private mapId: string,
		private changed: () => void, private timers: Pick<Window, 'setTimeout' | 'clearTimeout'> = window, private invalidated: () => void = () => {}, private settled: () => void = () => {},
		/** Set on the Atlas, whose positions come from its own record rather than a map's objects. */
		private atlas?: () => AtlasJourneyMap | null) {}
	start(): void {
		// The owner's display calendar (custom calendars): another scale is another chronology; hidden leaves defer as usual.
		this.unsubscribers.push(this.plugin.timelineCalendarChoices.subscribeOwner(() => { const owner = this.owner(); return owner ? { kind: owner.kind, id: owner.id } : null; }, () => this.schedule()));
		this.unsubscribers.push(this.plugin.subscribeProjectSettings(() => { this.sceneCache.clear(); this.schedule(); }),
			// Cut marks change Chapter numbers in the cached manuscripts.
			subscribeManuscriptExclusion(() => { this.sceneCache.clear(); this.schedule(); }),
			this.plugin.maps.subscribe(change => { const owner = this.owner(); if (owner && mapsChangeOnlyImageAssets(change, owner)) return; if (!owner || mapsChangeAffectsOwner(change, owner)) this.schedule(); }), this.plugin.loreIndex.subscribe(paths => {
				if (!paths || this.unresolvedLinks || paths.some(path => this.lorePaths.has(path))) this.schedule();
			}));
		const touched = (path: string) => {
			let relevant = [...this.imagePaths].some(image => configuredPathContains(path, image) || path === image) || this.eventRoots.some(root => configuredPathContains(root, path) || configuredPathContains(path, root));
			for (const root of this.sceneRoots) if (configuredPathContains(root, path) || configuredPathContains(path, root)) { this.sceneCache.delete(root); relevant = true; }
			const owner = this.owner(); if (owner && ((configuredPathContains(owner.loreRoot, path) && (this.unresolvedLinks || this.lorePaths.has(path)))
				|| configuredPathContains(path, owner.loreRoot) || [...this.lorePaths].some(candidate => configuredPathContains(path, candidate)))) relevant = true;
			if (relevant) this.schedule();
		};
		const vaultRefs = [this.app.vault.on('create', file => touched(file.path)), this.app.vault.on('delete', file => touched(file.path)),
			this.app.vault.on('rename', (file, old) => { touched(old); touched(file.path); })];
		for (const ref of vaultRefs) this.unsubscribers.push(() => this.app.vault.offref(ref));
		const ref = this.app.metadataCache.on('changed', file => {
			const owner = this.owner(); if (this.eventRoots.some(root => configuredPathContains(root, file.path)) || this.lorePaths.has(file.path)
				|| (this.unresolvedLinks && owner && configuredPathContains(owner.loreRoot, file.path))) this.schedule();
		});
		this.unsubscribers.push(() => this.app.metadataCache.offref(ref)); this.schedule();
		if (this.app.workspace.on) {
			const editorRef = this.app.workspace.on('editor-change', (_editor, info) => { if (info.file && this.eventRoots.some(root => configuredPathContains(root, info.file!.path))) this.schedule(); });
			this.unsubscribers.push(() => this.app.workspace.offref(editorRef));
		}
	}
	private owner(): MapsOwnerScope | undefined { return configuredMapsOwners(this.plugin.settings).find(owner => owner.id === this.ownerId && owner.kind === this.ownerKind); }
	private schedule(): void {
		if (this.disposed) return; this.generation++; this.dirty = true; this.invalidated();
		if (!this.active) return;
		if (this.timer !== null) return;
		this.timer = this.timers.setTimeout(() => { this.timer = null; void this.refresh(); }, 100);
	}
	refreshSoon(): void { this.schedule(); }
	setActive(active: boolean): void {
		if (this.active === active) return; this.active = active;
		if (!active) { this.generation++; if (this.timer !== null) this.timers.clearTimeout(this.timer); this.timer = null; }
		else if (this.dirty) this.schedule();
	}
	resolveReference = (target: string, source: string): string | null => this.app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null;
	/** Removing one explicit orphan/review record needs no invented replacement journey. */
	async removeAssignment(event: TimelineEventItem, row: TravelAssignment, canProceed: () => boolean): Promise<void> {
		const model = this.model, generation = this.generation, file = this.app.vault.getAbstractFileByPath(event.path);
		if (!model || this.dirty || !(file instanceof TFile)) throw new Error('Refresh the Timeline before changing this assignment.');
		await updateTimelineEventProperties(this.app, this.plugin.loreLinker.documents, file, note => {
			const reading = readTravelAssignments(timelineEventValue(note.values, 'travelRoutes')); if (reading.error) throw new Error(reading.error);
			const index = reading.assignments.findIndex(item => JSON.stringify(item) === JSON.stringify(row)); if (index < 0) throw new Error('The assignment changed before removal.');
			return { travelRoutes: reading.assignments.filter((_item, i) => i !== index) };
		}, () => this.active && !this.disposed && !this.dirty && this.model === model && generation === this.generation && canProceed());
		await this.refresh();
	}
	/** Event edits use the ordinary Timeline guarded metadata boundary, never map storage. */
	async assign(journey: TimelineJourney, assignment: TravelAssignment | null, canProceed: () => boolean): Promise<void> {
		if (!journey.assignable) throw new Error('Manual routing needs two uniquely consecutive confirmed Events.');
		const files = this.journeyFiles(journey), { model, source, destination } = files;
		if (assignment?.version === 4 || assignment?.version === 5 || assignment?.version === 6) {
			const owner = this.owner();
			if (readTravelAssignments([assignment]).error || assignment.mapId !== model.spatial.currentMapId || !owner || assignment.version === 4 && (assignment.owner.kind !== owner.kind || assignment.owner.id !== owner.id)
				|| travelReference(assignment.character, destination.path, this.resolveReference) !== journey.character.path
				|| travelReference(assignment.source, destination.path, this.resolveReference) !== source.path
				|| travelReference(assignment.sourceLocation, destination.path, this.resolveReference) !== journey.source.location?.path
				|| travelReference(assignment.destinationLocation, destination.path, this.resolveReference) !== journey.destination.location?.path) throw new Error('Image path identities changed. Refresh and review this journey.');
		}
		const { snapshot, guard } = await this.journeyPreflight(journey, files, 'assigning a route', canProceed);
		await updateTimelineEventProperties(this.app, this.plugin.loreLinker.documents, destination, note => {
			const raw = timelineEventValue(note.values, 'travelRoutes');
			if (JSON.stringify(raw) !== JSON.stringify(timelineEventValue(readTimelineEventNote(snapshot.content).values, 'travelRoutes')))
				throw new Error('The assigned routes changed before saving.');
			const reading = readTravelAssignments(raw); if (reading.error) throw new Error(reading.error);
			const keep = reading.assignments.filter(row => !(row.mapId === model.spatial.currentMapId && travelReference(row.character, destination.path, this.resolveReference) === journey.character.path));
			return { travelRoutes: assignment ? [...keep, assignment] : keep };
		}, guard);
		await this.refresh();
	}
	/** Sets, replaces or (`null`) removes one Character's transportation from this journey's source Event. Other records and the routes stay. */
	async setTransportation(journey: TimelineJourney, choice: TravelChoice | null, canProceed: () => boolean): Promise<void> {
		if (!journey.assignable) throw new Error('Transportation needs two uniquely consecutive confirmed Events.');
		const files = this.journeyFiles(journey), { source, destination } = files;
		const link = (path: string | null | undefined) => { if (!path) throw new Error('Journey identities need repair.'); return travelLink(path); };
		const record: TransportationRecord | null = choice && { version: 1, character: link(journey.character.path), source: link(source.path),
			sourceLocation: link(journey.source.location?.path), destinationLocation: link(journey.destination.location?.path), ...transportationChoice(choice) };
		if (record) { const reading = readTransportation([record]); if (reading.error) throw new Error('Invalid transportation setting.'); }
		const { snapshot, guard } = await this.journeyPreflight(journey, files, 'setting transportation', canProceed);
		await updateTimelineEventProperties(this.app, this.plugin.loreLinker.documents, destination, note => {
			const raw = transportationPropertyValue(note.values);
			if (JSON.stringify(raw) !== JSON.stringify(transportationPropertyValue(readTimelineEventNote(snapshot.content).values))) throw new Error('The transportation changed before saving.');
			const reading = readTransportation(raw); if (reading.error) throw new Error(reading.error);
			const at = (value: string) => travelReference(value, destination.path, this.resolveReference);
			const keep = reading.records.filter(row => !(at(row.character) === journey.character.path && at(row.source) === source.path));
			if (record && keep.length >= TRANSPORTATION_LIMITS.records) throw new Error(`An Event holds at most ${TRANSPORTATION_LIMITS.records} transportation settings.`);
			return { transportation: record ? [...keep, record] : keep };
		}, guard);
		await this.refresh();
	}
	/** Removes one record by its content, also where no journey exists any more. */
	async removeTransportation(event: Pick<TimelineEventItem, 'path'>, row: TransportationRecord, canProceed: () => boolean): Promise<void> {
		const model = this.model, generation = this.generation, file = this.app.vault.getAbstractFileByPath(event.path);
		if (!model || this.dirty || !(file instanceof TFile)) throw new Error('Refresh the Timeline before changing this transportation.');
		await updateTimelineEventProperties(this.app, this.plugin.loreLinker.documents, file, note => {
			const reading = readTransportation(transportationPropertyValue(note.values)); if (reading.error) throw new Error(reading.error);
			const index = reading.records.findIndex(item => JSON.stringify(item) === JSON.stringify(row)); if (index < 0) throw new Error('The transportation changed before removal.');
			return { transportation: reading.records.filter((_item, i) => i !== index) };
		}, () => this.active && !this.disposed && !this.dirty && this.model === model && generation === this.generation && canProceed());
		await this.refresh();
	}
	private journeyFiles(journey: TimelineJourney): JourneyFiles {
		const source = this.app.vault.getAbstractFileByPath(journey.source.path), destination = this.app.vault.getAbstractFileByPath(journey.destination.path);
		if (!this.model || this.dirty || !(source instanceof TFile) || !(destination instanceof TFile)) throw new Error('Timeline changed. Refresh and review this journey.');
		return { model: this.model, generation: this.generation, source, destination };
	}
	/** Shared by both journey writers: both Events still state the journey's facts, and the returned guard holds until the write. */
	private async journeyPreflight(journey: TimelineJourney, { model, generation, source, destination }: JourneyFiles, action: string,
		canProceed: () => boolean): Promise<{ snapshot: FullDocumentSnapshot; guard: () => boolean }> {
		const documents = this.plugin.loreLinker.documents;
		const current = () => !this.disposed && this.active && !this.dirty && this.model === model && this.generation === generation && !!this.owner() && canProceed();
		const sourceSnapshot = await documents.snapshot(source), sourceStat = `${source.stat.mtime}:${source.stat.size}`;
		const destinationSnapshot = await documents.snapshot(destination);
		// Custom calendars: the calendar, revision and placement are facts too, so a changed custom date refuses a stale save.
		const comparable = (event: TimelineEventItem) => JSON.stringify([event.dateText, event.timeText, event.groupOrder, event.chapter, event.scene?.path, event.location?.path, event.characters.map(c => c.key).sort(),
			...event.date?.calendar || event.calendarExclusion ? [event.date?.calendar ?? null, event.date?.start ?? null, event.date?.end ?? null, event.calendarExclusion ?? null] : []]);
		const calendar = this.calendarView ? { calendar: this.calendarView.placer } : {};
		for (const [snapshot, expected] of [[sourceSnapshot, journey.source], [destinationSnapshot, journey.destination]] as const) {
			const root = normalizeConfiguredRoot(this.plugin.settings.projects.find(project => project.id === expected.project?.id)?.manuscriptRoot) ?? null;
			const parsed = timelineEventItem({ path: snapshot.path, title: snapshot.file.basename, frontmatter: readTimelineEventNote(snapshot.content).values },
				{ categories: [], manuscript: root ? this.sceneCache.get(root) ?? timelineManuscript(null, []) : timelineManuscript(null, []), resolveLink: this.resolveReference, ...calendar });
			// The note still lists the invalid links refresh moved to `characterIssues`. Valid Characters must come from the journey, not the model, or a stale journey would pass.
			const invalid = model.characterIssues.filter(issue => issue.event.path === expected.path).map(issue => issue.character);
			if (comparable(parsed) !== comparable({ ...expected, characters: [...expected.characters, ...invalid] })) throw new Error(`The Event facts changed. Refresh before ${action}.`);
		}
		if (!await documents.validate(sourceSnapshot, current) || !await documents.validate(destinationSnapshot, current)) throw new Error('The journey changed before saving.');
		return { snapshot: destinationSnapshot, guard: () => {
			const views = this.app.workspace.getLeavesOfType('markdown').flatMap(leaf => leaf.view instanceof MarkdownView && leaf.view.file === source ? [leaf.view] : []);
			return current() && source.path === sourceSnapshot.path && this.app.vault.getAbstractFileByPath(sourceSnapshot.path) === source
				&& `${source.stat.mtime}:${source.stat.size}` === sourceStat && views.length === sourceSnapshot.views.length
				&& views.every(view => sourceSnapshot.views.includes(view) && view.getViewData() === sourceSnapshot.content)
				&& (!sourceSnapshot.scene || sourceSnapshot.scene.version === sourceSnapshot.revision);
		} };
	}
	history(mode: TimelineMode, projectId: string): MapsHistory {
		const key = `${mode}:${projectId}`; let history = this.histories.get(key);
		if (!history) { history = buildMapsHistory(this.model?.events ?? [], mode, projectId); this.histories.set(key, history); }
		return history;
	}
	position(location: TimelineRef): SpatialPosition {
		let position = this.positions.get(location.key);
		if (!position) { position = this.model?.atlas ? projectAtlasLocation(location, this.model.atlas, this.model.spatial.locations) : this.model ? projectLocation(location, this.model.spatial) : { status: 'repair' as const, reason: 'Timeline spatial source is unavailable.' }; this.positions.set(location.key, position); }
		return position;
	}
	parentTarget(location: TimelineRef | null): TimelineParentTarget {
		if (!this.model) return { reason: 'Timeline source is unavailable.' };
		if (this.atlas) return { reason: 'This Location has no place on the atlas. Place it there to show it here.' };
		const key = location?.key ?? ''; let target = this.parents.get(key);
		if (!target) { target = timelineParentTarget(location, this.model.spatial); this.parents.set(key, target); } return target;
	}
	/** Navigation is an explicit async action; refresh authority and refuse stale popup targets. */
	async validateParentTarget(location: TimelineRef, expected: string): Promise<boolean> {
		const owner = this.owner(), model = this.model, generation = this.generation; if (!owner || !model || this.disposed) return false;
		const spatial = await this.plugin.maps.spatialInfo(owner);
		// Read only this route's semantic identities, including native unsaved Lore buffers. Invalid siblings do not block navigation.
		const target = timelineParentTarget(location, { ...model.spatial, ...spatial });
		if (target.mapId !== expected) return false;
		const ids = new Set(target.mapIds);
		const paths = new Set(spatial.maps.filter(map => ids.has(map.mapId)).flatMap(map => [map.locationPath,
			...map.objects.filter(object => object.lorePath === location.path || map.childMaps.some(binding => binding.objectId === object.id && binding.childMapId && ids.has(binding.childMapId))).flatMap(object => object.lorePath ? [object.lorePath] : [])]));
		if (location.path) paths.add(location.path);
		const locations = new Map(model.spatial.locations), catalog = owner.kind === 'series' ? this.plugin.settings.series.find(record => record.id === owner.id) : this.plugin.settings.projects.find(record => record.id === owner.id);
		for (const path of paths) {
			const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile) || !configuredPathContains(owner.loreRoot, path)) return false;
			const content = await this.plugin.lorePreparation.readAuthoritative(file), parent = readGeographyField(content, 'parent'), kind = readGeographyField(content, 'kind');
			const link = parent.state === 'valid' && parent.value ? this.app.metadataCache.getFirstLinkpathDest(String(parent.value).slice(2, -2), path)?.path ?? null : null;
			locations.set(path, { path, parent: link, valid: resolveLoreType(catalog ?? null, geographyType(content)).status === 'eligible' && parent.state !== 'invalid' && (!parent.value || !!link), kind: kind.state === 'valid' ? String(kind.value) : null });
			if (this.disposed || generation !== this.generation || model !== this.model) return false;
		}
		return !this.disposed && generation === this.generation && model === this.model
			&& timelineParentTarget(location, { ...model.spatial, ...spatial, locations }).mapId === expected;
	}
	travel(history: CharacterHistory, mode: TimelineMode, cursor: MapsAnchor) {
		return travelAt(this.projected(history), mode, cursor);
	}
	projected(history: CharacterHistory): ProjectedTravel[] {
		let projected = this.travels.get(history); if (!projected) { projected = projectTravel(history, location => this.position(location)); this.travels.set(history, projected); } return projected;
	}
	async refresh(): Promise<void> {
		if (this.disposed || !this.active) return;
		const generation = this.generation, owner = this.owner();
		if (!owner) { this.clearTravel(); this.model = null; this.histories.clear(); this.positions.clear(); this.travels.clear(); this.parents.clear(); this.imagePaths.clear(); this.sceneCache.clear(); this.signature = ''; this.error = 'This map owner is no longer configured. Timeline projection is unavailable; files are preserved.'; this.changed(); return; }
		try {
			const settings = this.plugin.settings;
			const calendarRequest = this.plugin.chronologyCalendar(owner);
			const { members, parts, events, eventRoots, sceneRoots, calendar, calendarView } = collectTimelineChronology(this.app, this.plugin, owner, this.sceneCache,
				calendarRequest);
			this.eventRoots = eventRoots; this.sceneRoots = sceneRoots;
			const assignments = new Map(parts.flatMap(part => part.inputs.map(input => [input.path, travelPropertyValue((input.frontmatter ?? {}) as Record<string, unknown>)] as const)));
			const frontmatters = parts.flatMap(part => part.inputs.map(input => input.frontmatter));
			const transportation = new Map<string, unknown>();
			for (const part of parts) for (const input of part.inputs) {
				const value = transportationPropertyValue(input.frontmatter ?? {});
				if (value !== undefined) transportation.set(input.path, value);
			}
			const units = travelUnits(calendarRequest, owner, frontmatters, calendarView), travelSignature = JSON.stringify([[...transportation], units]);
			const spatial = await this.plugin.maps.spatialInfo(owner), locations = new Map<string, SpatialLocation>(), images = new Map<string, string>(), imagePaths = new Set<string>();
			if (this.disposed || generation !== this.generation) return;
			const catalog = owner.kind === 'series' ? settings.series.find(record => record.id === owner.id) : members[0];
			const characterPaths = new Set(events.flatMap(item => item.event.characters.flatMap(character => character.path ? [character.path] : []))), validCharacters = new Set<string>();
			const characterProblems = new Map<string, string>();
			const pending = [...new Set([...events.flatMap(item => item.event.location?.path ? [item.event.location.path] : []), ...characterPaths, ...spatial.maps.flatMap(map => [map.locationPath, ...map.objects.flatMap(object => object.lorePath ? [object.lorePath] : [])])])];
			for (let index = 0; index < pending.length; index++) {
				const path = pending[index]!; if (locations.has(path)) continue;
				const file = this.app.vault.getAbstractFileByPath(path); // A link that lands on a note outside the Lore root is usually a name shared with another note (an Event named after its Location): name where it went.
				let record: SpatialLocation = { path, parent: null, valid: false, reason: file instanceof TFile ? `The Location link resolves to “${path}”, which is not in this map owner’s Lore root. If another note shares the Location’s name, rename one of them or link the Location by its path.` : 'Location Lore is missing or outside its owner root.' };
				if (characterPaths.has(path)) characterProblems.set(path, file instanceof TFile ? 'Character note is outside this map owner’s Lore root.' : 'Character note is missing.');
				if (file instanceof TFile && configuredPathContains(owner.loreRoot, path)) {
					try {
						const source = this.plugin.loreIndex.content(path) ?? await this.plugin.lorePreparation.readAuthoritative(file);
						const loreType = geographyType(source), type = resolveLoreType(catalog ?? null, loreType), parent = readGeographyField(source, 'parent'), kind = readGeographyField(source, 'kind');
						if (characterPaths.has(path)) {
							if (filterPlotLoreCandidates([{ loreType }], 'character', catalog).length) {
								validCharacters.add(path); characterProblems.delete(path);
								const reading = readLoreImages(source); for (const image of reading.paths) imagePaths.add(image);
								const image = resolveActiveLoreImage(this.app, reading).file; if (image) images.set(path, this.app.vault.getResourcePath(image));
							}
							else characterProblems.set(path, type.status === 'unresolved' ? `Lore type “${loreType ?? 'unset'}” cannot be resolved in this owner’s catalog. ${type.message}` : `Lore note is classified as “${type.label}”; Character is required.`);
						}
						const link = parent.state === 'valid' && parent.value ? this.app.metadataCache.getFirstLinkpathDest(String(parent.value).slice(2, -2), path)?.path ?? null : null;
						const valid = type.status === 'eligible' && parent.state !== 'invalid' && (!parent.value || !!link);
						record = { path, parent: link, valid, kind: kind.state === 'valid' ? String(kind.value) : null, reason: valid ? undefined : 'Location type or parent metadata is unresolved; repair its Lore binding.' };
						if (link && !locations.has(link)) pending.push(link);
					} catch (error) {
						record.reason = error instanceof Error ? error.message : 'Location metadata needs repair.';
						if (characterPaths.has(path) && !validCharacters.has(path)) characterProblems.set(path, `Character note could not be read: ${record.reason}`);
					}
				}
				locations.set(path, record);
				if (this.disposed || generation !== this.generation) return;
				if (index % 40 === 39) await new Promise<void>(resolve => { const timer = this.timers.setTimeout(() => { this.yields.delete(timer); resolve(); }, 0); this.yields.set(timer, resolve); });
			}
			const characterIssues: MapsTimelineCharacterIssue[] = events.flatMap(item => item.event.characters.filter(character => !character.path || !validCharacters.has(character.path)).map(character => ({
				event: { path: item.event.path, title: item.event.title, project: item.event.project }, character,
				reason: character.path ? characterProblems.get(character.path) ?? 'Character reference needs repair.' : 'Character link does not resolve to a note.'
			})));
			for (const item of events) item.event.characters = item.event.characters.filter(character => character.path && validCharacters.has(character.path));
			const rows = events.map(item => [item.event.path, item.event.title, item.event.dateText, item.event.timeText, item.event.groupOrder,
				item.event.characters, item.event.location, item.event.scene, item.event.chapter, item.event.category, item.world, item.manuscript,
				...calendar ? [item.event.date?.calendar ?? null, item.event.dayPart, item.event.timeKind ?? null, item.event.calendarExclusion ?? null] : []]);
			const chronologySignature = JSON.stringify(calendar ? [rows, calendar.signature] : rows);
			const message = [parts.map(part => part.message).filter(Boolean).join(' '), !members.length ? 'No current member Timeline sources for this map owner.' : ''].filter(Boolean).join(' ');
			const atlas = this.atlas?.() ?? undefined;
				const signature = JSON.stringify([chronologySignature, spatial, [...locations], [...images], parts.map(part => part.project), message, characterIssues, [...assignments], atlas?.document ?? null]);
			if (this.disposed || generation !== this.generation) return;
			this.imagePaths = imagePaths;
			this.calendarView = calendarView ?? null;
			this.dirty = false;
			const travelChanged = travelSignature !== this.travelSignature;
			if (travelChanged) { this.travelSignature = travelSignature; this.transportation = transportation; this.travelUnits = units; }
			// Transportation alone redraws over the same model: histories, positions, the reader and its searches stay.
			if (signature === this.signature) { if (travelChanged) this.changed(); else this.settled(); return; }
			this.lorePaths = new Set(locations.keys()); this.unresolvedLinks = events.some(item => (!!item.event.location && !item.event.location.path)) || characterIssues.length > 0;
			if (chronologySignature !== this.chronologySignature) this.histories.clear(); this.chronologySignature = chronologySignature; this.positions.clear(); this.travels.clear(); this.parents.clear(); this.error = '';
			this.signature = signature; this.model = { events, projects: parts.map(part => part.project), spatial: { owner, currentMapId: this.mapId, ...spatial, locations },
				images, message, characterIssues, assignments, ...(atlas ? { atlas } : {}), ...(calendar ? { calendar } : {}) }; this.changed();
		} catch (error) {
			if (this.disposed || generation !== this.generation) return;
			this.clearTravel(); this.model = null; this.histories.clear(); this.positions.clear(); this.travels.clear(); this.parents.clear(); this.imagePaths.clear(); this.signature = ''; this.error = error instanceof Error ? error.message : 'Timeline projection could not load.'; this.changed();
		}
	}
	private clearTravel(): void { this.transportation = new Map(); this.travelUnits = STANDARD_TRAVEL_UNITS; this.travelSignature = ''; }
	private chronologySignature = '';
	/** The accepted model's semantic signature (chronology, spatial summaries, Locations, assignments), for consumers keying derived caches. */
	get modelSignature(): string { return this.signature; }
	error = '';
	dispose(): void {
		this.disposed = true; this.generation++; if (this.timer !== null) this.timers.clearTimeout(this.timer); this.timer = null;
		for (const [timer, resolve] of this.yields) { this.timers.clearTimeout(timer); resolve(); } this.yields.clear();
		for (const unsubscribe of this.unsubscribers) unsubscribe(); this.unsubscribers = [];
		this.clearTravel(); this.model = null; this.histories.clear(); this.positions.clear(); this.travels.clear(); this.parents.clear(); this.imagePaths.clear(); this.sceneCache.clear(); this.eventRoots = []; this.sceneRoots = []; this.lorePaths.clear(); this.signature = ''; this.calendarView = null;
	}
}
