/** The influence drawing (docs/maps-storage.md, "Influence drawing"): what an independent map's next generation is
 * asked to steer towards. It is a generation input like a recipe, never accepted geography: accepted readers read layers, not this.
 * A fixed grid over the normalized frame, independent of mesh and detail. Pure, with no runtime imports, because layer keys read it. */
export const INFLUENCE_COLUMNS = 256, INFLUENCE_ROWS = 128, INFLUENCE_CELLS = INFLUENCE_COLUMNS * INFLUENCE_ROWS;
/** A group holds one brush per cell, so painting within it replaces; separate groups overlap. */
export const INFLUENCE_GROUPS = { land: ['land', 'sea'], relief: ['mountains', 'highlands', 'lowlands'], water: ['lake', 'river'], cover: ['forest', 'desert'] } as const;
export const INFLUENCE_STRENGTHS = ['gentle', 'firm', 'strong'] as const;
export type InfluenceGroup = keyof typeof INFLUENCE_GROUPS;
export type InfluenceStrength = typeof INFLUENCE_STRENGTHS[number];
const GROUPS = Object.keys(INFLUENCE_GROUPS) as InfluenceGroup[];
/** `active` is the next generation's input. `dormant` is kept design data that nothing consumes: only Apply makes it active again.
 * Each group is canonical runs of [cell value, length, ...] in row order; a group with nothing painted is absent. */
export type InfluenceDrawing = { state: 'active' | 'dormant' } & Partial<Record<InfluenceGroup, number[]>>;
export type InfluenceGrids = Partial<Record<InfluenceGroup, Uint8Array>>;

/** A cell's byte: 0 is neutral, otherwise a brush and a strength. */
export function influenceCell<G extends InfluenceGroup>(group: G, tool: typeof INFLUENCE_GROUPS[G][number], strength: InfluenceStrength): number {
	return (INFLUENCE_GROUPS[group] as readonly string[]).indexOf(tool) * INFLUENCE_STRENGTHS.length + INFLUENCE_STRENGTHS.indexOf(strength) + 1;
}
const groupMaximum = (group: InfluenceGroup) => INFLUENCE_GROUPS[group].length * INFLUENCE_STRENGTHS.length;
/** The canonical runs of a grid, or undefined when nothing is painted, so a fully erased group is no group at all. */
export function encodeInfluenceGroup(cells: Uint8Array): number[] | undefined {
	if (cells.length !== INFLUENCE_CELLS) throw new Error('An influence grid has the wrong size.');
	const runs: number[] = []; let painted = false;
	for (let i = 0; i < cells.length;) { let end = i + 1; while (end < cells.length && cells[end] === cells[i]) end++; runs.push(cells[i]!, end - i); if (cells[i]) painted = true; i = end; }
	return painted ? runs : undefined;
}
export function decodeInfluenceGroup(runs: readonly number[]): Uint8Array {
	const cells = new Uint8Array(INFLUENCE_CELLS);
	for (let k = 0, at = 0; k < runs.length; at += runs[k + 1]!, k += 2) cells.fill(runs[k]!, at, at + runs[k + 1]!);
	return cells;
}
/** The drawing of these grids, or undefined when all of them are neutral: an erased drawing is stored as no drawing. */
export function influenceFromGrids(grids: InfluenceGrids, state: InfluenceDrawing['state'] = 'active'): InfluenceDrawing | undefined {
	const drawing: InfluenceDrawing = { state }; let painted = false;
	for (const group of GROUPS) { const cells = grids[group], runs = cells && encodeInfluenceGroup(cells); if (runs) { drawing[group] = runs; painted = true; } }
	return painted ? drawing : undefined;
}
export function influenceGrids(drawing: InfluenceDrawing | undefined): InfluenceGrids {
	const grids: InfluenceGrids = {}; for (const group of GROUPS) { const runs = drawing?.[group]; if (runs) grids[group] = decodeInfluenceGroup(runs); } return grids;
}
/** Exact keys, canonical runs and the exact cell count, refused and never repaired. Capacity follows: a group has at most two numbers per cell. */
export function validateInfluence(value: unknown): asserts value is InfluenceDrawing {
	const refuse = (detail: string): never => { throw new Error(`Map needs repair: influence drawing ${detail}`); };
	if (!value || typeof value !== 'object' || Array.isArray(value)) refuse('is not an object.');
	const drawing = value as Record<string, unknown>;
	if (drawing.state !== 'active' && drawing.state !== 'dormant') refuse('has an unknown state.');
	if (Object.keys(drawing).some(key => key !== 'state' && !(GROUPS as string[]).includes(key))) refuse('has an unknown group.');
	let groups = 0;
	for (const group of GROUPS) {
		const runs = drawing[group]; if (runs === undefined) continue; groups++;
		if (!Array.isArray(runs) || !runs.length || runs.length % 2) refuse(`${group} has malformed runs.`);
		let total = 0, painted = false; const list = runs as unknown[];
		for (let k = 0; k < list.length; k += 2) {
			const cell = list[k], length = list[k + 1];
			if (!Number.isInteger(cell) || (cell as number) < 0 || (cell as number) > groupMaximum(group)) refuse(`${group} has an unknown brush.`);
			if (!Number.isInteger(length) || (length as number) < 1) refuse(`${group} has an invalid run.`);
			if (k && list[k - 2] === cell) refuse(`${group} is not canonical.`);
			total += length as number; if (cell) painted = true;
		}
		if (total !== INFLUENCE_CELLS) refuse(`${group} does not cover the grid.`);
		if (!painted) refuse(`${group} is empty; an empty group is stored as no group.`);
	}
	if (!groups) refuse('is empty; an erased drawing is stored as no drawing.');
}
const digests = new WeakMap<readonly number[], string>();
/** Identifies a group's canonical runs in layer keys. Two 32-bit streams, because keys decide staleness and the 32-bit `hash` could call a changed drawing current. Keys are read often, so it is kept per array. */
export function influenceDigest(runs: readonly number[]): string {
	const held = digests.get(runs); if (held) return held;
	let a = 0xdeadbeef ^ runs.length, b = 0x41c6ce57 ^ runs.length;
	for (const value of runs) { a = Math.imul(a ^ value, 2654435761); b = Math.imul(b ^ value, 1597334677); }
	a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909); b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909);
	const digest = (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0'); digests.set(runs, digest); return digest;
}
/** The scales whose guidance is delivered. Each is added once its physical integration is accepted. */
export const INFLUENCE_SCALES: readonly string[] = ['region', 'country', 'continent', 'world'];
/** What each layer reads. An independent map's Boundary reads relief and water too, because its territory answers to them; a fixed outline's doesn't. Terrain and everything later follow through their dependencies. */
function consumed(kind: string, fixedOutline: boolean): readonly InfluenceGroup[] {
	return kind === 'boundary' ? fixedOutline ? ['land'] : ['land', 'relief', 'water'] : kind === 'elevation' ? ['relief', 'water'] : kind === 'water' || kind === 'rivers' ? ['water'] : kind === 'climate' ? ['cover'] : [];
}
/** The part of a layer's key the drawing adds. Empty for an absent or dormant drawing and for a group with nothing painted, so those keys stay byte-identical to a map without one. */
export function influenceKeyPart(drawing: InfluenceDrawing | undefined, kind: string, fixedOutline: boolean): unknown[] {
	if (drawing?.state !== 'active') return [];
	const held = consumed(kind, fixedOutline).flatMap(group => { const runs = drawing[group]; return runs ? [[group, influenceDigest(runs)]] : []; });
	return held.length ? [['influence-1', held]] : [];
}
/** The same inputs with the drawing asleep. The same object when there is nothing to change. */
export function dormantConfig<C extends { influence?: InfluenceDrawing }>(config: C): C {
	return config.influence?.state === 'active' ? { ...config, influence: { ...config.influence, state: 'dormant' } } : config;
}
