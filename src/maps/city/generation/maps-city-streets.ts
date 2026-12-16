import type { MapPoint } from '../../maps-model';
import { inside, signedArea, type Checkpoint, type PolygonArea } from '../../landscape/maps-v2-mesh';
import type { Km } from './maps-city-blocks';
/** Explicit street arrangement. Lines are the inputs; faces are an output, never a routing substrate. */
export interface StreetLine {
    points: Km[];
    kind: 'main' | 'street' | 'lane' | 'road';
    road?: string;
    reserved?: boolean;
    structural?: boolean;
}
export interface StreetEdge {
    a: number;
    b: number;
    line: number;
}
export interface StreetGraph {
    points: MapPoint[];
    edges: StreetEdge[];
    paths: number[][];
}
const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;
export const streetPair = (a: number, b: number): string => a < b ? `${a}:${b}` : `${b}:${a}`;
/** Spatially indexed intersection/split pass. Shared points are canonical to the map's precision. */
export async function streetArrangement(lines: readonly StreetLine[], W: number, H: number, spacing: number, checkpoint: Checkpoint): Promise<StreetGraph> {
    const stored = (p: Km): Km => [Math.round(p[0] / W * 1e6) / 1e6 * W, Math.round(p[1] / H * 1e6) / 1e6 * H];
    const segments = lines.flatMap((line, k) => line.points.slice(1).map((b, i) => ({ a: stored(line.points[i]!), b: stored(b), line: k, cuts: [0, 1] })));
    if (segments.length > 24000)
        throw new Error('City street planning exceeded its segment budget.');
    const cells = new Map<string, number[]>(), size = Math.max(.025, spacing), tolerance = 1e-12, halo = Math.max(W, H) * 2e-6;
    for (let i = 0; i < segments.length; i++) {
        const s = segments[i]!, seen = new Set<number>();
        for (let x = Math.floor((Math.min(s.a[0], s.b[0]) - halo) / size); x <= Math.floor((Math.max(s.a[0], s.b[0]) + halo) / size); x++)
            for (let y = Math.floor((Math.min(s.a[1], s.b[1]) - halo) / size); y <= Math.floor((Math.max(s.a[1], s.b[1]) + halo) / size); y++) {
                const key = `${x}:${y}`, list = cells.get(key) ?? [];
                for (const j of list) {
                    if (seen.has(j))
                        continue;
                    seen.add(j);
                    const t = segments[j]!, dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], ex = t.b[0] - t.a[0], ey = t.b[1] - t.a[1], den = cross(dx, dy, ex, ey);
                    if (Math.abs(den) < tolerance) {
                        if (Math.abs(cross(t.a[0] - s.a[0], t.a[1] - s.a[1], dx, dy)) < tolerance) {
                            const split = (p: Km, a: Km, vx: number, vy: number, cuts: number[]) => {
                                const u = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / (vx * vx + vy * vy || 1);
                                if (u > 0 && u < 1)
                                    cuts.push(u);
                            };
                            split(t.a, s.a, dx, dy, s.cuts);
                            split(t.b, s.a, dx, dy, s.cuts);
                            split(s.a, t.a, ex, ey, t.cuts);
                            split(s.b, t.a, ex, ey, t.cuts);
                        }
                        continue;
                    }
                    // End junctions clipped against an earlier arrangement may differ by one storage unit.
                    // Split at the endpoint before node canonicalization; never leave a rounded T junction unrepresented.
                    const touch = (p: Km, segment: typeof s): void => {
                        const vx = segment.b[0] - segment.a[0], vy = segment.b[1] - segment.a[1], u = ((p[0] - segment.a[0]) * vx + (p[1] - segment.a[1]) * vy) / (vx * vx + vy * vy || 1);
                        if (u > 0 && u < 1 && Math.hypot((p[0] - segment.a[0] - u * vx) / W, (p[1] - segment.a[1] - u * vy) / H) < 1.1e-6)
                            segment.cuts.push(u);
                    };
                    touch(s.a, t);
                    touch(s.b, t);
                    touch(t.a, s);
                    touch(t.b, s);
                    const rx = t.a[0] - s.a[0], ry = t.a[1] - s.a[1], u = cross(rx, ry, ex, ey) / den, v = cross(rx, ry, dx, dy) / den;
                    if (u >= -tolerance && u <= 1 + tolerance && v >= -tolerance && v <= 1 + tolerance) {
                        s.cuts.push(Math.max(0, Math.min(1, u)));
                        t.cuts.push(Math.max(0, Math.min(1, v)));
                    }
                }
                list.push(i);
                cells.set(key, list);
            }
        if (i % 64 === 63)
            await checkpoint();
    }
    const points: MapPoint[] = [], nodes = new Map<string, number>(), paths = lines.map((): number[] => []), edges: StreetEdge[] = [], known = new Set<string>();
    const node = (p: Km): number => {
        const x = Math.round(p[0] / W * 1e6), y = Math.round(p[1] / H * 1e6), key = `${x}:${y}`;
        let n = nodes.get(key);
        if (n === undefined) {
            let best = Infinity;
            for (let dx = -1; dx <= 1; dx++)
                for (let dy = -1; dy <= 1; dy++) {
                    const candidate = nodes.get(`${x + dx}:${y + dy}`), gap = Math.hypot(dx * W, dy * H);
                    if (candidate !== undefined && gap < best && gap <= Math.max(W, H) * 1.1) {
                        n = candidate;
                        best = gap;
                    }
                }
        }
        if (n === undefined) {
            n = points.length;
            points.push([x / 1e6, y / 1e6]);
            nodes.set(key, n);
        }
        return n;
    };
    for (let i = 0; i < segments.length; i++) {
        const s = segments[i]!, path = paths[s.line]!;
        for (const t of [...new Set(s.cuts)].sort((a, b) => a - b)) {
            const n = node([s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t]);
            if (path[path.length - 1] === n)
                continue;
            const before = path[path.length - 1];
            if (before !== undefined) {
                const key = streetPair(before, n);
                if (!known.has(key)) {
                    known.add(key);
                    edges.push({ a: before, b: n, line: s.line });
                }
            }
            path.push(n);
        }
        if (i % 128 === 127)
            await checkpoint();
    }
    return { points, edges, paths };
}
/** Walk directed half edges in angular order. Only simple bounded faces survive; trees do not invent blocks. */
export function streetFaces(graph: Pick<StreetGraph, 'points' | 'edges'>, W: number, H: number, maxSides = 192): number[][] {
    return streetWalks(graph, W, H).filter(ring => ring.length >= 3 && ring.length <= maxSides && new Set(ring).size === ring.length && signedArea(ring.map(n => graph.points[n]!)) > 1e-13);
}
/** Coarse public quarters may surround a precinct reached by a bridge in the graph.
 * Preserve that hole for access planning. Stored blocks still require simple faces. */
export function streetGrowthAreas(graph: Pick<StreetGraph, 'points' | 'edges'>, W: number, H: number): {
    outer: number[];
    holes: number[][];
}[] {
    const areas: {
        outer: number[];
        holes: number[][];
    }[] = [];
    for (const walk of streetWalks(graph, W, H)) {
        if (signedArea(walk.map(n => graph.points[n]!)) <= 1e-13)
            continue;
        const path: number[] = [], positions = new Map<number, number>(), loops: number[][] = [];
        for (const n of [...walk, walk[0]!]) {
            const at = positions.get(n);
            if (at === undefined) {
                positions.set(n, path.length);
                path.push(n);
                continue;
            }
            const loop = path.slice(at);
            if (loop.length >= 3 && loop.length <= 4096)
                loops.push(loop);
            for (const p of path.slice(at + 1))
                positions.delete(p);
            path.length = at + 1;
        }
        const outer = loops.filter(r => signedArea(r.map(n => graph.points[n]!)) > 1e-13), holes = loops.filter(r => signedArea(r.map(n => graph.points[n]!)) < -1e-13);
        for (const ring of outer)
            areas.push({ outer: ring, holes: holes.filter(h => inside(graph.points[h[0]!]!, ring.map(n => graph.points[n]!))) });
    }
    // A disconnected street circuit has its own positive face, but its exterior
    // walk cannot put a hole in the containing component. Without this nesting
    // step both faces receive infill, superimposing two unrelated local networks.
    const rings=areas.map(a=>a.outer.map(n=>graph.points[n]!)),sizes=rings.map(r=>Math.abs(signedArea(r))),nesting:[number,number][]=[];
    for(let i=0;i<areas.length;i++){
        let parent=-1;
        for(let j=0;j<areas.length;j++){
            if(i===j||sizes[j]!<=sizes[i]!||parent>=0&&sizes[j]!>=sizes[parent]!)continue;
            if(areas[i]!.outer.some(n=>areas[j]!.outer.includes(n)))continue;
            const p=rings[i]![0]!;
            if(inside(p,rings[j]!)&&!areas[j]!.holes.some(h=>inside(p,h.map(n=>graph.points[n]!))))parent=j;
        }
        if(parent>=0)nesting.push([parent,i]);
    }
    for(const [parent,i] of nesting)areas[parent]!.holes.push([...areas[i]!.outer].reverse());
    return areas;
}
function streetWalks(graph: Pick<StreetGraph, 'points' | 'edges'>, W: number, H: number): number[][] {
    const adj = new Map<number, number[]>();
    for (const { a, b } of graph.edges) {
        (adj.get(a) ?? (adj.set(a, []), adj.get(a)!)).push(b);
        (adj.get(b) ?? (adj.set(b, []), adj.get(b)!)).push(a);
    }
    // Dangling access spurs do not subdivide ground. Exclude their half edges from face walking, while preserving routing.
    const loose = [...adj.keys()].filter(n => adj.get(n)!.length < 2);
    for (let i = 0; i < loose.length; i++) {
        const n = loose[i]!;
        for (const q of adj.get(n) ?? []) {
            const list = adj.get(q)!;
            list.splice(list.indexOf(n), 1);
            if (list.length === 1)
                loose.push(q);
        }
        adj.delete(n);
    }
    for (const [n, list] of adj) {
        const p = graph.points[n]!;
        list.sort((a, b) => Math.atan2((graph.points[a]![1] - p[1]) * H, (graph.points[a]![0] - p[0]) * W) - Math.atan2((graph.points[b]![1] - p[1]) * H, (graph.points[b]![0] - p[0]) * W));
    }
    const walked = new Set<string>(), faces: number[][] = [];
    for (const { a, b } of graph.edges)
        for (const [start, next] of [[a, b], [b, a]]) {
            let p = start!, q = next!;
            if (!adj.has(p) || !adj.has(q) || walked.has(`${p}:${q}`))
                continue;
            const ring: number[] = [];
            for (let steps = 0; steps <= graph.edges.length * 2; steps++) {
                const key = `${p}:${q}`;
                if (walked.has(key))
                    break;
                walked.add(key);
                ring.push(p);
                const list = adj.get(q)!;
                const r = list[(list.indexOf(p) + list.length - 1) % list.length]!;
                p = q;
                q = r;
                if (p === start && q === next)
                    break;
            }
            if (ring.length >= 3)
                faces.push(ring);
        }
    return faces;
}
/** Union of adjacent accepted faces, retaining holes. No approximate hull or independently invented footprint. */
export function streetOutline(faces: readonly number[][], points: readonly MapPoint[]): PolygonArea[] {
    const boundary = new Map<string, [
        number,
        number
    ]>();
    for (const ring of faces)
        ring.forEach((a, i) => {
            const b = ring[(i + 1) % ring.length]!, reverse = `${b}:${a}`;
            if (boundary.has(reverse))
                boundary.delete(reverse);
            else
                boundary.set(`${a}:${b}`, [a, b]);
        });
    const adj = new Map<number, number[]>();
    for (const [a, b] of boundary.values()) {
        const list = adj.get(a) ?? [];
        list.push(b);
        adj.set(a, list);
    }
    const rings: MapPoint[][] = [], workLimit = boundary.size + faces.reduce((sum, face) => sum + face.length, 0);
    for (const [start, next] of [...boundary.values()]) {
        if (!boundary.has(`${start}:${next}`))
            continue;
        const ring: MapPoint[] = [];
        let a = start, b = next;
        for (let work = 0; work <= workLimit; work++) {
            ring.push(points[a]!);
            boundary.delete(`${a}:${b}`);
            if (b === start)
                break;
            const candidates = (adj.get(b) ?? []).filter(c => boundary.has(`${b}:${c}`));
            if (!candidates.length)
                break;
            const from = points[a]!, at = points[b]!, angle = Math.atan2(from[1] - at[1], from[0] - at[0]);
            candidates.sort((c, d) => { const turn = (n: number) => (angle - Math.atan2(points[n]![1] - at[1], points[n]![0] - at[0]) + Math.PI * 2) % (Math.PI * 2); return turn(c) - turn(d); });
            a = b;
            b = candidates[0]!;
        }
        if (ring.length >= 3)
            rings.push(ring);
    }
    const parts = rings.filter(ring => signedArea(ring) > 0).map(outer => ({ outer, holes: [] as MapPoint[][] }));
    for (const hole of rings.filter(ring => signedArea(ring) < 0)) {
        const part = parts.filter(p => inside(hole[0]!, p.outer)).sort((a, b) => signedArea(a.outer) - signedArea(b.outer))[0];
        if (part)
            part.holes.push(hole);
    }
    return parts;
}
