import type { Km } from './maps-city-blocks';
import { hash, random } from '../../maps-primitives';

/** The furlong lattice of a City's countryside and the cuts its fields are made with: what the countryside of a City map
 * (`maps-city-countryside.ts`) and what its Region shows of that countryside (`maps-city-projection.ts`) both read, so the two
 * lay the same furlongs and cut them the same way. No ground, no document and no allocation: a lattice follows from a layer's
 * key and its frame alone. */
export const SITES = 440, FURLONG = .11;
/** How far a furlong's site is drawn from its place on the square lattice, in furlongs. */
const JITTER = .7;
export type Piece = Km[];
/** Exact ray test with a bounded y-bin broad phase for repeatedly queried long
 * occupied outlines. Each edge keeps the original orientation/arithmetic. */
export function ringContains(ring:readonly Km[]):(point:Km)=>boolean {
    const test=(point:Km,edges:readonly number[])=>{let result=false;for(const i of edges){const a=ring[i]!,b=ring[(i+ring.length-1)%ring.length]!;if((a[1]>point[1])!==(b[1]>point[1])&&point[0]<(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0])result=!result;}return result;};
    if(ring.length<64){const edges=ring.map((_,i)=>i);return point=>test(point,edges);}
    const low=Math.min(...ring.map(p=>p[1])),high=Math.max(...ring.map(p=>p[1])),height=high-low;
    if(!height)return ()=>false;
    const bins:number[][]=Array.from({length:128},()=>[]),slot=(y:number)=>Math.min(127,Math.max(0,Math.floor((y-low)/height*128)));
    for(let i=0,j=ring.length-1;i<ring.length;j=i++)for(let k=slot(Math.min(ring[i]![1],ring[j]![1]));k<=slot(Math.max(ring[i]![1],ring[j]![1]));k++)bins[k]!.push(i);
    return point=>point[1]>=low&&point[1]<=high&&test(point,bins[slot(point[1])]!);
}
/** The sites of a frame's furlongs: a jittered lattice of at most `SITES` sites in the frame, never closer than `FURLONG`,
 * with one row and column beyond every edge. `sx[j * cols + i]` and `sy` are furlong `(i, j)`'s site in kilometres. */
export interface FurlongLattice { spacing: number; cols: number; rows: number; sx: number[]; sy: number[]; }
export function furlongSpacing(W: number, H: number): number { return Math.max(FURLONG, Math.sqrt(W * H / SITES)); }
export function furlongLattice(key: string, W: number, H: number): FurlongLattice {
	const rng = random(`${key}:countryside`), spacing = furlongSpacing(W, H), cols = Math.ceil(W / spacing) + 2, rows = Math.ceil(H / spacing) + 2, sx: number[] = [], sy: number[] = [];
	// Use the same bounded site precision that the Region stores. Reconstructing
	// slightly different faces there could otherwise move a holding into the City.
	for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { sx.push(jitterSite(jitterStep((i - .5 + (rng() - .5) * JITTER) * spacing,spacing,i),spacing,i)); sy.push(jitterSite(jitterStep((j - .5 + (rng() - .5) * JITTER) * spacing,spacing,j),spacing,j)); }
	return { spacing, cols, rows, sx, sy };
}
/** A site's draw as one of sixteen steps, and the site a step stands for: what a Region keeps of a furlong's place. */
export const jitterStep = (site: number, spacing: number, index: number): number => Math.max(0, Math.min(15, Math.round(((site / spacing - index + .5) / JITTER + .5) * 15)));
export const jitterSite = (step: number, spacing: number, index: number): number => (index - .5 + (step / 15 - .5) * JITTER) * spacing;
/** The width of one strip of an open field: a ninth of a furlong, 12 m at a town's scale. */
export const fieldStrip = (spacing: number): number => Math.min(.12, Math.max(.012, spacing / 9));
/** What everything drawn for furlong `k` is named from: the hash of the layer's key, never the long key itself. */
export const fieldStem = (key: string): string => hash(key).toString(36);
export const fieldSeed = (stem: string, k: number): number => hash(`${stem}:field:${k}`);
/** The course of the rotation a furlong of open field is in. */
export const OPEN_TONES = ['field', 'field-2', 'fallow'] as const;
/** A share, 0 to 1, drawn from a name. `hash` alone will not do for this: it is FNV, whose high bits hardly move with the last
 * characters of a name, so a share taken from it is nearly the same for every `j` of `…:i:j` and anything laid out by it comes
 * out in stripes. `random` mixes the hash before it is read. */
export const drawn = (name: string): number => random(name)();
export const areaOf = (ring: readonly Km[]): number => { let twice = 0; for (let i = 0; i < ring.length; i++) { const p = ring[i]!, q = ring[(i + 1) % ring.length]!; twice += p[0] * q[1] - q[0] * p[1]; } return twice / 2; };
export const middle = (ring: readonly Km[]): Km => { let x = 0, y = 0; for (const p of ring) { x += p[0]; y += p[1]; } return [x / ring.length, y / ring.length]; };
/** Intersection area with a convex holding. Unlike plot clipping this retains
 * tiny intersections: even a sliver of occupied City ground excludes a holding.
 * A concave subject may produce disconnected pieces; their joining edges cancel
 * in the signed area. Inputs use physical kilometres and positive orientation. */
export function holdingOverlap(holding: readonly Km[], area: {outer: readonly Km[]; holes: readonly Km[][]}): number {
    const intersection = (subject: readonly Km[]): number => {
        let ring = [...subject];
        for(let i=0;i<holding.length&&ring.length;i++){
            const a=holding[i]!,b=holding[(i+1)%holding.length]!,dx=b[0]-a[0],dy=b[1]-a[1],out:Km[]=[];
            for(let j=0;j<ring.length;j++){
                const p=ring[j]!,q=ring[(j+1)%ring.length]!,u=dx*(p[1]-a[1])-dy*(p[0]-a[0]),v=dx*(q[1]-a[1])-dy*(q[0]-a[0]);
                if(u>=0)out.push(p);
                if(u>0&&v<0||u<0&&v>0){const t=u/(u-v);out.push([p[0]+t*(q[0]-p[0]),p[1]+t*(q[1]-p[1])]);}
            }
            ring=out;
        }
        return Math.abs(areaOf(ring));
    };
    return Math.max(0,intersection(area.outer)-area.holes.reduce((sum,hole)=>sum+intersection(hole),0));
}
/** The part of a convex ring where `nx·x + ny·y + c` is not negative, or null where that is nothing worth keeping. */
export function clip(ring: readonly Km[], nx: number, ny: number, c: number): Piece | null {
	const out: Piece = []; let all = true;
	for (let i = 0; i < ring.length; i++) {
		const p = ring[i]!, q = ring[(i + 1) % ring.length]!, a = nx * p[0] + ny * p[1] + c, b = nx * q[0] + ny * q[1] + c;
		if (a >= 0) out.push(p); else all = false;
		if (a > 0 && b < 0 || a < 0 && b > 0) { const t = a / (a - b); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
	}
	return all ? ring as Piece : out.length >= 3 && Math.abs(areaOf(out)) > 1e-7 ? out : null;
}
/** A convex ring in bands of `width` across the direction `(ux, uy)`, each band narrowed by `margin` on both sides. Bands are
 * counted from the frame's corner, so the pieces of one furlong are cut on the same lines. */
export function bands(ring: readonly Km[], ux: number, uy: number, width: number, margin: number): Piece[] {
	let low = Infinity, high = -Infinity; for (const p of ring) { const v = p[1] * ux - p[0] * uy; if (v < low) low = v; if (v > high) high = v; }
	const out: Piece[] = [];
	for (let b = Math.floor(low / width); b * width < high; b++) { const under = clip(ring, -uy, ux, -(b * width + margin)), band = under && clip(under, uy, -ux, (b + 1) * width - margin); if (band) out.push(band); }
	return out;
}
/** The long direction of a ring: the axis its corners are spread along most. */
export function axis(ring: readonly Km[]): [number, number] {
	const [mx, my] = middle(ring); let xx = 0, xy = 0, yy = 0; for (const p of ring) { const dx = p[0] - mx, dy = p[1] - my; xx += dx * dx; xy += dx * dy; yy += dy * dy; }
	const turn = Math.atan2(2 * xy, xx - yy) / 2; return [Math.cos(turn), Math.sin(turn)];
}
/** A convex piece drawn back by `way` from every side of the furlong `ring` it was cut from: the headland and the way between two furlongs. */
export function standBack(piece: Piece, ring: readonly Km[], way: number): Piece | null {
	let rest: Piece | null = piece;
	for (let i = 0; rest && i < ring.length; i++) { const p = ring[i]!, q = ring[(i + 1) % ring.length]!, ex = q[0] - p[0], ey = q[1] - p[1], far = Math.hypot(ex, ey); if (far > 1e-9) rest = clip(rest, -ey / far, ex / far, (ey * p[0] - ex * p[1]) / far - way); }
	return rest;
}
/** What is left of a convex ring outside another, both of positive area, as convex pieces. */
export function carve(ring: Piece, hole: readonly Km[], out: Piece[]): void {
	// A shared spatial bucket is only a candidate. Reject disjoint convex polygons before cutting: otherwise the extended sides of a hole
	// outside the ring needlessly subdivide it into many thin fragments.
	const separated = (a: readonly Km[], b: readonly Km[]): boolean => a.some((p, i) => { const q = a[(i + 1) % a.length]!, dx = q[0] - p[0], dy = q[1] - p[1]; return Math.hypot(dx, dy) > 1e-12 && b.every(r => dx * (r[1] - p[1]) - dy * (r[0] - p[0]) <= 0); });
	if (separated(hole, ring) || separated(ring, hole)) { out.push(ring); return; }
	let rest: Piece | null = ring;
	for (let i = 0; i < hole.length && rest; i++) {
		const a = hole[i]!, b = hole[(i + 1) % hole.length]!, nx = -(b[1] - a[1]), ny = b[0] - a[0], c = -(nx * a[0] + ny * a[1]), outside = clip(rest, -nx, -ny, -c);
		if (outside === rest) { out.push(rest); return; }
		if (outside) out.push(outside);
		rest = clip(rest, nx, ny, c);
	}
}
/** The part of a convex ring that lies on another of positive area, or null. */
export function overlap(ring: Piece, other: readonly Km[]): Piece | null {
	let rest: Piece | null = ring;
	for (let i = 0; rest && i < other.length; i++) { const p = other[i]!, q = other[(i + 1) % other.length]!, ex = q[0] - p[0], ey = q[1] - p[1], far = Math.hypot(ex, ey); if (far > 1e-9) rest = clip(rest, -ey / far, ex / far, (ey * p[0] - ex * p[1]) / far); }
	return rest;
}
/** The stretches of a side that lie on ground given as convex pieces of positive area, joined where the pieces meet. */
export function stretches(a: Km, b: Km, pieces: readonly (readonly Km[])[]): [Km, Km][] {
	const held: [number, number][] = [], far = Math.hypot(b[0] - a[0], b[1] - a[1]); if (far < 1e-9) return [];
	for (const piece of pieces) { let from = 0, to = 1;
		for (let i = 0; i < piece.length && to > from; i++) { const p = piece[i]!, q = piece[(i + 1) % piece.length]!, ex = q[0] - p[0], ey = q[1] - p[1], side = Math.hypot(ex, ey); if (side < 1e-9) continue;
			const at = (ex * (a[1] - p[1]) - ey * (a[0] - p[0])) / side, end = (ex * (b[1] - p[1]) - ey * (b[0] - p[0])) / side; if (at < -1e-9 && end < -1e-9) { to = 0; break; } if (at < 0 && end > 0) from = Math.max(from, at / (at - end)); else if (at > 0 && end < 0) to = Math.min(to, at / (at - end)); }
		if ((to - from) * far > 1e-6) held.push([from, to]); }
	const at = (t: number): Km => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], out: [Km, Km][] = []; let run: [number, number] | null = null;
	for (const [from, to] of held.sort((u, v) => u[0] - v[0])) { if (run && (from - run[1]) * far < 1e-4) run[1] = Math.max(run[1], to); else { if (run) out.push([at(run[0]), at(run[1])]); run = [from, to]; } }
	if (run) out.push([at(run[0]), at(run[1])]); return out;
}
/** Closes: a piece halved, and halved again to `depth` where it is larger than `least`, each cut leaning as a hedge does. */
export function closes(piece: Piece, name: string, least: number, depth = 2): Piece[] {
	const out: Piece[] = [], draw = random(name), halve = (part: Piece, level: number): void => {
		if (level >= depth || Math.abs(areaOf(part)) < least) { out.push(part); return; }
		const [ax, ay] = axis(part), lean = (draw() - .5) * .7, nx = ax * Math.cos(lean) - ay * Math.sin(lean), ny = ax * Math.sin(lean) + ay * Math.cos(lean), [mx, my] = middle(part), c = -(nx * mx + ny * my), one = clip(part, nx, ny, c), two = clip(part, -nx, -ny, -c);
		if (!one || !two || one === part || two === part) { out.push(part); return; } halve(one, level + 1); halve(two, level + 1); };
	halve(piece, 0); return out;
}
