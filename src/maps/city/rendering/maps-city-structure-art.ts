import type { MapDocument } from '../../maps-model';
import type { PhysicalPath } from '../../rendering/maps-render-model';
import { urbanBlocks, urbanPoint, wallTowerFrames } from '../maps-city';
import { insetRing, streetSides, wallSides, STREET_WIDTH } from '../generation/maps-city-buildings';
import { inside } from '../../landscape/maps-v2-mesh';
import { CITY_CHOICES } from '../maps-city-profile';
import { streetSurface } from './maps-city-fabric';
import { cityGroundSteps } from '../generation/maps-city-ground';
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
    const ground = yield* cityGroundSteps(u, W, H);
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
    for (const [kind, path] of [['structure-block', block], ['structure-space', publicGround], ['structure-precinct', precinct]])
        if (path)
            out.push({ layer: 'urban', kind: kind!, path });
    for(const s of u.spaces)if(namedSpaces.has(s.id))out.push({layer:'urban',kind:'structure-space',path:course(s.nodes,true),label:namedSpaces.get(s.id)!});
    // Paving close up: courses along every public square's longest side and the joints across them, confined to the squares.
    let paving = '', joints = '';
    for (const s of u.spaces) {
        const km = s.nodes.map(n => { const p = urbanPoint(u, n); return [p[0] * W, p[1] * H] as [number, number]; }); let ux = 1, uy = 0, longest = 0;
        for (let i = 0; i < km.length; i++) { const a = km[i]!, b = km[(i + 1) % km.length]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > longest) { longest = l; ux = (b[0] - a[0]) / l; uy = (b[1] - a[1]) / l; } }
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity; for (const [x, y] of km) { const a = x * ux + y * uy, b = y * ux - x * uy; u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b); }
        const step = .0032, at = (a: number, b: number) => `${Number(((a * ux - b * uy) / W).toFixed(6))},${Number(((a * uy + b * ux) / H).toFixed(6))}`;
        if ((u1 - u0) * (v1 - v0) > 4e-2) continue;
        for (let a = Math.ceil(u0 / step) * step; a < u1; a += step) paving += `M${at(a, v0)}L${at(a, v1)}`;
        for (let b = Math.ceil(v0 / step) * step; b < v1; b += step) joints += `M${at(u0, b)}L${at(u1, b)}`;
    }
    const squares = u.spaces.map(s => course(s.nodes, true)).join('');
    if (paving) out.push({ layer: 'urban', kind: 'structure-paving', path: paving, width: .00025 / H, clipShape: squares, range: [H * 1000 * 1.2, Infinity] });
    if (joints) out.push({ layer: 'urban', kind: 'structure-paving-joints', path: joints, width: .00025 / H, clipShape: squares, range: [H * 1000 * 1.2, Infinity] });
    // A kerb of stone round every square close up: its outline stroked and clipped to the square, so only its inner half shows.
    if (squares) out.push({ layer: 'urban', kind: 'structure-kerb', path: squares, width: .0018 / H, clipShape: squares, range: [H * 1000 * .6, Infinity] });
    const pairs = (nodes: readonly number[]) => {
        let path = '';
        for (let i = 0; i < nodes.length; i += 2)
            path += course([nodes[i]!, nodes[i + 1]!]);
        return path;
    };
    // Each way is paved by the City's prosperity; beyond closed walls it is the poorer suburb's surface.
    const prosperity = Math.max(0, (CITY_CHOICES.prosperity as readonly string[]).indexOf(doc.generator.v2?.settlement?.profile.prosperity ?? 'modest'));
    const circuits = u.walls.filter(w => w.closed).map(w => w.nodes.map(n => urbanPoint(u, n))), firstWay = out.length;
    const beyond = (a: number, b: number): boolean => { if (!circuits.length) return false; const p = urbanPoint(u, a), q = urbanPoint(u, b), m: [number, number] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; return !circuits.some(r => inside(m, r)); };
    for (const [kind, nodes, width, cls] of [['street', u.ways.street, STREET_WIDTH.street/1000, 2], ['lane', u.ways.lane, STREET_WIDTH.lane/1000, 1], ['rural', u.ways.rural, .004, 0]] as const) {
        const bySurface = new Map<string, number[]>();
        for (let i = 0; i + 1 < nodes.length; i += 2) { const surface = cls ? streetSurface(cls, prosperity, beyond(nodes[i]!, nodes[i + 1]!)) : ''; (bySurface.get(surface) ?? bySurface.set(surface, []).get(surface)!).push(nodes[i]!, nodes[i + 1]!); }
        for (const [surface, list] of bySurface) for(let start=0;start<list.length;start+=256) {
            out.push({ layer: 'urban', kind: `structure-${kind}`, path: pairs(list.slice(start,start+256)), width: width / H, ...(surface ? { surface } : {}) });yield;
        }
    }
    const inheritedClasses = new Map(doc.generator.v2?.inherited?.anchors.filter(a=>a.ref.type==='road').map(a=>[a.ref.id,a.attributes?.class]));
    for (const s of u.streets) {
        const inherited = s.road ? inheritedClasses.get(s.road) : undefined;
        const kind = inherited === 'trail' ? 'lane' : s.class;
        // A road keeps one label; its stretches within and beyond the walls take their own surfaces.
        const runs = new Map<string, string>();
        for (let i = 0; i + 1 < s.nodes.length; i++) { const surface = streetSurface(kind === 'lane' ? 1 : 3, prosperity, beyond(s.nodes[i]!, s.nodes[i + 1]!)); runs.set(surface, (runs.get(surface) ?? '') + course([s.nodes[i]!, s.nodes[i + 1]!])); }
        for (const [surface, path] of runs) out.push({ layer: 'urban', kind: `structure-${kind}`, path, surface, width: STREET_WIDTH[kind] / 1000 / H, label: inherited === 'trail' ? 'Inherited trail' : s.class === 'main' ? 'Primary route' : 'Region road' });
    }
    // A casing beneath every public way: drawn only where a cartographic style's inks show it (`structure-casing`), on the
    // same path data as the way it edges, so the street hierarchy can read as cased lines without a second geometry.
    const casings = out.slice(firstWay).filter(p => p.kind !== 'structure-rural').map(p => ({ layer: 'urban', kind: `structure-casing-${p.kind.slice('structure-'.length)}`, path: p.path, ...(p.width ? { width: p.width } : {}) }));
    out.splice(firstWay, 0, ...casings);
    // A quay is dressed stone between edges, which a style may show (`structure-quay-edge`, on the same path data).
    if (u.quays.length) { const path = u.quays.map(quay => course(quay.nodes)).join('');
        out.push({ layer: 'urban', kind: 'structure-quay-edge', path, width: .0095 / H }, { layer: 'urban', kind: 'structure-quay', path, width: .008 / H }); }
    // The pier's footing beneath its derived plank deck (see maps-city-fabric.ts).
    for(const h of u.harbours)out.push({layer:'urban',kind:'structure-quay',path:pairs(h.piers),width:.0075/H,label:'Dock with terminal piers'});
    if (u.bridges.length)
        out.push({ layer: 'urban', kind: 'structure-bridge', path: u.bridges.map(bridge => course(bridge.nodes)).join(''), width: .015 / H });
    // Defences are drawn from their stored courses, towers and gates: a curtain as thick as its kind is built with its wall walk
    // close up, square towers turned with the wall and standing proud of it, and at each gate a passage through the wall between
    // two towers. A tower's top (its fighting platform) shows close up. Sizes in km.
    const SIZE = { town: { wall: .005, tower: .0055 }, citadel: { wall: .007, tower: .0072 }, precinct: { wall: .0035, tower: .0042 } } as const;
    const near = (H * 1000) * .3, walkWidth = (kind: keyof typeof SIZE) => SIZE[kind].wall * .62 / H;
    /** A square of half side `r` km about `p`, turned to the ground direction `d`. */
    const square = (p: readonly number[], d: readonly number[], r: number) => { const c = (s: number, t: number): [number, number] => [p[0]! + (d[0]! * r * s - d[1]! * r * t) / W, p[1]! + (d[1]! * r * s + d[0]! * r * t) / H]; return polygon([c(-1, -1), c(1, -1), c(1, 1), c(-1, 1)]); };
    let tops = '', arches = '';
    for (const wall of u.walls) {
        const size = SIZE[wall.kind] ?? SIZE.town, line = course(wall.nodes, wall.closed);
        out.push({ layer: 'urban', kind: 'structure-wall', path: line, width: size.wall / H, ...(wall.phase?{label:`${wall.kind} defence (${wall.closed?'circuit':'open run'}, phase ${wall.phase})`}:{}) });
        out.push({ layer: 'urban', kind: 'structure-wall-walk', path: line, width: walkWidth(wall.kind), range: [near, Infinity] });
        let path = '';
        for (const { at, dir } of wallTowerFrames(u, wall, W / H)) { path += square(at, dir, size.tower); tops += square(at, dir, size.tower * .55); }
        if(wall.ends) wall.ends.forEach((end,k)=>{if(end!=='bastion')return;const at=urbanPoint(u,wall.nodes[k?wall.nodes.length-1:0]!);path+=square(at,[1,0],size.tower*1.8);tops+=square(at,[1,0],size.tower*1.8*.7);});
        // Walls across water. A side over a stream or river runs from bank to bank. A culvert is one arch under the unbroken
        // wall; a water gate carries the wall over the river on a row of arches between a tower on each bank. Where the river
        // is too wide to span, the run ends at a larger tower on the bank, turned with the wall, and the river stays open.
        const turned = (a: readonly number[], b: readonly number[]): { d: [number, number]; km: number } => { const dx = (b[0]! - a[0]!) * W, dy = (b[1]! - a[1]!) * H, km = Math.hypot(dx, dy); return { d: km > 0 ? [dx / km, dy / km] : [1, 0], km }; };
        wall.ends?.forEach((end, k) => { if (end !== 'tower' || wall.nodes.length < 2) return; const last = wall.nodes.length - 1, at = urbanPoint(u, wall.nodes[k ? last : 0]!), { d } = turned(urbanPoint(u, wall.nodes[k ? last - 1 : 1]!), at);
            path += square(at, d, size.tower * 1.4); tops += square(at, d, size.tower * 1.4 * .6); });
        for (const crossing of wall.crossings ?? []) { const a = urbanPoint(u, wall.nodes[crossing.at]!), b = urbanPoint(u, wall.nodes[(crossing.at + 1) % wall.nodes.length]!), { d, km } = turned(a, b); if (!(km > 0)) continue;
            const gate = crossing.kind === 'water-gate', count = gate ? Math.max(2, Math.min(6, Math.round((km - .008) / .008))) : 1, clear = gate ? Math.max(0, km - .008) : Math.min(km, .012), bay = clear / count, half = gate ? bay * .31 : Math.min(.003, bay * .3), deep = size.wall * .5 + .0012;
            for (let n = 0; n < count; n++) { const s = (km - clear) / 2 + bay * (n + .5);
                arches += polygon(([[-half, -deep], [half, -deep], [half, deep], [-half, deep]] as const).map(([along, across]) => [a[0] + (d[0] * (s + along) - d[1] * across) / W, a[1] + (d[1] * (s + along) + d[0] * across) / H])); }
            if (gate) for (const at of [a, b]) { path += square(at, d, size.tower * 1.15); tops += square(at, d, size.tower * 1.15 * .58); } }
        if (path)
            out.push({ layer: 'urban', kind: 'structure-tower', path, width: .0009 / H });
    }
    // A gate: the passage through the wall, about the width of a main way, and a tower either side of it, turned with the wall.
    let passages = '', gateInk = '', waterGateInk = '';
    for (const gate of u.gates) {
        const wall = u.walls.find(w => w.id === gate.wall), at = wall ? wall.nodes.indexOf(gate.node) : -1, p = urbanPoint(u, gate.node), size = SIZE[wall?.kind ?? 'town'] ?? SIZE.town;
        // The gate lies along its wall: at a node of the course, between that node's neighbours; on a course's side (a gate
        // where a street crosses it), along the nearest side.
        let ux = 1, uy = 0;
        const along = (a: readonly number[], b: readonly number[]) => { const dx = (b[0]! - a[0]!) * W, dy = (b[1]! - a[1]!) * H, l = Math.hypot(dx, dy); if (l > 0) { ux = dx / l; uy = dy / l; } };
        if (wall && at >= 0) { const n = wall.nodes.length; along(urbanPoint(u, wall.nodes[at > 0 ? at - 1 : wall.closed ? n - 1 : at]!), urbanPoint(u, wall.nodes[at < n - 1 ? at + 1 : wall.closed ? 0 : at]!)); }
        else { let best = Infinity, from: readonly number[] | null = null, to: readonly number[] | null = null;
            for (const w of wall ? [wall] : u.walls) for (let i = 0; i + (w.closed ? 0 : 1) < w.nodes.length; i++) { const a = urbanPoint(u, w.nodes[i]!), b = urbanPoint(u, w.nodes[(i + 1) % w.nodes.length]!), ex = (b[0] - a[0]) * W, ey = (b[1] - a[1]) * H, px = (p[0] - a[0]) * W, py = (p[1] - a[1]) * H, t = Math.max(0, Math.min(1, (px * ex + py * ey) / (ex * ex + ey * ey || 1))), d = Math.hypot(px - t * ex, py - t * ey);
                if (d < best) { best = d; from = a; to = b; } }
            if (from && to) along(from, to); }
        const half = gate.kind === 'water' ? .0045 : .0035, deep = size.wall * .5 + .0035, side = half + size.tower, off = (s: number): [number, number] => [p[0] + ux * s / W, p[1] + uy * s / H];
        passages += polygon(([[-half, -deep], [half, -deep], [half, deep], [-half, deep]] as const).map(([s, t]) => [p[0] + (ux * s - uy * t) / W, p[1] + (uy * s + ux * t) / H]));
        const ink = square(off(-side), [ux, uy], size.tower * 1.05) + square(off(side), [ux, uy], size.tower * 1.05);
        tops += square(off(-side), [ux, uy], size.tower * .58) + square(off(side), [ux, uy], size.tower * .58);
        if(gate.kind==='water')waterGateInk+=ink;else gateInk+=ink;
    }
    if (passages) out.push({ layer: 'urban', kind: 'structure-gate-passage', path: passages });
    if (arches) out.push({ layer: 'urban', kind: 'structure-wall-arch', path: arches, label: 'Wall over water' });
    if (gateInk)
        out.push({ layer: 'urban', kind: 'structure-gate', path: gateInk, width: .0009 / H });
    if(waterGateInk)out.push({layer:'urban',kind:'structure-gate',path:waterGateInk,width:.0009/H,label:'Water gate'});
    if (tops) out.push({ layer: 'urban', kind: 'structure-tower-top', path: tops, width: .0005 / H, range: [near, Infinity] });

    return out;
}
