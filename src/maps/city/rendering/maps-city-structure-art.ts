import type { MapDocument } from '../../maps-model';
import type { PhysicalPath } from '../../rendering/maps-render-model';
import { urbanBlocks, urbanPoint } from '../maps-city';
import { insetRing, streetSides, wallSides, STREET_WIDTH } from '../generation/maps-city-buildings';
import { inside } from '../../landscape/maps-v2-mesh';
import { CITY_CHOICES, themeOf, WHOLE_CITY_THEMES } from '../maps-city-profile';
import { streetSurface } from './maps-city-fabric';
import { cityGroundSteps } from '../generation/maps-city-ground';
import { physicalGroundOf } from '../generation/maps-city-urban';
import { drawnRivers } from '../../rendering/maps-v2-presentation';
import { cityDefenceArt } from './maps-city-defence-art';
import { bridgeArt, cityBridges, quayArt, waterIndex, type CrossingWay } from './maps-city-water-art';
import { along, apart, heading, type Spot } from './maps-city-art-geometry';
import { cityDocks } from './maps-city-docks';
/** The painted ground a City stands on, which its water is drawn over: everything else of it lies above the water. */
export const CITY_BASE_KINDS: ReadonlySet<string> = new Set(['structure-ground', 'structure-verge', 'structure-verge-worn']);
/** A lane whose whole course is shorter than this is an alley, metres; and an alley's width. */
const ALLEY = { most: 80, width: 3 } as const;
/** How far beyond a way's own width its worn verge reaches on both sides together, metres, by class (a wall is 0). */
const VERGE = [3, 3, 3.6, 4] as const;
/** What takes a theme's own materials: walls and gates, quays, bridges, squares and precincts. */
const THEMED = /^structure-(?:wall|gate|tower|quay|bridge|space|kerb|precinct)/u;
/** Milestone 1 deliberately draws public structure and plain block ground, with no derived roof fabric or overview lattice. */
export function cityStructureArt(doc: MapDocument): PhysicalPath[] {
    const steps=cityStructureArtSteps(doc);let item;do{item=steps.next();}while(!item.done);return item.value;
}
/** Same derivation, cooperatively drained by active City leaves before mounting. */
export function* cityStructureArtSteps(doc: MapDocument): Generator<void,PhysicalPath[]> {
    const u = doc.layers.find(l => l.kind === 'urban')?.urban, extent = doc.generator.v2?.recipe.extent;
    if (!u || u.version !== 3 || !extent)
        return [];
    const { widthKm: W, heightKm: H } = extent, at = (p: readonly number[]) => `${Number(p[0]!.toFixed(6))},${Number(p[1]!.toFixed(6))}`, course = (nodes: readonly number[], closed = false) => `M${nodes.map(n => at(urbanPoint(u, n))).join('L')}${closed ? 'Z' : ''}`;
    const polygon = (points: readonly (readonly number[])[]) => `M${points.map(at).join('L')}Z`, rings = urbanBlocks(u).rings, sides = streetSides(u), wallClearance = wallSides(u), out: PhysicalPath[] = [];
    // Exposed aprons are quieter than the full structural countryside exclusion.
    const ground = yield* cityGroundSteps(u);
    out.push({ layer: 'urban', kind: 'structure-ground', path: ground.path, clipShape: ground.clipShape, fillRule: 'nonzero' });
    const namedSpaces = new Map(u.spaces.flatMap(s=>{const c=u.centres.find(c=>c.identity&&inside(urbanPoint(u,c.node),s.nodes.map(n=>urbanPoint(u,n))));return c?[[s.id,`${c.name} (${c.phase===2?'later '+c.role+' district centre':c.identity==='access'?'bridgehead access':c.identity+' historical centre'})`] as const]:[];}));
    const publicReservations = u.spaces.filter(s=>!namedSpaces.has(s.id)).map(s=>course(s.nodes,true)).join(''), institutionalReservations = u.institutions.map(s=>course(s.nodes,true)).join('');
    let block = ''; const publicGround = publicReservations, precinct = institutionalReservations;
    for (let i = 0; i < rings.length; i++) {
        if(i%32===0)yield;
        const ring = rings[i]!, km = ring.map(n => {
            const p = urbanPoint(u, n);
            return [p[0] * W, p[1] * H] as [
                number,
                number
            ];
        });
        const inset = insetRing(km, wallClearance(ring,sides.of(ring)).map(v => Math.abs(v)));
        const path = polygon((inset ?? km).map(p => [p[0] / W, p[1] / H]));
        block += path;
        if(i%64===63){out.push({layer:'urban',kind:'structure-block',path:block});block='';}
    }
    for (const [kind, path] of [['structure-block', block], ['structure-precinct', precinct]])
        if (path)
            out.push({ layer: 'urban', kind: kind!, path });
    const pairs = (nodes: readonly number[]) => {
        let path = '';
        for (let i = 0; i < nodes.length; i += 2)
            path += course([nodes[i]!, nodes[i + 1]!]);
        return path;
    };
    // Each way is paved by the City's prosperity; beyond closed walls it is the poorer suburb's surface.
    const prosperity = Math.max(0, (CITY_CHOICES.prosperity as readonly string[]).indexOf(doc.generator.v2?.settlement?.profile.prosperity ?? 'modest')), theme = themeOf(doc.generator.v2?.settlement?.profile);
    const circuits = u.walls.filter(w => w.closed).map(w => w.nodes.map(n => urbanPoint(u, n)));
    const beyond = (a: number, b: number): boolean => { if (!circuits.length) return false; const p = urbanPoint(u, a), q = urbanPoint(u, b), m: [number, number] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; return !circuits.some(r => inside(m, r)); };
    const metres = (n: number): Spot => { const p = urbanPoint(u, n); return [p[0] * W * 1000, p[1] * H * 1000]; }, w = (m: number) => m / 1000 / H;
    // How many public ways meet at a point: a way that ends alone wears out into the ground, and one that ends on a square stops there.
    const meet = new Uint8Array(u.points.length / 2 + 1), touch = (n: number) => { if (meet[n]! < 9) meet[n]!++; };
    for (const list of [u.ways.street, u.ways.lane]) for (const n of list) touch(n);
    for (const s of u.streets) for (let i = 1; i < s.nodes.length; i++) { touch(s.nodes[i - 1]!); touch(s.nodes[i]!); }
    // Where a way stops being as great as it was (at a gate, or where only lesser ways go on), its drawn end is drawn back by half its width.
    const great = [2, 3].map(() => new Uint8Array(u.points.length / 2 + 1)), rise = (n: number, rank: number) => { for (let r = 2; r <= rank; r++) if (great[r - 2]![n]! < 9) great[r - 2]![n]!++; };
    for (const n of u.ways.street) rise(n, 2);
    for (const s of u.streets) for (let i = 1; i < s.nodes.length; i++) { rise(s.nodes[i - 1]!, 3); rise(s.nodes[i]!, 3); }
    const reserved = new Set([...u.spaces, ...u.institutions].flatMap(s => s.nodes)), stops = (n: number, rank: number): boolean => !reserved.has(n) && (rank > 1 ? great[rank - 2]![n] === 1 : meet[n] === 1);
    for (const n of [...reserved, ...u.gates.map(g => g.node)]) meet[n] = 9;
    // The water as it is drawn, for what crosses it and what is built along it. Stale ground is drawn without either.
    let water: ReturnType<typeof waterIndex> | null = null;
    try { const g = physicalGroundOf(doc); water = waterIndex({ rivers: drawnRivers(doc).map(r => ({ points: r.points.map(([x, y]): Spot => [x * W * 1000, y * H * 1000]), half: (r.half - .0007) * H * 1000 })), wet: ([x, y]) => g.wet(x / 1000, y / 1000), stretch: W / H }); } catch { water = null; }
    yield;
    const quayside = new Set(u.quays.flatMap(q => q.nodes.slice(1).map((n, i) => { const m = q.nodes[i]!; return m < n ? `${m}:${n}` : `${n}:${m}`; })));
    const alleys = yield* shortLanes(u.ways.lane, metres), crossing: CrossingWay[] = [], inheritedClasses = new Map(doc.generator.v2?.inherited?.anchors.filter(a=>a.ref.type==='road').map(a=>[a.ref.id,a.attributes?.class]));
    const ways: PhysicalPath[][] = [[], [], [], []], casings: PhysicalPath[] = [], verges: PhysicalPath[] = [], loose = new Map<string, PhysicalPath>();
    // The worn tails of ways that end alone: trodden earth that narrows beyond the end, beneath every way and never on the water.
    const tail = (from: number, end: number, width: number): void => { const p = metres(end), d = heading(metres(from), p), at2 = (s: number) => at([(p[0] + d[0] * s) / W / 1000, (p[1] + d[1] * s) / H / 1000]);
        for (const [share, reach] of [[.85, .5], [.55, 1.1], [.3, 1.7]] as const) { if (water?.over([p[0] + d[0] * width * (reach + .5), p[1] + d[1] * width * (reach + .5)])) return; const key = `${width}:${share}`, held = loose.get(key) ?? { layer: 'urban', kind: 'structure-tail', path: '', width: w(width * share), surface: 'dirt' }; loose.set(key, held); held.path += `M${at(urbanPoint(u, end))}L${at2(width * reach)}`; } };
    /** A stretch with an end that stops drawn back by `back`: a way by half its width, its casing further, so no dark cap closes it off. */
    const edged = (a: number, b: number, back: number, rank: number): string => { const p = metres(a), q = metres(b), l = apart(p, q), d = heading(p, q), cut0 = stops(a, rank) ? back : 0, cut1 = stops(b, rank) ? back : 0; if (cut0 + cut1 === 0) return course([a, b]); if (cut0 + cut1 >= l) return '';
        const on = (s: number) => at([(p[0] + d[0] * s) / W / 1000, (p[1] + d[1] * s) / H / 1000]); return `M${on(cut0)}L${on(l - cut1)}`; };
    /** What lies beneath the ways carries no label, so it is one path for each kind and width: a tile strokes it once. */
    const gather = (into: PhysicalPath[], kind: string, path: string, width: number): void => { const held = into.find(p => p.kind === kind && p.width === width); if (held) held.path += path; else into.push({ layer: 'urban', kind, path, width }); };
    const lay = (list: readonly (readonly [number, number])[], kind: string, surface: string, width: number, rank: number, rest: Partial<PhysicalPath> = {}): void => {
        const path = list.map(([a, b]) => rank > 1 ? edged(a, b, width / 2, rank) || course([a, b]) : course([a, b])).join(''); if (!path) return;
        ways[rank]!.push({ layer: 'urban', kind: `structure-${kind}`, path, width: w(width), ...(surface ? { surface } : {}), ...rest });
        if (!rank && kind === 'rural') return;
        const edge = list.map(([a, b]) => edged(a, b, width * (rank > 1 ? 1.3 : .8), rank)).join(''); if (edge && kind !== 'alley') gather(casings, `structure-casing-${kind}`, edge, w(width));
        gather(verges, 'structure-verge', path, w(width + VERGE[rank]!));
        for (const [a, b] of list) { if (rank) crossing.push({ a: metres(a), b: metres(b), cls: rank, surface }); if (meet[b] === 1) tail(a, b, width); if (meet[a] === 1) tail(b, a, width); } };
    for (const [kind, nodes, width, rank] of [['alley', u.ways.lane, ALLEY.width, 1], ['lane', u.ways.lane, STREET_WIDTH.lane, 1], ['street', u.ways.street, STREET_WIDTH.street, 2], ['rural', u.ways.rural, 4, 0]] as const) {
        const bySurface = new Map<string, [number, number][]>();
        for (let i = 0; i + 1 < nodes.length; i += 2) { const a = nodes[i]!, b = nodes[i + 1]!; if (rank === 1 && (alleys[i / 2] === 1) !== (kind === 'alley')) continue;
            // A quay's street is drawn as the quay (below).
            if (rank === 2 && water && quayside.has(a < b ? `${a}:${b}` : `${b}:${a}`)) { crossing.push({ a: metres(a), b: metres(b), cls: 2, surface: 'cobble' }); continue; }
            const surface = rank ? streetSurface(rank, prosperity, beyond(a, b), theme) : ''; (bySurface.get(surface) ?? bySurface.set(surface, []).get(surface)!).push([a, b]); }
        for (const [surface, list] of bySurface) for (let start = 0; start < list.length; start += 128) { lay(list.slice(start, start + 128), kind, surface, width, rank); yield; }
    }
    for (const s of u.streets) {
        const inherited = s.road ? inheritedClasses.get(s.road) : undefined, trail = inherited === 'trail', kind = trail ? 'lane' : s.class;
        // A road keeps one label; its stretches within and beyond the walls take their own surfaces.
        const runs = new Map<string, [number, number][]>();
        for (let i = 0; i + 1 < s.nodes.length; i++) { const a = s.nodes[i]!, b = s.nodes[i + 1]!, surface = streetSurface(trail ? 1 : 3, prosperity, beyond(a, b), theme); (runs.get(surface) ?? runs.set(surface, []).get(surface)!).push([a, b]); }
        for (const [surface, list] of runs) lay(list, kind, surface, STREET_WIDTH[kind], trail ? 1 : 3, { label: trail ? 'Inherited trail' : s.class === 'main' ? 'Primary route' : 'Region road' });
    }
    for (const wall of u.walls) gather(verges, 'structure-verge', course(wall.nodes, wall.closed), w(5 + VERGE[0]));
    // The verges, and round them the grass the town wears thin, lie on the painted ground beneath everything built. The worn grass never reaches over the sea; the town's own made ground does, where a wall or a lane stands at the water.
    out.splice(1, 0, ...verges.map(p => ({ ...p, kind: 'structure-verge-worn', width: p.width! + w(3.6), clip: true, range: [H * 1000 * .18, Infinity] as [number, number] })), ...verges); yield;
    const near = H * 1000 * .3, quays = water ? yield* quayArt(u, water, W, H, near) : null; if (quays) out.push(...quays.under); yield;
    // A casing beneath every public way, on the same courses as the way it edges, so the street hierarchy reads as cased lines without
    // a second geometry; then the ways, the least first, so a greater one always lies whole over the ends of those that meet it.
    // A quay is a paved street of its own: it lies over the lanes that come down to it and beneath the main streets that cross it.
    out.push(...casings, ...loose.values(), ...ways.slice(0, 3).flat(), ...quays?.over ?? [], ...ways[3]!);
    if (water) { const bridges = cityBridges(crossing, water); out.push(...bridgeArt(bridges, W, H, near).deck); } yield;
    // Squares lie over the ends of the streets that open on them, within a paved margin the streets run into.
    if (u.spaces.length) out.push({ layer: 'urban', kind: 'structure-margin', path: u.spaces.map(s => course(s.nodes, true)).join(''), width: w(9.6), surface: streetSurface(3, prosperity, false, theme) });
    if (publicGround) out.push({ layer: 'urban', kind: 'structure-space', path: publicGround });
    for(const s of u.spaces)if(namedSpaces.has(s.id))out.push({layer:'urban',kind:'structure-space',path:course(s.nodes,true),label:namedSpaces.get(s.id)!});
    // Paving close up: courses along every public square's longest side and the joints across them, confined to the squares.
    let paving = '', joints = ''; const boarded = theme === 'norse'; // Norse lays boards instead: narrow, the length of the square's depth, over a beam now and then.
    for (const s of u.spaces) {
        const km = s.nodes.map(n => { const p = urbanPoint(u, n); return [p[0] * W, p[1] * H] as [number, number]; }); let ux = 1, uy = 0, longest = 0;
        for (let i = 0; i < km.length; i++) { const a = km[i]!, b = km[(i + 1) % km.length]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > longest) { longest = l; ux = (b[0] - a[0]) / l; uy = (b[1] - a[1]) / l; } }
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity; for (const [x, y] of km) { const a = x * ux + y * uy, b = y * ux - x * uy; u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b); }
        const step = boarded ? .0012 : .0032, beam = boarded ? .0064 : step, at = (a: number, b: number) => `${Number(((a * ux - b * uy) / W).toFixed(6))},${Number(((a * uy + b * ux) / H).toFixed(6))}`;
        if ((u1 - u0) * (v1 - v0) > 4e-2) continue;
        for (let a = Math.ceil(u0 / step) * step; a < u1; a += step) paving += `M${at(a, v0)}L${at(a, v1)}`;
        for (let b = Math.ceil(v0 / beam) * beam; b < v1; b += beam) joints += `M${at(u0, b)}L${at(u1, b)}`;
    }
    const squares = u.spaces.map(s => course(s.nodes, true)).join('');
    if (paving) out.push({ layer: 'urban', kind: 'structure-paving', ...(boarded ? { surface: theme } : {}), path: paving, width: (boarded ? .00012 : .00025) / H, clipShape: squares, range: [H * 1000 * (boarded ? 2 : 1.2), Infinity] });
    if (joints) out.push({ layer: 'urban', kind: 'structure-paving-joints', ...(boarded ? { surface: theme } : {}), path: joints, width: .00025 / H, clipShape: squares, range: [H * 1000 * (boarded ? .9 : 1.2), Infinity] });
    // A kerb of stone round every square close up: its outline stroked and clipped to the square, so only its inner half shows.
    if (squares) out.push({ layer: 'urban', kind: 'structure-kerb', path: squares, width: .0018 / H, clipShape: squares, range: [H * 1000 * .6, Infinity] });
    // The pier's footing beneath its derived plank deck (see maps-city-fabric.ts).
    if (u.harbours.length) out.push({ layer: 'urban', kind: 'structure-quay', path: cityDocks(doc, u, W, H).docks.map(d => `M${[along(d.a, heading(d.a, d.b), d.start), d.b].map(p => at([p[0] / W / 1000, p[1] / H / 1000])).join('L')}`).join(''), width: .0075 / H, label: 'Dock with terminal piers' });
    out.push(...cityDefenceArt(u, W, H, water, theme, prosperity));
    // What a theme builds in its own materials names it as its surface, for the stylesheet; streets keep the surface they are paved with.
    return !WHOLE_CITY_THEMES.has(theme) ? out : out.map(p => THEMED.test(p.kind) ? { ...p, surface: theme } : p);
}
/** Which lanes are alleys (1): those whose whole course, followed straight on through its junctions, is a short one. */
function* shortLanes(lanes: readonly number[], metres: (n: number) => Spot): Generator<void, Uint8Array> {
    const count = lanes.length / 2, ends = new Map<number, number[]>(), on = new Map<string, number>(), out = new Uint8Array(count);
    for (let i = 0; i < count; i++) for (const n of [lanes[i * 2]!, lanes[i * 2 + 1]!]) { const list = ends.get(n); if (list) list.push(i); else ends.set(n, [i]); }
    yield;
    // At every point the two lanes that run on most nearly straight are one course; each lane goes on into one other at most.
    for (const [n, list] of ends) { const p = metres(n), ways = list.map(i => heading(p, metres(lanes[i * 2] === n ? lanes[i * 2 + 1]! : lanes[i * 2]!))), found: [number, number, number][] = [];
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const dot = ways[i]![0] * ways[j]![0] + ways[i]![1] * ways[j]![1]; if (dot < -.8) found.push([dot, i, j]); }
        const used = new Set<number>(); for (const [, i, j] of found.sort((a, b) => a[0] - b[0])) { if (used.has(i) || used.has(j)) continue; used.add(i); used.add(j); on.set(`${n}:${list[i]}`, list[j]!); on.set(`${n}:${list[j]}`, list[i]!); } }
    yield;
    const seen = new Uint8Array(count);
    for (let i = 0; i < count; i++) { if (seen[i]) continue; const course = [i]; seen[i] = 1;
        for (const start of [lanes[i * 2]!, lanes[i * 2 + 1]!]) { let n = start, k = i; for (;;) { const next = on.get(`${n}:${k}`); if (next === undefined || seen[next]) break; seen[next] = 1; course.push(next); n = lanes[next * 2] === n ? lanes[next * 2 + 1]! : lanes[next * 2]!; k = next; } }
        if (course.reduce((sum, k) => sum + apart(metres(lanes[k * 2]!), metres(lanes[k * 2 + 1]!)), 0) < ALLEY.most) for (const k of course) out[k] = 1; }
    return out;
}
