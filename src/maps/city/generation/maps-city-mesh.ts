
/** Shared bounded furlong geometry for countryside and compact Region projection. It no longer plans urban streets.
 * Faces around sites tile the ground. Shared short edges may be merged; protected faces retain their crossing edges. */
export interface UrbanMesh { x: number[]; y: number[]; rings: number[][]; }

/** The mesh in steps: it pauses where a caller may yield, and returns the same faces however it is run. */
export function* urbanMeshSteps(sx: readonly number[], sy: readonly number[], merge: number, keep: (site: number) => boolean = () => false): Generator<void, UrbanMesh> {
	const n = sx.length; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (let i = 0; i < n; i++) { if (sx[i]! < x0) x0 = sx[i]!; if (sx[i]! > x1) x1 = sx[i]!; if (sy[i]! < y0) y0 = sy[i]!; if (sy[i]! > y1) y1 = sy[i]!; }
	const span = Math.max(x1 - x0, y1 - y0, 1e-6) * 24, mx = (x0 + x1) / 2, my = (y0 + y1) / 2, px = [...sx, mx - span, mx + span, mx], py = [...sy, my - span, my - span, my + span];
	// Triangles as parallel lists: corners, and the centre and squared radius of the circle through them.
	const ta: number[] = [], tb: number[] = [], tc: number[] = [], ox: number[] = [], oy: number[] = [], rr: number[] = [];
	const add = (a: number, b: number, c: number): void => {
		const ax = px[a]!, ay = py[a]!, bx = px[b]! - ax, by = py[b]! - ay, cx = px[c]! - ax, cy = py[c]! - ay, d = 2 * (bx * cy - by * cx);
		ta.push(a); tb.push(b); tc.push(c);
		if (Math.abs(d) < 1e-18) { ox.push(ax); oy.push(ay); rr.push(Infinity); return; }
		const ux = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d, uy = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d;
		ox.push(ax + ux); oy.push(ay + uy); rr.push(ux * ux + uy * uy);
	};
	add(n, n + 1, n + 2);
	const K = n + 3, rim = new Map<number, number>();
	for (let i = 0; i < n; i++) {
		const x = px[i]!, y = py[i]!; rim.clear();
		for (let t = ta.length - 1; t >= 0; t--) {
			const dx = x - ox[t]!, dy = y - oy[t]!; if (dx * dx + dy * dy >= rr[t]!) continue;
			const a = ta[t]!, b = tb[t]!, c = tc[t]!;
			// A side two removed triangles share lies inside the hole; what is left is its rim.
			for (const k of [a < b ? a * K + b : b * K + a, b < c ? b * K + c : c * K + b, c < a ? c * K + a : a * K + c]) { if (rim.has(k)) rim.delete(k); else rim.set(k, 1); }
			const last = ta.length - 1; ta[t] = ta[last]!; tb[t] = tb[last]!; tc[t] = tc[last]!; ox[t] = ox[last]!; oy[t] = oy[last]!; rr[t] = rr[last]!;
			ta.pop(); tb.pop(); tc.pop(); ox.pop(); oy.pop(); rr.pop();
		}
		for (const k of rim.keys()) add(Math.floor(k / K), k % K, i);
		if (i % 24 === 23) yield;
	}
	// Each site's face is the centres of the triangles around it, in the order they lie around the site.
	const around: number[][] = Array.from({ length: n }, () => []), open = new Uint8Array(n);
	for (let t = 0; t < ta.length; t++) { const corners = [ta[t]!, tb[t]!, tc[t]!], outer = corners.some(v => v >= n); for (const v of corners) if (v < n) { if (outer) open[v] = 1; around[v]!.push(t); } }
	const group = ta.map((_, t) => t), find = (t: number): number => { while (group[t] !== t) { group[t] = group[group[t]!]!; t = group[t]!; } return t; };
	const faces = around.map((list, i) => open[i] || list.length < 3 ? [] : list.map(t => [Math.atan2(oy[t]! - py[i]!, ox[t]! - px[i]!), t] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(item => item[1]));
	const once = new Set<number>(), fixed = new Set<number>(); faces.forEach((face, i) => { if (keep(i)) face.forEach((t, k) => { const u = face[(k + 1) % face.length]!, id = Math.min(t, u) * ta.length + Math.max(t, u); if (once.has(id)) fixed.add(id); else once.add(id); }); });
	for (const face of faces) face.forEach((t, k) => { const u = face[(k + 1) % face.length]!; if (!fixed.has(Math.min(t, u) * ta.length + Math.max(t, u)) && Math.hypot(ox[t]! - ox[u]!, oy[t]! - oy[u]!) < merge) group[find(t)] = find(u); });
	yield;
	const sumX = new Map<number, number>(), sumY = new Map<number, number>(), members = new Map<number, number>();
	for (let t = 0; t < ta.length; t++) { const g = find(t); sumX.set(g, (sumX.get(g) ?? 0) + ox[t]!); sumY.set(g, (sumY.get(g) ?? 0) + oy[t]!); members.set(g, (members.get(g) ?? 0) + 1); }
	const index = new Map<number, number>(), x: number[] = [], y: number[] = [];
	const rings = faces.map(face => {
		const ring: number[] = [];
		for (const t of face) { const g = find(t); let at = index.get(g); if (at === undefined) { at = x.length; index.set(g, at); x.push(sumX.get(g)! / members.get(g)!); y.push(sumY.get(g)! / members.get(g)!); } if (ring[ring.length - 1] !== at && ring[0] !== at) ring.push(at); }
		return ring.length >= 3 ? ring : [];
	});
	return { x, y, rings };
}
/** The same mesh without yielding, for a bounded number of sites a view derives at once. */
export function urbanMeshNow(sx: readonly number[], sy: readonly number[], merge: number, keep: (site: number) => boolean = () => false): UrbanMesh {
	const steps = urbanMeshSteps(sx, sy, merge, keep);
	for (let step = steps.next(); ; step = steps.next()) if (step.done) return step.value;
}
