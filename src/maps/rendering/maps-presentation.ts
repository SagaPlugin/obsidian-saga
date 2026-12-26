import { readGeographyFields, type GeographyReadings } from '../locations/geography';
import type { MapDocument, MapObject, MapPoint, PlacementState } from '../maps-model';
import { worldDistanceKm } from '../landscape/maps-world-projection';

/** Derived display data only: semantic fields still come from the existing Lore reader. */
export interface MapLocationRow {
	key: string;
	title: string;
	path?: string;
	object?: MapObject;
	kind: string;
	parent: string;
	population: string;
	state: PlacementState;
	attention?: string;
	/** It has a name: its note's title, or one a map gave it. Otherwise the title is a kind and number. */ named?: boolean;
}
export const mapLabel = (value: string): string => value.replace(/\.md$/u, '').split('/').pop() ?? value;
export const mapKindLabel = (value: string): string => value ? value[0]!.toUpperCase() + value.slice(1) : 'Not set';
/** How a point Location is marked: an icon and identity colour by its kind, in the Timeline's manner
 * (a coloured dot on the spot, a stem and a tinted icon chip). A point with no Lore behind it is a
 * plain neutral dot, so generated detail stays quiet beside the author's Locations. */
export interface MapMarkerStyle { icon: string; /** CSS colour; absent means neutral. */ color?: string; /** Chip and stem, not only the dot. */ pin: boolean;
	/** A generated point of a known kind that has no Lore yet: its kind shows, its title does not. */ candidate: boolean; }
const MARKER_KINDS: Readonly<Record<string, { icon: string; color?: string }>> = {
	'City': { icon: 'building-2', color: 'var(--color-yellow)' }, 'Village': { icon: 'house', color: 'var(--color-green)' },
	'Site': { icon: 'landmark', color: 'var(--color-purple)' }, 'Natural feature': { icon: 'mountain', color: 'var(--color-cyan)' },
	'Region': { icon: 'map', color: 'var(--color-blue)' }, 'Country': { icon: 'flag', color: 'var(--color-blue)' },
	'Continent': { icon: 'globe', color: 'var(--color-blue)' }, 'World': { icon: 'globe', color: 'var(--color-blue)' },
	'Needs correction': { icon: 'triangle-alert', color: 'var(--color-orange)' },
};
const CANDIDATE_KINDS = ['City', 'Village', 'Natural feature', 'Site'];
export function mapMarkerStyle(row: Pick<MapLocationRow, 'kind' | 'path' | 'object'>): MapMarkerStyle {
	const candidate = !row.path && CANDIDATE_KINDS.includes(row.kind);
	return { ...(MARKER_KINDS[row.kind] ?? { icon: 'map-pin' }), ...(row.object?.icon ? { icon: row.object.icon } : {}), pin: !!row.path || candidate || !!row.object?.icon, candidate };
}
/** A point object's own kind as a Location kind label (`natural-feature` → Natural feature). */
export const mapObjectKindLabel = (kind: string): string => mapKindLabel(kind.replace(/-/gu, ' '));
/** A scale bar for `pxPerKm` screen pixels per kilometre: the longest round length (1, 2 or 5 × a power of ten) that fits in `maxPx`. */
export function scaleBar(pxPerKm: number, maxPx = 120): { km: number; px: number } | null {
	if (!(pxPerKm > 0) || !Number.isFinite(pxPerKm) || !(maxPx > 0)) return null;
	const most = maxPx / pxPerKm, power = 10 ** Math.floor(Math.log10(most)), km = [5, 2, 1].map(step => step * power).find(value => value <= most * (1 + 1e-9)) ?? power;
	return { km, px: km * pxPerKm };
}
/** A distance for the author: metres below one kilometre, otherwise kilometres to a sensible precision. */
export function formatKm(km: number): string {
	if (km < 1) return `${Math.round(km * 1000).toLocaleString()} m`;
	return `${(km >= 100 ? Math.round(km) : km >= 10 ? Math.round(km * 10) / 10 : Math.round(km * 100) / 100).toLocaleString()} km`;
}
/** The measuring line's readout: total along the line, the last leg, and the straight distance when it bends. On a World's
 * atlas (`globe`) a leg is the great-circle distance between its ends, because the atlas is not true to scale east to west. */
export function measurementText(points: readonly MapPoint[], extent: { widthKm: number; heightKm: number }, globe = false): string {
	if (!points.length) return 'Click on the map to start measuring. Escape or the Measure button ends it.';
	if (points.length === 1) return 'Click the next point.';
	const leg = (a: MapPoint, b: MapPoint) => globe ? worldDistanceKm(extent, a, b) : Math.hypot((b[0] - a[0]) * extent.widthKm, (b[1] - a[1]) * extent.heightKm);
	const total = points.slice(1).reduce((sum, p, i) => sum + leg(points[i]!, p), 0), last = leg(points[points.length - 2]!, points[points.length - 1]!), straight = leg(points[0]!, points[points.length - 1]!);
	return `${formatKm(total)}${points.length > 2 ? ` along ${points.length - 1} legs · last leg ${formatKm(last)} · straight ${formatKm(straight)}` : ''}`;
}
export function mapCoordinates(object?: MapObject): string {
	return object?.geometry?.type === 'point' ? object.geometry.point.map(value => value.toFixed(3)).join(', ') : '—';
}

export function mapLocationRows(doc: Pick<MapDocument, 'objects'>, children: readonly { path: string; title: string }[],
	read: (path: string) => { title?: string; content?: string; readings?: () => GeographyReadings | undefined }, resolveParent: (link: string, source: string) => string | undefined,
	/** What a place without a note here is called where other maps show it too (`placeTitleReader`). */ placeTitle: (objectId: string) => { title: string; named: boolean } | undefined = () => undefined): MapLocationRow[] {
	const bindings = new Set(doc.objects.flatMap(object => object.lorePath ? [object.lorePath] : []));
	const rows: MapLocationRow[] = doc.objects.map((object, index) => { const shared = object.lorePath ? undefined : placeTitle(object.id); return { key: object.id, object, path: object.lorePath,
		// An unlinked object shows its own map-owned name; otherwise it is named for what it stands for (a capital, a range), never with a made-up title.
		title: object.lorePath ? mapLabel(object.lorePath) : shared?.title ?? object.name ?? `${mapObjectKindLabel(object.feature ?? object.kind)} ${index + 1}`, named: !!object.lorePath || !!object.name || !!shared?.named,
		kind: mapObjectKindLabel(object.kind), parent: '—', population: '—', state: object.placementState, attention: object.needsAttention }; });
	for (const child of children) if (!bindings.has(child.path)) rows.push({ key: `location:${child.path}`, path: child.path,
		title: child.title, kind: 'Not set', parent: '—', population: '—', state: 'unplaced' });
	for (const row of rows) {
		if (!row.path) continue;
		const note = read(row.path); row.title = note.title ?? row.title;
		if (note.content === undefined) continue;
		try {
			const { kind, parent, population } = note.readings?.() ?? readGeographyFields(note.content);
			row.kind = kind.state === 'valid' ? String(kind.value) : kind.state === 'unset' ? 'Not set' : 'Needs correction';
			row.population = population.state === 'valid' ? Number(population.value).toLocaleString() : population.state === 'unset' ? '—' : 'Needs correction';
			row.parent = parent.state === 'valid' ? resolveParent(String(parent.value).slice(2, -2), row.path) ?? 'Unresolved' : parent.state === 'unset' ? '—' : 'Needs correction';
		} catch { row.kind = row.parent = row.population = 'Needs correction'; }
	}
	return rows;
}

export function filterMapLocations(rows: readonly MapLocationRow[], query: string, state: string): MapLocationRow[] {
	const words = query.toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
	return rows.filter(row => (!state || row.state === state) && words.every(word =>
		`${row.title} ${row.path ?? ''} ${row.kind} ${row.parent}`.toLocaleLowerCase().includes(word)));
}
