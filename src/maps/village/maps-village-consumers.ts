import type { MapDocument, MapPoint } from '../maps-model';
import { staleLayers } from '../generation/maps-regeneration';
import { isVillageMap, type VillageRoute } from './maps-village';

/** Replay IDs are scoped to this exact accepted layer, never permanent identities
 * across an unrelated whole-village reroll. Consumers must recheck this token. */
export interface VillageLayerIdentity { mapId: string; layerId: string; revision: number; key: string; }
function accepted(doc: MapDocument) {
	const layer = doc.layers.find(l => l.kind === 'village');
	if (!isVillageMap(doc) || !layer?.village || !layer.generatedWith?.key || staleLayers(doc).includes('village')) throw new Error('Village consumer needs a current accepted Village layer. Regenerate or repair first.');
	return { layer, value: layer.village, identity: { mapId: doc.mapId, layerId: layer.id, revision: layer.revision, key: layer.generatedWith.key } };
}
/** Physically meaningful input for later street travel. All accepted route classes,
 * graph junctions, actual polylines and crossings are retained; no routing, snapping,
 * time estimates or invented connections. Lengths are measured in frame metres. */
export function villageStreetGraph(doc: MapDocument) {
	const { value, identity } = accepted(doc);
	return { identity, units: 'm' as const, frame: [...value.frame] as [number, number],
		nodes: value.structure.nodes.map(n => ({ id:n.id, role:n.role, point: [...n.p] as MapPoint })),
		edges: value.structure.routes.map(r => ({ id: r.id, from: r.a, to: r.b, class: r.class, ...(r.road ? { road:r.road, roadClass:r.roadClass } : {}), ...(r.local ? { local:true as const } : {}), ...(r.crossing ? { crossing: r.crossing } : {}),
			lengthMetres: r.points.reduce((sum, p, i) => i ? sum + Math.hypot(p[0]-r.points[i-1]![0],p[1]-r.points[i-1]![1]) : sum, 0),
			points: r.points.map(p => [...p] as MapPoint) })) };
}
type UnitKind = 'holding' | 'site' | 'route' | 'landUse' | 'landmark' | 'cluster' | 'node' | 'palisade';
export interface VillageDependencyUnit { kind: UnitKind; id: string; }
export type VillageEditBounds = readonly [number, number, number, number];
const bounds = (points: readonly MapPoint[]): VillageEditBounds => points.reduce<[number,number,number,number]>((b,p) => [Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])], [Infinity,Infinity,-Infinity,-Infinity]);
const touches = (a: VillageEditBounds, b: VillageEditBounds) => a[0] <= b[2]+.002 && a[2]+.002 >= b[0] && a[1] <= b[3]+.002 && a[3]+.002 >= b[1];
const routeWidth = (r: VillageRoute) => r.class === 'road' ? r.roadClass === 'primary' ? 7.5 : r.roadClass === 'secondary' ? 5.5 : 3.5 : r.class === 'street' ? 4.8 : r.class === 'lane' ? 3 : r.class === 'drove' ? 7.4 : 2;

/** Read-only dependency seam for later local authoring, not an edit pipeline.
 * The proposed edit must stay inside `envelope` (metres). Broad-phase boxes deliberately
 * over-include protected neighbours/field seams; no omitted neighbour can touch it.
 * Rebuild units and unchanged guard inputs are separate to avoid traversing the entire
 * connected road graph. More than 256 combined units refuses, never truncates.
 * A future operation expanding its footprint must obtain another closure and preview. */
export function villageEditDependencies(doc: MapDocument, changedIds: readonly string[], envelope?: VillageEditBounds) {
	const { value, identity } = accepted(doc), s = value.structure;
	if (!changedIds.length || changedIds.length > 64 || new Set(changedIds).size !== changedIds.length) throw new Error('Choose 1–64 distinct Village units for a bounded dependency review.');
	const entries = new Map<string, { unit: VillageDependencyUnit; box: VillageEditBounds }>();
	const add = (kind: UnitKind, id: string, points: readonly MapPoint[], margin = 0) => { const b = bounds(points); entries.set(id, { unit: { kind, id }, box: [b[0]-margin,b[1]-margin,b[2]+margin,b[3]+margin] }); };
	for (const u of s.holdings) add('holding',u.id,u.ring,1.2);
	for (const u of s.sites) add('site',u.id,u.ring,1.2); // Includes exact footprints, courts and every protected door.
	for (const u of s.routes) add('route',u.id,u.points,routeWidth(u)/2+1.2);
	for (const u of s.landUse) add('landUse',u.id,u.areas.flatMap(a => a.outer));
	for (const u of s.landmarks) add('landmark',u.id,[u.point]);
	for (const u of s.clusters) add('cluster',u.id,u.outline.length ? u.outline.flatMap(a => a.outer) : [u.centre]);
	for (const u of s.nodes) add('node',u.id,[u.p]);
	if (s.palisade) add('palisade','palisade',s.palisade.ring,2);
	const selected = changedIds.map(id => { const entry = entries.get(id); if (!entry) throw new Error(`Unknown Village dependency unit: ${id}.`); return entry; });
	const ownBounds = selected.reduce<[number,number,number,number]>((b,e) => [Math.min(b[0],e.box[0]),Math.min(b[1],e.box[1]),Math.max(b[2],e.box[2]),Math.max(b[3],e.box[3])], [Infinity,Infinity,-Infinity,-Infinity]);
	const area = envelope ?? ownBounds;
	if (area.length !== 4 || !area.every(Number.isFinite) || area[0] > ownBounds[0] || area[1] > ownBounds[1] || area[2] < ownBounds[2] || area[3] < ownBounds[3]) throw new Error('The edit envelope must contain every selected unit and its protected clearance.');
	const rebuild = new Set([...entries].filter(([,e]) => touches(e.box,area)).map(([id]) => id)), guards = new Set<string>();
	if (rebuild.size > 256) throw new Error('This dependency closure exceeds 256 units. It requires a wider whole-village review; no partial closure is usable.');
	const guard = (id: string) => { if (!rebuild.has(id)) guards.add(id); };
	for (const u of [...s.holdings,...s.sites]) if (rebuild.has(u.id)) { guard(u.front); guard(u.cluster); }
	for (const u of s.routes) if (rebuild.has(u.id)) {
		guard(u.a); guard(u.b);
		for (const r of s.routes) if (r.a === u.a || r.a === u.b || r.b === u.a || r.b === u.b) guard(r.id);
	}
	for (const u of s.clusters) if (rebuild.has(u.id)) for (const id of [...u.holdings,...u.sites]) guard(id);
	for (const l of s.landmarks) if ([l.holding,l.landUse,l.route].some(id => id && rebuild.has(id))) rebuild.add(l.id);
	if (s.palisade && (rebuild.has('palisade') || s.palisade.members.some(id => rebuild.has(id)) || s.palisade.gates.some(g => rebuild.has(g.route)))) {
		rebuild.add('palisade'); for (const id of s.palisade.members) guard(id); for (const g of s.palisade.gates) guard(g.route);
	}
	for (const id of rebuild) guards.delete(id);
	if (rebuild.size+guards.size > 256) throw new Error('This dependency closure exceeds 256 units. It requires a wider whole-village review; no partial closure is usable.');
	const units = (ids: Set<string>) => [...ids].sort().map(id => entries.get(id)!.unit);
	return { identity, envelope: [...area] as [number,number,number,number], rebuild: units(rebuild), guards: units(guards),
		fabric: [...rebuild].filter(id => ['holding','site','landUse'].includes(entries.get(id)!.unit.kind)).sort(),
		projection: true as const,
		physical: doc.layers.filter(l => ['boundary','elevation','water','rivers','climate','terrain'].includes(l.kind)).map(l => ({ id:l.id, revision:l.revision, key:l.generatedWith?.key })) };
}
