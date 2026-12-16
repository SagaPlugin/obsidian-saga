import { TFile, TFolder, type App, type CachedMetadata } from 'obsidian';
import { configuredPathContains, effectiveTimelineCategories } from '../../core/projects';
import type { LoreLinkDocuments } from '../../lore/linking/lore-link-documents';
import { chronologyCalendar, chronologyCalendarView, type ChronologyCalendarRequest } from '../../timeline/calendar/calendar-chronology';
import { chronologyCycles } from '../../timeline/chronology-cycles';
import { confirmedOrder, type ChronologyEvent } from '../../timeline/timeline-chronology';
import { authoritativeChronologyEvent, timelineEventFiles, timelineSourceMembers, type TimelineSourceHost } from '../../timeline/timeline-chronology-source';
import { timelineDayPhase, timelineManuscript, timelineSeriesManuscript } from '../../timeline/timeline-view-model';
import { manuscriptScenePaths } from '../../timeline/events/timeline-event';
import { readTimelineEventNote, timelineEventValue } from '../../timeline/events/timeline-event-edit';
import { inspectEventId } from '../../timeline/events/timeline-event-identity';
import { inspectSceneId, SAGA_SCENE_ID_PROPERTY } from '../scenes/planning-scene-identity';
import { requireKnowledge, type KnowledgeOwner } from './knowledge-model';

export type KnowledgeAxis = 'world' | 'manuscript' | 'both';
type Inventory = Map<string, string | null>;
function addId(ids: Inventory, id: string | null, path: string) { if (id) ids.set(id, ids.has(id) ? null : path); }
export function scopedAnchorId(kind: 'event' | 'scene', content: string) {
	if (kind === 'event') return inspectEventId(content);
	const scene = inspectSceneId(content);
	requireKnowledge(scene.kind !== 'malformed', scene.message ?? 'Malformed Scene ID.');
	return scene.id ?? null;
}
/** The consumer releases this acquisition on hide, retarget or close. A dirty source grants no write authority (`valid`);
 * display reads only need its evidence to be current (`fresh`). */
export async function acquireKnowledgeChronology(app: App, host: TimelineSourceHost, owner: KnowledgeOwner, axis: KnowledgeAxis,
	documents: LoreLinkDocuments, current: () => boolean, calendar: ChronologyCalendarRequest | null = null, includeEventContext = axis !== 'manuscript', ownWrites?: (path: string, old?: string) => boolean) {
	const world = axis !== 'manuscript', manuscriptAxis = axis !== 'world', reasons: string[] = [];
	const members = timelineSourceMembers(host.settings, owner);
	const scopes = members.map(project => ({ project, timeline: world || includeEventContext ? host.getEffectiveTimelineScope(project.id) : null }));
	const roots = scopes.flatMap(({ project, timeline }) => [...manuscriptAxis && project.manuscriptRoot ? [project.manuscriptRoot] : [], ...timeline?.folder ? [timeline.folder] : []]);
	// Two guards. `dirty`: anything changed under the roots, so the source grants no write authority (`valid`). `stale`:
	// the evidence itself changed (`fresh`, for display). Prose edits to a Scene read here leave its evidence (identity,
	// order) intact, so display queries keep answering while the author types; a changed cached Scene ID, a structural
	// change or an Event edit makes them stale.
	let dirty = false, stale = false;
	/** Scene path → the `saga-scene-id` its bytes held when read; absent when unread or malformed. A `pending` Scene is
	 * inventoried but not read yet: its read will see the current bytes. */
	const sceneRead = new Map<string, string | null>(), pending = new Set<string>();
	const affects = (file: { path: string }, old?: string) => !ownWrites?.(file.path, old)
		&& [file.path, old].some(path => path && roots.some(root => configuredPathContains(root, path) || configuredPathContains(path, root)));
	const changed = (file: { path: string }, old?: string) => { if (affects(file, old)) dirty = stale = true; };
	const fileChanged = (file: { path: string }) => changed(file);
	const proseChanged = (file: { path: string }) => { if (!affects(file)) return; dirty = true; if (!sceneRead.has(file.path) && !pending.has(file.path)) stale = true; };
	const metadataChanged = (file: { path: string }, _data: string, cache: CachedMetadata | null | undefined) => {
		if (!affects(file)) return;
		dirty = true;
		const frontmatter: Record<string, unknown> = cache?.frontmatter ?? {}, keys = Object.keys(frontmatter).filter(key => key.toLowerCase() === SAGA_SCENE_ID_PROPERTY);
		const cached = keys.length === 1 ? frontmatter[keys[0]!] : keys.length ? undefined : null;
		if (!pending.has(file.path) && (!sceneRead.has(file.path) || sceneRead.get(file.path) !== cached)) stale = true;
	};
	const refs = [app.vault.on('create', fileChanged), app.vault.on('delete', fileChanged), app.vault.on('modify', proseChanged), app.vault.on('rename', changed)];
	const editor = app.workspace.on('editor-change', (_editor, view) => { if (view.file) proseChanged(view.file); });
	const metadata = app.metadataCache.on('changed', metadataChanged);
	const sceneListeners: (() => void)[] = [];
	const read = async (file: TFile) => {
		const snapshot = await documents.snapshot(file);
		if (snapshot.scene) sceneListeners.push(snapshot.scene.subscribe(() => proseChanged(file)));
		return snapshot.content;
	};
	const valid = () => !dirty && current();
	const fresh = () => !stale && current();
	const dispose = () => { dirty = stale = true; for (const stop of sceneListeners.splice(0)) stop(); for (const ref of refs) app.vault.offref(ref); app.workspace.offref(editor); app.metadataCache.offref(metadata); };
	try {
		const parts = [];
		// Every book's Scene inventory first, so a Scene edited before its turn to be read keeps the source fresh.
		const books = scopes.map(({ project }) => {
			const root = project.manuscriptRoot, folder = root === '/' ? app.vault.getRoot() : root ? app.vault.getAbstractFileByPath(root) : null;
			return { folder, manuscript: timelineManuscript(root ?? null, manuscriptAxis && root && folder instanceof TFolder ? manuscriptScenePaths(app, root) : []) };
		});
		for (const { manuscript } of books) for (const path of manuscript.scenes) pending.add(path);
		for (const [order, { project, timeline }] of scopes.entries()) {
			const { folder, manuscript } = books[order]!;
			const eventIds: Inventory = new Map(), sceneIds: Inventory = new Map();
			const inputs: { path: string; title: string; frontmatter: Record<string, unknown> }[] = [];
			let eventsComplete = !!timeline && timeline.status === 'ready', scenesComplete = manuscriptAxis && folder instanceof TFolder;
			const eventFolder = timeline?.folder ? app.vault.getAbstractFileByPath(timeline.folder + '/Events') : null;
			if (eventFolder && !(eventFolder instanceof TFolder)) eventsComplete = false;
			if (timeline && !eventsComplete) reasons.push(timeline.message ?? 'Timeline source unavailable for ' + project.name);
			if (manuscriptAxis && !scenesComplete) reasons.push('Manuscript unavailable for ' + project.name);
			for (const file of eventsComplete && eventFolder instanceof TFolder ? timelineEventFiles(eventFolder) : []) {
				try {
					const bytes = await read(file);
					inputs.push({ path: file.path, title: file.basename, frontmatter: readTimelineEventNote(bytes).values });
					try { addId(eventIds, inspectEventId(bytes), file.path); } catch { reasons.push('Malformed Event identity: ' + file.path); }
				} catch { eventsComplete = false; reasons.push('Unreadable or conflicting Event: ' + file.path); }
				requireKnowledge(fresh(), 'Knowledge chronology changed during acquisition.');
			}
			for (const path of manuscript.scenes) {
				pending.delete(path);
				try {
					const file = app.vault.getAbstractFileByPath(path); requireKnowledge(file instanceof TFile, 'Missing Scene.');
					const bytes = await read(file);
					try { const id = scopedAnchorId('scene', bytes); addId(sceneIds, id, path); sceneRead.set(path, id); } catch { reasons.push('Malformed Scene identity: ' + path); }
				} catch { scenesComplete = false; reasons.push('Unreadable or conflicting Scene: ' + path); }
				requireKnowledge(fresh(), 'Knowledge manuscript changed during acquisition.');
			}
			for (const [id, path] of [...sceneIds, ...eventIds]) if (path === null) reasons.push('Copied identity in ' + project.name + ': ' + id);
			parts.push({ project: { id: project.id, name: project.name, order }, manuscript, inputs, eventIds, sceneIds, eventsComplete, scenesComplete });
		}
		const { offsets, manuscript: combined } = timelineSeriesManuscript(parts);
		const view = world ? chronologyCalendarView(calendar, owner, parts.flatMap(part => part.inputs.map(input => input.frontmatter))) : null;
		const events = new Map<string, ChronologyEvent>();
		// Cut markers for the Knowledge timeline's Event cards (manuscript content exclusion); presentation only.
		const cut = host.timelineCutContext?.() ?? null;
		for (const part of parts) {
			const categories = effectiveTimelineCategories(host.settings, part.project.id);
			for (const input of part.inputs) {
				const item = authoritativeChronologyEvent(input, {
					categories, manuscript: part.manuscript,
					resolveLink: (link, source) => app.metadataCache.getFirstLinkpathDest(link, source)?.path ?? null, ...view ? { calendar: view.placer } : {}, cut
				}, part.project, offsets.get(part.project.id) ?? 0);
				const sceneKeys = Object.keys(input.frontmatter).filter(key => key.toLowerCase() === 'scene');
				if (sceneKeys.length > 1) item.manuscript = null;
				const scene = timelineEventValue(input.frontmatter, 'scene');
				if (scene != null && !(typeof scene === 'string' && !scene.trim()) && (!item.event.scene?.path || !part.manuscript.sceneIndex.has(item.event.scene.path))) item.manuscript = null;
				if (item.event.dayPart !== null && !item.event.timeKind) item.event.timeKind = timelineDayPhase(item.event.timeText) ? 'phase' : 'exact';
				events.set(input.path, item);
			}
		}
		const contradictory = new Set<string>(), groups = new Map<string, ChronologyEvent[]>();
		for (const item of events.values()) if (world && item.world) {
			const group = groups.get(item.world.key) ?? []; group.push(item); groups.set(item.world.key, group);
		}
		for (const group of groups.values()) if (group.length > 2) for (const cycle of chronologyCycles(group.map(a => group.map(b => confirmedOrder(a, b, 'world')))))
			for (const i of cycle) contradictory.add(group[i]!.event.path);
		requireKnowledge(fresh(), 'Knowledge sources changed.');
		return {
			owner, parts, offsets, events, reasons, contradictory,
			// The owner's manuscript axis (a Series spans its books in order) and the display calendar, for presentation only.
			manuscript: parts.length === 1 ? parts[0]!.manuscript : combined, scale: view?.selected ?? null, calendarOptions: view?.options ?? [], worldComplete: world && !!parts.length && parts.every(p => p.eventsComplete),
			calendar: view ? chronologyCalendar(view, [...events.values()].map(item => item.event)) : null, valid, fresh, dispose
		};
	} catch (error) { dispose(); throw error; }
}
export type KnowledgeChronology = Awaited<ReturnType<typeof acquireKnowledgeChronology>>;
