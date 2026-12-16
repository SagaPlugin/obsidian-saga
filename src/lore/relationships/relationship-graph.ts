import { presentedLabel, relationshipPathKey, type LoreRelationship, type RelationshipCollection, type RelationshipType } from './relationship-model';

/**
 * The Relationships workspace's pure graph model (docs/lore-relationships.md). An exploration is derived, never hand-built:
 * the focus note and every note within a number of relationship layers of it, through the relationship types the
 * filter follows, to the notes the filter shows, within the capacity limit. Notes the author hid or added stay so for
 * the session. Layout is deterministic: a layered seed refined by a fixed number of steps in which every connection
 * pulls, notes repel each other and notes are pushed off connections that are not theirs. No randomness, no running
 * simulation, and nothing here is saved.
 */
export const NODE_WIDTH = 168, NODE_HEIGHT = 44;
/** Capacity boundary: notes shown at once. */
export const GRAPH_LIMITS = { nodes: 150, layers: 4 } as const;
const GAP = 28, LAYER = 260, SPRING = 230;

export interface GraphPosition { x: number; y: number }
/** A link of a note to another, as that note reads it. */
export interface GraphLink { relationship: LoreRelationship; type: RelationshipType; other: string; otherKey: string; label: string }
/** Each note's links, by lower-cased path, built once per collection. */
export function graphLinks(collection: RelationshipCollection): Map<string, GraphLink[]> {
	const types = new Map(collection.types.map(type => [type.id, type])), links = new Map<string, GraphLink[]>();
	for (const relationship of collection.relationships) {
		const type = types.get(relationship.typeId)!;
		for (const side of ['source', 'target'] as const) {
			const key = relationshipPathKey(relationship[side].path), other = side === 'source' ? relationship.target.path : relationship.source.path;
			const list = links.get(key) ?? [];
			list.push({ relationship, type, other, otherKey: relationshipPathKey(other), label: presentedLabel(type, side) });
			links.set(key, list);
		}
	}
	return links;
}

export interface ExplorationOptions {
	/** How many relationship steps from the focus to show, 1–4. */
	layers: number;
	/** Whether connections of this type are followed and drawn. */
	follows: (type: RelationshipType) => boolean;
	/** Whether a note (other than the focus) passes the note filters. */
	shows: (path: string) => boolean;
	/** Notes the author hid from the view this session, by key. */
	hidden: { has(key: string): boolean };
	/** Notes the author added to the view this session, by key, shown whatever their layer. */
	included: ReadonlyMap<string, string>;
	title: (path: string) => string;
}
export interface ExploredNote { path: string; layer: number | null }
export interface Exploration {
	notes: Map<string, ExploredNote>;
	/** Related notes left out because the view is full. */
	omitted: number;
	/** Per shown note: followed relationships whose other note is not shown (filtered, hidden or a further layer). */
	beyond: Map<string, number>;
}
const byReading = (title: (path: string) => string) => (a: GraphLink, b: GraphLink) =>
	a.label.localeCompare(b.label) || title(a.other).localeCompare(title(b.other)) || a.other.localeCompare(b.other);

/** The notes a focused exploration shows, layer by layer in a fixed reading order, and what it leaves out. */
export function explore(collection: RelationshipCollection, focus: string, options: ExplorationOptions, links = graphLinks(collection)): Exploration {
	const notes = new Map<string, ExploredNote>([[relationshipPathKey(focus), { path: focus, layer: 0 }]]);
	let frontier = [relationshipPathKey(focus)];
	const omitted = new Set<string>();
	const layers = Math.max(1, Math.min(GRAPH_LIMITS.layers, Math.round(options.layers)));
	const order = byReading(options.title);
	for (let layer = 1; layer <= layers && frontier.length; layer++) {
		const next: string[] = [];
		for (const key of frontier) {
			for (const link of (links.get(key) ?? []).filter(link => options.follows(link.type)).sort(order)) {
				if (notes.has(link.otherKey) || options.hidden.has(link.otherKey) || !options.shows(link.other)) continue;
				if (notes.size >= GRAPH_LIMITS.nodes) { omitted.add(link.otherKey); continue; }
				notes.set(link.otherKey, { path: link.other, layer }); next.push(link.otherKey);
			}
		}
		frontier = next;
	}
	for (const [key, path] of options.included) {
		if (notes.has(key) || options.hidden.has(key)) continue;
		if (notes.size >= GRAPH_LIMITS.nodes) { omitted.add(key); continue; }
		notes.set(key, { path, layer: null });
	}
	const beyond = new Map<string, number>();
	for (const key of notes.keys()) {
		const count = (links.get(key) ?? []).filter(link => options.follows(link.type) && !notes.has(link.otherKey)).length;
		if (count) beyond.set(key, count);
	}
	return { notes, omitted: omitted.size, beyond };
}

export interface GraphEdge {
	relationship: LoreRelationship; type: RelationshipType;
	/** Shown note keys of the relationship's source and target. */
	source: string; target: string;
	/** Perpendicular offset (world units), relative to the edge's own direction, curving parallel connections apart. */
	offset: number;
}
/** Every followed relationship between two shown notes, with parallel connections between one pair curved apart. */
export function edgesAmong(collection: RelationshipCollection, shown: { has(key: string): boolean }, follows: (type: RelationshipType) => boolean = () => true): GraphEdge[] {
	const types = new Map(collection.types.map(type => [type.id, type])), pairs = new Map<string, GraphEdge[]>();
	for (const relationship of collection.relationships) {
		const type = types.get(relationship.typeId)!, source = relationshipPathKey(relationship.source.path), target = relationshipPathKey(relationship.target.path);
		if (!follows(type) || !shown.has(source) || !shown.has(target)) continue;
		const pair = [source, target].sort().join('\0'), list = pairs.get(pair) ?? [];
		list.push({ relationship, type, source, target, offset: 0 });
		pairs.set(pair, list);
	}
	const edges: GraphEdge[] = [];
	for (const list of pairs.values()) list.forEach((edge, index) => {
		// Offsets are measured on the pair's sorted direction, so a reversed record still curves to its own side.
		const sign = edge.source < edge.target ? 1 : -1;
		edge.offset = sign * (index - (list.length - 1) / 2) * 44;
		edges.push(edge);
	});
	return edges;
}

export interface ArrangeNode { key: string; layer: number | null }
export interface ArrangeOptions {
	focus: string;
	/** Positions to start from; notes without one are seeded by layer. */
	seed: ReadonlyMap<string, GraphPosition>;
	/** Notes that keep their seed position (the focus, and notes the author placed). */
	fixed: ReadonlySet<string>;
	/** Refinement steps; fewer when only new notes are placed. */
	steps?: number;
}
/** Deterministic placement: a layered seed, then a fixed refinement in which connections pull and notes keep clear. */
export function arrange(nodes: readonly ArrangeNode[], edges: readonly { source: string; target: string }[], options: ArrangeOptions): Map<string, GraphPosition> {
	const positions = new Map<string, GraphPosition>();
	const neighbours = new Map<string, string[]>();
	for (const edge of edges) {
		neighbours.set(edge.source, [...neighbours.get(edge.source) ?? [], edge.target]);
		neighbours.set(edge.target, [...neighbours.get(edge.target) ?? [], edge.source]);
	}
	for (const node of nodes) { const seed = options.seed.get(node.key); if (seed) positions.set(node.key, { x: seed.x, y: seed.y }); }
	if (!positions.has(options.focus) && nodes.some(node => node.key === options.focus)) positions.set(options.focus, { x: 0, y: 0 });
	const centre = positions.get(options.focus) ?? { x: 0, y: 0 };
	const angleOf = (position: GraphPosition) => Math.atan2(position.y - centre.y, position.x - centre.x);
	// Seed by layer: a ring per layer, each note at the mean angle of its placed neighbours, spread to keep clear.
	const layers = [...new Set(nodes.map(node => node.layer ?? Infinity))].sort((a, b) => a - b);
	let radius = 0;
	for (const layer of layers) {
		const pending = nodes.filter(node => (node.layer ?? Infinity) === layer && !positions.has(node.key));
		if (!pending.length) { if (Number.isFinite(layer) && layer > 0) radius += LAYER; continue; }
		radius = Math.max(radius + LAYER, pending.length * (NODE_WIDTH + GAP) / (2 * Math.PI));
		const wanted = pending.map((node, index) => {
			const placed = (neighbours.get(node.key) ?? []).map(key => positions.get(key)).filter((p): p is GraphPosition => !!p && (p.x !== centre.x || p.y !== centre.y));
			const angle = placed.length ? Math.atan2(placed.reduce((s, p) => s + Math.sin(angleOf(p)), 0), placed.reduce((s, p) => s + Math.cos(angleOf(p)), 0))
				: -Math.PI / 2 + 2 * Math.PI * index / pending.length;
			return { node, angle };
		}).sort((a, b) => a.angle - b.angle || a.node.key.localeCompare(b.node.key));
		const step = Math.min(2 * Math.PI / wanted.length, (NODE_WIDTH + GAP) / radius);
		for (let i = 1; i < wanted.length; i++) wanted[i]!.angle = Math.max(wanted[i]!.angle, wanted[i - 1]!.angle + step);
		for (const { node, angle } of wanted) positions.set(node.key, { x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle) });
	}
	refine(positions, edges, new Set([...options.fixed, options.focus]), options.steps ?? 220);
	for (const position of positions.values()) { position.x = Math.round(position.x); position.y = Math.round(position.y); }
	return positions;
}

/** Notes are boxes much wider than tall; vertical distance counts this much more when keeping them clear. */
const ASPECT = (NODE_WIDTH + GAP) / (NODE_HEIGHT + GAP);
function refine(positions: Map<string, GraphPosition>, edges: readonly { source: string; target: string }[], fixed: ReadonlySet<string>, steps: number) {
	const keys = [...positions.keys()].sort(), free = keys.filter(key => !fixed.has(key));
	if (!free.length) return;
	const points = keys.map(key => positions.get(key)!), index = new Map(keys.map((key, i) => [key, i]));
	const movable = keys.map(key => !fixed.has(key));
	const links = edges.map(edge => [index.get(edge.source), index.get(edge.target)] as const).filter((pair): pair is readonly [number, number] => pair[0] !== undefined && pair[1] !== undefined && pair[0] !== pair[1]);
	const dx = new Float64Array(points.length), dy = new Float64Array(points.length), clear = NODE_WIDTH + GAP;
	const nudge = (i: number, x: number, y: number) => { dx[i] = dx[i]! + x; dy[i] = dy[i]! + y; };
	for (let step = 0; step < steps; step++) {
		const heat = 40 * (1 - step / steps) + 2;
		dx.fill(0); dy.fill(0);
		for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
			const a = points[i]!, b = points[j]!;
			let x = a.x - b.x, y = (a.y - b.y) * ASPECT;
			if (x === 0 && y === 0) { x = (i - j) || 1; y = 1; }
			const d = Math.hypot(x, y);
			if (d > clear * 3) continue;
			const force = clear * clear / (d * d) * (d < clear ? 6 : 1);
			nudge(i, x / d * force, y / d * force / ASPECT); nudge(j, -(x / d * force), -(y / d * force / ASPECT));
		}
		for (const [i, j] of links) {
			const a = points[i]!, b = points[j]!, x = b.x - a.x, y = b.y - a.y, d = Math.hypot(x, y) || 1, pull = (d - SPRING) * 0.08;
			nudge(i, x / d * pull, y / d * pull); nudge(j, -(x / d * pull), -(y / d * pull));
		}
		// A note lying on a connection that is not its own is pushed off it, so lines are not hidden behind cards.
		if (step % 2 === 0) for (const [i, j] of links) {
			const a = points[i]!, b = points[j]!, x = b.x - a.x, y = b.y - a.y, length = x * x + y * y || 1;
			for (let k = 0; k < points.length; k++) {
				if (k === i || k === j) continue;
				const p = points[k]!, t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.y - a.y) * y) / length));
				const cx = p.x - (a.x + x * t), cy = (p.y - (a.y + y * t)) * ASPECT, d = Math.hypot(cx, cy), reach = clear * 0.75;
				if (d >= reach || t <= 0 || t >= 1) continue;
				const nx = d ? cx / d : -y / Math.sqrt(length), ny = d ? cy / d / ASPECT : x / Math.sqrt(length);
				// A note that cannot move (the centre, a placed note) moves the connection's ends instead.
				const amount = (reach - d) * 0.6;
				if (movable[k]) nudge(k, nx * amount, ny * amount);
				else { if (movable[i]) nudge(i, -nx * amount, -ny * amount); if (movable[j]) nudge(j, -nx * amount, -ny * amount); }
			}
		}
		for (let i = 0; i < points.length; i++) {
			if (!movable[i]) continue;
			const d = Math.hypot(dx[i]!, dy[i]!);
			if (!d) continue;
			const limit = Math.min(d, heat);
			points[i]!.x += dx[i]! / d * limit; points[i]!.y += dy[i]! / d * limit;
		}
	}
	// Finally separate any boxes that still overlap, along the shorter way out.
	for (let pass = 0; pass < 200; pass++) {
		let moved = false;
		for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
			const a = points[i]!, b = points[j]!, ox = clear - Math.abs(a.x - b.x), oy = NODE_HEIGHT + GAP - Math.abs(a.y - b.y);
			if (ox <= 0 || oy <= 0 || !movable[i] && !movable[j]) continue;
			moved = true;
			const share = movable[i] && movable[j] ? 0.5 : 1, horizontal = ox / clear < oy / (NODE_HEIGHT + GAP);
			const sign = (horizontal ? a.x - b.x : a.y - b.y) >= 0 ? 1 : -1, amount = (horizontal ? ox : oy) + 1;
			const shift = (point: GraphPosition, direction: number) => { if (horizontal) point.x += direction * amount * share; else point.y += direction * amount * share; };
			if (movable[i]) shift(a, sign);
			if (movable[j]) shift(b, -sign);
		}
		if (!moved) break;
	}
}
