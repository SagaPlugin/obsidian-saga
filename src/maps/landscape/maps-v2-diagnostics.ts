import type { MapDocument, MapPoint } from '../maps-model';
import { acceptedTerrain, locationGround, type V2Simulation } from './maps-region-v2';
import { settlementSuitability } from './maps-v2-locations';
import { outlineOf, regionV2Paths } from '../rendering/maps-v2-presentation';
import { areasLayer } from './maps-v2-areas';

/** Developer views of the Region V2 pipeline. Everything is re-derived from the accepted document
 * when asked for and thrown away afterwards: nothing here is persisted or becomes a map layer. */
export const REGION_V2_DIAGNOSTICS = ['mesh', 'elevation', 'slope', 'flow', 'accumulation', 'moisture', 'temperature', 'wetness', 'terrain-raw', 'terrain-clean', 'suitability', 'areas', 'edges'] as const;
export type RegionDiagnostic = typeof REGION_V2_DIAGNOSTICS[number];
export const REGION_V2_DIAGNOSTIC_LABELS: Readonly<Record<RegionDiagnostic, string>> = {
	'mesh': 'Raw topology', 'elevation': 'Elevation', 'slope': 'Slope', 'flow': 'Downhill direction', 'accumulation': 'Flow accumulation', 'moisture': 'Moisture',
	'temperature': 'Temperature', 'wetness': 'Ground wetness', 'terrain-raw': 'Raw classification', 'terrain-clean': 'Regions after cleanup', 'suitability': 'Settlement suitability', 'areas': 'Area ownership', 'edges': 'Authoritative and derived edges',
};
export interface DiagnosticPath { path: string; fill?: string; stroke?: string; width?: number; label: string; }
/** Fixed palette: diagnostics compare pipeline stages, so they must not vary with the theme. */
export const DIAGNOSTIC_FILLS: Readonly<Record<string, string>> = {
	'land': '#e6e0c4', 'sea': '#afd3dd', 'ocean-deep': '#7fb0c6', 'ocean': '#93c0d2', 'ocean-shallow': '#afd3dd', 'lake': '#86bcd3', 'salt-lake': '#b9d6cf',
	'glacier': '#f4f7f8', 'ice-field': '#e3ecee', 'alpine': '#c9c6bd', 'mountain': '#a89c88', 'alpine-meadow': '#b7c7a0', 'highland': '#c2b48f', 'hills': '#b9bf8c', 'badlands': '#c9a97c',
	'sea-cliff': '#9a927f', 'beach': '#efe2a8', 'delta': '#a7c9a0', 'salt-marsh': '#a3bfae', 'marsh': '#8fbfa6', 'swamp': '#5f9479', 'bog': '#9aa98a',
	'salt-flat': '#ece7d6', 'desert': '#e6cf93', 'scrubland': '#d6c98c', 'steppe': '#cfd093', 'savanna': '#d5cf7f', 'grassland': '#b5cf8a', 'tundra': '#c3c9b6',
	'woodland': '#94b877', 'broadleaf-forest': '#6fa262', 'conifer-forest': '#4f8566', 'taiga': '#5d8576', 'tropical-forest': '#3f8f4f',
};
const WATER = '#9db7c4', AUTHORITATIVE = '#c2410c', DERIVED = '#1d4ed8';
const digits = (v: number) => String(Math.round(v * 1e5) / 1e5), at = (p: MapPoint) => `${digits(p[0])},${digits(p[1])}`, cell = (points: MapPoint[]) => `M${points.map(at).join('L')}Z`;
const ramp = (t: number) => `hsl(${Math.round(250 - 210 * t)} 65% ${Math.round(22 + 50 * t)}%)`;

export function regionV2Diagnostics(doc: MapDocument, mode: RegionDiagnostic): DiagnosticPath[] {
	const stage = <K extends V2Simulation['kind']>(layer: string, kind: K) => { const data = doc.layers.find(l => l.kind === layer)?.simulation; return data?.kind === kind ? data as Extract<V2Simulation, { kind: K }> : undefined; };
	const d = stage('boundary', 'domain'), e = stage('elevation', 'elevation'), w = stage('water', 'drainage'), c = stage('climate', 'climate'), terrain = doc.layers.find(l => l.kind === 'terrain'), v2 = doc.generator.v2;
	if (!v2 || !d || !e || !w || !c || !terrain?.generatedWith?.key) return [];
	const { mesh, mask } = d, n = mask.length;
	// A selected-only upstream reroll leaves later stages on another mesh; they cannot be drawn until regenerated.
	if (e.heights.length !== n || w.receiver.length !== n || c.moisture.length !== n) return [];
	const land = mask.map(v => v > 0), lake = new Set(w.lakes.flat());
	const grouped = (key: (i: number) => string, style: (key: string) => DiagnosticPath): DiagnosticPath[] => {
		const groups = new Map<string, string>(); for (let i = 0; i < n; i++) { const k = key(i); groups.set(k, (groups.get(k) ?? '') + cell(mesh.cells[i]!)); }
		return [...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([k, path]) => ({ ...style(k), path }));
	};
	const scalar = (name: string, values: readonly number[], active: (i: number) => boolean = i => land[i]!): DiagnosticPath[] => {
		const used = values.filter((_, i) => active(i)), low = Math.min(...used), span = Math.max(...used) - low || 1, steps = 12;
		return grouped(i => active(i) ? String(Math.min(steps - 1, Math.floor((values[i]! - low) / span * steps))).padStart(2, '0') : 'none',
			k => k === 'none' ? { path: '', fill: WATER, label: 'No value' } : { path: '', fill: ramp((+k + .5) / steps), label: `${name} ${(low + span * +k / steps).toFixed(3)} to ${(low + span * (+k + 1) / steps).toFixed(3)}` });
	};
	const context = () => grouped(i => land[i] ? lake.has(i) ? 'lake' : 'land' : 'sea', k => ({ path: '', fill: DIAGNOSTIC_FILLS[k]!, label: k }));
	const fields = () => acceptedTerrain(doc, d, e, w, c, terrain.generatedWith!.key!);
	const kinds = (labels: readonly string[]) => grouped(i => labels[i] || (land[i] ? 'lake' : 'sea'), k => ({ path: '', fill: DIAGNOSTIC_FILLS[k] ?? '#ff00ff', label: k }));
	if (mode === 'mesh') return [...context(), { path: mesh.cells.map(cell).join(''), stroke: '#4b5563', width: .0008, label: 'Dual cells' },
		{ path: mesh.neighbours.flatMap((ns, i) => ns.filter(j => j > i).map(j => `M${at(mesh.sites[i]!)}L${at(mesh.sites[j]!)}`)).join(''), stroke: AUTHORITATIVE, width: .0004, label: 'Site adjacency' }];
	if (mode === 'elevation') return scalar('Elevation', e.heights);
	if (mode === 'slope') return scalar('Slope', fields().slope);
	if (mode === 'moisture') return scalar('Moisture', c.moisture);
	if (mode === 'temperature') return scalar('Temperature', c.temperature);
	if (mode === 'wetness') return scalar('Ground wetness', fields().wetness, i => land[i]! && !lake.has(i));
	const total = w.accumulation.reduce((sum, a, i) => sum + (land[i] && (w.receiver[i]! < 0 || !land[w.receiver[i]!]) ? a : 0), 0) || 1;
	if (mode === 'accumulation') return scalar('Runoff share (fourth root)', w.accumulation.map(a => Math.min(1, a / total) ** .25));
	if (mode === 'flow') {
		const arrows = w.receiver.flatMap((r, i) => { if (r < 0 || !land[i]) return [];
			const a = mesh.sites[i]!, b: MapPoint = [a[0] + (mesh.sites[r]![0] - a[0]) * .75, a[1] + (mesh.sites[r]![1] - a[1]) * .75], dx = (b[0] - a[0]) * .3, dy = (b[1] - a[1]) * .3;
			return [`M${at(a)}L${at(b)}M${at([b[0] - dx - dy * .6, b[1] - dy + dx * .6])}L${at(b)}L${at([b[0] - dx + dy * .6, b[1] - dy - dx * .6])}`]; }).join('');
		const ends = w.receiver.flatMap((r, i) => r < 0 && land[i] ? [cell(mesh.cells[i]!)] : []).join('');
		return [...context(), { path: ends, fill: '#dc2626', label: 'Outlet or terminal sink' }, { path: arrows, stroke: '#1f2937', width: .0009, label: 'Receiver' }];
	}
	if (mode === 'terrain-raw') return kinds(fields().raw);
	if (mode === 'terrain-clean') { const t = fields();
		return [...kinds(t.labels), { path: t.labels.flatMap((label, i) => label !== t.raw[i] ? [cell(mesh.cells[i]!)] : []).join(''), stroke: '#dc2626', width: .0012, label: 'Reclassified by cleanup' }]; }
	// City suitability over habitable ground; a map whose rivers still sit on another mesh has none to show.
	if (mode === 'suitability') { try { return scalar('City suitability', settlementSuitability(locationGround(doc)).city, i => land[i]! && !lake.has(i)); } catch { return []; } }
	// The authority behind every area object: which cells each administrative area owns (one owner per cell) and, outlined, the cells of each semantic area.
	if (mode === 'areas') {
		const held = areasLayer(doc)?.areas, owned = held?.siteCount === n ? held : undefined;
		return [...grouped(i => owned && owned.owner[i]! >= 0 ? `area-${String(owned.owner[i]).padStart(3, '0')}` : land[i] ? lake.has(i) ? 'lake' : 'land' : 'sea',
			k => k.startsWith('area-') ? { path: '', fill: `hsl(${+k.slice(5) * 47 % 360} 55% 62%)`, label: `Administrative: ${owned!.administrative[+k.slice(5)]}` } : { path: '', fill: DIAGNOSTIC_FILLS[k]!, label: k }),
			...(owned?.semantic ?? []).map(area => ({ path: area.cells.map(i => cell(mesh.cells[i]!)).join(''), stroke: '#111827', width: .0012, label: `Semantic: ${area.objectId}` }))];
	}
	const areas = doc.layers.filter(l => ['boundary', 'water', 'terrain'].includes(l.kind)).flatMap(l => l.features.flatMap(f => f.geometry.type === 'multipolygon' ? f.geometry.polygons.flatMap(p => [p.outer, ...p.holes]) : []));
	const rivers = doc.layers.find(l => l.kind === 'rivers');
	return [...context(),
		{ path: areas.map(cell).join('') + (rivers?.features ?? []).map(f => f.geometry.type === 'polyline' ? `M${f.geometry.points.map(at).join('L')}` : '').join(''), stroke: AUTHORITATIVE, width: .0009, label: 'Authoritative geometry' },
		{ path: areas.map(outlineOf(doc)).join('') + (rivers ? regionV2Paths(doc, [rivers.id], 4).map(p => p.path).join('') : ''), stroke: DERIVED, width: .0009, label: 'Derived presentation edge' }];
}
