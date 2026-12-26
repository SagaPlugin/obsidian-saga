import { decodeInfluenceGroup, influenceGrids, INFLUENCE_COLUMNS, INFLUENCE_CELLS, INFLUENCE_GROUPS, INFLUENCE_ROWS, INFLUENCE_STRENGTHS, type InfluenceDrawing, type InfluenceGroup } from './maps-influence';
import type { MapPoint } from '../maps-model';
import { random } from '../maps-primitives';
import { fbm } from '../landscape/maps-v2-fields';
import { parallelScale, worldLatitude, WORLD_POLAR_LAND } from '../landscape/maps-world-projection';
import type { SimulationMesh } from '../landscape/maps-v2-mesh';

/** What a drawing asks of generation, read once per generation job and dropped with it. Everything here is integer arithmetic over the
 * grid and draws from no seed stream of an ordinary map: a Mountains spine's wander has a stream of its own. */
const STRENGTH_WEIGHT: readonly number[] = [.5, .75, 1];
/** The grid is a soft guide, so a painted edge fades over a few cells instead of becoming a cliff or a straight coast. */
const BLUR_CELLS = 2;
/** The fewest grid cells of Mountains that ask for a range: a stray dab asks for nothing. */
const MINIMUM_RANGE_CELLS = 24;
/** A cell's tool index and strength weight, or null for neutral. */
export function influenceCellBrush(value: number): { tool: number; weight: number } | null {
	if (!value) return null; const v = value - 1, per = INFLUENCE_STRENGTHS.length; return { tool: Math.floor(v / per), weight: STRENGTH_WEIGHT[v % per]! };
}
const toolIndex = (group: InfluenceGroup, tool: string) => (INFLUENCE_GROUPS[group] as readonly string[]).indexOf(tool);
const gridCellAt = ([x, y]: MapPoint) => Math.max(0, Math.min(INFLUENCE_ROWS - 1, Math.floor(y * INFLUENCE_ROWS))) * INFLUENCE_COLUMNS + Math.max(0, Math.min(INFLUENCE_COLUMNS - 1, Math.floor(x * INFLUENCE_COLUMNS)));
/** A signed field over the grid, blurred with two integer box passes so that it never depends on floating-point order. */
function signedField(cells: Uint8Array, signOf: (tool: number) => number): (p: MapPoint) => number {
	let field = new Int32Array(INFLUENCE_CELLS);
	for (let i = 0; i < INFLUENCE_CELLS; i++) { const brush = influenceCellBrush(cells[i]!); if (brush) field[i] = Math.round(signOf(brush.tool) * brush.weight * 1000); }
	const next = new Int32Array(INFLUENCE_CELLS), side = BLUR_CELLS * 2 + 1;
	for (let y = 0; y < INFLUENCE_ROWS; y++) for (let x = 0; x < INFLUENCE_COLUMNS; x++) { let sum = 0; for (let k = -BLUR_CELLS; k <= BLUR_CELLS; k++) sum += field[y * INFLUENCE_COLUMNS + Math.max(0, Math.min(INFLUENCE_COLUMNS - 1, x + k))]!; next[y * INFLUENCE_COLUMNS + x] = Math.trunc(sum / side); }
	field = next.slice();
	for (let y = 0; y < INFLUENCE_ROWS; y++) for (let x = 0; x < INFLUENCE_COLUMNS; x++) { let sum = 0; for (let k = -BLUR_CELLS; k <= BLUR_CELLS; k++) sum += field[Math.max(0, Math.min(INFLUENCE_ROWS - 1, y + k)) * INFLUENCE_COLUMNS + x]!; next[y * INFLUENCE_COLUMNS + x] = Math.trunc(sum / side); }
	return ([x, y]) => next[Math.max(0, Math.min(INFLUENCE_ROWS - 1, Math.floor(y * INFLUENCE_ROWS))) * INFLUENCE_COLUMNS + Math.max(0, Math.min(INFLUENCE_COLUMNS - 1, Math.floor(x * INFLUENCE_COLUMNS)))]! / 1000;
}
/** Connected groups of cells that satisfy `test`, largest first; the first cell breaks a tie. */
export function gridComponents(cells: Uint8Array, test: (value: number) => boolean): number[][] {
	const seen = new Uint8Array(INFLUENCE_CELLS), groups: number[][] = [];
	for (let start = 0; start < INFLUENCE_CELLS; start++) {
		if (seen[start] || !test(cells[start]!)) continue;
		const group = [start]; seen[start] = 1;
		for (let k = 0; k < group.length; k++) { const i = group[k]!, x = i % INFLUENCE_COLUMNS, y = (i - x) / INFLUENCE_COLUMNS;
			for (const j of [x > 0 ? i - 1 : -1, x < INFLUENCE_COLUMNS - 1 ? i + 1 : -1, y > 0 ? i - INFLUENCE_COLUMNS : -1, y < INFLUENCE_ROWS - 1 ? i + INFLUENCE_COLUMNS : -1]) if (j >= 0 && !seen[j] && test(cells[j]!)) { seen[j] = 1; group.push(j); } }
		groups.push(group);
	}
	return groups.sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}
const cellCentre = (i: number): MapPoint => { const x = i % INFLUENCE_COLUMNS; return [(x + .5) / INFLUENCE_COLUMNS, ((i - x) / INFLUENCE_COLUMNS + .5) / INFLUENCE_ROWS]; };
/** One connected Mountains area: its centreline in frame coordinates, in bins along its longest axis so a curved stroke keeps its curve, and how strongly it was painted. */
export interface PaintedRange { line: MapPoint[]; weight: number; cells: number; }
function paintedRanges(cells: Uint8Array, aspect: number): PaintedRange[] {
	const mountain = toolIndex('relief', 'mountains');
	return gridComponents(cells, value => influenceCellBrush(value)?.tool === mountain).filter(group => group.length >= MINIMUM_RANGE_CELLS).map(group => {
		const points = group.map(cellCentre), cx = points.reduce((sum, p) => sum + p[0] * aspect, 0) / points.length, cy = points.reduce((sum, p) => sum + p[1], 0) / points.length;
		let xx = 0, xy = 0, yy = 0; for (const [x, y] of points) { const dx = x * aspect - cx, dy = y - cy; xx += dx * dx; xy += dx * dy; yy += dy * dy; }
		const angle = Math.atan2(2 * xy, xx - yy) / 2, ux = Math.cos(angle), uy = Math.sin(angle), along = points.map(([x, y]) => (x * aspect - cx) * ux + (y - cy) * uy), low = Math.min(...along), high = Math.max(...along);
		const bins = Math.max(2, Math.min(9, Math.round((high - low) / .05))), sums = Array.from({ length: bins }, () => ({ x: 0, y: 0, n: 0 }));
		points.forEach(([x, y], k) => { const bin = sums[Math.min(bins - 1, Math.floor((along[k]! - low) / (high - low || 1) * bins))]!; bin.x += x; bin.y += y; bin.n++; });
		return { line: sums.filter(bin => bin.n).map((bin): MapPoint => [bin.x / bin.n, bin.y / bin.n]), weight: group.reduce((sum, i) => sum + influenceCellBrush(cells[i]!)!.weight, 0) / group.length, cells: group.length };
	}).filter(range => range.line.length >= 2);
}
const smooth = (low: number, high: number, v: number) => { const t = Math.max(0, Math.min(1, (v - low) / (high - low))); return t * t * (3 - 2 * t); };
/** Land painted under this share of the frame adds to the map; over the larger, it says where the land is. A headland dabbed onto a coast must not take away the coast. */
const DEFINES_LAND = [.08, .2] as const;
/** How far beyond painted ground the coast may wander before it is held back, in map heights. */
const HOLD_MARGIN = [.01, .045] as const;
/** A two-pass chamfer in physical distance from each cell at 0, carrying the nearest such cell's weight. */
function chamfer(distance: Float64Array, weight: Float64Array | null, aspect: number): void {
	const dx = aspect / INFLUENCE_COLUMNS, dy = 1 / INFLUENCE_ROWS, dd = Math.hypot(dx, dy), steps: readonly (readonly [number, number, number])[] = [[-1, 0, dx], [0, -1, dy], [-1, -1, dd], [1, -1, dd]];
	const relax = (x: number, y: number, sign: number) => { const i = y * INFLUENCE_COLUMNS + x; for (const [ox, oy, cost] of steps) { const nx = x + ox * sign, ny = y + oy * sign; if (nx < 0 || ny < 0 || nx >= INFLUENCE_COLUMNS || ny >= INFLUENCE_ROWS) continue; const j = ny * INFLUENCE_COLUMNS + nx; if (distance[j]! + cost < distance[i]!) { distance[i] = distance[j]! + cost; if (weight) weight[i] = weight[j]!; } } };
	for (let y = 0; y < INFLUENCE_ROWS; y++) for (let x = 0; x < INFLUENCE_COLUMNS; x++) relax(x, y, 1);
	for (let y = INFLUENCE_ROWS - 1; y >= 0; y--) for (let x = INFLUENCE_COLUMNS - 1; x >= 0; x--) relax(x, y, -1);
}
/** How firmly unpainted ground is kept out: 0 beside anything painted, up to 1 beyond the margin of broad Strong painting. Gentle painting holds little: strength squared. */
function landHold(land: Uint8Array | null, others: readonly (Uint8Array | null)[], aspect: number, seaTool: number): (p: MapPoint) => number {
	const weight = new Float64Array(INFLUENCE_CELLS), distance = new Float64Array(INFLUENCE_CELLS).fill(Infinity); let landCells = 0;
	for (let i = 0; i < INFLUENCE_CELLS; i++) { const own = land ? influenceCellBrush(land[i]!) : null, solid = own && own.tool !== seaTool ? own.weight : 0, held = others.reduce((most, cells) => Math.max(most, cells ? influenceCellBrush(cells[i]!)?.weight ?? 0 : 0), solid); if (held) { weight[i] = held; distance[i] = 0; } if (solid) landCells++; }
	const scale = smooth(DEFINES_LAND[0], DEFINES_LAND[1], landCells / INFLUENCE_CELLS); if (!scale) return () => 0;
	chamfer(distance, weight, aspect);
	return ([x, y]) => { const i = Math.max(0, Math.min(INFLUENCE_ROWS - 1, Math.floor(y * INFLUENCE_ROWS))) * INFLUENCE_COLUMNS + Math.max(0, Math.min(INFLUENCE_COLUMNS - 1, Math.floor(x * INFLUENCE_COLUMNS))); return scale * weight[i]! ** 2 * smooth(HOLD_MARGIN[0], HOLD_MARGIN[1], distance[i]!); };
}
/** A drawing as the physical stages read it. */
export interface InfluenceGuide { land: (p: MapPoint) => number; /** Unpainted ground kept out by broad painting, 0 to 1. */ hold: (p: MapPoint) => number; relief: (p: MapPoint) => number; /** How much a point asks to lie inside a territory; negative where it is held out. */ pull: (p: MapPoint) => number; ranges: PaintedRange[]; massif: (p: MapPoint) => number; lake: (p: MapPoint) => number; river: (p: MapPoint) => number; /** What a point's own grid cell asks of the ground: land, positive, as firmly as it was painted, including the ground a Lake brings; or sea, negative. */ ground: (p: MapPoint) => number; /** How strongly a point's own grid cell was painted with Lake or River, 0 where it wasn't. */ waterWeight: (p: MapPoint) => number; /** Ground a painted Lake surrounds. */ island: (p: MapPoint) => boolean; forest: (p: MapPoint) => number; desert: (p: MapPoint) => number; }
export function influenceGuide(drawing: InfluenceDrawing | undefined, aspect: number, fixedOutline = false): InfluenceGuide | null {
	if (drawing?.state !== 'active') return null;
	const neutral = () => 0, sea = toolIndex('land', 'sea'), lowlands = toolIndex('relief', 'lowlands'), highlands = toolIndex('relief', 'highlands'), mountain = toolIndex('relief', 'mountains');
	const landCells = drawing.land ? decodeInfluenceGroup(drawing.land) : null, reliefCells = drawing.relief ? decodeInfluenceGroup(drawing.relief) : null, waterCells = drawing.water ? decodeInfluenceGroup(drawing.water) : null, coverCells = drawing.cover ? decodeInfluenceGroup(drawing.cover) : null;
	const field = landCells ? signedField(landCells, tool => tool === sea ? -1 : 1) : neutral, hold = landHold(landCells, fixedOutline ? [] : [reliefCells, waterCells], aspect, sea);
	const lakeTool = toolIndex('water', 'lake'), riverTool = toolIndex('water', 'river'), forestTool = toolIndex('cover', 'forest'), desertTool = toolIndex('cover', 'desert');
	const lake = waterCells ? signedField(waterCells, tool => tool === lakeTool ? 1 : 0) : neutral, river = waterCells ? signedField(waterCells, tool => tool === riverTool ? 1 : 0) : neutral;
	// A lake needs ground to stand on and a shore beyond its paint at any detail, so this is measured from the paint rather than read from the blur, which ends about a mesh cell out.
	const fromLake = new Float64Array(!fixedOutline && waterCells ? INFLUENCE_CELLS : 0).fill(Infinity); if (fromLake.length && waterCells) { let any = false; for (let i = 0; i < INFLUENCE_CELLS; i++) if (influenceCellBrush(waterCells[i]!)?.tool === lakeTool) { fromLake[i] = 0; any = true; } if (any) chamfer(fromLake, null, aspect); }
	const lakeGround = (p: MapPoint) => fromLake.length ? 1 - smooth(LAKE_SHORE_GROUND[0], LAKE_SHORE_GROUND[1], fromLake[gridCellAt(p)]!) : 0;
	// The coast field reads the hold more strongly than paint: inland ground far from any coast has further to fall. Sea painted there keeps it sea. A fixed outline's coast reads Land alone.
	const land = (p: MapPoint) => { const own = field(p); return own - hold(p) * INFLUENCE_HOLD + (own >= 0 ? lakeGround(p) * INFLUENCE_LAKE_GROUND : 0); };
	const relief = reliefCells ? signedField(reliefCells, tool => tool === highlands ? 1 : tool === lowlands ? -1 : 0) : neutral, massif = reliefCells ? signedField(reliefCells, tool => tool === mountain ? 1 : 0) : neutral, asked = reliefCells ? signedField(reliefCells, () => 1) : neutral;
	const waterWeight = (p: MapPoint) => waterCells ? influenceCellBrush(waterCells[gridCellAt(p)]!)?.weight ?? 0 : 0;
	// Ground a Lake was painted around. The blur would close a small hole, and this must stay an island.
	const enclosed = new Uint8Array(waterCells ? INFLUENCE_CELLS : 0);
	if (waterCells) for (const group of gridComponents(waterCells, value => influenceCellBrush(value)?.tool !== lakeTool)) if (!group.some(i => { const x = i % INFLUENCE_COLUMNS, y = (i - x) / INFLUENCE_COLUMNS; return !x || !y || x === INFLUENCE_COLUMNS - 1 || y === INFLUENCE_ROWS - 1; })) for (const i of group) enclosed[i] = 1;
	return { land, hold, relief, pull: p => Math.max(0, field(p), asked(p), lake(p), river(p)) - hold(p), ranges: reliefCells ? paintedRanges(reliefCells, aspect) : [], massif, lake, river, waterWeight, ground: p => { const own = landCells ? influenceCellBrush(landCells[gridCellAt(p)]!) : null; return own?.tool === sea ? -own.weight : own ? own.weight : lakeGround(p) > .5 ? 1 : 0; }, island: p => !!enclosed[gridCellAt(p)], forest: coverCells ? signedField(coverCells, tool => tool === forestTool ? 1 : 0) : neutral, desert: coverCells ? signedField(coverCells, tool => tool === desertTool ? 1 : 0) : neutral };
}
/** How far a painted Land or Sea moves the coast field, and a territory's edge. */
export const INFLUENCE_COAST = 1.1, INFLUENCE_CONTINENT_COAST = 2, INFLUENCE_FIRM_GROUND = .7, INFLUENCE_TERRITORY = .6, INFLUENCE_RELIEF = .18, INFLUENCE_HOLD = 1.45, INFLUENCE_LAKE_GROUND = 1.6;
/** Heights painted relief is drawn towards after redistribution: upland, short of a mountain, and a low plain. */
export const INFLUENCE_HIGHLAND = .36, INFLUENCE_LOWLAND = .05;
/** What `elevation` is handed for a drawing: real crest spines, which become ordinary accepted ridges, and the broad rise or fall of painted ground.
 * The recipe's largest count of ranges stays authoritative: the largest painted areas win it, and each claims one range of the recipe's own. */
export function influenceRelief(guide: InfluenceGuide, sites: readonly MapPoint[], land: readonly boolean[], maximum: number, key: string): { spines: { points: MapPoint[]; extend: [boolean, boolean]; strength: number }[]; claims: number; relief: number[]; massif: number[]; share: number } {
	const rng = random(`${key}:influence-spines`), chosen = guide.ranges.slice(0, maximum);
	const spines = chosen.map(range => ({ points: range.line.map(([x, y]): MapPoint => [Math.max(0, Math.min(1, x + (rng() - .5) * .03)), Math.max(0, Math.min(1, y + (rng() - .5) * .03))]), extend: [false, false] as [boolean, boolean], strength: .7 + .3 * range.weight }));
	const landCount = land.filter(Boolean).length, massif = sites.map(p => chosen.length ? guide.massif(p) : 0), painted = sites.filter((_, i) => land[i] && massif[i]! > .3).length;
	// Strong Mountains say where the ranges are, so the recipe adds no others beyond its minimum.
	const strong = chosen.some(range => range.weight > .9);
	return { spines, claims: strong ? Infinity : chosen.length, relief: sites.map(p => guide.relief(p)), massif, share: chosen.length && landCount ? painted / landCount * .9 : 0 };
}
/** A painted lake's edge, on the blurred field: Strong stands a little past the paint so it covers it, Gentle only on its middle. The noise makes a shore rather than a brush's circle. */
const LAKE_SHORE = .4, LAKE_SHORE_NOISE = .08;
/** How far ground is asked for around a painted Lake, in map heights: firmly to the first, fading by the second. */
const LAKE_SHORE_GROUND = [.04, .07] as const;
/** Where a painted river's corridor counts as painted, on the blurred field. */
const RIVER_EDGE = .3;
/** The frame's own margin stays context: no painted water is made there. */
const FRAME_MARGIN = .025;
/** Cells reachable inside `members` from `starts`, in hops. */
function hopsWithin(mesh: SimulationMesh, members: ReadonlySet<number>, starts: readonly number[]): Map<number, number> {
	const seen = new Map(starts.map(i => [i, 0])), queue = [...starts];
	for (let k = 0; k < queue.length; k++) { const i = queue[k]!, step = seen.get(i)! + 1; for (const j of mesh.neighbours[i]!) if (members.has(j) && !seen.has(j)) { seen.set(j, step); queue.push(j); } }
	return seen;
}
/** Connected groups of mesh cells, largest first; the first cell breaks a tie. */
function meshGroups(mesh: SimulationMesh, cells: readonly number[]): number[][] {
	const left = new Set(cells), groups: number[][] = [];
	for (const start of cells) { if (!left.has(start)) continue; const group = [...hopsWithin(mesh, left, [start]).keys()]; for (const i of group) left.delete(i); groups.push(group.sort((a, b) => a - b)); }
	return groups.sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}
/** The cheapest way across a group of cells, from `from` to `to`. */
function cheapestWay(mesh: SimulationMesh, members: ReadonlySet<number>, cost: (i: number) => number, from: number, to: number): number[] {
	const spent = new Map([[from, 0]]), previous = new Map<number, number>(), heap: [number, number][] = [[0, from]];
	const push = (item: [number, number]) => { let k = heap.length; heap.push(item); while (k > 0) { const up = (k - 1) >> 1; if (heap[up]![0] <= item[0]) break; heap[k] = heap[up]!; k = up; } heap[k] = item; };
	const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let k = 0; for (;;) { let c = k * 2 + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1]![0] < heap[c]![0]) c++; if (heap[c]![0] >= last[0]) break; heap[k] = heap[c]!; k = c; } heap[k] = last; } return first; };
	while (heap.length) { const [at, i] = pop(); if (i === to) break; if (at > spent.get(i)!) continue; for (const j of mesh.neighbours[i]!) if (members.has(j)) { const next = at + cost(j); if (next < (spent.get(j) ?? Infinity)) { spent.set(j, next); previous.set(j, i); push([next, j]); } } }
	const way = [to]; for (let at = to; at !== from; at = previous.get(at)!) way.push(previous.get(at)!); return way.reverse();
}
/** One painted line of a river: its cells in order. `joins` means its last cell lies on an earlier course, so that end is downstream; otherwise the ground decides. */
export interface DrawnCourse { cells: number[]; joins: boolean; weight: number; }
/** A filled River shape's lines: the longest way along its middle, wandering a little within the paint, then any arm that runs well beyond the main line's own width. `through` is the lake water and shore between pieces of one river, which it may cross and never ends in. */
function paintedCourses(mesh: SimulationMesh, group: readonly number[], through: ReadonlySet<number>, guide: InfluenceGuide, wander: (i: number) => number): DrawnCourse[] {
	const river = new Set(group), members = new Set([...group, ...through]), far = (from: number) => { let last = from, most = -1; for (const [i, step] of hopsWithin(mesh, members, [from])) if (step > most && river.has(i)) { most = step; last = i; } return last; };
	const a = far(group[0]!), b = far(a), top = Math.max(...group.map(i => guide.river(mesh.sites[i]!))) || 1, cost = (i: number) => river.has(i) ? Math.max(.1, 1 + 2 * (1 - guide.river(mesh.sites[i]!) / top) + wander(i) * .6) : 1;
	const main = cheapestWay(mesh, members, cost, a, b), weightOf = (cells: readonly number[]) => { const own = cells.filter(i => river.has(i)); return own.reduce((sum, i) => sum + guide.waterWeight(mesh.sites[i]!), 0) / (own.length || 1); }, courses: DrawnCourse[] = [{ cells: main, joins: false, weight: weightOf(main) }];
	const depth = hopsWithin(mesh, river, group.filter(i => mesh.neighbours[i]!.some(j => !river.has(j)))), width = Math.max(0, ...main.map(i => depth.get(i) ?? 0)), onCourse = new Set(main);
	for (let arm = 0; arm < 4; arm++) {
		const away = hopsWithin(mesh, members, [...onCourse]); let tip = -1, most = width * 1.5 + 2; for (const [i, step] of away) if (step > most && river.has(i)) { most = step; tip = i; } if (tip < 0) break;
		const cells = [tip]; for (let at = tip; !onCourse.has(at);) { at = mesh.neighbours[at]!.filter(j => away.has(j)).reduce((x, y) => away.get(y)! < away.get(x)! ? y : x); cells.push(at); }
		courses.push({ cells, joins: true, weight: weightOf(cells) }); for (const i of cells) onCourse.add(i);
	}
	return courses;
}
/** What a drawing's Water asks of this ground. Every stage derives the same answer from the drawing, mesh and land, whatever its salts, so a reroll keeps the painted water where it was. Land and Sea come first: only land takes water. */
export interface DrawnWater { lakes: number[][]; /** So many of the last lakes are the map's own large ones, not painted: each has its outlet and they stand for none of the recipe's. */ own?: number; /** Strong lakes stand for all of the recipe's own. */ strongLakes: boolean; courses: DrawnCourse[]; /** The cells of the shapes the courses came from. */ corridor: boolean[]; strongRivers: boolean; /** Gentle rivers are a tendency, and don't outrank the recipe's own. */ firmRivers: boolean; }
export function influenceWater(guide: InfluenceGuide, mesh: SimulationMesh, mask: readonly number[], limits: { lakes: number; rivers: number }, key: string): DrawnWater {
	const n = mesh.sites.length, inFrame = (i: number) => mask[i]! > 0 && !mesh.boundary[i] && Math.min(...mesh.cells[i]!.flatMap(([x, y]) => [x, 1 - x, y, 1 - y])) >= FRAME_MARGIN;
	const shore = fbm(`${key}:influence-shore`, 2, 9), wander = fbm(`${key}:influence-wander`, 2, 14), wandering = (i: number) => wander(mesh.sites[i]![0], mesh.sites[i]![1]), lakeCells: number[] = [], riverCells: number[] = [];
	for (let i = 0; i < n; i++) {
		const p = mesh.sites[i]!, lake = guide.lake(p), river = guide.river(p); if ((!lake && !river) || !inFrame(i)) continue;
		// A lake's shore keeps a strip of land from the sea, or it would simply drain into it.
		if (lake >= LAKE_SHORE + shore(p[0], p[1]) * LAKE_SHORE_NOISE && !guide.island(p) && mesh.neighbours[i]!.every(j => mask[j]! > 0)) lakeCells.push(i);
		else if (river >= RIVER_EDGE) riverCells.push(i);
	}
	const lakes = meshGroups(mesh, lakeCells).filter(group => group.length >= 2).slice(0, limits.lakes), courses: DrawnCourse[] = [], corridor = new Array<boolean>(n).fill(false);
	// Pieces of a river that a lake lies between are one river through it, or each would choose its own way and the lake could drain backwards.
	let shapes = meshGroups(mesh, riverCells).filter(group => group.length >= 3).map(river => ({ river, through: new Set<number>() }));
	for (const lake of lakes) { const beside = new Set(lake); for (let ring = 0; ring < 2; ring++) for (const i of [...beside]) for (const j of mesh.neighbours[i]!) if (inFrame(j)) beside.add(j);
		const joined = shapes.filter(shape => shape.river.some(i => beside.has(i))); if (joined.length < 2) continue;
		shapes = [...shapes.filter(shape => !joined.includes(shape)), { river: joined.flatMap(shape => shape.river).sort((a, b) => a - b), through: new Set([...joined.flatMap(shape => [...shape.through]), ...beside]) }].sort((x, y) => y.river.length - x.river.length || x.river[0]! - y.river[0]!); }
	for (const { river, through } of shapes) { const made = paintedCourses(mesh, river, through, guide, wandering).slice(0, limits.rivers - courses.length); if (!made.length) break; courses.push(...made); for (const i of river) corridor[i] = true; }
	const strong = (cells: readonly number[]) => cells.some(i => guide.waterWeight(mesh.sites[i]!) > .9);
	return { lakes, strongLakes: lakes.some(strong), courses, corridor, strongRivers: courses.some(course => course.weight > .9), firmRivers: courses.some(course => course.weight > .6) };
}
/** How far painted River lowers its corridor, at full strength, and how wide that is in mesh cells. */
export const INFLUENCE_CORRIDOR = .18, INFLUENCE_CORRIDOR_CELLS = 4;
/** How much ground around painted water a territory takes with it, in map heights. */
export const INFLUENCE_WATER_GROUND = .06;
/** A patch's share of a World's runoff is tiny, so the classifier reads little more than half its moisture as ground saturation. */
export const INFLUENCE_WORLD_FOREST_MOISTURE = .9;
/** A Continent's or World's wind belts carry much ground close to arid, so Desert asks there by the square of its strength, as Forest does everywhere, or every strength looks alike. */
export const INFLUENCE_WIDE_DESERT_CURVE = 2;
const INFLUENCE_FOREST_WARMTH = .3, INFLUENCE_FOREST_MOISTURE = .45, INFLUENCE_DESERT_DRYNESS = .6, INFLUENCE_DESERT_WARMTH = .22;
/** Accepted Climate as a drawing's Cover bends it. The classifier still decides each cell, and nothing else reads the drawing. */
export function influenceCover(guide: InfluenceGuide, sites: readonly MapPoint[], mask: readonly number[], climate: { temperature: readonly number[]; moisture: readonly number[] }, /** How much moisture full Forest adds. */ forestMoisture = INFLUENCE_FOREST_MOISTURE, /** The power of strength Desert asks by. */ desertCurve = 1): { temperature: number[]; moisture: number[] } {
	// Woodland is common ground, so a little moisture already wins it: Forest asks by the square of its strength, or every strength looks alike.
	const clamp = (v: number) => Math.max(0, Math.min(1, v)), asks = sites.map((p, i) => mask[i]! > 0 ? [guide.forest(p) ** 2, guide.desert(p) ** desertCurve] as const : [0, 0] as const);
	// Forest lifts ground too cold for trees as far as boreal forest, so a stroke reaching north ends in taiga rather than tundra.
	return { temperature: climate.temperature.map((v, i) => asks[i]![1] ? clamp(v + asks[i]![1] * INFLUENCE_DESERT_WARMTH) : asks[i]![0] && v < INFLUENCE_FOREST_WARMTH ? v + (INFLUENCE_FOREST_WARMTH - v) * asks[i]![0] : v), moisture: climate.moisture.map((v, i) => asks[i]![0] || asks[i]![1] ? clamp(v + asks[i]![0] * forestMoisture - asks[i]![1] * INFLUENCE_DESERT_DRYNESS) : v) };
}
/** The drawing belongs to the map's 0–1 frame, so a regeneration that gives the frame other proportions stretches it, and the review
 * says so. Detail, and size at the same proportions, change nothing. `before` and `after` are width over height. */
export function influenceAspectNotes(before: number, after: number): string[] {
	if (Math.abs(after / before - 1) < .005) return [];
	const ratio = (aspect: number) => `${Math.round(aspect * 100) / 100} : 1`;
	return [`The frame’s proportions change from ${ratio(before)} to ${ratio(after)}, so the influence drawing stretches with it: painted shapes keep their place in the frame and change their shape. Open Influence drawing after generating to check it, or keep the proportions.`];
}
const noted = new WeakMap<InfluenceDrawing, Map<string, string[]>>();
interface NotedRecipe { constraints: { landform: string; mountainRanges: { max: number }; lakes: { max: number }; rivers: { max: number } }; detail: string; extent: { widthKm: number; heightKm: number }; scale?: string; land?: number }
/** What generation can't do with this drawing, in the words the review and Messages use. Nothing here refuses: an impossible guide has no effect and says so. A render asks often, so it is kept per drawing and recipe. */
export function influenceNotes(drawing: InfluenceDrawing | undefined, recipe: NotedRecipe, fixedOutline: boolean, sitesAtDetail: number): string[] {
	if (!drawing) return [];
	const held = noted.get(drawing) ?? new Map<string, string[]>(), key = JSON.stringify([recipe.constraints.landform, recipe.constraints.mountainRanges.max, recipe.constraints.lakes.max, recipe.constraints.rivers.max, recipe.extent, recipe.land, fixedOutline, sitesAtDetail]); noted.set(drawing, held);
	let notes = held.get(key); if (!notes) { notes = readNotes(drawing, recipe, fixedOutline, sitesAtDetail); held.set(key, notes); } return notes;
}
function readNotes(drawing: InfluenceDrawing, recipe: NotedRecipe, fixedOutline: boolean, sitesAtDetail: number): string[] {
	if (drawing.state === 'dormant') return ['This map keeps an influence drawing that nothing is using, because the map was linked. Open Influence drawing and choose Apply to use it again.'];
	const notes: string[] = [], grids = influenceGrids(drawing), aspect = recipe.extent.widthKm / recipe.extent.heightKm, landform = recipe.constraints.landform;
	const sea = toolIndex('land', 'sea'), seaGroups = grids.land ? gridComponents(grids.land, value => influenceCellBrush(value)?.tool === sea) : [];
	if (fixedOutline && landform !== 'coastal' && grids.land) notes.push('Land and Sea have no effect here: this map’s fixed outline is its coast or border unless its landform is coastal.');
	else if (!fixedOutline && landform === 'landlocked' && seaGroups.length) notes.push('Sea has no effect on a landlocked map. Change its landform to use it.');
	else if (seaGroups.some(group => !(recipe.scale === 'world' && group.length >= INFLUENCE_CELLS * .004) && !group.some(i => { const x = i % INFLUENCE_COLUMNS, y = (i - x) / INFLUENCE_COLUMNS; return !x || !y || x === INFLUENCE_COLUMNS - 1 || y === INFLUENCE_ROWS - 1; }))) notes.push('Sea has to reach the ocean. A pocket that does not stays land; paint a Lake for standing water.');
	const ranges = grids.relief ? paintedRanges(grids.relief, aspect).length : 0, most = recipe.constraints.mountainRanges.max;
	if (ranges > most) notes.push(most ? `${ranges} Mountains areas are painted and the recipe allows ${most} ranges: the largest are used.` : 'Mountains have no effect while the recipe allows no ranges.');
	const counted = (tool: string, plural: string, allowance: number) => { const shapes = grids.water ? gridComponents(grids.water, value => influenceCellBrush(value)?.tool === toolIndex('water', tool)).length : 0; if (shapes > allowance) notes.push(allowance ? `${shapes} ${plural} are painted and the recipe allows ${allowance}: the largest are used.` : `${plural} have no effect while the recipe allows none.`); };
	counted('lake', 'Lakes', recipe.constraints.lakes.max); counted('river', 'Rivers', recipe.constraints.rivers.max);
	if (grids.land && grids.water && grids.water.some((value, i) => value > 0 && influenceCellBrush(grids.land![i]!)?.tool === sea)) notes.push('Lake and River act only on land, so they have no effect where Sea is painted.');
	// A map bounded by its coast has its land decided at generation, and on a Continent that may be a small part of the frame: paint can easily lie on what turns out to be ocean.
	const river = toolIndex('water', 'river'), unsupported = (cells: Uint8Array | undefined, asks: (value: number) => boolean) => { if (!cells) return 0; let on = 0, off = 0; for (let i = 0; i < INFLUENCE_CELLS; i++) if (asks(cells[i]!)) { const own = grids.land ? influenceCellBrush(grids.land[i]!) : null; if (own && own.tool !== sea) on++; else off++; } return on + off ? off / (on + off) : 0; };
	if ((landform === 'island' || landform === 'archipelago') && Math.max(unsupported(grids.cover, value => value > 0), unsupported(grids.water, value => influenceCellBrush(value)?.tool === river)) > .25) notes.push('River, Forest and Desert act only on land, and have no effect where this map turns out to be sea. Paint Land beneath them to be sure.');
	if (recipe.scale === 'world' && grids.land) {
		// Firm and Strong Land outweigh the recipe's share of land, and say so. The atlas' limits stay: no land on the seam or near a pole.
		let whole = 0, firm = 0, beyond = false;
		for (let i = 0; i < INFLUENCE_CELLS; i++) { const x = i % INFLUENCE_COLUMNS, y = (i - x) / INFLUENCE_COLUMNS, latitude = worldLatitude((y + .5) / INFLUENCE_ROWS), weight = parallelScale(latitude), own = influenceCellBrush(grids.land[i]!); whole += weight; if (!own || own.tool === sea) continue; if (own.weight >= INFLUENCE_FIRM_GROUND) firm += weight; if (Math.abs(latitude) > WORLD_POLAR_LAND || x < INFLUENCE_COLUMNS * .02 || x >= INFLUENCE_COLUMNS * .98) beyond = true; }
		if (firm / whole > (recipe.land ?? 1)) notes.push(`Land painted Firm or Strong covers ${Math.round(firm / whole * 100)}% of the globe and the recipe asks for ${Math.round((recipe.land ?? 0) * 100)}%. The painting wins, and the recipe adds no land of its own.`);
		if (beyond) notes.push('A World’s land ends short of its poles and of the atlas’ edge, so Land painted there has no effect.');
	}
	// A shape narrower than about two mesh cells may fall between the simulation's cells.
	const spacing = Math.sqrt(aspect / sitesAtDetail), smallest = Math.ceil(4 * spacing * spacing * INFLUENCE_CELLS / aspect);
	if ((Object.keys(grids) as InfluenceGroup[]).some(group => gridComponents(grids[group]!, value => value > 0).some(shape => shape.length < smallest))) notes.push('A painted shape is smaller than this detail can show and may have no effect. Paint it larger or raise the detail.');
	return notes;
}
