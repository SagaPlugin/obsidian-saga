import type { PhysicalPath } from '../../rendering/maps-render-model';
import { urbanPoint, wallTowerFrames, type UrbanGeometryV3 } from '../maps-city';
import { along, apart, areaOf, box, disc, heading, offsetLine, pen, SHADE, shadowOf, type Spot } from './maps-city-art-geometry';
import type { WaterIndex } from './maps-city-water-art';
import type { CityTheme } from '../maps-city-profile';

/** Defences of a City, drawn from their stored courses, towers, crossings and gates: a curtain with a crenellated parapet along
 * its outer edge and a walk behind it, towers in one manner for each circuit, a gatehouse over each way in, and arches where the
 * wall stands over a stream. Presentation only: which manner a circuit is built in follows the City's own seed. Desert builds on the same courses in
 * mud brick: buttresses along the curtain's outer face, and towers and gatehouses with flat tops behind battlements, never a roof.
 * Chinese builds broader ones faced with grey brick: bastions standing out from the wall, halls with sweeping roofs on some of them and on its corners, and a
 * gate tower on a platform over each passage, with two eaves over a principal street. Fantasy builds in pale stone: round towers, each under a pointed cone of slate
 * with a scalloped eave, and over each passage a swept roof between two taller towers under white cones; a poor City leaves some towers open and has no white.
 * Classical builds in pale cut stone: every tower is square, some of them under a low tiled roof, and over each passage an arched gate with a flat top stands between two of them.
 * Norse builds in timber: a grassed bank faced with logs under a roofed walk, square log towers under tall pointed roofs, and over each passage one tower with two roofs, the upper one dark; a poor City's walk is open. Sizes in metres. */
const SIZE = { town: { wall: 5, tower: 5.5 }, citadel: { wall: 7, tower: 7.2 }, precinct: { wall: 3.5, tower: 4.2 } } as const;
const BROAD = { town: { wall: 7, tower: 5.4 }, citadel: { wall: 8.4, tower: 6.4 }, precinct: { wall: 4.6, tower: 4 } } as const;
/** The kinds this module draws, in the order they lie: all of them above the buildings (see `maps-v2-presentation.ts`). */
export const DEFENCE_KINDS: ReadonlySet<string> = new Set(['structure-wall-arch', 'structure-wall-mouth', 'structure-wall-grate', 'structure-wall-bank', 'structure-defence-shadow', 'structure-wall-buttress', 'structure-wall', 'structure-wall-walk', 'structure-wall-parapet', 'structure-wall-merlon', 'structure-wall-log', ...[0, 1, 2].map(t => `structure-wall-roof-${t}`), 'structure-wall-row', 'structure-wall-ridge', 'structure-tower', 'structure-tower-top', 'structure-tower-merlon', 'structure-gate-passage', 'structure-gate-house', 'structure-gate-mouth', 'structure-gate',
	...['slate', 'tile'].flatMap(m => [0, 1, 2].map(t => `structure-cap-${m}-${t}`)), 'structure-cap-line',
	'structure-cap-timber', ...['grey', 'green'].flatMap(m => [0, 1, 2].map(t => `structure-cap-${m}-${t}`)), 'structure-cap-shade', 'structure-cap-row', 'structure-cap-eave', 'structure-cap-ridge', 'structure-cap-glaze',
	...['sky', 'white'].flatMap(m => [0, 1, 2].map(t => `structure-cap-${m}-${t}`)), 'structure-cap-tip',
	...[0, 1, 2].map(t => `structure-cap-sun-${t}`), 'structure-cap-rib', 'structure-cap-hip', ...['wood', 'tar'].flatMap(m => [0, 1, 2].map(t => `structure-cap-${m}-${t}`))]);
const mix = (seed: number, n: number): number => { let h = Math.imul(seed ^ Math.imul(n + 1, 0x9e3779b1), 0x85ebca6b); h = Math.imul(h ^ h >>> 13, 0xc2b2ae35); return ((h ^ h >>> 16) >>> 0) / 4294967296; };
/** Gates of one wall closer than this share a gatehouse. */
const GATE_JOIN = 24;
/** A buttress of a mud-brick wall: about how far apart they stand, how far each stands out, and half its width. */
const BUTTRESS = { apart: 8.5, out: 1.25, half: .85 } as const;
interface Tower { p: Spot; d: Spot; r: number; round: boolean; roofed: boolean }

export function cityDefenceArt(u: UrbanGeometryV3, W: number, H: number, water: WaterIndex | null, theme: CityTheme = 'european', prosperity = 1): PhysicalPath[] {
	if (!u.walls.length && !u.gates.length) return [];
	const at = (n: number): Spot => { const p = urbanPoint(u, n); return [p[0] * W * 1000, p[1] * H * 1000]; }, { ring, line } = pen(W, H), w = (m: number) => m / 1000 / H, px = H * 1000;
	const near = px * .3, close = px * .9, out: PhysicalPath[] = [], centre = u.centres[0] ? at(u.centres[0].node) : null, seed = u.development.seed, flat = theme === 'desert', brick = theme === 'chinese', pale = theme === 'fantasy', cut = theme === 'classical', logs = theme === 'norse', SIZES = brick ? BROAD : SIZE;
	let shadow = '', buttresses = '', passages = '', house = '', mouths = '', tips = '', collars = '', wetMouths = '', grates = '', tops = '', merlons = '', lines = '', hips = '', ribs = '', faces = '', walkRows = '', walkRidges = '';
	const banks = new Map<number, string>(), walks = ['', '', ''];
	const roofs = new Map<string, string>(), towerPaths: string[] = u.walls.map(() => ''), stood: { p: Spot; r: number }[] = [];
	const covering = cut ? 'sun' : mix(seed, 3) < .55 ? 'slate' : 'tile';
	/** Roof planes from an eave ring to its peak or ridge, each in the tone its slope takes from the light. */
	const plane = (points: readonly Spot[], fall: Spot, tile: string = covering) => { const t = -(fall[0] + fall[1]) * SHADE, key = `structure-cap-${tile}-${t > .3 ? 0 : t < -.3 ? 2 : 1}`; roofs.set(key, (roofs.get(key) ?? '') + ring(points)); };
	/** A round tower of pale stone. Its cone is cut in points along its eave and stands within the parapet; `white` is a gate's, taller than the wall's own. */
	const spire = (p: Spot, r: number, white: boolean, open: boolean): string => {
		const body = disc(p, r, 20); stood.push({ p, r }); if (open) return build({ p, d: [1, 0], r, round: true, roofed: false }); shadow += ring(shadowOf(body, white ? 9.5 : 7));
		const points = 9 + Math.floor(mix(seed, Math.round(p[0] * 7 + p[1] * 3)) * 3), turn = mix(seed, Math.round(p[0] * 5 + p[1] * 11)) * 6.28, reach = r * (white ? .83 : .78), rim = Array.from({ length: points * 2 }, (_, i): Spot => { const a = turn + i * Math.PI / points, l = reach * (i % 2 ? .87 : 1.07); return [p[0] + Math.cos(a) * l, p[1] + Math.sin(a) * l]; });
		rim.forEach((a, i) => { const b = rim[(i + 1) % rim.length]!; plane([a, b, p], heading(p, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]), white ? 'white' : 'sky'); }); lines += ring(rim); tips += ring(disc(p, Math.max(.4, r * .14), 8)); return ring(body); };
	const build = (t: Tower): string => {
		const n = 16, body = t.round ? disc(t.p, t.r, n, t.d) : box(t.p, t.d, t.r * .93); stood.push({ p: t.p, r: t.r }); shadow += ring(shadowOf(body, t.roofed ? 7 : 5));
		if (t.roofed) { const eave = t.round ? disc(t.p, t.r + .35, n, t.d) : box(t.p, t.d, t.r * .93 + .4);
			eave.forEach((a, i) => { const b = eave[(i + 1) % eave.length]!, m: Spot = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; plane([a, b, t.p], heading(t.p, m)); if (cut) { // Rows of tiles down each side of a low roof, and a pale line along its hips.
				hips += line([a, t.p]); for (let k = 0, l = apart(a, b), many = Math.max(4, Math.round(l / .95)); k < many; k++) { const s = (k + .5) / many, up = Math.min(s, 1 - s) * 2, q: Spot = [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]; ribs += line([q, [q[0] + (t.p[0] - m[0]) * up, q[1] + (t.p[1] - m[1]) * up]]); }
			} else if (!t.round) lines += line([a, t.p]); }); lines += ring(eave); }
		else { const inner = t.round ? disc(t.p, t.r - 1.35, n, t.d) : box(t.p, t.d, t.r * .93 - 1.3); tops += ring(inner);
			// Merlons stand round the edge with a gap as wide as most of one between them.
			if (t.round) { const count = Math.max(8, Math.round(2 * Math.PI * t.r / 2.5)); for (let i = 0; i < count; i++) { const a = i * 2 * Math.PI / count, d: Spot = [Math.cos(a), Math.sin(a)]; merlons += ring(box(along(t.p, d, t.r - .62), d, .42, .72)); } }
			else for (let q = 0; q < 4; q++) { const d: Spot = q % 2 ? [-t.d[1], t.d[0]] : t.d, sign = q < 2 ? 1 : -1, half = t.r * .93, count = Math.max(3, Math.round(half * 2 / 2.5)); for (let i = 0; i < count; i++) merlons += ring(box(along(t.p, d, half * 2 * (i + .5) / count - half, sign * (half - .55)), d, .72, .42)); } }
		return ring(body); };
	/** A tower of logs, crossed at its corners, under a pointed roof that stands within its walls; over a gate a second, darker one on top of the first. */
	const timbered = (p: Spot, d: Spot, hu: number, hv: number, roofed: boolean, two: boolean): string => {
		const body = box(p, d, hu, hv), normal: Spot = [-d[1], d[0]], at_ = (z: number): Spot[] => box(p, d, Math.max(.01, hu - z), Math.max(.01, hv - z)); stood.push({ p, r: Math.max(hu, hv) }); shadow += ring(shadowOf(body, two ? 11 : roofed ? 8.5 : 5));
		for (const s of [-1, 1]) for (const t of [-1, 1]) { merlons += ring(box(along(p, d, s * (hu + .3), t * (hv - .45)), d, .34, .26)) + ring(box(along(p, d, s * (hu - .45), t * (hv + .3)), d, .26, .34)); }
		if (!roofed) { tops += ring(at_(1.1)); return ring(body); }
		const least = Math.min(hu, hv), roof = (from: number, to: number | null, tile: string): void => { const eave = at_(from), ridge: [Spot, Spot] = [along(p, d, -Math.max(0, hu - hv)), along(p, d, Math.max(0, hu - hv))], up = to === null ? null : at_(to);
			eave.forEach((a, i) => { const b = eave[(i + 1) % 4]!, fall: Spot = i === 0 ? [-normal[0], -normal[1]] : i === 1 ? d : i === 2 ? normal : [-d[0], -d[1]], top: Spot[] = up ? [up[(i + 1) % 4]!, up[i]!] : i === 0 ? [ridge[1], ridge[0]] : i === 1 ? [ridge[1]] : i === 2 ? [ridge[0], ridge[1]] : [ridge[0]]; plane([a, b, ...top], fall, tile); lines += line([a, up ? up[i]! : ridge[i === 0 || i === 3 ? 0 : 1]]); });
			for (let z = from + .85; z < (to ?? least) - .3; z += .85) halls.rows += ring(at_(z)); lines += ring(eave); if (!up) { if (hu > hv + .3) lines += line(ridge); for (const e of hu > hv + .3 ? ridge : [p]) tips += ring(disc(e, .34, 8)); } };
		if (!two) roof(.62, null, 'wood'); else { const z = .5 + least * .34; roof(.5, z, 'wood'); const q = at_(z); q.forEach((a, i) => { const b = q[(i + 1) % 4]!, h = heading(a, b); if (h[1] - h[0] > .2 && z < least) halls.shade += ring([a, b, [b[0] + SHADE * 1.1, b[1] + SHADE * 1.1], [a[0] + SHADE * 1.1, a[1] + SHADE * 1.1]]); }); roof(z, null, prosperity > 0 ? 'tar' : 'wood'); }
		return ring(body); };
	const halls = { timber: '', shade: '', rows: '', eaves: '', ridges: '', glazed: '' };
	/** A hall on a wall: a hipped gable with upturned corners about `m`, its ridge along `d`, over a lower eave where `two`; `hu` and `hv` reach to its eaves. */
	const hall = (m: Spot, d: Spot, hu: number, hv: number, two: boolean, tile: 'grey' | 'green'): void => { const on = (s: number, t: number): Spot => along(m, d, s, t), normal: Spot = [-d[1], d[0]]; halls.timber += ring(box(m, d, hu + .3, hv + .3));
		const tier = (a: number, b: number, r: number, g: number, top: boolean): void => { const lift = Math.min(.8, .2 + Math.min(a, b) * .1);
			for (const s of [-1, 1]) { const long = [on(-a - lift, s * (b + lift)), on(-a * .62, s * b), on(a * .62, s * b), on(a + lift, s * (b + lift))], short = [on(s * (a + lift), -b - lift), on(s * a, -b * .5), on(s * a, b * .5), on(s * (a + lift), b + lift)];
				plane([...long, on(r, s * g), ...(top ? [on(r, 0), on(-r, 0)] : []), on(-r, s * g)], [normal[0] * s, normal[1] * s], tile); plane([...short, on(s * r, g), on(s * r, -g)], [d[0] * s, d[1] * s], tile); halls.eaves += line(long) + line(short);
				for (let n = 0, many = Math.max(3, Math.round(a * 2 / .9)); n < many; n++) { const x = -a + (2 * n + 1) * a / many, from = Math.abs(x) <= r ? top ? 0 : g : g + (Math.abs(x) - r) / (a - r) * (b - g); halls.rows += line([on(x, s * from), on(x, s * b)]); }
				for (const t of [-1, 1]) { const hip = line([on(s * r, t * g), on(s * (a + lift), t * (b + lift))]); if (tile === 'green') halls.glazed += hip; else halls.ridges += hip; } }
			if (!top) return; const ridge = line([on(-r, 0), on(r, 0)]) + line([on(-r, -g), on(-r, g)]) + line([on(r, -g), on(r, g)]); if (tile === 'green') halls.glazed += ridge; else halls.ridges += ridge; };
		const lower = two ? Math.min(1.7, hv * .36) : 0, a = hu - lower, b = hv - lower, fall = Math.min(b * .62, a * .45); if (two) { tier(hu, hv, a, b, false); const q = box(m, d, a, b); q.forEach((p, i) => { const e = q[(i + 1) % 4]!, h = heading(p, e); if (h[1] - h[0] > .2) halls.shade += ring([p, e, [e[0] + SHADE * 1.1, e[1] + SHADE * 1.1], [p[0] + SHADE * 1.1, p[1] + SHADE * 1.1]]); }); } tier(a, b, a - fall, b - fall, true); };
	/** A brick platform or bastion with a paved top behind battlements. */
	const platform = (m: Spot, d: Spot, hu: number, hv: number): string => { const body = box(m, d, hu, hv); shadow += ring(shadowOf(body, 5)); tops += ring(box(m, d, hu - 1.15, hv - 1.15)); stood.push({ p: m, r: Math.max(hu, hv) });
		for (const [along_, half, off] of [[true, hu, hv], [false, hv, hu]] as const) for (const s of [-1, 1]) { const n = Math.max(2, Math.round(half * 2 / 2.2)), e: Spot = along_ ? d : [-d[1], d[0]]; for (let k = 0; k < n; k++) { const t = half * 2 * (k + .5) / n - half; merlons += ring(box(along_ ? along(m, d, t, s * (off - .5)) : along(m, d, s * (off - .5), t), e, .62, .38)); } }
		return ring(body); };
	/** The merlons along a parapet: short strokes with a gap between them. */
	const teeth = (points: readonly Spot[], closed: boolean): string => { let d = ''; for (let i = 0; i + (closed ? 0 : 1) < points.length; i++) { const a = points[i]!, b = points[(i + 1) % points.length]!, l = apart(a, b), n = Math.max(1, Math.round(l / 2.7)), e = heading(a, b); for (let k = 0; k < n; k++) d += line([along(a, e, l * (k + .2) / n), along(a, e, l * (k + .8) / n)]); } return d; };
	const clear = (p: Spot, r: number): boolean => stood.every(s => apart(s.p, p) > (brick ? s.r + r * 1.45 : (s.r + r) * (logs ? 1.3 : .92)));

	// Gates first: a tower of the wall that would stand in one gives way to it.
	const gateInk = { land: '', water: '' };
	const placed = u.gates.map(gate => {
		const wall = u.walls.find(v => v.id === gate.wall), k = wall ? wall.nodes.indexOf(gate.node) : -1, p = at(gate.node); let d: Spot = [1, 0], foot = p;
		// The gate lies along its wall: at a node of the course, between that node's neighbours; on a course's side, along it.
		if (wall && k >= 0) { const n = wall.nodes.length; d = heading(at(wall.nodes[k > 0 ? k - 1 : wall.closed ? n - 1 : k]!), at(wall.nodes[k < n - 1 ? k + 1 : wall.closed ? 0 : k]!)); }
		else { let best = Infinity; for (const v of wall ? [wall] : u.walls) for (let i = 0; i + (v.closed ? 0 : 1) < v.nodes.length; i++) { const a = at(v.nodes[i]!), b = at(v.nodes[(i + 1) % v.nodes.length]!), e = heading(a, b), s = Math.max(0, Math.min(apart(a, b), (p[0] - a[0]) * e[0] + (p[1] - a[1]) * e[1])), q = along(a, e, s), far = apart(p, q); if (far < best) { best = far; d = e; foot = q; } } }
		return { p: foot, d, wall, water: gate.kind === 'water' }; });
	// Principal streets pass under the greater gates; in a comfortable City the two of them nearest its middle are roofed in green.
	const passes = (p: Spot): boolean => u.streets.some(s => s.nodes.some((n, i) => { if (!i) return false; const a = at(s.nodes[i - 1]!), b = at(n), e = heading(a, b), t = Math.max(0, Math.min(apart(a, b), (p[0] - a[0]) * e[0] + (p[1] - a[1]) * e[1])); return apart(p, along(a, e, t)) < 5; }));
	const principal = new Set(brick ? placed.filter(g => !g.water && passes(g.p)) : []), greatest = new Set(prosperity > 1 && centre ? [...principal].filter(g => g.wall?.kind === 'town').sort((a, b) => apart(a.p, centre) - apart(b.p, centre)).slice(0, 2) : []);
	const taken = new Set<number>(), gated = placed.map(g => g.p);
	placed.forEach((gate, g) => { if (taken.has(g)) return; taken.add(g);
		// Gates of one wall that nearly meet share one gatehouse, each keeping its own passage.
		const group = [gate]; for (let i = g + 1; i < placed.length; i++) if (!taken.has(i) && placed[i]!.wall === gate.wall && placed[i]!.water === gate.water && Math.abs(placed[i]!.d[0] * gate.d[0] + placed[i]!.d[1] * gate.d[1]) > .85 && group.some(o => apart(o.p, placed[i]!.p) < GATE_JOIN)) { taken.add(i); group.push(placed[i]!); }
		const size = SIZES[gate.wall?.kind ?? 'town'] ?? SIZES.town, half = gate.water ? 4.5 : 3.5, deep = size.wall / 2 + (brick ? 4.6 : 3.5), r = size.tower * .95, d = gate.d;
		const spans: [number, number][] = []; for (const s of group.map(o => (o.p[0] - gate.p[0]) * d[0] + (o.p[1] - gate.p[1]) * d[1]).sort((a, b) => a - b)) { const last = spans[spans.length - 1]; if (last && s - half < last[1] + 3) last[1] = s + half; else spans.push([s - half, s + half]); }
		const lo = spans[0]![0], hi = spans[spans.length - 1]![1], round = !cut && mix(seed, 11) < .6; let ink = '';
		for (const [a, b] of spans) { passages += ring(box(along(gate.p, d, (a + b) / 2), d, (b - a) / 2, deep));
			for (const side of [-1, 1]) { const m = along(gate.p, d, (a + b) / 2, side * (deep - 1.5)), rx = (b - a) / 2 - .5; mouths += ring(Array.from({ length: 9 }, (_, i) => along(m, d, -Math.cos(i * Math.PI / 8) * rx, side * Math.sin(i * Math.PI / 8) * (logs ? .8 : 1.7)))); } }
		if (brick) { const m = along(gate.p, d, (lo + hi) / 2), long = (hi - lo) / 2 + size.tower * .85, great = group.some(o => principal.has(o)), hv = deep - 1.4; gateInk[gate.water ? 'water' : 'land'] += platform(m, d, long, hv); shadow += ring(shadowOf(box(m, d, long - 2, hv - 1.8), great ? 9 : 7)); hall(m, d, long - 1.9, hv - 1.5, great, group.some(o => greatest.has(o)) ? 'green' : 'grey'); return; }
		if (pale) { const m = along(gate.p, d, (lo + hi) / 2), hu = (hi - lo) / 2 + r * .5, hv = deep - .9, normal: Spot = [-d[1], d[0]], on = (s: number, t: number): Spot => along(m, d, s * hu, t * hv), white = prosperity > 0;
			// Its eaves draw in between corners that sweep out over the towers' feet.
			shadow += ring(shadowOf(box(m, d, hu, hv), 6)); house += ring(box(m, d, hu - .4, hv - 1)); for (const s of [-1, 1]) { const eave = [on(-1.1, s * 1.12), on(-.7, s * .9), on(-.3, s * .82), on(.3, s * .82), on(.7, s * .9), on(1.1, s * 1.12)]; plane([...eave, on(.94, 0), on(-.94, 0)], [normal[0] * s, normal[1] * s], 'sky'); lines += line(eave); for (const t of [.34, .62]) halls.rows += line(eave.map((p, i): Spot => { const q = on(-.94 + 1.88 * i / 5, 0); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; })); }
			halls.ridges += line([on(-.94, 0), on(.94, 0)]); const inks = [lo - r, ...spans.slice(1).map((s, i) => (spans[i]![1] + s[0]) / 2), hi + r].map((s, i, all) => spire(along(gate.p, d, s), i && i < all.length - 1 ? Math.min(r, Math.max(2, (spans[i]![0] - spans[i - 1]![1]) / 2)) : r, white, false)); gateInk[gate.water ? 'water' : 'land'] += inks.join(''); return; }
		if (logs) { gateInk[gate.water ? 'water' : 'land'] += timbered(along(gate.p, d, (lo + hi) / 2), d, (hi - lo) / 2 + 2.3, deep - 1.5, true, true); return; }
		// The house over the passage: a ridged roof along the wall between its towers.
		const body = box(along(gate.p, d, (lo + hi) / 2), d, (hi - lo) / 2 + r * .6, deep - 1.4), [a, b, c, e] = body as [Spot, Spot, Spot, Spot], m0: Spot = [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2], m1: Spot = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
		house += ring(body); shadow += ring(shadowOf(body, 5.5));
		if (flat || cut) { const m = along(gate.p, d, (lo + hi) / 2), long = (hi - lo) / 2 - .4; tops += ring(box(m, d, long, deep - 2.5)); const n = Math.max(1, Math.round((long * 2 - .6) / 2.1)); for (let k = 0; k <= n; k++) for (const side of [-1, 1]) merlons += ring(box(along(m, d, .7 - long + (long * 2 - 1.4) * k / n, side * (deep - 1.95)), d, .62, .42)); }
		else { plane([a, b, m1, m0], [d[1], -d[0]]); plane([m0, m1, c, e], [-d[1], d[0]]); lines += line([m0, m1]); }
		const towers = [lo - r, ...spans.slice(1).map((s, i) => (spans[i]![1] + s[0]) / 2), hi + r];
		towers.forEach((s, i) => { ink += build({ p: along(gate.p, d, s), d, r: i && i < towers.length - 1 ? Math.min(r, Math.max(2, (spans[i]![0] - spans[i - 1]![1]) / 2)) : r, round, roofed: !flat && (cut ? prosperity > 0 : mix(seed, 12) < .7) }); });
		gateInk[gate.water ? 'water' : 'land'] += ink; });

	/** What a timber wall adds to its course: the grassed bank it stands on (never in water), upright logs along its outer face, and the roof over its walk. */
	const timberWalk = (course: readonly Spot[], closed: boolean, outer: number, wide: number, wet: ReadonlySet<number>): void => {
		const n = course.length, sides = closed ? n : n - 1, of = (points: readonly Spot[], i: number): Spot => points[i % n]!; let bank = ''; for (let i = 0; i < sides; i++) if (!wet.has(i)) bank += (i && !wet.has(i - 1) ? 'L' : 'M') + (i && !wet.has(i - 1) ? line([of(course, i + 1)]).slice(1) : line([of(course, i), of(course, i + 1)]).slice(1)); banks.set(wide, (banks.get(wide) ?? '') + bank);
		for (let i = 0; i < sides; i++) { const a = of(course, i), b = of(course, i + 1), d = heading(a, b), l = apart(a, b), many = Math.floor(l / .8); for (let k = 0; k < many; k++) faces += line([along(a, d, l * (k + .5) / many, outer * (wide / 2 - .15)), along(a, d, l * (k + .5) / many, outer * (wide / 2 - (prosperity > 0 ? .95 : wide * .42)))]); }
		if (prosperity < 1) return; const from = wide / 2 - 1.05, to = -wide / 2 + .55, eaves = [offsetLine(course, outer * from, closed), offsetLine(course, outer * to, closed)], ridge = offsetLine(course, outer * (from + to) / 2, closed), rows = [.3, .7].flatMap(t => [from, to].map(e => offsetLine(course, outer * (e + ((from + to) / 2 - e) * t), closed)));
		for (let i = 0; i < sides; i++) { const d = heading(of(course, i), of(course, i + 1)); eaves.forEach((eave, k) => { const s = outer * (k ? -1 : 1), t = -(-d[1] * s + d[0] * s) * SHADE; walks[t > .3 ? 0 : t < -.3 ? 2 : 1] += ring([of(eave, i), of(eave, i + 1), of(ridge, i + 1), of(ridge, i)]); }); }
		const whole = (points: readonly Spot[]) => line(closed ? [...points, points[0]!] : points); walkRidges += whole(ridge); for (const row of rows) walkRows += whole(row); };
	u.walls.forEach((wall, index) => {
		const size = SIZES[wall.kind] ?? SIZES.town, course = wall.nodes.map(at), sides = wall.closed ? course.length : course.length - 1; if (course.length < 2) return;
		// The outer side: away from the ground a circuit encloses; for an open run, away from the City's centre.
		let outer = 1; if (wall.closed) outer = areaOf(course) > 0 ? -1 : 1; else if (centre) { let lean = 0; for (let i = 0; i < sides; i++) { const a = course[i]!, b = course[i + 1]!; lean += (b[0] - a[0]) * (centre[1] - a[1]) - (b[1] - a[1]) * (centre[0] - a[0]); } outer = lean > 0 ? -1 : 1; }
		const manner = mix(seed, 20 + index), round = !cut && (wall.kind === 'citadel' ? manner > .35 : manner < .5), roofing = mix(seed, 40 + index), tower = (p: Spot, d: Spot, r: number, n: number, corner = false) => {
			if (brick) { const out_ = size.wall / 2 - .6 + r * .34, m = along(p, d, 0, outer * (corner ? r * .2 : out_ - r * .55)), hu = r * (corner ? 1.12 : .95), hv = corner ? hu : r * .95; towerPaths[index] += platform(m, d, hu, hv); if (corner || roofing < .8 && n % (roofing < .4 ? 3 : 2) === 0) { shadow += ring(shadowOf(box(m, d, hu - 1.6, hv - 1.6), 7.5)); hall(m, d, hu - 1.3, hv - (corner ? 1.3 : 1.7), corner && r > 4.5, 'grey'); } return; }
			if (pale) { towerPaths[index] += spire(p, r * (.94 + mix(seed, 300 + index * 41 + n) * .14), false, prosperity < 1 && mix(seed, 500 + index * 41 + n) < .42); return; }
			if (logs) { towerPaths[index] += timbered(p, d, r * .9, r * .9, prosperity > 0 || mix(seed, 500 + index * 41 + n) < .6, false); return; }
			towerPaths[index] += build({ p, d, r, round, roofed: flat || cut && prosperity < 1 || roofing < .34 ? false : roofing < .67 ? n % 3 === 0 : n % 2 === 0 }); };
		for (let i = 0; i < sides; i++) { const a = course[i]!, b = course[(i + 1) % course.length]!, d = heading(a, b); shadow += ring(shadowOf(box([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d, apart(a, b) / 2 + size.wall * .2, size.wall / 2), 3)); }
		const closing = (points: readonly Spot[]) => wall.closed ? ring(points) : line(points), stone = closing(course);
		out.push({ layer: 'urban', kind: 'structure-wall', path: stone, width: w(size.wall), ...(wall.phase ? { label: `${wall.kind} defence (${wall.closed ? 'circuit' : 'open run'}, phase ${wall.phase})` } : {}) },
			{ layer: 'urban', kind: 'structure-wall-walk', path: stone, width: w(size.wall - .7), range: [near, Infinity] });
		if (logs) timberWalk(course, wall.closed, outer, size.wall, new Set((wall.crossings ?? []).map(c => c.at)));
		else out.push({ layer: 'urban', kind: 'structure-wall-parapet', path: closing(offsetLine(course, outer * (size.wall / 2 - .95), wall.closed)), width: w(1.2), range: [near, Infinity] },
			{ layer: 'urban', kind: 'structure-wall-merlon', path: teeth(offsetLine(course, outer * (size.wall / 2 - .8), wall.closed), wall.closed), width: w(.95), range: [close, Infinity] });
		// Walls across water. A culvert is one arch under the unbroken wall; a water gate carries the wall over the river on a row
		// of arches between a tower on each bank. The arches stand where the drawn water runs, each behind an iron grating.
		for (const crossing of wall.crossings ?? []) { const a = course[crossing.at]!, b = course[(crossing.at + 1) % course.length]!, long = apart(a, b), d = heading(a, b); if (!(long > 0)) continue;
			const gate = crossing.kind === 'water-gate', count = gate ? Math.max(2, Math.min(6, Math.round((long - 8) / 8))) : 1, meet = water?.meets(a, b)[0], channel = gate ? Math.max(0, long - 8) : Math.min(long, meet ? Math.max(3, meet.half * 2) : 6);
			const middle = meet && !gate ? meet.t * long : long / 2, bay = channel / count, half = gate ? bay * .36 : channel / 2, deep = size.wall / 2 + 1.5;
			for (let n = 0; n < count; n++) { const p = along(a, d, middle - channel / 2 + bay * (n + .5)); collars += ring(box(p, d, gate ? bay / 2 : half + 1.5, deep));
				for (const side of [-1, 1]) { const q = along(p, d, 0, side * (size.wall / 2 + .05)), arc = (r: number, h: number) => Array.from({ length: 11 }, (_, i) => along(q, d, -Math.cos(i * Math.PI / 10) * r, side * Math.sin(i * Math.PI / 10) * h)); wetMouths += ring(arc(half, 1.35));
					for (let s = -half + .7; s < half - .3; s += .9) grates += line([along(q, d, s), along(q, d, s, side * 1.3 * Math.sqrt(Math.max(0, 1 - (s / half) ** 2)))]); } }
			if (gate) for (const [n, p] of [a, b].entries()) tower(p, d, size.tower * 1.15, n * 2); }
		// Buttresses stand between the towers, a little unevenly, and never over water or before a gate.
		if (flat) for (let i = 0; i < sides; i++) { const a = course[i]!, b = course[(i + 1) % course.length]!, d = heading(a, b), l = apart(a, b), n = Math.floor((l - 3) / BUTTRESS.apart); for (let k = 0; k < n; k++) { const s = l * (k + .5) / n + (mix(seed, 900 + index * 97 + i * 13 + k) - .5) * 1.6, p = along(a, d, s, outer * (size.wall / 2 + BUTTRESS.out / 2 - .2)); if (!water?.over(p) && gated.every(g => apart(g, p) > size.tower * 2 + 6)) buttresses += ring(box(p, d, BUTTRESS.half, BUTTRESS.out / 2 + .2)); } }
		// An open run ends on a bastion, or at a river too wide to span on a larger tower on the bank.
		wall.ends?.forEach((end, k) => { const p = course[k ? course.length - 1 : 0]!, d = heading(course[k ? course.length - 2 : 1]!, p); if (end === 'bastion') tower(p, d, size.tower * 1.6, 1); else if (end === 'tower') tower(p, d, size.tower * 1.4, 2); });
		const frames = wallTowerFrames(u, wall, W / H).map(({ at: [x, y], dir }) => ({ p: [x * W * 1000, y * H * 1000] as Spot, d: dir, corner: false }));
		// The tower nearest a sharp corner of a brick wall stands on that corner.
		if (brick) for (let i = wall.closed ? 0 : 1; i < (wall.closed ? course.length : course.length - 1); i++) { const p = course[i]!, a = heading(course[(i || course.length) - 1]!, p), b = heading(p, course[(i + 1) % course.length]!); if (a[0] * b[0] + a[1] * b[1] > .8) continue;
			const near = frames.filter(f => !f.corner && apart(f.p, p) < 32).sort((e, f) => apart(e.p, p) - apart(f.p, p))[0]; if (near) { near.p = p; near.d = heading([0, 0], [a[0] + b[0], a[1] + b[1]]); near.corner = true; } }
		for (const corner of [true, false]) frames.forEach((f, n) => { if (f.corner === corner && clear(f.p, size.tower)) tower(f.p, f.d, size.tower, n + 1, corner); });
	});
	const put = (kind: string, path: string, rest: Partial<PhysicalPath> = {}) => { if (path) out.push({ layer: 'urban', kind: `structure-${kind}`, path, fillRule: 'nonzero', ...rest }); }, walls = out.splice(0);
	put('wall-arch', collars, { fillRule: 'nonzero', label: 'Wall over water', width: w(.35) }); put('wall-mouth', wetMouths, { fillRule: 'nonzero', range: [near, Infinity] }); put('wall-grate', grates, { width: w(.16), range: [close * 2, Infinity] });
	for (const [wide, path] of banks) if (path) out.push({ layer: 'urban', kind: 'structure-wall-bank', path, width: w(wide + 5.6), range: [px * .18, Infinity] });
	put('defence-shadow', shadow, { fillRule: 'nonzero', range: [px * .18, Infinity] }); put('wall-buttress', buttresses, { range: [near, Infinity] }); out.push(...walls);
	put('wall-log', faces, { width: w(.16), range: [close * 1.2, Infinity] }); walks.forEach((path, t) => put(`wall-roof-${t}`, path, { range: [near, Infinity] })); put('wall-row', walkRows, { width: w(.12), range: [close * 1.4, Infinity] }); put('wall-ridge', walkRidges, { width: w(.36), range: [close * .7, Infinity] });
	put('gate-passage', passages); put('gate-mouth', mouths, { range: [near, Infinity] }); put('gate-house', house, { width: w(.5) });
	for (const path of towerPaths) put('tower', path, { width: w(.5) });
	put('gate', gateInk.land, { width: w(.5) }); put('gate', gateInk.water, { width: w(.5), label: 'Water gate' });
	put('tower-top', tops, { width: w(.25), range: [near, Infinity] }); put('tower-merlon', merlons, { range: [close, Infinity] });
	put('cap-timber', halls.timber, { range: [near, Infinity] });
	for (const [kind, path] of roofs) out.push({ layer: 'urban', kind, path, fillRule: 'nonzero', range: [near, Infinity] });
	put('cap-line', lines, { width: w(.28), range: [close, Infinity] }); put('cap-tip', tips, { range: [near * 2, Infinity] });
	put('cap-rib', ribs, { width: w(.14), range: [close * 1.4, Infinity] }); put('cap-hip', hips, { width: w(.34), range: [near * 2, Infinity] });
	put('cap-shade', halls.shade, { range: [close, Infinity] }); put('cap-row', halls.rows, { width: w(.14), range: [close * 1.4, Infinity] }); put('cap-eave', halls.eaves, { width: w(.26), range: [close, Infinity] }); put('cap-ridge', halls.ridges, { width: w(.5), range: [near * 2, Infinity] }); put('cap-glaze', halls.glazed, { width: w(.6), range: [near * 2, Infinity] });
	return out;
}
