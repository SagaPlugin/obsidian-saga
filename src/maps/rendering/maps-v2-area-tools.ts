import { geometryMarker } from './maps-projection';
import type { MapRecord } from '../image/maps-image-model';
import { geometryPath } from '../landscape/maps-v2-validation';
import type { MapDocument, MapFeature, MapPoint } from '../maps-model';
import { acceptedTerrain, simulation } from '../landscape/maps-region-v2';
import { components } from '../landscape/maps-v2-fields';
import { inside, type SimulationMesh } from '../landscape/maps-v2-mesh';
import { edgeNeighbours, areaRole } from '../landscape/maps-v2-areas';
import { REGION_V2_TERRAIN, regionV2Label } from '../landscape/maps-v2-taxonomy';
import { simpleLoops } from './maps-area-polygons';

/** Area authoring tools. Each resolves a gesture in normalized map coordinates to cells of the hidden
 * mesh; no screen pixel and no drawn outline is ever an input. A cell is chosen by its site, in
 * physical-aspect space, exactly as the mesh assigns ground to cells. Results are ascending cell indexes. */
export interface CellLocator { /** The cell whose site is nearest, i.e. the cell containing the point. */ at(point: MapPoint): number; /** Cells whose sites lie within `radius` map heights. */ within(point: MapPoint, radius: number): number[]; }
const locators = new WeakMap<SimulationMesh, { aspect: number; locator: CellLocator }>();
export function cellLocator(mesh: SimulationMesh, aspect: number): CellLocator {
	const known = locators.get(mesh); if (known?.aspect === aspect) return known.locator;
	const n = mesh.sites.length, size = Math.sqrt(aspect / n) * 1.5, columns = Math.max(1, Math.ceil(aspect / size)), rows = Math.max(1, Math.ceil(1 / size));
	const squares: number[][] = Array.from({ length: columns * rows }, () => []);
	const column = (x: number) => Math.max(0, Math.min(columns - 1, Math.floor(x / size))), row = (y: number) => Math.max(0, Math.min(rows - 1, Math.floor(y / size)));
	mesh.sites.forEach(([x, y], i) => squares[row(y) * columns + column(x * aspect)]!.push(i));
	const apart = (i: number, x: number, y: number) => (mesh.sites[i]![0] * aspect - x) ** 2 + (mesh.sites[i]![1] - y) ** 2;
	const locator: CellLocator = {
		at(point) {
			const x = point[0] * aspect, y = point[1], cx = column(x), cy = row(y); let best = -1, value = Infinity;
			// Squares in growing rings around the point; every site in a ring beyond `r` is at least `r` squares away.
			for (let r = 0; r <= Math.max(columns, rows); r++) {
				for (let gy = cy - r; gy <= cy + r; gy++) for (let gx = cx - r; gx <= cx + r; gx++) {
					if (gx < 0 || gy < 0 || gx >= columns || gy >= rows || Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
					for (const i of squares[gy * columns + gx]!) { const d = apart(i, x, y); if (d < value || d === value && i < best) { value = d; best = i; } }
				}
				if (best >= 0 && value <= ((r - 1) * size) ** 2 && r > 0) break;
			}
			return best;
		},
		within(point, radius) {
			const x = point[0] * aspect, y = point[1], out: number[] = [];
			for (let gy = row(y - radius); gy <= row(y + radius); gy++) for (let gx = column(x - radius); gx <= column(x + radius); gx++)
				for (const i of squares[gy * columns + gx]!) if (apart(i, x, y) <= radius * radius) out.push(i);
			return out.sort((a, b) => a - b);
		},
	};
	locators.set(mesh, { aspect, locator }); return locator;
}
/** Mean distance between neighbouring sites in map heights: the unit a brush size is given in. */
export const cellSpacing = (mesh: SimulationMesh, aspect: number): number => Math.sqrt(aspect / mesh.sites.length);
/** Shared area-tool size progression; level one is half one spacing unit. */
export const areaBrushRadius = (size:number,spacing:number):number => Math.max(0,size)*spacing/2;
/** Cells under a brush of `radius` map heights dragged along `path`; the cell under each point is always included. */
export function brushCells(mesh: SimulationMesh, aspect: number, path: readonly MapPoint[], radius: number): number[] {
	const locator = cellLocator(mesh, aspect), out = new Set<number>(), step = Math.max(radius, cellSpacing(mesh, aspect)) / 2;
	const dab = (point: MapPoint) => { out.add(locator.at(point)); for (const i of locator.within(point, radius)) out.add(i); };
	path.forEach((point, k) => {
		const from = path[k - 1]; if (!from) { dab(point); return; }
		const pieces = Math.max(1, Math.ceil(Math.hypot((point[0] - from[0]) * aspect, point[1] - from[1]) / step));
		for (let s = 1; s <= pieces; s++) dab([from[0] + (point[0] - from[0]) * s / pieces, from[1] + (point[1] - from[1]) * s / pieces]);
	});
	return [...out].sort((a, b) => a - b);
}
/** Cells inside the combined silhouette, using the same additive loops as image/Atlas painting. */
export function lassoCells(mesh: SimulationMesh, ring: readonly MapPoint[]): number[] {
	if (ring.length < 3) return [];
	// Test each loop before polygon validation: two lobes may meet at the crossing,
	// while the cell ownership they paint still has its own strict Apply validation.
	const loops = simpleLoops(ring).filter(loop => loop.length >= 3);
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const [x, y] of ring) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
	return mesh.sites.flatMap((p, i) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1 && loops.some(loop => inside(p, loop)) ? [i] : []);
}
const patches = new WeakMap<MapDocument, string[]>();
/** What a cell is for selection: a terrain family on dry land, a lake, or the sea. Read from the accepted
 * simulation by the terrain stage itself, so a patch is exactly the mass the map shows. */
function patchLabels(doc: MapDocument): string[] {
	const known = patches.get(doc); if (known) return known;
	const d = simulation(doc, 'boundary', 'domain'), w = simulation(doc, 'water', 'drainage'), e = simulation(doc, 'elevation', 'elevation'), c = simulation(doc, 'climate', 'climate'), n = d.mask.length;
	const key = doc.layers.find(l => l.kind === 'terrain')?.generatedWith?.key;
	if (!key || e.heights.length !== n || w.receiver.length !== n || c.moisture.length !== n) throw new Error('Terrain is not current. Regenerate the stale layers before picking a terrain patch.');
	const terrain = acceptedTerrain(doc, d, e, w, c, key).labels, lake = new Map<number, number>(); w.lakes.forEach((cells, k) => { for (const i of cells) lake.set(i, k); });
	const labels = d.mask.map((v, i) => v <= 0 ? 'sea' : lake.has(i) ? `lake:${lake.get(i)}` : REGION_V2_TERRAIN[terrain[i]!]?.family ?? terrain[i]!);
	patches.set(doc, labels); return labels;
}
const FAMILY_LABELS: Readonly<Record<string, string>> = { ice: 'Ice', mountain: 'Mountains', upland: 'Uplands', coast: 'Coast', wetland: 'Wetland', dryland: 'Dryland', lowland: 'Open lowland', forest: 'Forest', sea: 'Sea' };
/** The mass of one terrain family (or the lake, or the sea) that contains `cell`, connected across cell edges. */
export function patchCells(doc: MapDocument, cell: number): { cells: number[]; label: string } {
	const labels = patchLabels(doc), label = labels[cell]; if (!label) throw new Error('Choose a point on the map.');
	const mesh = simulation(doc, 'boundary', 'domain').mesh, group = components(edgeNeighbours(mesh), labels.map(other => other === label ? label : '')).find(cells => cells.includes(cell))!;
	return { cells: [...group].sort((a, b) => a - b), label: label.startsWith('lake:') ? 'Lake' : FAMILY_LABELS[label] ?? (regionV2Label(label) || label) };
}

const riverIndexes = new WeakMap<readonly MapFeature[], { locator: CellLocator; near: readonly (readonly number[])[]; byCell: Map<number, [string, MapPoint, MapPoint][]>; aspect: number }>();
/** The name of the river running within `reach` map heights of a point, for a hover: rivers are drawn in merged paths and have no hit target of their own.
 * Each step of a course is indexed by its two cells, so one reading looks at a cell and its neighbours and no more. */
export function riverNameAt(doc: MapDocument, point: MapPoint, reach: number): string {
	const rivers = doc.layers.find(l => l.kind === 'rivers'), paths = rivers?.simulation?.kind === 'rivers' ? rivers.simulation.paths : null; if (!rivers || !paths || paths.length !== rivers.features.length) return '';
	let index = riverIndexes.get(rivers.features);
	if (!index) {
		const { mesh } = simulation(doc, 'boundary', 'domain'), recipe = doc.generator.v2!.recipe, aspect = recipe.extent.widthKm / recipe.extent.heightKm, byCell = new Map<number, [string, MapPoint, MapPoint][]>();
		rivers.features.forEach((feature, p) => { if (!feature.name || feature.geometry.type !== 'polyline') return; const points = feature.geometry.points, name = feature.name;
			paths[p]!.forEach((cell, k) => { const step: [string, MapPoint, MapPoint] | null = points[k + 1] ? [name, points[k]!, points[k + 1]!] : null; if (!step) return; for (const held of [cell, paths[p]![k + 1] ?? cell]) { const list = byCell.get(held); if (list) list.push(step); else byCell.set(held, [step]); } }); });
		index = { locator: cellLocator(mesh, aspect), near: mesh.neighbours, byCell, aspect }; riverIndexes.set(rivers.features, index);
	}
	const { aspect } = index, cell = index.locator.at(point); let best = reach, name = '';
	for (const at of [cell, ...index.near[cell]!]) for (const [river, a, b] of index.byCell.get(at) ?? []) {
		const dx = (b[0] - a[0]) * aspect, dy = b[1] - a[1], px = (point[0] - a[0]) * aspect, py = point[1] - a[1], t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1))), distance = Math.hypot(px - t * dx, py - t * dy);
		if (distance < best) { best = distance; name = river; }
	}
	return name;
}

/** Polygon rendering for authored ground. Identity, roles and geometry still belong to ordinary
 * map objects; the caller keeps selection/inspector/edit transactions in its existing view. */
export function mountAreaPolygons(plane: SVGSVGElement, doc: MapRecord, visible: boolean, selected: string, actions: {
 title: (id: string) => string; select: (id: string, event?: MouseEvent) => void; open: (id: string, event?: MouseEvent) => void; editable: () => boolean; omit?: string;
}): (() => void) & { resize(): void } {
 const ns='http://www.w3.org/2000/svg', group=plane.ownerDocument.createElementNS(ns,'g'), cleanups:(()=>void)[]=[];
 group.setAttribute('class','saga-map-areas');plane.appendChild(group);
 const labels:{node:SVGTextElement;point:MapPoint}[]=[];
 const resize=()=>{const m=plane.getScreenCTM?.();if(!m)return;const x=Math.hypot(m.a,m.b),y=Math.hypot(m.c,m.d);if(!(x>0&&y>0))return;for(const {node,point} of labels)node.setAttribute('transform',`translate(${point[0]} ${point[1]}) scale(${1/x} ${1/y})`);};
 const on=(shape:SVGPathElement,type:string,run:EventListener)=>{shape.addEventListener(type,run);cleanups.push(()=>shape.removeEventListener(type,run));};
 if(visible)for(const role of ['administrative','semantic'] as const)for(const object of doc.objects){
  if(areaRole(doc,object.id)!==role||object.geometry?.type!=='multipolygon'||object.id===actions.omit)continue;
  const shape=plane.ownerDocument.createElementNS(ns,'path');shape.setAttribute('d',geometryPath(object.geometry));
  shape.setAttribute('class',`saga-map-feature saga-map-area saga-map-area-${role} saga-map-${object.kind}${selected===object.id?' is-selected':''}`);
  for(const [key,value]of Object.entries({'fill-rule':'evenodd','vector-effect':'non-scaling-stroke','data-map-selection':object.id,role:'button',tabindex:'0','aria-label':actions.title(object.id)}))shape.setAttribute(key,value);group.appendChild(shape);
  const point=geometryMarker(object.geometry);if(point){const label=plane.ownerDocument.createElementNS(ns,'text');label.setAttribute('class','saga-map-label saga-map-area-label');label.setAttribute('text-anchor','middle');label.setAttribute('font-size','12px');label.setAttribute('vector-effect','non-scaling-stroke');label.textContent=actions.title(object.id);group.appendChild(label);labels.push({node:label,point});}
  on(shape,'pointerdown',event=>{if(!(event as PointerEvent).shiftKey)event.stopPropagation();});
  on(shape,'click',raw=>{const event=raw as MouseEvent;if(event.shiftKey)return;event.stopPropagation();if(event.detail>1)return;if(actions.editable())actions.select(object.id,event);});
  on(shape,'keydown',raw=>{const event=raw as KeyboardEvent;if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();if(actions.editable())actions.select(object.id);}});
  on(shape,'dblclick',event=>{event.stopPropagation();if(actions.editable())actions.open(object.id,event as MouseEvent);});
 }
 resize();return Object.assign(()=>{cleanups.forEach(remove=>remove());group.remove();},{resize});
}
