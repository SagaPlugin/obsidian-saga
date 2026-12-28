/** Plain ground geometry for a City's drawn structure (defences, bridges, quays), in metres of the map's frame. Presentation
 * only: nothing here is stored, and every shape comes from stored courses without a random stream. */
export type Spot = [number, number];
/** The way shadows fall on a City map: the engine's light stands in the north-west (`L.FABRIC.LIGHT`). */
export const SHADE = Math.SQRT1_2;
export const minus = (a: Spot, b: Spot): Spot => [a[0] - b[0], a[1] - b[1]];
export const apart = (a: Spot, b: Spot): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const along = (a: Spot, d: Spot, s: number, t = 0): Spot => [a[0] + d[0] * s - d[1] * t, a[1] + d[1] * s + d[0] * t];
export const heading = (a: Spot, b: Spot): Spot => { const l = apart(a, b); return l > 0 ? [(b[0] - a[0]) / l, (b[1] - a[1]) / l] : [1, 0]; };
/** A rectangle about `p`, turned to `d`: `hu` along it and `hv` across. */
export const box = (p: Spot, d: Spot, hu: number, hv = hu): Spot[] => [along(p, d, -hu, -hv), along(p, d, hu, -hv), along(p, d, hu, hv), along(p, d, -hu, hv)];
/** A regular polygon of `n` corners about `p`, its first side facing `d`. */
export const disc = (p: Spot, r: number, n = 14, d: Spot = [1, 0]): Spot[] => { const from = Math.atan2(d[1], d[0]) + Math.PI / n; return Array.from({ length: n }, (_, i) => [p[0] + Math.cos(from + i * 2 * Math.PI / n) * r, p[1] + Math.sin(from + i * 2 * Math.PI / n) * r]); };
export const areaOf = (ring: readonly Spot[]): number => ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
/** The convex hull of a few points, always wound alike, so a nonzero fill of many merges them into one shape. */
export function hull(points: readonly Spot[]): Spot[] {
	const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = (list: readonly Spot[]): Spot[] => { const out: Spot[] = [];
		for (const p of list) { while (out.length > 1) { const a = out[out.length - 2]!, b = out[out.length - 1]!; if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break; out.pop(); } out.push(p); }
		out.pop(); return out; };
	return [...half(sorted), ...half(sorted.reverse())];
}
/** The ground a convex body `length` metres of shadow tall darkens, its own footprint included. */
export const shadowOf = (ring: readonly Spot[], length: number): Spot[] => hull([...ring, ...ring.map(([x, y]): Spot => [x + SHADE * length, y + SHADE * length])]);
/** A course moved `by` metres to its left (its direction turned by a quarter), its corners mitred and never thrown far. */
export function offsetLine(line: readonly Spot[], by: number, closed = false): Spot[] {
	const n = line.length; if (n < 2) return [...line];
	return line.map((p, i) => { const a = i > 0 ? line[i - 1]! : closed ? line[n - 1]! : null, b = i < n - 1 ? line[i + 1]! : closed ? line[0]! : null, d0 = a ? heading(a, p) : heading(p, b!), d1 = b ? heading(p, b) : d0, m: Spot = [d0[0] + d1[0], d0[1] + d1[1]], l = Math.hypot(m[0], m[1]);
		if (l < .3) return along(p, d1, 0, by); const u: Spot = [m[0] / l, m[1] / l]; return along(p, u, 0, by / Math.max(.45, u[0] * d1[0] + u[1] * d1[1])); });
}
/** A line as points no further than `step` metres apart, every corner kept, with the direction at each. */
export function walk(line: readonly Spot[], step: number): { p: Spot; d: Spot }[] {
	const out: { p: Spot; d: Spot }[] = [];
	for (let i = 1; i < line.length; i++) { const a = line[i - 1]!, b = line[i]!, l = apart(a, b), d = heading(a, b), n = Math.max(1, Math.round(l / step)); if (l < .05) continue;
		for (let k = i > 1 ? 1 : 0; k <= n; k++) out.push({ p: along(a, d, l * k / n), d }); }
	return out;
}
/** Pairs of nodes joined end to end into courses, wherever a node ends exactly two of them. */
export function joined(pairs: readonly (readonly [number, number])[]): number[][] {
	const next = new Map<number, number[]>(); pairs.forEach(([a, b], i) => { for (const n of [a, b]) { const list = next.get(n); if (list) list.push(i); else next.set(n, [i]); } });
	const used = new Uint8Array(pairs.length), out: number[][] = [];
	const follow = (from: number, first: number): number[] => { const nodes = [from]; let at = from, k = first; for (;;) { used[k] = 1; const [a, b] = pairs[k]!; at = a === at ? b : a; nodes.push(at); const on = next.get(at)!; if (on.length !== 2) break; const other = on.find(j => !used[j]); if (other === undefined) break; k = other; } return nodes; };
	for (let i = 0; i < pairs.length; i++) for (const end of pairs[i]!) if (!used[i] && next.get(end)!.length !== 2) out.push(follow(end, i));
	for (let i = 0; i < pairs.length; i++) if (!used[i]) out.push(follow(pairs[i]![0], i));
	return out;
}
/** Path data of a map `W` by `H` kilometres from metres of its ground. Rings all wind alike, so a nonzero fill of many merges them. */
export function pen(W: number, H: number): { at: (p: Spot) => string; ring: (points: readonly Spot[]) => string; line: (points: readonly Spot[]) => string } {
	const at = (p: Spot) => `${Number((p[0] / W / 1000).toFixed(6))},${Number((p[1] / H / 1000).toFixed(6))}`;
	return { at, ring: points => `M${(areaOf(points) < 0 ? [...points].reverse() : points).map(at).join('L')}Z`, line: points => `M${points.map(at).join('L')}` };
}
