import type { MapDocument } from '../../maps-model';
import type { PhysicalPath } from '../../rendering/maps-render-model';
import { NO_FIELD_SYSTEM, urbanBlocks, urbanPoint, urbanGeometry, type UrbanCountryside, type UrbanGeometryV3 } from '../maps-city';
import { STREET_WIDTH } from './maps-city-buildings';
import type { Km } from './maps-city-blocks';
import { urbanMeshNow } from './maps-city-mesh';
import { groundOf, type Ground } from './maps-city-urban';
import { cityEnvironment, fieldSystemOf, themeOf, WHOLE_CITY_THEMES, type CityEnvironment, type CitySettlement } from '../maps-city-profile';
import { FIELD_SYSTEMS, hinterlandDemand, type FieldSystem, type HinterlandDemand } from './maps-city-agriculture';
import { areaOf, axis, bands, carve, clip, closes, drawn, fieldSeed, fieldStem, fieldStrip, furlongLattice, furlongSpacing, holdingOverlap, middle, OPEN_TONES, overlap, standBack, stretches, ringContains, type Piece } from './maps-city-fields';
import { random } from '../../maps-primitives';
import { fabricChunks, fabricRows, homesteadFabric, treeFabric } from '../rendering/maps-city-fabric';
import { groundArtRows, groundArtSteps } from '../rendering/maps-city-ground-art';
import { drawnRivers } from '../../rendering/maps-v2-presentation';
import type { Checkpoint, PolygonArea } from '../../landscape/maps-v2-mesh';
import { TERRAIN_SLOPE } from '../../landscape/maps-v2-taxonomy';

/** The countryside around a City (Stage 4, remade in Stage 4.5 Batch C, stored since Batch D): land-use zones on the ground
 * the City map has accepted beyond its streets, the fields those zones are cut into, and the hamlets, farmsteads and rural
 * roads among them.
 *
 * **Land use first, shapes second.** The ground is divided into furlongs (the faces around a jittered lattice of at most
 * `SITES` sites, never smaller than `FURLONG`), and each furlong is given one use:
 * 1. *Ground.* Whole holdings intersecting occupied City ground are excluded before allocation. The remaining holdings
 *    are cut to water, river banks and occupied roads; no stored farmed furlong extends underneath the City.
 * 2. *Suitability*, from slope, cover, moisture and reach of water (`Ground`), no longer from the friction of building:
 *    wetland, ice and sea cliffs hold nothing; ground is tilled level to `TERRACE_FROM`, in terraces to `TERRACE_LIMIT` and
 *    not at all beyond it, where only pasture is left, and that ends at `PASTURE_LIMIT`; arid ground is used only where
 *    water reaches it.
 * 3. *Accessibility*: the cost of travel from the City over the furlongs, dearer uphill and across a river, cheaper along
 *    an accepted Region road.
 * 4. *Allocation in rings of rent.* Suitable furlongs are taken in order of accessibility over suitability until the share
 *    the profile's `farmland` and the settlement's age allow is cultivated (`CULTIVATED`); what is left is the relief
 *    every countryside keeps, on the poorest and farthest ground. Gardens and orchards lie nearest the City, arable on
 *    the best accessible ground, meadow on damp level ground by water, pasture on what is poorer or steeper, in the
 *    proportions of the hinterland the accepted statistics imply (`hinterlandDemand`). Demand decides kinds, order and
 *    proportion; it is far more than a City frame holds and is not met to the hectare.
 * 5. *Zones are contiguous.* Specks are smoothed into their surroundings and no cultivated zone is left smaller than
 *    `MIN_ZONE` furlongs.
 * 6. *Clearance is the City's.* Cultivated ground is drawn as cleared land over whatever cover the Region handed down;
 *    uncultivated ground under inherited forest stays woodland. The terrain layer, its key and the Region are untouched.
 *
 * Arable is laid out by its **field system** (`fieldSystem` of the profile, or per zone from slope, water, climate, age and
 * settlement pattern when that is `automatic`): open-field strips, enclosed closes, irrigated plots or terraces along the
 * contour. A named system is used wherever the ground can take it and falls back to the automatic choice where it cannot.
 *
 * **What is geography and what is texture.** The zones are decided once, when the `urban` layer is generated
 * (`planCountryside`), and stored with it as one use and one field system a furlong (`UrbanGeometryV3.countryside`), beside
 * the rural roads, hamlets and farmsteads laid out on them (`maps-city-rural.ts`). A reader never allocates: it lays the same
 * lattice over the frame, which follows from the layer's key, its built-up outline and the accepted ground, and reads each
 * furlong's use from the layer. Fields, their tones and the marks of houses are texture: derived from those zones for what
 * is shown, kept in the per-document presentation cache and never stored. Bounded: at most `SITES` furlongs whatever the
 * frame, so a large frame has larger fields, not more of them. */
const MIN_ZONE = 3;
const NONE = 0, TOWN = 1, GARDEN = 2, ARABLE = 3, MEADOW = 4, PASTURE = 5, WOOD = 6, ROUGH = 7;
/** The uses of a furlong, by the number `Countryside.use` holds. `town` is built-up ground;
 * undeveloped ground inside its municipal boundary; `none` is water or lies outside the frame. */
export const COUNTRYSIDE_USES = ['none', 'town', 'garden', 'arable', 'meadow', 'pasture', 'woodland', 'rough'] as const;
/** The share of suitable ground outside the municipal area that is cultivated, by `farmland` and settlement age. The rest
 * is the relief of section 5.2 (`COUNTRYSIDE_RELIEF`: 15% to 30% for `extensive`): woods, commons and rough ground. A young
 * town still has woodland close by; an ancient one has cleared nearly all it can. */
export const CULTIVATED = { none: { young: 0, established: 0, old: 0, ancient: 0 }, sparse: { young: .38, established: .45, old: .52, ancient: .58 }, extensive: { young: .7, established: .76, old: .81, ancient: .85 } } as const;
/** The share of the relief (what `CULTIVATED` leaves) that is kept out of cultivation wherever it lies, the City's edge included:
 * woods, commons and heath among the fields. The rest of the relief is the far and poor ground. */
export const WILD = .6;
/** How far farmland reaches outward from occupied City boundaries, in half the shorter frame dimension, give or take half
 * of `wander`, and never nearer the edge than `margin` furlongs. */
export const REACH = { radius: .84, wander: .26, margin: 1.6 } as const;
/** Slope as land use reads it. A City's slope is its Region's relief restated for a frame a few kilometres across
 * (`semanticResolution`), which reads steeper than the same classes do on a Region: ordinary rolling ground has a median
 * near `TERRAIN_SLOPE.hilly`. Ground is therefore ploughed level to `steep`, terraced from there, and tilled ground ends
 * at `sheer`, where terraces can no longer hold it; pasture climbs half as far again. */
export const TERRACE_FROM = TERRAIN_SLOPE.steep, TERRACE_LIMIT = TERRAIN_SLOPE.sheer, PASTURE_LIMIT = 1.5 * TERRAIN_SLOPE.sheer;
export interface CountrysideZone { use: typeof COUNTRYSIDE_USES[number]; /** The field system of a zone of arable. */ system?: FieldSystem; /** Furlongs, by number. */ cells: number[]; km2: number; }
/** What the zones come to, in square kilometres. `suitableKm2` is the ground outside the municipal area that could be
 * cultivated and `limit` the share of it the profile and age allow; `km2.pasture` is meadow and pasture together.
 * `hinterland` is what the accepted statistics imply the City needs, and `held` the share of each use this frame holds. */
export interface CountrysideSummary {
	suitableKm2: number; cultivatedKm2: number; limit: number; km2: { gardens: number; arable: number; pasture: number; woodland: number; rough: number }; systems: Partial<Record<FieldSystem, number>>;
	/** Furlongs in the smallest cultivated zone, 0 without one. */ smallestZone: number; hinterland: HinterlandDemand; held: { gardens: number; arable: number; pasture: number; woodland: number; all: number };
}
/** The land use of a City map's frame. `use[k]`, `system[k]` (an index of `FIELD_SYSTEMS`, `NO_FIELD_SYSTEM` where a furlong
 * is no arable) and `km2[k]` are furlong `k`'s; `ground[k]` is its dry ground outside the City as convex pieces in kilometres,
 * and `at[k]` a point on it. `far[k]` is distance from occupied City boundaries, and `access[k]` what it costs
 * to reach from the City's edge, in kilometres of level going (Infinity where nothing reaches). */
export interface Countryside {
	W: number; H: number; spacing: number; use: Uint8Array; system: Uint8Array; km2: Float64Array; far: Float64Array; access: Float64Array; ground: Km[][][]; at: Km[]; zones: CountrysideZone[]; summary: CountrysideSummary;
}
const digits = (v: number) => String(Math.round(v * 1e5) / 1e5);

/** What land use is decided from: the accepted ground, the `urban` layer's key, the built-up outline its streets left, the
 * accepted settlement and the coarse readings of the ground. `stored` is the zones a layer already holds, which are then read
 * and never allocated again. */
export interface CountrysideSource { g: Ground; key: string; builtUp: readonly PolygonArea[]; corridors?: readonly PolygonArea[]; settlement: Pick<CitySettlement, 'profile' | 'statistics'>; env: CityEnvironment; stored?: UrbanCountryside; }

/** Accepted occupied ground, including real block/reservation corners beyond the
 * Lab's smoothed coverage contour. This is an exclusion union, not extra served
 * hectares or a replacement footprint. */
export function countrysideOccupied(u: UrbanGeometryV3, extent?:readonly [number,number]): PolygonArea[] {
    const docks:PolygonArea[]=[];
    if(u.harbours.length&&!extent)throw new Error('Dock occupancy requires the City physical dimensions.');
    if(extent)for(const h of u.harbours)for(let i=0;i<h.piers.length;i+=2){const a=urbanPoint(u,h.piers[i]!),b=urbanPoint(u,h.piers[i+1]!),dx=(b[0]-a[0])*extent[0],dy=(b[1]-a[1])*extent[1],l=Math.hypot(dx,dy),x=-dy/l*.006/extent[0],y=dx/l*.006/extent[1];docks.push({outer:[[a[0]+x,a[1]+y],[b[0]+x,b[1]+y],[b[0]-x,b[1]-y],[a[0]-x,a[1]-y]],holes:[]});}
    return [...u.builtUp,...urbanBlocks(u).rings.map(nodes=>({outer:nodes.map(n=>urbanPoint(u,n)),holes:[]})),...[...u.spaces,...u.institutions].map(s=>({outer:s.nodes.map(n=>urbanPoint(u,n)),holes:[]})),...docks];
}

/** Occupied street/wall widths outside the face union. Planning and reading use
 * this same ground; fields cannot extend underneath an approach or perimeter wall. */
export function countrysideCorridors(u: Pick<UrbanGeometryV3,'points'|'streets'|'ways'|'walls'|'builtUp'>, W: number,H: number): PolygonArea[] {
	const point=(n:number): Km=>[u.points[n*2]!,u.points[n*2+1]!],out:PolygonArea[]=[],seen=new Map<string,{a:number;b:number;half:number}>();
	const add=(a:number,b:number,half:number):void=>{const k=a<b?`${a}:${b}`:`${b}:${a}`;if((seen.get(k)?.half??0)<half)seen.set(k,{a,b,half});};
	for(const s of u.streets)for(let i=1;i<s.nodes.length;i++)add(s.nodes[i-1]!,s.nodes[i]!,STREET_WIDTH[s.class]/2000+.002);
	for(const kind of ['street','lane'] as const)for(let i=0;i<u.ways[kind].length;i+=2)add(u.ways[kind][i]!,u.ways[kind][i+1]!,STREET_WIDTH[kind]/2000+.002);
	for(const w of u.walls)for(let i=0;i<w.nodes.length-(w.closed?0:1);i++)add(w.nodes[i]!,w.nodes[(i+1)%w.nodes.length]!, .008);
	for(const w of u.walls)w.ends?.forEach((end,k)=>{if(end==='bank')return;const p=point(w.nodes[k?w.nodes.length-1:0]!);out.push({outer:[[-.012,-.012],[.012,-.012],[.012,.012],[-.012,.012]].map(([x,y])=>[p[0]+x!/W,p[1]+y!/H]),holes:[]});});
	const boundary=new Set(u.builtUp.flatMap(a=>a.outer.map(p=>p.join(','))));
	const town=u.builtUp.map(a=>ringContains(a.outer));
	for(const {a,b,half} of seen.values()){
		const p=point(a),q=point(b),mid:[number,number]=[(p[0]+q[0])/2,(p[1]+q[1])/2];
		if(!boundary.has(p.join(','))&&!boundary.has(q.join(','))&&town.some(contains=>contains(mid)))continue;
		const dx=(q[0]-p[0])*W,dy=(q[1]-p[1])*H,length=Math.hypot(dx,dy);if(length<1e-7)continue;
		const ux=dx/length,uy=dy/length;
		out.push({outer:[[-half,-half],[length+half,-half],[length+half,half],[-half,half]].map(([x,y])=>[p[0]+(x!*ux-y!*uy)/W,p[1]+(x!*uy+y!*ux)/H]),holes:[]});
	}
	return out;
}
/** The land use of a frame with what it was laid out on, for the rural network that is routed over it: the lattice (`cols` by
 * `rows` furlongs, `mesh` their faces), which furlongs lie `beside` which, and each furlong's `slope`, its `access` from the
 * City in kilometres of level going and whether `water` reaches it. */
export interface CountrysidePlan extends Countryside {
	cols: number; rows: number; stem: string; g: Ground; mesh: { x: number[]; y: number[]; rings: number[][] }; beside: number[][]; slope: Float64Array; water: Uint8Array;
	/** `ground` as fields are drawn on it, where stored zones are read: a river's bed is cut from it along one even bank. In `ground`, which every
	 * furlong is measured by, each stretch of a bed runs on past its ends and leaves teeth in the bank at every bend. */ banked: Piece[][];
	inTown(x: number, y: number): boolean; faceAt(x: number, y: number): number; /** The radius of a circle of the accepted built-up area, kilometres. */ radius: number;
}
/** One stretch of a river's bed and the outside of the bend to the next, as convex rings wound as every ring here is. */
function evenBed(a: Km, b: Km, next: Km | undefined, half: number): Km[][] {
	const l = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / l * half, uy = (b[1] - a[1]) / l * half, out: Km[][] = [[[a[0] + uy, a[1] - ux], [b[0] + uy, b[1] - ux], [b[0] - uy, b[1] + ux], [a[0] - uy, a[1] + ux]]];
	const m = next ? Math.hypot(next[0] - b[0], next[1] - b[1]) : 0; if (!next || m < 1e-6) return out;
	const vx = (next[0] - b[0]) / m * half, vy = (next[1] - b[1]) / m * half, turn = ux * vy - uy * vx; if (Math.abs(turn) < 1e-4 * half * half) return out;
	out.push(turn > 0 ? [b, [b[0] + uy, b[1] - ux], [b[0] + vy, b[1] - vx]] : [b, [b[0] - vy, b[1] + vx], [b[0] - uy, b[1] + ux]]); return out;
}
function* layoutSteps(source: CountrysideSource): Generator<void,CountrysidePlan | null> {
    yield;
	const { g, key, settlement, env, stored } = source;
	const { W, H } = g, profile = settlement.profile, { spacing, cols: nx, rows: ny, sx, sy } = furlongLattice(key, W, H);
	// Zones stored for another lattice than this ground and key give are no zones of this map: nothing is read of them.
	if (stored && (stored.cols !== nx || stored.rows !== ny || stored.use.length !== nx * ny || stored.system.length !== nx * ny)) return null;
	const mesh = urbanMeshNow(sx, sy, .12 * spacing), cells = sx.length;
    yield;
	// The face a point lies in is the one whose site is nearest: the sites are a jittered lattice, so it is one of nine.
	const faceAt = (x: number, y: number): number => { const i0 = Math.round(x / spacing + .5), j0 = Math.round(y / spacing + .5); let best = -1, least = Infinity;
		for (let j = Math.max(0, j0 - 1); j <= Math.min(ny - 1, j0 + 1); j++) for (let i = Math.max(0, i0 - 1); i <= Math.min(nx - 1, i0 + 1); i++) { const k = j * nx + i, d = (sx[k]! - x) ** 2 + (sy[k]! - y) ** 2; if (d < least) { least = d; best = k; } }
		return best; };
	const km = (areas: readonly { outer: readonly (readonly [number, number])[] }[]): Km[][] => areas.map(area => area.outer.map((p): Km => [p[0] * W, p[1] * H]));
	const built = source.builtUp.flatMap(area => [area.outer,...area.holes].map(ring=>ring.map((p):Km=>[p[0]*W,p[1]*H])));
	const occupied=source.builtUp.map(area=>({outer:area.outer.map((p):Km=>[p[0]*W,p[1]*H]),holes:area.holes.map(h=>h.map((p):Km=>[p[0]*W,p[1]*H]))}));
	const boxes = (rings: readonly Km[][]) => rings.map(ring => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ring) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; } return [x0, y0, x1, y1] as const; });
	const occupiedBoxes=boxes(occupied.map(a=>a.outer)),builtBoxes=boxes(built);
	const town=source.builtUp.map(area=>({outer:ringContains(area.outer),holes:area.holes.map(ringContains)}));
	const corridors=km(source.corridors??[]), inTown = (x: number, y: number) => town.some((area,i)=>{const b=occupiedBoxes[i]!,point:Km=[x/W,y/H];return x>=b[0]&&x<=b[2]&&y>=b[1]&&y<=b[3]&&area.outer(point)&&!area.holes.some(contains=>contains(point));});
	// What a furlong is cut by: the outline of the built-up ground and the shores as sides, and each stretch of river as the strip of its bed.
	const gx = Math.max(1, Math.ceil(W / spacing)), gy = Math.max(1, Math.ceil(H / spacing)), sides: number[][] = Array.from({ length: gx * gy }, () => []), beds: number[][] = Array.from({ length: gx * gy }, () => []), ends: number[] = [], bed: number[] = [], joined: Km[][][] = [];
	const filed = (list: number[][], id: number, x0: number, y0: number, x1: number, y1: number) => { for (let j = Math.max(0, Math.floor(Math.min(y0, y1) / spacing)); j <= Math.min(gy - 1, Math.floor(Math.max(y0, y1) / spacing)); j++) for (let i = Math.max(0, Math.floor(Math.min(x0, x1) / spacing)); i <= Math.min(gx - 1, Math.floor(Math.max(x0, x1) / spacing)); i++) list[j * gx + i]!.push(id); };
	const side = (a: Km, b: Km) => { if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) return; filed(sides, ends.length / 4, a[0], a[1], b[0], b[1]); ends.push(a[0], a[1], b[0], b[1]); };
	const corridorCells:number[][]=Array.from({length:gx*gy},()=>[]);
	const occupiedCells:number[][]=Array.from({length:gx*gy},()=>[]);
	occupiedBoxes.forEach((box,i)=>filed(occupiedCells,i,...box));
	corridors.forEach((ring,i)=>{const box=boxes([ring])[0]!;filed(corridorCells,i,...box);});
	for (const shore of g.shores) for (let i = 0; i + 1 < shore.length; i++) side(shore[i]!, shore[i + 1]!);
	const course = new Uint8Array(cells);
	for (const river of g.rivers) {
		// A bed is the river's drawn width with its bank; stretches shorter than that are joined, so a furlong meets few of them.
		const half = river.half + .0009 * H, points: Km[] = []; for (const p of river.points) if (!points.length || Math.hypot(p[0] - points[points.length - 1]![0], p[1] - points[points.length - 1]![1]) >= half || p === river.points[river.points.length - 1]) points.push(p);
		for (let t = 0; t + 1 < points.length; t++) { const a = points[t]!, b = points[t + 1]!, far = Math.hypot(b[0] - a[0], b[1] - a[1]); if (far < 1e-6) continue;
			filed(beds, bed.length / 5, Math.min(a[0], b[0]) - half, Math.min(a[1], b[1]) - half, Math.max(a[0], b[0]) + half, Math.max(a[1], b[1]) + half); bed.push(a[0], a[1], b[0], b[1], half); if (stored) joined.push(evenBed(a, b, points[t + 2], half));
			for (let q = 0, steps = Math.max(1, Math.ceil(far / (spacing / 3))); q <= steps; q++) { const k = faceAt(a[0] + (b[0] - a[0]) * q / steps, a[1] + (b[1] - a[1]) * q / steps); if (k >= 0) course[k] = 1; } }
	}
	const stamp = new Int32Array(Math.max(ends.length / 4, bed.length / 5, corridors.length,occupied.length) + 1).fill(-1); let turn = 0;
	const near = (list: number[][], ring: readonly Km[]): number[] => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ring) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
		const found: number[] = []; turn++; for (let j = Math.max(0, Math.floor(y0 / spacing)); j <= Math.min(gy - 1, Math.floor(y1 / spacing)); j++) for (let i = Math.max(0, Math.floor(x0 / spacing)); i <= Math.min(gx - 1, Math.floor(x1 / spacing)); i++) for (const id of list[j * gx + i]!) if (stamp[id] !== turn) { stamp[id] = turn; found.push(id); }
		return found.sort((a, b) => a - b); };
	/** Whether a side runs through the inside of a convex ring of positive area, and not merely along its edge or past it. */
	const through = (ring: readonly Km[], s: number): boolean => { const ax = ends[s * 4]!, ay = ends[s * 4 + 1]!, dx = ends[s * 4 + 2]! - ax, dy = ends[s * 4 + 3]! - ay; let from = 0, to = 1;
		for (let i = 0; i < ring.length; i++) { const p = ring[i]!, q = ring[(i + 1) % ring.length]!, ex = q[0] - p[0], ey = q[1] - p[1], at = ex * (ay - p[1]) - ey * (ax - p[0]), rate = ex * dy - ey * dx;
			// Small clipped pieces can have almost collinear edges. An absolute
			// positive cross-product threshold treated their whole interior as an
			// edge and skipped the next urban cut. Only reject an actually exterior
			// parallel segment; harmless coincident cuts are handled by split.
			if (Math.abs(rate) < 1e-15) { if (at < -1e-14) return false; } else if (rate > 0) from = Math.max(from, -at / rate); else to = Math.min(to, -at / rate);
			if (to - from < 1e-12) return false; }
		return (to - from) * Math.hypot(dx, dy) > 1e-9; };
	/** A convex ring cut along every side that runs through it: each piece then lies wholly on one side of all of them. */
	const split = (ring: Piece, list: readonly number[], from: number, out: Piece[]): void => {
		for (let i = from; i < list.length; i++) { const s = list[i]!; if (!through(ring, s)) continue;
			const ax = ends[s * 4]!, ay = ends[s * 4 + 1]!, nx = -(ends[s * 4 + 3]! - ay), ny = ends[s * 4 + 2]! - ax, c = -(nx * ax + ny * ay), left = clip(ring, nx, ny, c), right = clip(ring, -nx, -ny, -c);
			if (left === ring || right === ring) continue;
			// clip intentionally drops sub-minimum slivers. Keeping the original
			// polygon when only one half survives reintroduces urban ground; split
			// the surviving half and discard the sliver, just as river clipping does.
			if (left) split(left, list, i + 1, out);
			if (right) split(right, list, i + 1, out);
			return; }
		out.push(ring);
	};
	/** A convex ring without the bed of one stretch of river: what lies beyond either bank, and beyond either end of the stretch. */
	const drain = (ring: Piece, r: number, out: Piece[]): void => {
		const ax = bed[r * 5]!, ay = bed[r * 5 + 1]!, bx = bed[r * 5 + 2]!, by = bed[r * 5 + 3]!, half = bed[r * 5 + 4]!, far = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / far, uy = (by - ay) / far;
		// Inside the bed each of these is negative: the two banks, then the two ends.
		const planes: [number, number, number][] = [[-uy, ux, uy * ax - ux * ay - half], [uy, -ux, -uy * ax + ux * ay - half], [-ux, -uy, ux * ax + uy * ay - half], [ux, uy, -ux * ax - uy * ay - far - half]];
		let rest: Piece | null = ring;
		for (const [nx, ny, c] of planes) { if (!rest) break; const beyond = clip(rest, nx, ny, c); if (beyond === rest) { out.push(rest); return; } if (beyond) out.push(beyond); rest = clip(rest, -nx, -ny, -c); }
	};
	const use = new Uint8Array(cells), km2 = new Float64Array(cells), ground: Piece[][] = Array.from({ length: cells }, () => []), banked: Piece[][] = Array.from({ length: cells }, () => []), at: Km[] = Array.from({ length: cells }, (): Km => [0, 0]), shore = new Uint8Array(cells);
	// Occupied corridors are carved out only after removing town ground. Splitting
	// whole furlongs by every road side first creates needless internal fragments.
	for (let k = 0; k < cells; k++) {
        if(k%8===0)yield;
		let ring: Piece | null = mesh.rings[k]!.map((n): Km => [mesh.x[n]!, mesh.y[n]!]); if (ring.length < 3) continue;
		for (const [nx, ny, c] of [[1, 0, 0], [0, 1, 0], [-1, 0, W], [0, -1, H]] as const) { ring = ring && clip(ring, nx, ny, c); } if (!ring || areaOf(ring) < 1e-7) continue;
		const [mx, my] = middle(ring); at[k] = [mx, my];
		// Decide land ownership before allocating any farmland. A holding that
		// straddles occupied City ground is periurban ground, not a field hidden
		// beneath a later City fill or a partially cultivated stored cell.
		if(near(occupiedCells,ring).some(i=>holdingOverlap(ring,occupied[i]!)>1e-12)){use[k]=TOWN;continue;}
		if (g.wet(mx, my)) shore[k] = 1;
		const cut = near(sides, ring), pieces: Piece[] = []; split(ring, cut, 0, pieces);
		let dry: Piece[] = [], streets = false; const crossed = near(beds, ring);
		for (const piece of pieces) { const [x, y] = middle(piece); if (g.wet(x, y)) { shore[k] = 1; continue; } if (inTown(x, y)) streets = true; else dry.push(piece); }
		let even: Piece[] | null = stored && crossed.length ? dry : null;
		for (const r of crossed) { const next: Piece[] = []; for (const piece of dry) drain(piece, r, next); dry = next; }
		if (even) for (const r of crossed) for (const part of joined[r]!) { const next: Piece[] = []; for (const piece of even) carve(piece, part, next); even = next; }
		for(const r of near(corridorCells,ring)){const next:Piece[]=[];for(const piece of dry)carve(piece,corridors[r]!,next);dry=next;if(even){const rest:Piece[]=[];for(const piece of even)carve(piece,corridors[r]!,rest);even=rest;}}
		ground[k] = dry; banked[k] = even ?? dry;
		let most = 0; for (const piece of dry) { const size = areaOf(piece); km2[k]! += size; if (size > most) { most = size; at[k] = middle(piece); } }
		use[k] = km2[k]! > 0 ? ROUGH : streets ? TOWN : NONE;
	}
	yield;
	// All occupied parts supply the outward distance, including the far bank and
	// roadside extensions. No centroid or founding-point radius drives allocation.
	const radius = Math.sqrt(settlement.statistics.builtUpKm2 / Math.PI), far = new Float64Array(cells);
	for(let k=0;k<cells;k++){
        if(k%8===0)yield;
		const p=at[k]!;let least=Infinity;
		for(const [r,ring] of built.entries()) {
			const b=builtBoxes[r]!,dx=Math.max(b[0]-p[0],0,p[0]-b[2]),dy=Math.max(b[1]-p[1],0,p[1]-b[3]);
			if(Math.hypot(dx,dy)>least)continue;
			for(let i=0;i<ring.length;i++){
			const a=ring[i]!,b=ring[(i+1)%ring.length]!,dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1)));
			least=Math.min(least,Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy));
		}
		}
		far[k]=inTown(p[0],p[1])?0:least;
	}
	// Which furlongs lie beside which: those that share a side of the mesh.
	const corners = mesh.x.length, beside: number[][] = Array.from({ length: cells }, () => []), across = new Map<number, number>();
	mesh.rings.forEach((ring, k) => ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]!, id = a < b ? a * corners + b : b * corners + a, other = across.get(id); if (other === undefined) across.set(id, k); else { beside[k]!.push(other); beside[other]!.push(k); } }));
	const land = (k: number) => use[k]! >= GARDEN;
	// Suitability, from what the ground is at a furlong's middle and toward its corners.
	const slopeOf = new Float64Array(cells), tilled = new Float64Array(cells), grazed = new Float64Array(cells), wooded = new Uint8Array(cells), damp = new Uint8Array(cells), parched = new Uint8Array(cells);
	// Water reaches a furlong that lies within three furlongs of a river's course or of standing water.
	const reached = new Uint8Array(cells), spread: number[] = [], hops = new Int8Array(cells).fill(-1); for (let k = 0; k < cells; k++) if (course[k] || shore[k]) { hops[k] = 0; spread.push(k); }
	for (let i = 0; i < spread.length; i++) { const k = spread[i]!; reached[k] = 1; if (hops[k]! < 3) for (const m of beside[k]!) if (hops[m]! < 0) { hops[m] = hops[k]! + 1; spread.push(m); } }
	for (let k = 0; k < cells; k++) {
		if (!land(k)) continue;
		const [x, y] = at[k]!, ring = mesh.rings[k]!, seen: number[] = [g.siteAt(x, y)]; for (const n of ring) { const px = x + (mesh.x[n]! - x) * .6, py = y + (mesh.y[n]! - y) * .6; if (px >= 0 && py >= 0 && px <= W && py <= H) seen.push(g.siteAt(px, py)); }
		let steep = 0, shut = 0, forest = 0, high = 0, wet = 0, moist = 0, count = 0;
		for (const site of seen) { if (g.wetSite(site)) { wet++; continue; } count++; const cover = g.cover(site); steep += g.slope(site); moist += g.moisture(site); if (!g.open(site) || cover === 'beach') shut++; if (cover === 'forest') forest++; if (cover === 'mountain') high++; }
		if (!count) continue;
		const steepest = steep / count; slopeOf[k] = steepest; wooded[k] = forest * 2 > count ? 1 : 0;
		if ((shut + wet) * 3 > seen.length) continue;
		const dry = g.arid || moist / count < .3; parched[k] = dry ? 1 : 0;
		if (dry && !reached[k]) continue;
		damp[k] = reached[k] && !dry && steepest < TERRAIN_SLOPE.hilly && moist / count >= .5 ? 1 : 0;
		tilled[k] = (steepest < TERRAIN_SLOPE.hilly ? 1 : steepest < TERRACE_FROM ? .75 : steepest < TERRACE_LIMIT ? .45 : 0) * (high * 2 > count ? .4 : 1) * (env.temperature === 'cold' ? .6 : 1) * (dry ? .9 : 1) * (damp[k] && moist / count > .75 ? .7 : 1);
		grazed[k] = (steepest < TERRACE_LIMIT ? 1 : steepest < PASTURE_LIMIT ? .6 : 0) * (dry ? .5 : 1);
	}
	yield;
	const best = (k: number) => Math.max(tilled[k]!, .8 * grazed[k]!);
	// Accessibility: the cost of travel from the City over the furlongs, in kilometres of level going.
	const paved = new Uint8Array(cells); for (const road of g.roads) for (let t = 0; t + 1 < road.points.length; t++) { const a = road.points[t]!, b = road.points[t + 1]!; for (let q = 0, steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (spacing / 3))); q <= steps; q++) { const f = faceAt(a[0] + (b[0] - a[0]) * q / steps, a[1] + (b[1] - a[1]) * q / steps); if (f >= 0) paved[f] = 1; } }
	const access = new Float64Array(cells).fill(Infinity), done = new Uint8Array(cells); let sources = 0;
	for (let k = 0; k < cells; k++) if (land(k) && far[k]! <= 1.5*spacing) { access[k] = far[k]!; sources++; }
	// Every part of the developed City supplies access. Never silently replace
	// its boundary with a founding point or frame-centre seed.
	if(!sources&&occupied.length)throw new Error('City countryside has no accessible holdings around its developed boundary. No map was changed.');
	for (;;) { let n = -1; for (let k = 0; k < cells; k++) if (!done[k] && access[k]! < Infinity && (n < 0 || access[k]! < access[n]!)) n = k; if (n < 0) break; done[n] = 1;
		for (const m of beside[n]!) { if (use[m] === NONE || done[m]) continue; const s = slopeOf[m]!, next = access[n]! + Math.hypot(at[m]![0] - at[n]![0], at[m]![1] - at[n]![1]) * (1 + (s >= TERRACE_LIMIT ? 2 : s >= TERRACE_FROM ? .9 : s >= TERRAIN_SLOPE.hilly ? .3 : 0)) * (paved[m] ? .6 : 1) + (course[m] && !paved[m] ? .5 * spacing : 0); if (next < access[m]!) access[m] = next; } }
	yield;
	// Allocation: suitable furlongs in order of rent, until the share the profile and the settlement's age allow is cultivated.
	// The countryside a City works ends inside its frame, never at it (owner, 2026-10-10): a field cut off by the frame's edge reads as
	// a map that is too small, on the City map and on its Region. Ground is the City's to farm within reach of its occupied
	// boundaries, its outer edge varied by slow noise, and nowhere nearer the frame than
	// `REACH.margin` furlongs. Beyond it the land lies as the Region handed it down. The share a profile cultivates is a share of
	// the suitable ground inside that reach.
	const lobe = 4 * spacing, pull = (i: number, j: number) => drawn(`${fieldStem(key)}:reach:${i}:${j}`), eased = (t: number) => t * t * (3 - 2 * t);
	const reach = (k: number): boolean => { const [x, y] = at[k]!, i = Math.floor(x / lobe), j = Math.floor(y / lobe), u = eased(x / lobe - i), v = eased(y / lobe - j), noise = (pull(i, j) * (1 - u) + pull(i + 1, j) * u) * (1 - v) + (pull(i, j + 1) * (1 - u) + pull(i + 1, j + 1) * u) * v;
		return ground[k]!.every(piece=>piece.every(([px,py])=>Math.min(px,py,W-px,H-py)>=REACH.margin*spacing)) && far[k]! <= Math.min(W,H)/2*(REACH.radius+REACH.wander*(noise-.5)); };
	const limit = CULTIVATED[profile.farmland][profile.age], open: number[] = []; let suitable = 0;
	for (let k = 0; k < cells; k++) if (land(k) && best(k) > 0 && reach(k)) { suitable += km2[k]!; if (access[k]! < Infinity) open.push(k); }
	// A layer key is long: everything drawn per furlong is named from its hash, not from the key itself.
	const stem = fieldStem(key), demand = hinterlandDemand(settlement.statistics, profile, env), system = new Uint8Array(cells).fill(NO_FIELD_SYSTEM), farmed = (k: number) => use[k]! >= GARDEN && use[k]! <= PASTURE;
	const zoneOf = new Int32Array(cells), parts = (same: (a: number, b: number) => boolean, among: (k: number) => boolean): number[][] => { const found: number[][] = []; zoneOf.fill(-1);
		for (let k = 0; k < cells; k++) { if (zoneOf[k]! >= 0 || !among(k)) continue; const part = [k]; zoneOf[k] = found.length; for (let i = 0; i < part.length; i++) for (const m of beside[part[i]!]!) if (zoneOf[m]! < 0 && among(m) && same(part[i]!, m)) { zoneOf[m] = found.length; part.push(m); } found.push(part.sort((a, b) => a - b)); }
		return found; };
	// A layer's zones are geography: where it holds them they are read, on the ground this lattice still has for them.
	if (stored) for (let k = 0; k < cells; k++) { const kind = stored.use[k]!; if (kind >= GARDEN && km2[k]! > 0) { use[k] = kind; if (kind === ARABLE) system[k] = stored.system[k]!; } }
	else {
		// Rent falls with distance and rises with the ground's worth, and it is not even: every countryside has stretches nobody took in,
		// a wood kept for fuel, a common, a heath. They lie where a slow noise over the frame is high, so farmland is broken into
		// groups of fields with other ground between them and is no unbroken sheet around the City; standing forest is cleared last.
		const patch = 3.2 * spacing, knot = (i: number, j: number) => drawn(`${stem}:wild:${i}:${j}`), ease = (t: number) => t * t * (3 - 2 * t);
		const wild = (k: number): number => { const x = at[k]![0] / patch, y = at[k]![1] / patch, i = Math.floor(x), j = Math.floor(y), u = ease(x - i), v = ease(y - j); return (knot(i, j) * (1 - u) + knot(i + 1, j) * u) * (1 - v) + (knot(i, j + 1) * (1 - u) + knot(i + 1, j + 1) * u) * v; };
		const rented = new Float64Array(cells); for (const k of open) rented[k] = (access[k]! + .8 * spacing) / (.3 + .7 * best(k)) * (wooded[k] ? 1.15 : 1);
		// Rent alone would still take every furlong beside the City, whose access is nothing, and wall it in with fields. So the wildest
		// of the suitable ground is kept out of cultivation outright, wherever it lies: three fifths of the relief the profile leaves
		// (`WILD`), chosen by the same noise, by standing forest and by poor ground. The rest of the relief is the far ground rent leaves.
		const kept = new Uint8Array(cells), wildness = new Float64Array(cells); let spared = 0; for (const k of open) wildness[k] = wild(k) + (wooded[k] ? .08 : 0) + .15 * (1 - best(k));
		if (limit > 0) for (const k of [...open].sort((a, b) => wildness[b]! - wildness[a]! || a - b)) { if (spared + km2[k]! > WILD * (1 - limit) * suitable) break; kept[k] = 1; spared += km2[k]!; }
		const rent = (k: number) => rented[k]!, taken = new Uint8Array(cells); let cultivated = 0;
		open.sort((a, b) => rent(a) - rent(b) || a - b);
		for (const k of open) { if (kept[k] || cultivated + km2[k]! > limit * suitable) continue; taken[k] = 1; cultivated += km2[k]!; }
		// Specks are no landscape: a furlong left out among fields is taken, and one taken among woods is given back.
		for (let pass = 0; pass < 2; pass++) for (const k of open) { let around = 0, held = 0; for (const m of beside[k]!) if (land(m)) { around++; if (taken[m]) held++; } if (!around) continue;
			if (!taken[k] && !kept[k] && held >= .8 * around && cultivated + km2[k]! <= limit * suitable) { taken[k] = 1; cultivated += km2[k]!; } else if (taken[k] && held <= .2 * around) { taken[k] = 0; cultivated -= km2[k]!; } }
		// Uses, in rings of rent: gardens nearest, arable on the best accessible ground, meadow on damp level ground, pasture on the rest.
		const farm = open.filter(k => taken[k]), reach = Math.max(1e-6, ...farm.map(k => access[k]!));
		// Market gardens and orchards are few and lie where their produce reaches the market: along the roads out of the City, nearest
		// first. Most of a City's gardens are behind its houses and are drawn with its blocks, not here.
		let gardens = 0; const plots = Math.min(demand.km2.gardens, .04 * cultivated), roadside = (k: number) => !g.roads.length || !!paved[k] || beside[k]!.some(m => paved[m]);
		for (const k of [...farm].sort((a, b) => access[a]! - access[b]! || a - b)) { if (slopeOf[k]! >= TERRACE_FROM || !roadside(k)) continue; if (gardens + km2[k]! / 2 > plots) break; use[k] = GARDEN; gardens += km2[k]!; }
		const rest = farm.filter(k => use[k] !== GARDEN), share = demand.km2.arable + demand.km2.pasture > 0 ? demand.km2.arable / (demand.km2.arable + demand.km2.pasture) : 0, worth = (k: number) => tilled[k]! * (damp[k] ? .6 : 1) / (1 + access[k]! / reach);
		let arable = 0; const wanted = share * (cultivated - gardens);
		for (const k of [...rest].sort((a, b) => worth(b) - worth(a) || a - b)) { if (tilled[k]! > 0 && arable + km2[k]! / 2 <= wanted) { use[k] = ARABLE; arable += km2[k]!; } else use[k] = grazed[k]! > 0 ? damp[k] ? MEADOW : PASTURE : ARABLE; }
		const fits = (k: number, kind: number) => kind === ARABLE ? tilled[k]! > 0 : kind === MEADOW ? grazed[k]! > 0 && !!damp[k] : kind === PASTURE ? grazed[k]! > 0 : kind === GARDEN && slopeOf[k]! < TERRACE_FROM;
		/** The use most of a furlong's farmed neighbours have that it could have too, and how many of them have it. */
		const leading = (k: number): [number, number, number] => { const tally = [0, 0, 0, 0]; let around = 0; for (const m of beside[k]!) if (farmed(m)) { around++; tally[use[m]! - GARDEN]!++; }
			let pick = -1; for (let u = 0; u < 4; u++) if (u + GARDEN !== use[k] && fits(k, u + GARDEN) && (pick < 0 || tally[u]! > tally[pick]!)) pick = u; return pick < 0 ? [NONE, 0, around] : [pick + GARDEN, tally[pick]!, around]; };
		for (let pass = 0; pass < 2; pass++) for (const k of rest) { const [kind, count, around] = leading(k); if (kind !== NONE && kind !== GARDEN && count * 3 >= around * 2 && count >= 2) use[k] = kind; }
		// No cultivated zone is smaller than `MIN_ZONE` furlongs: a smaller one joins what lies beside it, or is given back.
		for (let pass = 0; pass < 4; pass++) { let changed = false;
			for (const part of parts((a, b) => use[a] === use[b], farmed)) { if (part.length >= MIN_ZONE) continue; changed = true; for (const k of part) { const [kind, count] = pass < 3 ? leading(k) : [NONE, 0]; use[k] = kind !== NONE && count > 0 ? kind : ROUGH; } }
			if (!changed) break; }
		for (let k = 0; k < cells; k++) if (use[k] === ROUGH && wooded[k]) use[k] = WOOD;
		// Field systems: what the profile names wherever the ground can take it, and otherwise what the ground and the settlement give.
		const asked = fieldSystemOf(profile), township = 5 * spacing;
		const openShare = env.temperature !== 'temperate' || env.moisture === 'wet' ? .12 : Math.min(.95, Math.max(.05, { young: .25, established: .6, old: .8, ancient: .9 }[profile.age] + (profile.hamlets === 'many' ? .1 : profile.hamlets === 'none' ? -.2 : 0) - (profile.industries.includes('livestock') ? .25 : 0)));
		const given = (k: number): FieldSystem => slopeOf[k]! >= TERRACE_FROM ? 'terraced' : parched[k] && reached[k] ? 'irrigated' : drawn(`${stem}:township:${Math.floor(at[k]![0] / township)}:${Math.floor(at[k]![1] / township)}`) < openShare ? 'open' : 'enclosed';
		for (let k = 0; k < cells; k++) if (use[k] === ARABLE) system[k] = FIELD_SYSTEMS.indexOf(slopeOf[k]! >= TERRACE_FROM ? 'terraced' : asked === 'open' || asked === 'enclosed' ? asked : asked === 'irrigated' && reached[k] ? asked : asked === 'terraced' && slopeOf[k]! >= TERRAIN_SLOPE.hilly ? asked : given(k));
	}
	const sum = (among: (k: number) => boolean) => { let total = 0; for (let k = 0; k < cells; k++) if (among(k)) total += km2[k]!; return total; }, round = (v: number) => Math.round(v * 1e4) / 1e4;
	const zones = parts((a, b) => use[a] === use[b] && system[a] === system[b], k => use[k]! >= GARDEN).map((part): CountrysideZone => ({ use: COUNTRYSIDE_USES[use[part[0]!]!]!, ...(system[part[0]!] === NO_FIELD_SYSTEM ? {} : { system: FIELD_SYSTEMS[system[part[0]!]!]! }), cells: part, km2: round(part.reduce((total, k) => total + km2[k]!, 0)) }));
	const smallest = parts((a, b) => use[a] === use[b], farmed).reduce((least, part) => Math.min(least, part.length), Infinity);
	const areas = { gardens: round(sum(k => use[k] === GARDEN)), arable: round(sum(k => use[k] === ARABLE)), pasture: round(sum(k => use[k] === MEADOW || use[k] === PASTURE)), woodland: round(sum(k => use[k] === WOOD)), rough: round(sum(k => use[k] === ROUGH)) };
	const systems: Partial<Record<FieldSystem, number>> = {}; FIELD_SYSTEMS.forEach((name, s) => { const size = round(sum(k => system[k] === s)); if (size > 0) systems[name] = size; });
	const part = (have: number, need: number) => need > 0 ? Math.min(1, Math.round(have / need * 1e3) / 1e3) : 0, farmland = areas.gardens + areas.arable + areas.pasture;
	const summary: CountrysideSummary = { suitableKm2: round(suitable), cultivatedKm2: round(farmland), limit, km2: areas, systems, smallestZone: Number.isFinite(smallest) ? smallest : 0, hinterland: demand,
		held: { gardens: part(areas.gardens, demand.km2.gardens), arable: part(areas.arable, demand.km2.arable), pasture: part(areas.pasture, demand.km2.pasture), woodland: part(areas.woodland, demand.km2.woodland), all: part(farmland + areas.woodland, demand.totalKm2 - demand.km2.waste) } };
	return { W, H, spacing, use, system, km2, far, ground, at, zones, summary, cols: nx, rows: ny, stem, g, mesh, beside, slope: slopeOf, access, water: reached, banked, inTown, faceAt, radius };
}
/** The zones of a City as its `urban` layer is generated: allocated here, once, for the streets just laid out, and stored with
 * them (`countrysideStore`). Null where the ground gives no lattice to lay them on. */
function layout(source: CountrysideSource): CountrysidePlan | null {
    const steps=layoutSteps(source);let item:IteratorResult<void,CountrysidePlan|null>;
    do{item=steps.next();}while(!item.done);return item.value;
}
/** Same allocation and clipping, yielding between small batches while generating. */
export async function planCountrysideAsync(source: Omit<CountrysideSource,'stored'>,checkpoint:Checkpoint):Promise<CountrysidePlan|null>{
    const steps=layoutSteps(source);let item:IteratorResult<void,CountrysidePlan|null>;
    do{await checkpoint();item=steps.next();}while(!item.done);return item.value;
}
export function planCountryside(source: Omit<CountrysideSource, 'stored'>): CountrysidePlan | null { return layout(source); }
/** A plan's zones as the layer stores them. */
export function countrysideStore(plan: CountrysidePlan): UrbanCountryside { return { cols: plan.cols, rows: plan.rows, use: [...plan.use], system: [...plan.system] }; }
/** The stored countryside of an accepted City map on its lattice, or null where it has none to read: no graph-derived
 * streets, no accepted profile, ground that is stale for its streets, or zones that are not this lattice's. */
function read(doc: MapDocument): CountrysidePlan | null {
    const steps=readSteps(doc);let item;do{item=steps.next();}while(!item.done);return item.value;
}
function* readSteps(doc: MapDocument): Generator<void,CountrysidePlan|null> {
	const urban = urbanGeometry(doc), settlement = doc.generator.v2?.settlement, key = doc.layers.find(layer => layer.kind === 'urban')?.generatedWith?.key;
	if (urban?.version !== 3 || !settlement || !key) return null;
	// Ground that is stale for its streets says nothing about fields either: the layer is shown stale and drawn without them.
	let g: Ground; try { g = groundOf(doc); } catch { return null; }
	return yield* layoutSteps({ g, key, builtUp: countrysideOccupied(urban,[g.W,g.H]), corridors: countrysideCorridors(urban,g.W,g.H), settlement, env: cityEnvironment(doc), stored: urban.countryside });
}
/** The land use of a City map's frame, or null where it has none to read (`read`). Laid out each time it is asked for; nothing is kept. */
export function countrysideZones(doc: MapDocument): Countryside | null {
	const made = read(doc); if (!made) return null;
	const { W, H, spacing, use, system, km2, far, access, ground, at, zones, summary } = made; return { W, H, spacing, use, system, km2, far, access, ground, at, zones, summary };
}
/** What the countryside of a City map comes to, for its profile's statistics: null where there is none to read. */
export function countrysideSummary(doc: MapDocument): CountrysideSummary | null { return read(doc)?.summary ?? null; }

/** How closely a leaf looks at a City's countryside, by the pixels one strip of an open field is wide on its stage (Stage 4.5,
 * Batch H). **0, zones:** land use as tones, with the main streets and the masses of the City; a field would be finer than
 * the screen can draw. **1, fields:** every plot, hedge, lane and farm, and the trees between them. **2, close:** the trees of
 * an orchard in their rows as well. A level is entered and left at different widths, so a view at the edge of one does not
 * flicker. Everything is derived once with the countryside and a level only shows or hides it: a change of level derives nothing. */
export type CountrysideLevel = 0 | 1 | 2;
export const COUNTRYSIDE_LOD = { fields: { enter: 3, leave: 2.4 }, close: { enter: 9, leave: 7.5 } } as const;
export function countrysideLevel(previous: CountrysideLevel, stripPixels: number): CountrysideLevel {
	if (!(stripPixels > 0)) return 1;
	if (stripPixels >= (previous === 2 ? COUNTRYSIDE_LOD.close.leave : COUNTRYSIDE_LOD.close.enter)) return 2;
	return stripPixels >= (previous >= 1 ? COUNTRYSIDE_LOD.fields.leave : COUNTRYSIDE_LOD.fields.enter) ? 1 : 0;
}
/** The width of one strip of open field on a frame of this size, kilometres: what `countrysideLevel` is asked about. */
export const countrysideStripKm = (widthKm: number, heightKm: number): number => fieldStrip(furlongSpacing(widthKm, heightKm));
/** The most trees scattered over a frame, and the most drawn in its orchards. */
const TREES = { scattered: 1200, orchard: 1800 } as const;
/** Woodland crowns about a City (Stage 4.5 buildings and morphology): the stored woods within `reach` furlongs of its occupied
 * ground are drawn as their trees, full near the City and thinning away from it, at most `most` crowns over the frame; where a
 * wood meets open ground its edge frays by up to `fray` km. */
const WOODLAND = { reach: 5, spacing: .0072, most: 60000, chunk: 640, fray: .035, fade: [.3, .75] } as const;
/** Remnant groves on cleared ground that was forest, and in the gaps between a City's parts: clumps on a lattice of
 * `clump` km, at most `share` of the stand a wood would have, kept `margin` km off built-up ground and ways. */
/** Pixels per metre from which hamlets and farms are drawn as buildings rather than marks. */
const RURAL_NEAR = .3;
const GROVES = { clump: .055, forest: .55, open: .08, margin: .006 } as const;
/** Close-up marks of grazing and rough ground: fences and paddocks from `from` pixels per metre, stones, tufts and fence posts
 * (`post` km apart) from `stones`, so many to the square kilometre and never more than `rocks`, `tufts` and `posts` over the frame. */
const PASTORAL = { from: .7, stones: 1.4, rocksPerKm2: 120, tuftsPerKm2: 520, rocks: 2000, tufts: 4000, posts: 8000, post: .006 } as const;
const smooth = (t: number) => { const v = Math.max(0, Math.min(1, t)); return v * v * (3 - 2 * v); };
/** Distance from a City's built-up outline, kilometres, read from a grid of cells about a furlong's eighth (never more than
 * 250,000 cells) filled by a two-pass chamfer from the outline. Coarse, and meant for gradients across furlongs. */
function edgeDistance(builtUp: readonly PolygonArea[], W: number, H: number, spacing: number): (x: number, y: number) => number {
	const cell = Math.max(spacing / 8, Math.sqrt(W * H / 250000)), nx = Math.max(1, Math.ceil(W / cell)), ny = Math.max(1, Math.ceil(H / cell)), d = new Float64Array(nx * ny).fill(Infinity);
	for (const area of builtUp) for (const ring of [area.outer, ...area.holes]) for (let i = 0; i < ring.length; i++) { const a = ring[i]!, b = ring[(i + 1) % ring.length]!, ax = a[0] * W, ay = a[1] * H, bx = b[0] * W, by = b[1] * H, n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (cell / 2)));
		for (let s = 0; s <= n; s++) { const x = Math.floor((ax + (bx - ax) * s / n) / cell), y = Math.floor((ay + (by - ay) * s / n) / cell); if (x >= 0 && y >= 0 && x < nx && y < ny) d[y * nx + x] = 0; } }
	const diag = cell * Math.SQRT2, relax = (i: number, j: number, w: number) => { if (d[j]! + w < d[i]!) d[i] = d[j]! + w; };
	for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = y * nx + x; if (x > 0) relax(i, i - 1, cell); if (y > 0) { relax(i, i - nx, cell); if (x > 0) relax(i, i - nx - 1, diag); if (x < nx - 1) relax(i, i - nx + 1, diag); } }
	for (let y = ny - 1; y >= 0; y--) for (let x = nx - 1; x >= 0; x--) { const i = y * nx + x; if (x < nx - 1) relax(i, i + 1, cell); if (y < ny - 1) { relax(i, i + nx, cell); if (x < nx - 1) relax(i, i + nx + 1, diag); if (x > 0) relax(i, i + nx - 1, diag); } }
	return (x, y) => d[Math.min(ny - 1, Math.max(0, Math.floor(y / cell))) * nx + Math.min(nx - 1, Math.max(0, Math.floor(x / cell)))]!;
}
/** The worn ground between town and field as path data in map units: each built-up ring resampled evenly and drawn outward (away
 * from the town, into a hole for a hole) as a band whose width wanders slowly along the outline with a little jitter, so the edge
 * reads as trodden earth rather than a drawn line. Its inner edge lies beneath the City's own ground. */


/** The countryside as it is drawn: the stored zones cut into fields by their systems, and the stored rural roads, fords,
 * hamlets and farmsteads where the layer holds them. Nothing is placed here: a house mark is texture about a stored site, and
 * a tree is a mark of its furlong's use, drawn from the furlong's own name. A bounded number of compound paths whatever the
 * City's size; which of them a leaf shows follows `countrysideLevel`. */
/** `art`: the view draws the ground cartography (`maps-city-ground-art.ts`), which then stands for the woods, groves and rough ground of
 * the whole frame and draws the trees of its fields as crowns; without it they are drawn as before. */
export function countrysidePaths(doc: MapDocument, art = false): PhysicalPath[] {
    const steps=countrysidePathSteps(doc,art);let item;do{item=steps.next();}while(!item.done);return item.value;
}
export function* countrysidePathSteps(doc: MapDocument, art = false): Generator<void,PhysicalPath[]> {
	const urban = urbanGeometry(doc), made = yield* readSteps(doc); if (!made || urban?.version !== 3) return [];
	const { W, H, spacing, use, system, ground, at, g, mesh, beside } = made, cells = use.length, env = cityEnvironment(doc), point = (p: Km) => `${digits(p[0] / W)},${digits(p[1] / H)}`;
	const paths = { cleared: '', 'zone-arable': '', 'zone-garden': '', pasture: '', meadow: '', fallow: '', field: '', 'field-2': '', close: '', irrigated: '', terrace: '', garden: '', orchard: '', 'field-edge': '', 'close-edge': '', 'orchard-tree': '', tree: '', 'tree-2': '', hamlet: '', farm: '', lane: '', ford: '' };
	const whole = (ring: readonly Km[]) => `M${ring.map(point).join('L')}Z`, shrunk = (ring: readonly Km[], keep: number): Piece => { const [x, y] = middle(ring); return ring.map((p): Km => [x + (p[0] - x) * keep, y + (p[1] - y) * keep]); };
	/** Whether a plot stands on ground that may be tilled: a furlong is judged whole, and a plot of it may still lie on a marsh or a scarp. */
	const orchards = env.temperature === 'hot' ? .5 : env.temperature === 'cold' ? .12 : .3, strip = fieldStrip(spacing), least = .15 * strip * strip;
	// A sliver a cut left at an edge is no plot either.
	const sound = (ring: readonly Km[]): boolean => { if (Math.abs(areaOf(ring)) < least) return false; const [x, y] = middle(ring), site = g.siteAt(x, y); return !g.wetSite(site) && g.open(site) && g.slope(site) < TERRACE_LIMIT; };
	const dot = (x: number, y: number) => `M${point([x, y])}h0`, within = (ring: readonly Km[], x: number, y: number): boolean => { for (let i = 0; i < ring.length; i++) { const p = ring[i]!, q = ring[(i + 1) % ring.length]!; if ((q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) < 0) return false; } return true; };
	// A field keeps its own lines and ends where its dry ground does, at a bank, a shore or a road: it is laid out on its whole furlong
	// and only then cut to the convex pieces of that ground. Its outline follows the field's sides, never the cuts between the pieces.
	// It is left out where little of it is dry, or where the middle of its largest part may not be tilled.
	const sow = (kind: 'pasture' | 'meadow' | 'fallow' | 'field' | 'field-2' | 'close' | 'irrigated' | 'terrace' | 'garden' | 'orchard', plot: Piece, land: readonly Piece[], grazed = false): Piece[] => {
		const parts = land.flatMap(piece => { const part = overlap(plot, piece); return part ? [part] : []; });
		let size = 0, most = 0, main: Piece | null = null; for (const part of parts) { const held = Math.abs(areaOf(part)); size += held; if (held > most) { most = held; main = part; } }
		if (!main || size < least || !grazed && !sound(main)) return [];
		for (const part of parts) paths[kind] += whole(part);
		const edge = kind === 'close' || kind === 'pasture' || kind === 'meadow' || kind === 'garden' || kind === 'orchard' ? 'close-edge' : 'field-edge';
		plot.forEach((p, i) => { for (const [a, b] of stretches(p, plot[(i + 1) % plot.length]!, land)) paths[edge] += `M${point(a)}L${point(b)}`; });
		return parts; };
	// An orchard's trees stand in rows along its plot: a lattice turned as the furlong lies, a tree at each crossing inside the plot.
	const orchardTrees: [number, number, number][] = [], fieldTrees: [number, number, number][] = [];
	let planted = 0; const row = .55 * strip, orchard = (plot: readonly Km[], parts: readonly Piece[], ux: number, uy: number): void => {
		let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity; for (const p of plot) { const u = p[0] * ux + p[1] * uy, v = p[1] * ux - p[0] * uy; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
		const inside = (x: number, y: number) => parts.some(part => within(part, x, y));
		for (let u = Math.ceil(u0 / row + .5) * row; u < u1 && planted < TREES.orchard; u += row) for (let v = Math.ceil(v0 / row + .5) * row; v < v1 && planted < TREES.orchard; v += row) { const x = u * ux - v * uy, y = u * uy + v * ux; if (!inside(x - .2 * row * ux, y - .2 * row * uy) || !inside(x + .2 * row * ux, y + .2 * row * uy)) continue; planted++;
			if (art) orchardTrees.push([x * 1000, y * 1000, Math.min(3.4, row * 1000 * .32)]); else paths['orchard-tree'] += dot(x, y); } };
	// A furlong's fields stand back from its sides: the ground left between two furlongs is the headland and the way between them,
	// so farmland reads as holdings with room for a lane around each and never as one sheet.
	const way = .04 * spacing;
	for (let k = 0; k < cells; k++) {
        if(k%4===0)yield;
		const kind = use[k]!; if (kind < GARDEN || kind > PASTURE) continue;
		const ring = mesh.rings[k]!.map((n): Km => [mesh.x[n]!, mesh.y[n]!]), [ux, uy] = axis(ring), seed = fieldSeed(made.stem, k);
		const land = made.banked[k]!; for (const all of land) { paths.cleared += whole(all); if (kind === ARABLE) paths['zone-arable'] += whole(all); else if (kind === GARDEN) paths['zone-garden'] += whole(all); }
		const piece = land.length ? standBack(ring, ring, way) : null; if (!piece || Math.abs(areaOf(piece)) < least) continue;
		if (kind === MEADOW || kind === PASTURE) { sow(kind === MEADOW ? 'meadow' : 'pasture', piece, land, true); continue; }
		if (kind === GARDEN) { let n = 0; for (const strips of bands(piece, ux, uy, 1.6 * strip, .1 * strip)) for (const plot of bands(strips, -uy, ux, 2 * strip, .1 * strip)) { const trees = drawn(`${seed}:${n++}`) < orchards, parts = sow(trees ? 'orchard' : 'garden', plot, land); if (trees && parts.length) orchard(plot, parts, ux, uy); } continue; }
		const laid = FIELD_SYSTEMS[system[k]!]!;
		// Open fields: the long narrow strips of one furlong, all in one course of the rotation, a third of the furlongs fallow.
		if (laid === 'open') { const tone = OPEN_TONES[seed % 3]!; for (const plot of bands(piece, ux, uy, strip, .1 * strip)) sow(tone, plot, land); }
		// Terraces: narrow bands along the contour, which is across the way the ground falls.
		else if (laid === 'terraced') { const reach = .6 * spacing, high = (x: number, y: number) => g.height(g.siteAt(Math.min(W, Math.max(0, x)), Math.min(H, Math.max(0, y)))), fx = high(at[k]![0] + reach, at[k]![1]) - high(at[k]![0] - reach, at[k]![1]), fy = high(at[k]![0], at[k]![1] + reach) - high(at[k]![0], at[k]![1] - reach), fall = Math.hypot(fx, fy);
			for (const plot of bands(piece, fall > 1e-9 ? -fy / fall : ux, fall > 1e-9 ? fx / fall : uy, .8 * strip, .14 * strip)) sow('terrace', plot, land); }
		// Irrigated plots: small and rectilinear, in rows a channel can run between.
		else if (laid === 'irrigated') { for (const strips of bands(piece, ux, uy, 2.2 * strip, .16 * strip)) for (const plot of bands(strips, -uy, ux, 3.2 * strip, .1 * strip)) sow('irrigated', plot, land); }
		// Closes: a furlong halved, and halved again where it is large, each cut leaning as a hedge does. A close's outline is its hedge.
		else for (const plot of closes(piece, `${seed}:closes`, .3 * spacing * spacing)) sow('close', shrunk(plot, .94), land);
	}
	// Trees thin out from wood to field: many on the rough ground and the grazing beside a wood, fewer a furlong on, a few anywhere
	// on ground nobody ploughs. A wood itself is the cover the ground already has, and is drawn as that.
	const away = edgeDistance(urban.builtUp, W, H, spacing), reachKm = WOODLAND.reach * spacing;
	const hops = new Int8Array(cells).fill(-1), spread: number[] = []; for (let k = 0; k < cells; k++) if (use[k] === WOOD) { hops[k] = 0; spread.push(k); }
	for (let i = 0; i < spread.length; i++) { const k = spread[i]!; if (hops[k]! < 3) for (const m of beside[k]!) if (hops[m]! < 0 && use[m]! >= GARDEN) { hops[m] = hops[k]! + 1; spread.push(m); } }
	let stood = 0;
	for (let k = 0; k < cells && stood < TREES.scattered; k++) {
		const kind = use[k]!, pieces = ground[k]!; if ((kind !== ROUGH || art) && kind !== PASTURE && kind !== MEADOW || !pieces.length) continue;
		const near = hops[k]!, draw = random(`${made.stem}:trees:${k}`), open = kind === ROUGH ? 1 : .45, wanted = (near === 1 ? 6 : near === 2 ? 3 : near === 3 ? 1.5 : .7) * open, count = Math.floor(wanted) + (draw() < wanted % 1 ? 1 : 0);
		for (let n = 0; n < count && stood < TREES.scattered; n++) { const piece = pieces[Math.floor(draw() * pieces.length)]!, a = piece[Math.floor(draw() * piece.length)]!, b = piece[Math.floor(draw() * piece.length)]!, c = piece[Math.floor(draw() * piece.length)]!, s = draw(), t = draw() * (1 - s), x = a[0] * (1 - s - t) + b[0] * s + c[0] * t, y = a[1] * (1 - s - t) + b[1] * s + c[1] * t, site = g.siteAt(x, y), large = draw() < .45;
			if (g.wetSite(site) || !g.open(site)) continue; if (art) fieldTrees.push([x * 1000, y * 1000, (large ? 4.4 : 2.8) + draw() * 1.6]); else paths[large ? 'tree' : 'tree-2'] += dot(x, y); stood++; }
	}
	// Woods close about the City are drawn tree by tree: the stored woodland's own furlongs, nearest first, a jittered stand
	// on each piece of its ground. Farther woods keep the terrain's canopy ink; nothing is placed on fields, water or streets.
	const fromTown = new Int8Array(cells).fill(-1), queue: number[] = []; for (let k = 0; k < cells; k++) if (use[k] === TOWN) { fromTown[k] = 0; queue.push(k); }
	for (let i = 0; i < queue.length; i++) { const k = queue[i]!; if (fromTown[k]! < WOODLAND.reach) for (const m of beside[k]!) if (fromTown[m]! < 0) { fromTown[m] = fromTown[k]! + 1; queue.push(m); } }
	const woods: number[] = [], stand = WOODLAND.spacing; let stands = 0;
	// Clearing round a town is never complete: groves where the ground was forest, thinly elsewhere, in clumps.
	const lattice = new Map<string, number>(), clumpAt = (x: number, y: number): number => { const fx = x / GROVES.clump, fy = y / GROVES.clump, i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
		const v = (a: number, b: number) => { const key = a + ':' + b; let held = lattice.get(key); if (held === undefined) { held = random(`${made.stem}:grove:${key}`)(); lattice.set(key, held); } return held; };
		const n = (v(i, j) * (1 - tx) + v(i + 1, j) * tx) * (1 - ty) + (v(i, j + 1) * (1 - tx) + v(i + 1, j + 1) * tx) * ty; return Math.max(0, Math.min(1, (n - .42) * 2.4)); };
	const built = urban.builtUp.map(a => { const outer = a.outer.map(([x, y]): Km => [x * W, y * H]), xs = outer.map(p => p[0]), ys = outer.map(p => p[1]);
		return { box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as [number, number, number, number], outer: ringContains(outer), holes: a.holes.map(h => ringContains(h.map(([x, y]): Km => [x * W, y * H]))) }; });
	const onBuilt = (x: number, y: number) => built.some(b => x >= b.box[0] && x <= b.box[2] && y >= b.box[1] && y <= b.box[3] && b.outer([x, y]) && !b.holes.some(h => h([x, y])));
	const lanes = new Map<string, number[][]>(), cellOf = (x: number, y: number) => `${Math.floor(x / .05)},${Math.floor(y / .05)}`;
	const lay = (a: Km, b: Km) => { for (let gx = Math.floor(Math.min(a[0], b[0]) / .05) - 1; gx <= Math.floor(Math.max(a[0], b[0]) / .05) + 1; gx++) for (let gy = Math.floor(Math.min(a[1], b[1]) / .05) - 1; gy <= Math.floor(Math.max(a[1], b[1]) / .05) + 1; gy++) { const key = gx + ',' + gy; (lanes.get(key) ?? lanes.set(key, []).get(key)!).push([a[0], a[1], b[0], b[1]]); } };
	const spotKm = (n: number): Km => [urban.points[n * 2]! * W, urban.points[n * 2 + 1]! * H];
	for (const list of [urban.ways.street, urban.ways.lane, urban.ways.rural]) for (let i = 0; i + 1 < list.length; i += 2) lay(spotKm(list[i]!), spotKm(list[i + 1]!));
	for (const s of urban.streets) for (let i = 0; i + 1 < s.nodes.length; i++) lay(spotKm(s.nodes[i]!), spotKm(s.nodes[i + 1]!));
	// River beds and their banks are no place for a grove. The ground's nominal width is narrower than the drawn channel, so
	// groves keep a wider margin.
	const beds: number[][] = []; for (const river of g.rivers) for (let i = 0; i + 1 < river.points.length; i++) beds.push([...river.points[i]!, ...river.points[i + 1]!, river.half * 1.8 + .006]);
	const bedCells = new Map<string, number[][]>(); for (const b of beds) { const r = b[4]!; for (let gx = Math.floor((Math.min(b[0]!, b[2]!) - r) / .05); gx <= Math.floor((Math.max(b[0]!, b[2]!) + r) / .05); gx++) for (let gy = Math.floor((Math.min(b[1]!, b[3]!) - r) / .05); gy <= Math.floor((Math.max(b[1]!, b[3]!) + r) / .05); gy++) { const key = gx + ',' + gy; (bedCells.get(key) ?? bedCells.set(key, []).get(key)!).push(b); } }
	const offBeds = (x: number, y: number) => !(bedCells.get(cellOf(x, y)) ?? []).some(([ax, ay, bx, by, r]) => { const ex = bx! - ax!, ey = by! - ay!, t = Math.max(0, Math.min(1, ((x - ax!) * ex + (y - ay!) * ey) / (ex * ex + ey * ey || 1))); return Math.hypot(x - ax! - t * ex, y - ay! - t * ey) < r!; });
	const offWays = (x: number, y: number) => !(lanes.get(cellOf(x, y)) ?? []).some(([ax, ay, bx, by]) => { const ex = bx! - ax!, ey = by! - ay!, t = Math.max(0, Math.min(1, ((x - ax!) * ex + (y - ay!) * ey) / (ex * ex + ey * ey || 1))); return Math.hypot(x - ax! - t * ex, y - ay! - t * ey) < GROVES.margin + .004; });
	const clear = (x: number, y: number) => { const m = GROVES.margin; return !onBuilt(x, y) && !onBuilt(x + m, y) && !onBuilt(x - m, y) && !onBuilt(x, y + m) && !onBuilt(x, y - m); };
	for (const k of queue) {
		if (art || (use[k] !== ROUGH && use[k] !== TOWN) || woods.length / 4 >= WOODLAND.most) continue;
		if (++stands % 4 === 0) yield;
		const draw = random(`${made.stem}:groves:${k}`), town = use[k] === TOWN, pieces = town ? [mesh.rings[k]!.map((n): Km => [mesh.x[n]!, mesh.y[n]!])] : ground[k]!;
		for (const piece of pieces) {
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of piece) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
			const inPiece = ringContains(piece);
			for (let y = y0 + stand / 2; y < y1; y += stand) for (let x = x0 + stand / 2; x < x1; x += stand) {
				const px = x + (draw() - .5) * stand * .9, py = y + (draw() - .5) * stand * .9, r = .0026 + draw() * .0022, tone = Math.floor(draw() * 3), roll = draw();
				const site = g.siteAt(px, py), cover = g.cover(site), keep = cover === 'beach' ? 0 : (cover === 'forest' ? GROVES.forest : GROVES.open) * clumpAt(px, py);
				if (roll > keep || !inPiece([px, py]) || g.wetSite(site) || g.wet(px, py) || !offWays(px, py) || !offBeds(px, py) || town && !clear(px, py)) continue;
				woods.push(px * 1000, py * 1000, r * 1000, tone); if (woods.length / 4 >= WOODLAND.most) break;
			}
		}
	}
	// A wood's crowns thin with distance from the town's edge, tree by tree rather than furlong by furlong, and give way to the
	// terrain's canopy ink by `WOODLAND.reach` furlongs, their last edge ragged with the grove noise: no furlong's outline shows.
	// Where a wood meets open ground its edge frays: crowns stand back from that side by up to `WOODLAND.fray` km as the grove noise
	// wanders, and run to it elsewhere. A side shared with more of the wood is no edge.
	const open = (piece: readonly Km[]): number[] => { const sides: number[] = []; let twice = 0; for (let i = 0; i < piece.length; i++) { const a = piece[i]!, b = piece[(i + 1) % piece.length]!; twice += a[0] * b[1] - b[0] * a[1]; }
		for (let i = 0; i < piece.length; i++) { const a = piece[i]!, b = piece[(i + 1) % piece.length]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, s = twice > 0 ? 1 : -1, x = (a[0] + b[0]) / 2 + (b[1] - a[1]) / l * s * .006, y = (a[1] + b[1]) / 2 - (b[0] - a[0]) / l * s * .006, f = made.faceAt(x, y); if (x < 0 || y < 0 || x > W || y > H || f < 0 || use[f] !== WOOD) sides.push(i); }
		return sides; };
	const frayed = (piece: readonly Km[], sides: readonly number[], x: number, y: number): boolean => { let least = Infinity; for (const i of sides) { const a = piece[i]!, b = piece[(i + 1) % piece.length]!, ex = b[0] - a[0], ey = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey || 1))); least = Math.min(least, Math.hypot(x - a[0] - t * ex, y - a[1] - t * ey)); }
		return least < WOODLAND.fray * clumpAt(x * 1.7 + 7, y * 1.7); };
	const thinning = (x: number, y: number): number => { const t = away(x, y) / reachKm + (clumpAt(x * 3.1, y * 3.1) - .5) * .22; return t <= .3 ? .92 : t >= 1 ? 0 : .92 * (1 - smooth((t - .3) / .7)); };
	for (const k of queue) {
		if (art || use[k] !== WOOD || woods.length / 4 >= WOODLAND.most) continue;
		if (++stands % 4 === 0) yield;
		const draw = random(`${made.stem}:woodland:${k}`);
		for (const piece of ground[k]!) {
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of piece) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
			const inPiece = ringContains(piece), sides = open(piece);
			for (let y = y0 + stand / 2; y < y1; y += stand) for (let x = x0 + stand / 2; x < x1; x += stand) {
				const px = x + (draw() - .5) * stand * .9, py = y + (draw() - .5) * stand * .9, r = .0028 + draw() * .0022, tone = Math.floor(draw() * 3);
				if (draw() > thinning(px, py) || !inPiece([px, py]) || sides.length && frayed(piece, sides, px, py)) continue;
				const site = g.siteAt(px, py); if (g.wetSite(site) || !offBeds(px, py)) continue;
				// A wood's crowns stand on its forest cover, so its edge is the ground's own; elsewhere in the furlong a few stand in clumps.
				if (g.cover(site) !== 'forest' && draw() > GROVES.open * 2 * clumpAt(px, py)) continue;
				woods.push(px * 1000, py * 1000, r * 1000, tone); if (woods.length / 4 >= WOODLAND.most) break;
			}
		}
	}
	// Rural roads, fords, hamlets and farmsteads are the layer's own (`maps-city-rural.ts`): drawn where they are stored.
	const spot = (n: number): Km => [urban.points[n * 2]! * W, urban.points[n * 2 + 1]! * H], rural = urban.ways.rural;
	for (let i = 0; i + 1 < rural.length; i += 2) paths.lane += `M${point(spot(rural[i]!))}L${point(spot(rural[i + 1]!))}`;
	for (const ford of urban.fords) paths.ford += `M${point(spot(ford.nodes[0]))}L${point(spot(ford.nodes[1]))}`;
	// Hamlets and farmsteads are built about their stored places by the engine that builds the town's houses: placed by their own
	// identity, along the ways that meet there, on dry ground clear of every way, of the town and of one another. From afar each
	// dwelling is a mark large enough to be seen on the whole frame; `RURAL_NEAR` pixels per metre on, the buildings themselves are drawn.
	const wayRoom = (x: number, y: number): number => { let least = Infinity; for (const [ax, ay, bx, by] of lanes.get(cellOf(x, y)) ?? []) { const ex = bx! - ax!, ey = by! - ay!, t = Math.max(0, Math.min(1, ((x - ax!) * ex + (y - ay!) * ey) / (ex * ex + ey * ey || 1))); least = Math.min(least, Math.hypot(x - ax! - t * ex, y - ay! - t * ey)); } return least; };
	const buildable = (x: number, y: number) => x > 0 && y > 0 && x < W && y < H && wayRoom(x, y) >= .0065 && offBeds(x, y) && !onBuilt(x, y) && !g.wetSite(g.siteAt(x, y));
	const meeting = (node: number): [number, number][] => { const here = spot(node), out: [number, number][] = [], to = (n: number) => { const p = spot(n), l = Math.hypot(p[0] - here[0], p[1] - here[1]); if (l > 1e-6) out.push([(p[0] - here[0]) / l, (p[1] - here[1]) / l]); };
		for (let i = 0; i + 1 < rural.length; i += 2) { if (rural[i] === node) to(rural[i + 1]!); else if (rural[i + 1] === node) to(rural[i]!); } for (const s of urban.streets) s.nodes.forEach((n, i) => { if (n === node) { if (i) to(s.nodes[i - 1]!); if (i + 1 < s.nodes.length) to(s.nodes[i + 1]!); } }); return out; };
	const sited = (kind: 'hamlet' | 'farm') => (site: { node: number }) => { const [x, y] = spot(site.node); return { kind, x: x * 1000, y: y * 1000, dirs: meeting(site.node) }; };
	const sites = [...urban.hamlets.map(sited('hamlet')), ...urban.farmsteads.map(sited('farm'))], theme = themeOf(doc.generator.v2!.settlement?.profile), themed = theme === 'european' ? {} : { theme }, rustic = sites.length ? homesteadFabric({ ...themed, seed: fieldSeed(made.stem, 0), sites, prosperity: ['poor', 'modest', 'comfortable', 'wealthy'].indexOf(doc.generator.v2!.settlement!.profile.prosperity), climate: env.temperature, clear: (x, y) => buildable(x / 1000, y / 1000) }) : null;
	const house = Math.max(.008, H * .0024), homes: [number, number, number][] = [];
	for (const [mx, my, ux, uy, hu, hv, site] of rustic?.homes ?? []) { const x = mx / 1000, y = my / 1000; homes.push([x, y, .012]);
		const mark = (scale: number) => ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([p, q]): Km => [x + (ux * hu * p - uy * hv * q) * scale / 1000, y + (uy * hu * p + ux * hv * q) * scale / 1000]), wide = mark(Math.max(1, house * 1000 / hu));
		paths[sites[site]!.kind] += whole(wide.every(([px, py]) => offBeds(px, py) && !g.wetSite(g.siteAt(px, py))) ? wide : mark(1)); }
	// Close up, the grazing near the town is fenced, a farmstead keeps a paddock beside its house and a hamlet now and then one more,
	// and rough grass and grazing show a few stones and tufts. Nearest the town first, at most `PASTORAL` of each over the frame.
	const enclosures: Km[][] = []; let fences = '', posts = '', paddocks = '', rocks = '', shades = '', lights = '', tufts = ''; const stones = { rocks: 0, tufts: 0, posts: 0 };
	// A run of fence with a post every `PASTORAL.post` km, and on a long run a gap for a gate.
	const fence = (a: Km, b: Km, draw: () => number): void => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < .004) return; const gate = l > .03 ? [.25 + draw() * .5, .004 / l] : null;
		const at = (t: number): Km => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
		for (const [t0, t1] of gate ? [[0, gate[0]! - gate[1]!], [gate[0]! + gate[1]!, 1]] : [[0, 1]]) { fences += `M${point(at(t0!))}L${point(at(t1!))}`; for (let t = t0!; t <= t1! + 1e-9 && stones.posts < PASTORAL.posts; t += PASTORAL.post / l) { posts += dot(...at(t)); stones.posts++; } } };
	const paddock = (x: number, y: number, turn: number, a: number, b: number): boolean => { const c = Math.cos(turn), s = Math.sin(turn), ring = ([[-a, -b], [a, -b], [a, b], [-a, b]] as const).map(([u, v]): Km => [x + u * c - v * s, y + u * s + v * c]);
		if (ring.some(([px, py]) => onBuilt(px, py) || g.wetSite(g.siteAt(px, py)) || !offWays(px, py)) || !offWays(x, y) || homes.some(([hx, hy, r]) => Math.hypot(hx - x, hy - y) < r + Math.hypot(a, b))) return false; paddocks += whole(ring); enclosures.push(ring.map((p): Km => [p[0] * 1000, p[1] * 1000])); ring.forEach((p, i) => fence(p, ring[(i + 1) % 4]!, () => .5)); return true; };
	for (const k of queue) {
		if (use[k] !== PASTURE && (use[k] !== ROUGH || art) && use[k] !== MEADOW) continue;
		const draw = random(`${made.stem}:pastoral:${k}`);
		// Grazing near the town is fenced along some of its sides, not all: a fence is a run along the ground, never an outline.
		if (use[k] === PASTURE && fromTown[k]! <= 3) { const ring = mesh.rings[k]!.map((n): Km => [mesh.x[n]!, mesh.y[n]!]), held = standBack(ring, ring, way);
			if (held && Math.abs(areaOf(held)) >= least) held.forEach((p, i) => { if (draw() < .45) for (const [a, b] of stretches(p, held[(i + 1) % held.length]!, ground[k]!)) fence(a, b, draw); }); }
		for (const piece of ground[k]!) { const size = Math.abs(areaOf(piece)), rough = use[k] === ROUGH ? 1 : .5, many = (n: number) => Math.floor(n) + (draw() < n % 1 ? 1 : 0);
			const spot = (): Km | null => { const a = piece[Math.floor(draw() * piece.length)]!, b = piece[Math.floor(draw() * piece.length)]!, c = piece[Math.floor(draw() * piece.length)]!, s = draw(), t = draw() * (1 - s), x = a[0] * (1 - s - t) + b[0] * s + c[0] * t, y = a[1] * (1 - s - t) + b[1] * s + c[1] * t, site = g.siteAt(x, y); return g.wetSite(site) || !offWays(x, y) || !offBeds(x, y) ? null : [x, y]; };
			for (let n = many(size * PASTORAL.rocksPerKm2 * rough); n > 0 && stones.rocks < PASTORAL.rocks; n--) { const at = spot(); if (!at) continue;
				for (let m = 0, cluster = 1 + Math.floor(draw() * 3); m < cluster; m++) { const x = at[0] + (draw() - .5) * .0035 * m, y = at[1] + (draw() - .5) * .0035 * m; shades += dot(x + .00035, y + .00035); rocks += dot(x, y); lights += dot(x - .00032, y - .00032); stones.rocks++; } }
			for (let n = many(size * PASTORAL.tuftsPerKm2 * rough); n > 0 && stones.tufts < PASTORAL.tufts; n--) { const at = spot(); if (!at) continue; const [x, y] = at, l = .0011 + draw() * .0006;
				tufts += `M${point([x - l * .8, y - l * .75])}L${point([x, y])}L${point([x - l * .15, y - l * 1.1])}M${point([x, y])}L${point([x + l * .3, y - l])}M${point([x, y])}L${point([x + l * .85, y - l * .6])}`; stones.tufts++; } }
	}
	// A paddock is tried on a few sides of its house and left out where none is clear of ways, water and the town.
	const yard = (x: number, y: number, draw: () => number, near: number, size: number): void => { const a0 = draw() * Math.PI * 2, d = house * (near + draw() * 1.5), turn = draw() * Math.PI, u = house * (size + draw()), v = house * (size * .7 + draw() * .6);
		for (let tries = 0; tries < 4; tries++) { const a = a0 + tries * Math.PI / 2; if (paddock(x + Math.cos(a) * d, y + Math.sin(a) * d, turn, u, v)) return; } };
	for (const site of urban.farmsteads) yard(...spot(site.node), random(`${made.stem}:${site.id}:paddock`), 4.2, 1.6);
	for (const site of urban.hamlets) { const draw = random(`${made.stem}:${site.id}:paddock`); if (draw() >= .45) yard(...spot(site.node), draw, 6.5, 1.8); }
	const out: PhysicalPath[] = [], add = (kind: string, path: string, label: string, width?: number, from?: number, to = Infinity) => { if (path) out.push({ layer: 'urban', kind, path, label, ...(to < Infinity ? { fillRule: 'nonzero' as const } : {}), ...(width ? { width } : {}), ...(from || to < Infinity ? { range: [(from ?? 0) * H * 1000, to * H * 1000] as [number, number] } : {}) }); };
	// A tree is drawn as wide as its crown, and never so fine that a wide frame loses it.
	const crown = (metres: number) => Math.max(H * .0019 * metres / 9, metres / 1000) / H;
	add('cleared', paths.cleared, 'Cleared land'); add('zone-arable', paths['zone-arable'], 'Arable land'); add('zone-garden', paths['zone-garden'], 'Gardens and orchards');
	add('pasture', paths.pasture, 'Pasture'); add('meadow', paths.meadow, 'Meadow'); add('fallow', paths.fallow, 'Fallow'); add('field', paths.field, 'Open fields'); add('field-2', paths['field-2'], 'Open fields');
	add('close', paths.close, 'Enclosed fields'); add('irrigated', paths.irrigated, 'Irrigated plots'); add('terrace', paths.terrace, 'Terraces'); add('garden', paths.garden, 'Gardens'); add('orchard', paths.orchard, 'Orchards');
	add('field-edge', paths['field-edge'], 'Fields'); add('close-edge', paths['close-edge'], 'Enclosed fields');
	add('orchard-tree', paths['orchard-tree'], 'Orchards', .34 * strip / H); add('tree-2', paths['tree-2'], 'Trees', crown(6)); add('tree', paths.tree, 'Trees', crown(9));
	add('paddock', paddocks, 'Paddock', undefined, PASTORAL.from); add('fence', fences, 'Fence', .00035 / H, PASTORAL.from); add('fence-post', posts, 'Fence', .0007 / H, PASTORAL.stones);
	add('tuft', tufts, 'Rough grass', .00016 / H, PASTORAL.stones); add('field-stone-shade', shades, 'Stones', .0019 / H, PASTORAL.stones); add('field-stone', rocks, 'Stones', .0016 / H, PASTORAL.stones); add('field-stone-light', lights, 'Stones', .0007 / H, PASTORAL.stones);
	add('rural-road', paths.lane, 'Rural road', .0018); add('ford', paths.ford, 'Ford', .003); add('farm', paths.farm, 'Farmstead', undefined, undefined, RURAL_NEAR); add('hamlet', paths.hamlet, 'Hamlet', undefined, undefined, RURAL_NEAR);
	if (WHOLE_CITY_THEMES.has(theme)) for (const p of out) if (p.kind === 'farm' || p.kind === 'hamlet') p.surface = theme;
	if (rustic?.homes.length) { const F = rustic.fabric; out.push(...fabricRows(F, fabricChunks(F, WOODLAND.chunk), { widthKm: W, heightKm: H }, 'urban', [0, 1, 2, 3], [RURAL_NEAR, Infinity])); }
	// From afar the woods are the terrain's canopy ink, as every wood beyond them is: their crowns fade in between `WOODLAND.fade`
	// pixels per metre as they become trees one can see, so no stand reads as a patch of another texture at a whole-City view.
	if (woods.length) { const F = treeFabric(Float32Array.from(woods)); out.push(...fabricRows(F, fabricChunks(F, WOODLAND.chunk), { widthKm: W, heightKm: H }, 'urban', [1, 3], [WOODLAND.fade[0], Infinity], [...WOODLAND.fade])); }
	// The ground cartography: its broad tones beneath the fields, its trees and other marks over them, and all of it beneath the City.
	if (art) { let loose = 0; for (let k = 0; k < cells; k++) if (use[k] === ROUGH || use[k] === TOWN) loose += made.km2[k]! * 1e6; else if (use[k] === WOOD) loose += made.km2[k]! * .35e6;
		const { tones, marks } = groundArtRows(yield* groundArtSteps({ urban, g, W, H, stem: made.stem, faceAt: (x, y) => made.faceAt(x, y), use, loose, rivers: drawnRivers(doc).map(r => ({ points: r.points.map((p): Km => [p[0] * W, p[1] * H]), half: r.half * H, stream: false })), homes: homes.map(([x, y]): Km => [x * 1000, y * 1000]), enclosures, trees: fieldTrees, orchard: orchardTrees }), W, H); return [...tones, ...out, ...marks]; }
	return out;
}
