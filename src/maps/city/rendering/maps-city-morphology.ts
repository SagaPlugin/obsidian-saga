import { urbanBlocks, urbanPoint, type UrbanGeometryV3 } from '../maps-city';
import { validRing } from '../../landscape/maps-v2-validation';
import type { PolygonArea } from '../../landscape/maps-v2-mesh';
import { insetRing, streetSides } from '../generation/maps-city-buildings';
import type { Km } from '../generation/maps-city-blocks';
import type { MapPoint } from '../../maps-model';
const signedArea = (ring: readonly Km[]): number => ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

/** Cartographic unions of actual City blocks. Coordinates are quantised in a local frame;
 * the Region only decodes these rings. It never invents buildings or a street layout. */
export interface ProjectedMorphology { frame: [number, number, number, number]; shapes: string; roof: number }
export interface MorphologyRing { kind: number; ring: MapPoint[] }
const CODE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export const MORPHOLOGY_LIMIT = 4096;
const GRID = 2047;
const gridOf = (kind: number, fine = false): number => fine ? 65535 : kind >= 4 ? 16383 : GRID;
const integer = (n: number): string => { let out = ''; do { const k = n & 31; n >>>= 5; out += CODE[k | (n ? 32 : 0)]; } while (n); return out; };
const zig = (n: number): number => n < 0 ? -n * 2 - 1 : n * 2;

/** Strict, bounded decoding; no missing points, trailing data, unknown kinds or collapsed rings. */
export function morphologyRings(text: string): MorphologyRing[] | null {
 if (typeof text !== 'string' || text.length > 36864) return null;
 let at = 0;
 const read = (): number => { let value = 0, shift = 0; for (let k = 0; k < 4 && at < text.length; k++) { const v = CODE.indexOf(text[at++]!); if (v < 0) return -1; value += (v & 31) * 2 ** shift; if (!(v & 32)) return k && !(v & 31) ? -1 : value; shift += 5; } return -1; };
 const out: MorphologyRing[] = [];
 while (at < text.length) {
  const header = read(); if (header < 0) return null;
  const code = header & 15, kind = code & 7, fine = code >= 8, count = (header >> 4) + 3;
  if (kind === 6 || fine && kind >= 4 || count > 256 || out.length >= MORPHOLOGY_LIMIT) return null;
  const limit = gridOf(kind, fine), ring: MapPoint[] = []; let x = 0, y = 0;
  for (let i = 0; i < count; i++) {
   const dx = read(), dy = read(); if (dx < 0 || dy < 0) return null;
   x += i ? dx & 1 ? -(dx + 1) / 2 : dx / 2 : dx;
   y += i ? dy & 1 ? -(dy + 1) / 2 : dy / 2 : dy;
   if (x < 0 || y < 0 || x > limit || y > limit || i && ring[i - 1]![0] === x && ring[i - 1]![1] === y) return null;
   ring.push([x, y]);
  }
  if (new Set(ring.map(p => p.join(','))).size !== ring.length || !signedArea(ring)) return null;
  const normal: MapPoint[] = ring.map(p => [p[0] / limit, p[1] / limit]); if (!validRing(normal)) return null;
  out.push({ kind, ring: normal });
 }
 return out;
}

/** Douglas–Peucker on a closed contour, always keeping original corners. */
function simplify(ring: Km[], tolerance: number): Km[] {
 const line = (pts: Km[]): Km[] => {
  if (pts.length < 3) return pts;
  const a = pts[0]!, b = pts[pts.length - 1]!, dx = b[0] - a[0], dy = b[1] - a[1], d2 = dx * dx + dy * dy;
  let far = -1, most = tolerance;
  for (let i = 1; i < pts.length - 1; i++) { const p = pts[i]!, t = d2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / d2)) : 0, d = Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); if (d > most) { most = d; far = i; } }
  return far < 0 ? [a, b] : [...line(pts.slice(0, far + 1)).slice(0, -1), ...line(pts.slice(far))];
 };
 let far = 1; for (let i = 2; i < ring.length; i++) if (Math.hypot(ring[i]![0] - ring[0]![0], ring[i]![1] - ring[0]![1]) > Math.hypot(ring[far]![0] - ring[0]![0], ring[far]![1] - ring[0]![1])) far = i;
 return [...line(ring.slice(0, far + 1)).slice(0, -1), ...line([...ring.slice(far), ring[0]!]).slice(0, -1)];
}

/** Merge only shared real block edges, never across a principal road or a wall. Small lanes disappear into groups;
 * longer secondary frontages and differences in neighbourhood character resist merging. The remaining real boundaries
 * supply the visible street gaps. Public reservations were never blocks and cannot be filled by a union. */
export function morphologyOf(u: UrbanGeometryV3, W: number, H: number, place: (p: MapPoint) => MapPoint, budget = 24000, context: readonly { kind: number; area: PolygonArea }[] = []): ProjectedMorphology | null {
 const { rings } = urbanBlocks(u); if (!rings.length) return null;
 const point = (n: number): Km => { const p = urbanPoint(u, n); return [p[0] * W, p[1] * H]; };
 let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
 for (const a of u.builtUp) for (const p of a.outer) { left = Math.min(left, p[0] * W); right = Math.max(right, p[0] * W); top = Math.min(top, p[1] * H); bottom = Math.max(bottom, p[1] * H); }
 const span = Math.max(right - left, bottom - top), x0 = 0, y0 = 0, x1 = W, y1 = H;
 if (!(span > 0)) return null;
 const pitch = span / 28, K = u.points.length / 2 + 1, edgeKey = (a: number, b: number): number => Math.min(a, b) * K + Math.max(a, b);
 const side = streetSides(u), protectedEdges = new Set<number>();
 for (const w of u.walls) for (let i = 0; i < w.nodes.length - (w.closed ? 0 : 1); i++) protectedEdges.add(edgeKey(w.nodes[i]!, w.nodes[(i + 1) % w.nodes.length]!));
 const owners: number[] = []; u.neighbourhoods.forEach((h, i) => { for (let k = 0; k < h.blocks; k++) owners.push(i); });
 const groups = rings.map((r, i) => { const p = r.map(point), h = u.neighbourhoods[owners[i]!]!; return { parent: i, area: Math.abs(signedArea(p)), x0: Math.min(...p.map(q => q[0])), y0: Math.min(...p.map(q => q[1])), x1: Math.max(...p.map(q => q[0])), y1: Math.max(...p.map(q => q[1])), character: h.character, district: h.district }; });
 const root = (i: number): number => { let k = i; while (groups[k]!.parent !== k) k = groups[k]!.parent; while (i !== k) { const next = groups[i]!.parent; groups[i]!.parent = k; i = next; } return k; };
 const edges = new Map<number, { a: number; b: number; block: number }>(), joins: { a: number; b: number; rank: number; length: number }[] = [];
 rings.forEach((r, b) => r.forEach((a, k) => { const c = r[(k + 1) % r.length]!, key = edgeKey(a, c), previous = edges.get(key);
  if (previous) { const rank = side.class(a, c); if (rank < 3 && !protectedEdges.has(key)) { const p = point(a), q = point(c); joins.push({ a: previous.block, b, rank, length: Math.hypot(p[0] - q[0], p[1] - q[1]) }); } }
  else edges.set(key, { a, b: c, block: b });
 }));
 joins.sort((a, b) => a.rank - b.rank || b.length - a.length || a.a - b.a || a.b - b.b);
 for (const join of joins) {
  const a = root(join.a), b = root(join.b); if (a === b) continue;
  const p = groups[a]!, q = groups[b]!;
  if (p.character !== q.character || p.district !== q.district) continue;
  const area = p.area + q.area, width = Math.max(p.x1, q.x1) - Math.min(p.x0, q.x0), height = Math.max(p.y1, q.y1) - Math.min(p.y0, q.y0);
  if (area > pitch * pitch * (join.rank === 2 ? .28 : .65) || Math.max(width, height) > pitch * 1.6) continue;
  q.parent = a; p.area = area; p.x0 = Math.min(p.x0, q.x0); p.y0 = Math.min(p.y0, q.y0); p.x1 = Math.max(p.x1, q.x1); p.y1 = Math.max(p.y1, q.y1);
 }
 const boundaries = new Map<number, Map<number, [number, number]>>();
 rings.forEach((r, b) => { const g = root(b), boundary = boundaries.get(g) ?? new Map<number, [number, number]>(); boundaries.set(g, boundary);
  r.forEach((a, i) => { const c = r[(i + 1) % r.length]!; if (!boundary.delete(c * K + a)) boundary.set(a * K + c, [a, c]); });
 });
 const ringsByGroup = new Map<number, number[][]>(); rings.forEach((r, i) => { const g = root(i), list = ringsByGroup.get(g) ?? []; list.push(r); ringsByGroup.set(g, list); });
 const yardsDrawn = new Set<number>();
 const raw: { kind: number; ring: Km[]; privateYard?: boolean }[] = [];
 const encode = (ring: Km[], kind: number, privateYard = false): void => { raw.push({ kind, ring, privateYard }); };
 for (const [g, boundary] of boundaries) {
  const outgoing = new Map<number, number[]>();
  for (const [a, b] of boundary.values()) { const list = outgoing.get(a) ?? []; list.push(b); outgoing.set(a, list); }
  while (outgoing.size) {
   const start = outgoing.keys().next().value!, nodes: number[] = []; let at = start;
   do { const list = outgoing.get(at); if (!list?.length) throw new Error('City morphology has an open block boundary. No map was changed.'); nodes.push(at); at = list.pop()!; if (!list.length) outgoing.delete(nodes[nodes.length - 1]!); } while (at !== start && nodes.length <= u.points.length / 2);
   if (nodes.length < 3) continue;
   const source = nodes.map(point), candidate = simplify(source, span / 1600), simple = validRing(candidate.map(p => [p[0] / W, p[1] / H])) ? candidate : source, positive = signedArea(source) > 0;
   // A failed offset retains the real boundary, with the drawing's narrow casing supplying its gap.
   const h = groups[g]!, gap = span / (h.character === 'planned' ? 700 : h.character === 'organic' || h.character === 'infill' ? 950 : 500);
   const ring = positive ? insetRing(simple, gap) ?? simple : simple;
   const kind = h.character === 'planned' ? 0 : h.character === 'organic' || h.character === 'infill' ? 1 : 2;
   encode(ring, kind);
   // Generalised private interiors of large real blocks: the street-facing rim remains built.
   // Small blocks fuse into the mass; no public square or street is invented.
   if (positive && !yardsDrawn.has(g)) for (const r of ringsByGroup.get(g) ?? []) {
    const pts = r.map(point), courtyard = insetRing(pts, Math.max(.012, span / 450));
    if (courtyard && Math.abs(signedArea(courtyard)) > span * span / 20000) encode([...courtyard].reverse(), kind, true);
   }
   if (positive) yardsDrawn.add(g);
  }
 }
 // Preserve the actual occupied-ground holes and local wet ground, not the coarse Region approximation.
 for (const a of u.builtUp) for (const [i, r] of [a.outer, ...a.holes].entries()) { const physical: Km[] = r.map(p => [p[0] * W, p[1] * H]); encode((signedArea(physical) > 0) === (i === 0) ? physical : physical.reverse(), 7); }
 for (const { kind, area } of context) for (const r of [area.outer, ...area.holes]) encode(r.map(p => [p[0] * W, p[1] * H]), kind);
 for (const s of u.spaces) encode(s.nodes.map(point), 3);
 const lo = place([x0 / W, y0 / H]), hi = place([x1 / W, y1 / H]);
 const frame: ProjectedMorphology['frame'] = [lo[0], lo[1], hi[0], hi[1]];
 const quantise = (ring: Km[], grid: number): MapPoint[] => {
  let q: MapPoint[] = [];
  for (const p of ring) { const v: MapPoint = [Math.round(Math.max(0, Math.min(1, (p[0] - x0) / (x1 - x0))) * grid), Math.round(Math.max(0, Math.min(1, (p[1] - y0) / (y1 - y0))) * grid)]; if (!q.length || q[q.length - 1]!.join() !== v.join()) q.push(v); }
  if (q.length > 1 && q[0]!.join() === q[q.length - 1]!.join()) q.pop();
  // Quantisation can close a tiny notch. Remove its zero-width excursion before validation.
  for (let pass = 0; pass < 3; pass++) {
   const n = q.length;
   q = q.filter((p, i) => { const a = q[(i + n - 1) % n]!, b = q[(i + 1) % n]!; return (p[0] - a[0]) * (b[1] - p[1]) !== (p[1] - a[1]) * (b[0] - p[0]); });
  }
  return q;
 };
 let failedContour: (typeof raw)[number] | undefined;
 contours: for (const divisor of [1000, 700, 480, 320, 220, 150]) {
  failedContour = undefined;
  let shapes = '', count = 0, roofs = 0, ground = 0;
  for (const item of raw) {
   if (item.privateYard && Math.abs(signedArea(item.ring)) < (span / divisor) ** 2 * 12) continue;
   let q: MapPoint[] = [], fine = false;
   for (const precision of [false, true]) {
    if (precision && item.kind >= 4) break;
    const grid = gridOf(item.kind, precision);
    for (const factor of [1, .5, .25, 0, 2, 4, 8, 16, 32]) {
     const trial = quantise(simplify(item.ring, span / divisor * factor), grid);
     if (trial.length >= 3 && trial.length <= 256 && validRing(trial.map(p => [p[0] / grid, p[1] / grid]))) { q = trial; fine = precision; break; }
    }
    if (q.length) break;
   }
   // Only marks below cartographic resolution may disappear. A failed major
   // contour rejects this whole candidate; try the next bounded generalisation
   // level before refusing publication. Never publish the other rings alone.
   if (!q.length) { if (Math.abs(signedArea(item.ring)) > span * span / 20000) { failedContour = item; continue contours; } continue; }
   if (++count > MORPHOLOGY_LIMIT) throw new Error('City morphology exceeds its bounded group count. No map was changed.');
   const area = signedArea(q) / gridOf(item.kind, fine) ** 2;
   if (item.kind < 3) roofs += area; else if (item.kind === 7) ground += area;
   shapes += integer((q.length - 3) * 16 + item.kind + (fine ? 8 : 0)); let x = 0, y = 0;
   q.forEach((p, i) => { shapes += integer(i ? zig(p[0] - x) : p[0]) + integer(i ? zig(p[1] - y) : p[1]); x = p[0]; y = p[1]; });
  }
  const summary = { frame, shapes, roof: Math.round(Math.max(0, Math.min(1, ground > 0 ? roofs / ground : 0)) * 63) };
  if (JSON.stringify(summary).length <= budget) return summary;
 }
 if (failedContour) throw new Error(`City morphology cannot preserve a major contour (${failedContour.kind}, ${failedContour.ring.length} points). No map was changed.`);
 throw new Error('City morphology cannot fit its bounded summary. No map was changed.');
}
