import { TFile, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import type { MapsOwnerScope } from '../storage/maps-owner';
import type { MapSummary } from '../storage/maps-storage-summary';
import { MapsTimelineSource } from './maps-timeline-source';
import { timelineJourneys, TimelineRouteReader, type JourneyPath, type JourneyReading, type TimelineJourney } from './maps-timeline-journeys';
import type { CharacterHistory, MapsAnchor } from './maps-chronology';
import { AtlasJourneyReader, atlasJourneyMap, projectAtlasLocation, type AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import type { AtlasDocument } from '../atlas/maps-atlas-model';
import { projectLocation, projectTravel, type SpatialContext, type SpatialPosition } from '../rendering/maps-projection';
import { isImageMap, type MapRecord } from '../image/maps-image-model';
import { imageAssetPath, readMapImage } from '../image/maps-image-assets';
import type { TimelineMode, TimelineRef } from '../../timeline/timeline-view-model';
import { journeyTransportation, readTransportation, transportationChoice, type TransportationMatch } from '../../timeline/timeline-transportation';
import { estimateTravel, type TravelChoice } from '../../timeline/timeline-travel-endurance';
import type { TravelUnits } from '../../timeline/calendar/calendar-duration';

/**
 * Journey distances for statistics: the Maps Timeline's own journeys and measurements, read for every map of an owner
 * and reduced to one row per journey. Statistics receive only this compact summary; geometry, readers and routing stay here.
 */

/** The map a journey was measured on. `kind` is the map's scale (`village` for a Village), or `atlas`. */
export interface JourneyMapRef { mapId: string; title: string; kind: string; source: 'generated' | 'image' | 'atlas'; }
export interface JourneyEnd { path: string; title: string; }
/** One map's reading of one journey, without geometry. */
export interface JourneyCandidate {
	key: string; map: JourneyMapRef; status: JourneyPath['status']; lengthKm: number | null;
	/** An authored `saga-travel-routes` assignment for this map was read for this journey. */
	authored: boolean;
	/** An end is known only within an area or through a parent map's marker. */
	approximate: boolean;
	reason: string;
}
/** A journey as Timeline derives it, independent of any map: a Character's two consecutive confirmed stops. */
export interface JourneyIdentity {
	key: string; character: TimelineRef; source: JourneyEnd; destination: JourneyEnd; from: TimelineRef | null; to: TimelineRef | null;
	/** One Event at each end, so that a transportation record can name the journey. */
	assignable: boolean;
	/** Every confirming finish Event: agreeing Events leave no single one to hold the record. */
	finishEvents: readonly string[];
}
export type JourneyRoute = 'authored' | 'suggested' | 'direct';
export interface JourneyDistance extends JourneyIdentity {
	/** `missing`: no map gives a distance. `stale`: an authored route, or the map reading it, needs review. Neither counts in totals. */
	state: 'measured' | 'missing' | 'stale';
	lengthKm: number | null;
	route: JourneyRoute | null;
	approximate: boolean;
	/** The map the distance comes from (or, unmeasured, the map that explains why); null when no map shows either end. */
	map: JourneyMapRef | null;
	/** How many maps show this journey; it is still counted once. */
	maps: number;
	reason: string;
}
export interface JourneyTotals { journeys: number; measured: number; totalKm: number; routedKm: number; directKm: number; approximate: number; missing: number; stale: number; longestKm: number | null; }
export interface CharacterDistance extends JourneyTotals { character: TimelineRef; }
/** The distances as chosen across maps, before transportation is joined. */
export interface JourneySelection {
	mode: TimelineMode;
	journeys: readonly JourneyDistance[];
	characters: readonly CharacterDistance[];
	totals: JourneyTotals;
	/** Maps and the Atlas read for this summary. */
	maps: number;
	/** Map files the owner inventory refused, and maps that could not be read now; journeys there are not measured. */
	issues: readonly { path: string; message: string }[];
}

/** A journey's transportation, joined after its distance was chosen. Plain JSON, for the views' rebuild signature. */
export interface JourneyTravel {
	state: TransportationMatch['state'];
	/** Only when `set`. */
	choice: TravelChoice | null;
	/** Why it isn't set for this journey, where there is a reason. */
	reason: string;
	/** Setting out to arriving, in Standard hours. Null without a choice and a measured distance, never zero instead. */
	hours: number | null;
}
export interface TimedJourney extends JourneyDistance { travel: JourneyTravel; }
/** `timed + unset + review` is always `measured`. */
export interface CharacterTravel extends CharacterDistance {
	/** The sum of the timed journeys. Time between journeys isn't included. */
	travelHours: number | null;
	timed: number;
	/** Measured, with no transportation set for this journey (also one set for another start Event). */
	unset: number;
	/** Measured, with transportation that needs review. */
	review: number;
}
export interface JourneyDistanceSummary extends JourneySelection {
	journeys: readonly TimedJourney[];
	characters: readonly CharacterTravel[];
	travelUnits: TravelUnits;
}
/** The end of the whole chronology: every confirmed journey, as the Journeys picker lists them at the last position with Range off. */
const END: MapsAnchor = { at: Infinity, label: 'End of the Timeline' };
const UNPLACED: SpatialPosition = { status: 'unplaced', reason: '' };
const DETAIL = ['village', 'city', 'region', 'country', 'continent', 'world', 'atlas'];
const detail = (map: JourneyMapRef) => { const index = DETAIL.indexOf(map.kind); return index < 0 ? DETAIL.length : index; };
const unresolved = (reason: string, review = false): JourneyPath => ({ status: review ? 'needs-review' : 'no-known-route', reason, points: [], edges: [] });
/** Answers for a map whose geometry isn't loaded: used only while no journey has both ends exactly there, when no reader could measure one either. */
const unmeasured = (mapId: string): JourneyReading => ({
	document: { mapId },
	automatic: () => unresolved('No known route. Both ends need a position on this map.'),
	assigned: () => unresolved('Needs review: the assigned route no longer corresponds to the confirmed endpoint Locations.', true),
});

const rank = (candidate: JourneyCandidate) => [candidate.status === 'routed' ? 0 : 1, candidate.approximate ? 1 : 0, detail(candidate.map)];
const better = (a: JourneyCandidate, b: JourneyCandidate) => {
	const x = rank(a), y = rank(b);
	for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
	return a.map.mapId < b.map.mapId ? -1 : a.map.mapId > b.map.mapId ? 1 : 0;
};
const measurable = (candidate: JourneyCandidate) => candidate.lengthKm !== null && Number.isFinite(candidate.lengthKm) && (candidate.status === 'routed' || candidate.status === 'direct-unrouted');

/**
 * One row per journey, however many maps show it. A valid authored route is the measurement; an authored route that
 * needs review, or any map reading the journey as needing review, makes it stale. Otherwise the best reading wins: a
 * route over a straight line, exact ends over approximate ones, then the most detailed map, then map ID. Missing and
 * stale distances are kept apart and never count as zero.
 */
export function summarizeJourneys(mode: TimelineMode, identities: readonly JourneyIdentity[], candidates: readonly JourneyCandidate[], maps: number,
	issues: readonly { path: string; message: string }[] = []): JourneySelection {
	const byKey = new Map<string, JourneyCandidate[]>();
	for (const candidate of candidates) { const bucket = byKey.get(candidate.key) ?? []; bucket.push(candidate); byKey.set(candidate.key, bucket); }
	const journeys = identities.map((identity): JourneyDistance => {
		const all = byKey.get(identity.key) ?? [], shown = new Set(all.map(candidate => candidate.map.mapId)).size;
		const row = (state: JourneyDistance['state'], chosen: JourneyCandidate | null, reason: string): JourneyDistance => ({ ...identity, state,
			lengthKm: state === 'measured' ? chosen!.lengthKm : null, route: state !== 'measured' ? null : chosen!.authored ? 'authored' : chosen!.status === 'routed' ? 'suggested' : 'direct',
			approximate: !!chosen?.approximate && state === 'measured', map: chosen?.map ?? null, maps: shown, reason });
		if (!all.length) return row('missing', null, 'No map shows either end of this journey.');
		const authored = all.filter(candidate => candidate.authored);
		if (authored.length) {
			const valid = authored.filter(candidate => candidate.status === 'routed').sort(better);
			const measured = valid.find(measurable);
			if (measured) return row('measured', measured, measured.reason);
			if (valid[0]) return row('missing', valid[0], valid[0].reason);
			const review = [...authored].sort(better)[0]!; return row('stale', review, review.reason);
		}
		const review = all.filter(candidate => candidate.status === 'needs-review').sort(better)[0];
		if (review) return row('stale', review, review.reason);
		const measured = all.filter(measurable).sort(better)[0];
		if (measured) return row('measured', measured, measured.reason);
		const explained = [...all].sort((a, b) => (a.status === 'no-known-route' ? 1 : 0) - (b.status === 'no-known-route' ? 1 : 0) || better(a, b))[0]!;
		return row('missing', explained, explained.reason);
	});
	const total = (rows: readonly JourneyDistance[]): JourneyTotals => {
		const measured = rows.filter(row => row.state === 'measured'), km = (route: (row: JourneyDistance) => boolean) => measured.filter(route).reduce((sum, row) => sum + row.lengthKm!, 0);
		return { journeys: rows.length, measured: measured.length, totalKm: km(() => true), routedKm: km(row => row.route !== 'direct'), directKm: km(row => row.route === 'direct'),
			approximate: measured.filter(row => row.approximate).length, missing: rows.filter(row => row.state === 'missing').length, stale: rows.filter(row => row.state === 'stale').length,
			longestKm: measured.length ? Math.max(...measured.map(row => row.lengthKm!)) : null };
	};
	const people = new Map<string, { character: TimelineRef; rows: JourneyDistance[] }>();
	for (const journey of journeys) { const entry = people.get(journey.character.key) ?? { character: journey.character, rows: [] }; entry.rows.push(journey); people.set(journey.character.key, entry); }
	const characters = [...people.values()].map(({ character, rows }) => ({ character, ...total(rows) }))
		.sort((a, b) => b.totalKm - a.totalKm || a.character.name.localeCompare(b.character.name, undefined, { numeric: true, sensitivity: 'base' }) || a.character.key.localeCompare(b.character.key));
	return { mode, journeys, characters, totals: total(journeys), maps, issues };
}

/** Adds transportation and time to chosen distances. It changes no distance, total, order or map choice. */
export function joinJourneyTravel(selection: JourneySelection, values: ReadonlyMap<string, unknown>, units: TravelUnits,
	resolve: (target: string, source: string) => string | null): JourneyDistanceSummary {
	// One request's memo: every journey into an Event would otherwise parse and resolve that Event's whole list again.
	const parsed = new Map<unknown, ReturnType<typeof readTransportation>>(), links = new Map<string, Map<string, string | null>>();
	const parse = (value: unknown) => {
		let reading = parsed.get(value);
		if (!reading) { reading = readTransportation(value); parsed.set(value, reading); }
		return reading;
	};
	const lookup = (target: string, from: string): string | null => {
		let known = links.get(from);
		if (!known) { known = new Map(); links.set(from, known); }
		let path = known.get(target);
		if (path === undefined) { path = resolve(target, from); known.set(target, path); }
		return path;
	};
	const byCharacter = new Map<string, TimedJourney[]>();
	const journeys = selection.journeys.map((journey): TimedJourney => {
		const { match } = journeyTransportation(values, { character: journey.character.path, source: journey.source.path,
			sourceLocation: journey.from?.path ?? null, destinationLocation: journey.to?.path ?? null, assignable: journey.assignable },
		journey.finishEvents, lookup, parse);
		const choice = match.state === 'set' ? transportationChoice(match.record) : null;
		const hours = choice && journey.state === 'measured' ? estimateTravel(choice, journey.lengthKm!, units.dayHours)?.totalHours ?? null : null;
		const timed = { ...journey, travel: { state: match.state, choice, reason: 'reason' in match ? match.reason : '', hours } };
		const own = byCharacter.get(journey.character.key) ?? [];
		own.push(timed); byCharacter.set(journey.character.key, own);
		return timed;
	});
	const characters = selection.characters.map((character): CharacterTravel => {
		let timed = 0, unset = 0, review = 0, hours = 0;
		for (const { state, travel } of byCharacter.get(character.character.key) ?? []) {
			if (state !== 'measured') continue;
			if (travel.hours !== null) { timed++; hours += travel.hours; }
			else if (travel.state === 'none' || travel.state === 'other-start') unset++;
			else review++;
		}
		return { ...character, travelHours: timed ? hours : null, timed, unset, review };
	});
	return { ...selection, journeys, characters, travelUnits: units };
}

/** A journey's map-independent identity, as Timeline keys it. */
function identity(journey: TimelineJourney): JourneyIdentity {
	const end = (event: TimelineJourney['source']): JourneyEnd => ({ path: event.path, title: event.title });
	return { key: journey.key, character: journey.character, source: end(journey.source), destination: end(journey.destination), from: journey.source.location ?? null, to: journey.destination.location ?? null,
		assignable: journey.assignable, finishEvents: journey.destinationEvents.map(event => event.path) };
}
const candidate = (journey: TimelineJourney, map: JourneyMapRef): JourneyCandidate => ({ key: journey.key, map, status: journey.status,
	lengthKm: journey.lengthKm !== undefined && Number.isFinite(journey.lengthKm) ? journey.lengthKm : null, authored: !!journey.assignment,
	approximate: !!(journey.from.area || journey.to.area || journey.from.hierarchical || journey.to.hierarchical), reason: journey.reason });
const both = (journeys: readonly TimelineJourney[]) => journeys.some(journey => journey.from.status === 'resolved' && journey.to.status === 'resolved');

interface MapCacheEntry { stamp: string; candidates: JourneyCandidate[]; }
const MAX_MAP_ENTRIES = 128, MAX_IMAGE_ENTRIES = 32;

/**
 * Plugin-owned, read-only. Each request reads the owner's chronology through `MapsTimelineSource` (as a Maps Timeline
 * does), positions every journey on each map from the summary catalog, and loads one map's geometry, one at a time,
 * only when a journey has both ends there. Results are cached per map by its file stamp and revision under the
 * chronology/spatial signature, bounded, and dropped when that signature changes. Callers announce changes; nothing
 * here subscribes, polls or writes.
 */
export class MapsJourneySummary {
	private signature = '';
	private perMap = new Map<string, MapCacheEntry>();
	private images = new Map<string, { stamp: string; ok: boolean }>();
	private queue: Promise<unknown> = Promise.resolve();
	private disposed = false;
	constructor(private app: App, private plugin: SagaPlugin, private timers: Pick<Window, 'setTimeout' | 'clearTimeout'> = window) {}
	dispose(): void { this.disposed = true; this.perMap.clear(); this.images.clear(); this.signature = ''; }

	/** Journeys of one book (`projectId`) or of every current member (`''`), in World time or Manuscript order. */
	summary(owner: MapsOwnerScope, projectId: string, mode: TimelineMode): Promise<JourneyDistanceSummary> {
		const task = this.queue.then(() => this.derive(owner, projectId, mode));
		this.queue = task.catch(() => {}); return task;
	}

	private async derive(owner: MapsOwnerScope, projectId: string, mode: TimelineMode): Promise<JourneyDistanceSummary> {
		if (this.disposed) throw new Error('Maps is closed.');
		const source = new MapsTimelineSource(this.app, this.plugin, owner.kind, owner.id, '', () => {}, this.timers);
		try {
			await source.refresh();
			const model = source.model;
			if (!model) throw new Error(source.error || 'The Timeline could not be read for this map owner.');
			if (source.modelSignature !== this.signature) { this.perMap.clear(); this.signature = source.modelSignature; }
			const history = source.history(mode, projectId), assignments = model.assignments ?? new Map<string, unknown>();
			const reading = (own: CharacterHistory, reader: JourneyReading, position: (location: TimelineRef) => SpatialPosition) =>
				timelineJourneys(own, projectTravel(own, position), mode, END, null, reader, position, assignments, source.resolveReference);
			// Identity needs no map: a journey exists once its stops are consecutive and confirmed, wherever they are placed.
			const identities = history.characters.flatMap(own => reading(own, unmeasured(''), () => UNPLACED).map(identity));
			const inventory = await this.plugin.maps.summaryInventory(owner);
			const issues = [...inventory.issues], candidates: JourneyCandidate[] = [];
			const measure = async (map: JourneyMapRef, stamp: string, position: (location: TimelineRef) => SpatialPosition, load: () => Promise<JourneyReading>) => {
				const key = `${mode}\n${projectId}\n${map.mapId}`, cached = this.perMap.get(key);
				if (cached?.stamp === stamp) { candidates.push(...cached.candidates); return; }
				const memo = new Map<string, SpatialPosition>(), at = (location: TimelineRef) => { let known = memo.get(location.key); if (!known) { known = position(location); memo.set(location.key, known); } return known; };
				let journeys = history.characters.flatMap(own => reading(own, unmeasured(map.mapId), at));
				if (both(journeys)) { const reader = await load(); journeys = history.characters.flatMap(own => reading(own, reader, at)); }
				const found = journeys.map(journey => candidate(journey, map));
				if (this.disposed) throw new Error('Maps is closed.');
				this.perMap.delete(key); this.perMap.set(key, { stamp, candidates: found });
				while (this.perMap.size > MAX_MAP_ENTRIES) this.perMap.delete(this.perMap.keys().next().value!);
				candidates.push(...found);
			};
			let read = 0;
			for (const summary of inventory.maps) {
				const map = mapRef(summary), context: SpatialContext = { ...model.spatial, currentMapId: summary.mapId };
				try {
					await measure(map, `${summary.revision}\n${this.fileStamp(summary.path)}`, location => projectLocation(location, context), async () => {
						const document = (await this.plugin.maps.records(owner, new Set([summary.mapId]))).maps.find(item => item.document.mapId === summary.mapId)?.document;
						if (!document || document.revision !== summary.revision) throw new Error('Map changed during read. Reload and review.');
						return new TimelineRouteReader(document, await this.imageAvailable(owner, document));
					});
					read++;
				} catch (error) { issues.push({ path: summary.path, message: error instanceof Error ? error.message : 'The map could not be read.' }); }
			}
			if (inventory.atlas) {
				const summary = inventory.atlas;
				try {
					const snapshot = await this.plugin.maps.atlas(owner);
					if (!snapshot || snapshot.document.mapId !== summary.mapId) throw new Error('Map changed during read. Reload and review.');
					const atlas: AtlasJourneyMap = atlasJourneyMap(snapshot.document);
					await measure(atlasRef(snapshot.document), `${snapshot.document.revision}\n${this.fileStamp(summary.path)}`, location => projectAtlasLocation(location, atlas, model.spatial.locations),
						() => Promise.resolve(new AtlasJourneyReader(atlas)));
					read++;
				} catch (error) { issues.push({ path: summary.path, message: error instanceof Error ? error.message : 'The atlas could not be read.' }); }
			}
			// Joined last, outside the per-map cache: a transportation edit must never read geometry.
			return joinJourneyTravel(summarizeJourneys(mode, identities, candidates, read, issues), source.transportation, source.travelUnits, source.resolveReference);
		} finally { source.dispose(); }
	}

	private fileStamp(path: string): string {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? `${file.stat.mtime}:${file.stat.size}` : 'missing';
	}

	/** As a map leaf has it: an image map measures only with its verified source and current calibration. Uncalibrated, nothing is read. */
	private async imageAvailable(owner: MapsOwnerScope, document: MapRecord): Promise<boolean> {
		if (!isImageMap(document) || !document.calibration) return !isImageMap(document);
		const path = imageAssetPath(owner, document.image), stamp = `${document.image.sha256}\n${this.fileStamp(path)}`, known = this.images.get(path);
		if (known?.stamp === stamp) return known.ok;
		let ok = false;
		try { const read = await readMapImage(this.app.vault, owner, document.image); ok = read.current(); } catch { ok = false; }
		this.images.delete(path); this.images.set(path, { stamp, ok });
		while (this.images.size > MAX_IMAGE_ENTRIES) this.images.delete(this.images.keys().next().value!);
		return ok;
	}
}

const noteTitle = (path: string) => path.replace(/\.md$/iu, '').split('/').pop() ?? path;
function mapRef(summary: MapSummary): JourneyMapRef {
	return { mapId: summary.mapId, title: noteTitle(summary.locationPath), kind: summary.spatial.settlement === 'village' ? 'village' : summary.scale, source: summary.source === 'image' ? 'image' : 'generated' };
}
function atlasRef(document: AtlasDocument): JourneyMapRef { return { mapId: document.mapId, title: 'Geographical atlas', kind: 'atlas', source: 'atlas' }; }
