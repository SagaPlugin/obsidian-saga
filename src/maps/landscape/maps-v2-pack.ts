import type { MapDocument, MapPoint } from '../maps-model';
import { meshFromTriangles, type SimulationMesh } from './maps-v2-mesh';

/** The stored form of Region V2 simulation data. In memory a simulation is plain number arrays and a
 * complete mesh; in the file each sample array is one exact binary string and the mesh keeps only
 * its sites and triangles, because cells, adjacency and frame flags follow from those. Packing is
 * lossless: `unpackV2(packV2(doc))` restores every value bit for bit, and a file written before
 * packing existed (plain arrays, full mesh) is read as it is. */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function fail(message: string): never { throw new Error(`Map needs repair: Region V2 stored simulation ${message}`); }
function encode(bytes: Uint8Array): string {
	const codes = new Uint8Array(Math.ceil(bytes.length / 3) * 4); let out = '';
	for (let i = 0, o = 0; i < bytes.length; i += 3, o += 4) {
		const a = bytes[i]!, b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
		codes[o] = ALPHABET.charCodeAt(a >> 2); codes[o + 1] = ALPHABET.charCodeAt((a & 3) << 4 | b >> 4);
		codes[o + 2] = i + 1 < bytes.length ? ALPHABET.charCodeAt((b & 15) << 2 | c >> 6) : 61; codes[o + 3] = i + 2 < bytes.length ? ALPHABET.charCodeAt(c & 63) : 61;
	}
	for (let i = 0; i < codes.length; i += 8192) out += String.fromCharCode(...codes.subarray(i, i + 8192));
	return out;
}
function decode(text: string): Uint8Array {
	if (text.length % 4) fail('is truncated.');
	const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
	// atob accepts whitespace and missing padding; the stored format accepts neither.
	if (/[^A-Za-z0-9+/]/u.test(text.slice(0, text.length - padding))) fail('is not valid base64.');
	const binary = atob(text), bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}
/** Floats keep all 64 bits, little-endian, so a reloaded field is the generated field. */
function packFloats(values: readonly number[]): string {
	const view = new DataView(new ArrayBuffer(values.length * 8)); values.forEach((v, i) => view.setFloat64(i * 8, v, true));
	return 'f64:' + encode(new Uint8Array(view.buffer));
}
/** Cell indexes, with -1 for "none", shifted by one into the narrowest unsigned width that holds them. */
function packIndexes(values: readonly number[]): string {
	let max = 0; for (const v of values) { if (!Number.isInteger(v) || v < -1 || v > 0xfffffffe) fail('holds a value that is not a cell index.'); if (v + 1 > max) max = v + 1; }
	const width = max < 65536 ? 2 : 4, view = new DataView(new ArrayBuffer(values.length * width));
	values.forEach((v, i) => { if (width === 2) view.setUint16(i * 2, v + 1, true); else view.setUint32(i * 4, v + 1, true); });
	return (width === 2 ? 'u16:' : 'u32:') + encode(new Uint8Array(view.buffer));
}
function numbers(value: unknown, name: string): number[] {
	if (Array.isArray(value)) return value as number[];
	if (typeof value !== 'string') fail(`${name} is missing.`);
	const kind = value.slice(0, 4), bytes = decode(value.slice(4)), view = new DataView(bytes.buffer), width = kind === 'f64:' ? 8 : kind === 'u16:' ? 2 : kind === 'u32:' ? 4 : fail(`${name} has an unknown encoding.`);
	if (bytes.length % width) fail(`${name} is truncated.`);
	const out = new Array<number>(bytes.length / width);
	for (let i = 0; i < out.length; i++) out[i] = width === 8 ? view.getFloat64(i * 8, true) : (width === 2 ? view.getUint16(i * 2, true) : view.getUint32(i * 4, true)) - 1;
	return out;
}
function tuples<T extends number[]>(value: unknown, size: number, name: string): T[] {
	if (Array.isArray(value)) return value as T[];
	const flat = numbers(value, name); if (flat.length % size) fail(`${name} is truncated.`);
	return Array.from({ length: flat.length / size }, (_, i) => flat.slice(i * size, i * size + size) as T);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Stored = Record<string, unknown>;
const aspectOf = (doc: MapDocument) => doc.generator.v2!.recipe.extent.widthKm / doc.generator.v2!.recipe.extent.heightKm;

function packMesh(mesh: SimulationMesh, aspect: number): Stored {
	const derived = meshFromTriangles(mesh.sites, mesh.triangles, aspect), cells: Record<string, MapPoint[]> = {};
	// A cell that does not follow exactly from the stored sites (a mesh from an earlier file can differ in the last digit) is kept as written.
	if (mesh.cells.length !== derived.cells.length) return mesh as unknown as Stored;
	mesh.cells.forEach((cell, i) => { if (!same(cell, derived.cells[i])) cells[i] = cell; });
	return { sites: packFloats(mesh.sites.flat()), triangles: packIndexes(mesh.triangles.flat()), ...(Object.keys(cells).length ? { cells } : {}),
		...(same(mesh.neighbours, derived.neighbours) ? {} : { neighbours: mesh.neighbours }), ...(same(mesh.boundary, derived.boundary) ? {} : { boundary: mesh.boundary }) };
}
function unpackMesh(value: unknown, aspect: number): unknown {
	if (!value || typeof value !== 'object' || Array.isArray(value) || Array.isArray((value as Stored).cells)) return value;
	const stored = value as Stored, sites = tuples<MapPoint>(stored.sites, 2, 'mesh sites'), triangles = tuples<[number, number, number]>(stored.triangles, 3, 'mesh triangles');
	if (triangles.some(t => t.some(i => !(i >= 0 && i < sites.length)))) fail('mesh triangles reference missing sites.');
	const mesh = meshFromTriangles(sites, triangles, aspect), fixes = stored.cells;
	if (fixes !== undefined) { if (!fixes || typeof fixes !== 'object') fail('mesh cells are invalid.');
		for (const [key, cell] of Object.entries(fixes)) { const i = Number(key); if (!Number.isInteger(i) || i < 0 || i >= sites.length) fail('mesh cells are invalid.'); mesh.cells[i] = cell as MapPoint[]; } }
	if (stored.neighbours !== undefined) mesh.neighbours = stored.neighbours as number[][];
	if (stored.boundary !== undefined) mesh.boundary = stored.boundary as boolean[];
	return mesh;
}
const FLOATS: Readonly<Record<string, readonly string[]>> = { domain: ['mask'], elevation: ['heights'], drainage: ['filled', 'accumulation'], climate: ['temperature', 'moisture'] };
const INDEXES: Readonly<Record<string, readonly string[]>> = { domain: ['outside'], drainage: ['receiver', 'order'] };
/** The document as it is written: every layer's simulation in stored form, everything else untouched. */
export function packV2(doc: MapDocument): unknown {
	return { ...doc, layers: doc.layers.map(layer => {
		// Area topology: cell ownership and each semantic area's cells are cell indexes.
		if (layer.areas) return { ...layer, areas: { ...layer.areas, owner: packIndexes(layer.areas.owner), semantic: layer.areas.semantic.map(area => ({ ...area, cells: packIndexes(area.cells) })) } };
		const data = layer.simulation; if (!data) return layer;
		const source = data as unknown as Stored, stored: Stored = { ...data };
		// An optional array (a linked child's outside cells) is stored only when the simulation has it.
		for (const key of FLOATS[data.kind] ?? []) if (source[key] !== undefined) stored[key] = packFloats(source[key] as number[]);
		for (const key of INDEXES[data.kind] ?? []) if (source[key] !== undefined) stored[key] = packIndexes(source[key] as number[]);
		if (data.kind === 'domain') stored.mesh = packMesh(data.mesh, aspectOf(doc));
		return { ...layer, simulation: stored };
	}) };
}
/** Restores stored simulation in place on freshly parsed JSON, before validation sees it. Values that
 * are already plain arrays are left alone; anything unreadable refuses the file. */
export function unpackV2(value: unknown): void {
	const doc = value as Partial<MapDocument> | null, extent = doc?.generator?.v2?.recipe?.extent;
	if (!doc || !Array.isArray(doc.layers) || !extent || !(extent.widthKm > 0) || !(extent.heightKm > 0)) return;
	for (const layer of doc.layers) {
		const areas = (layer as { areas?: Stored } | null)?.areas;
		if (areas && typeof areas === 'object') {
			if (typeof areas.owner === 'string') areas.owner = numbers(areas.owner, 'area ownership');
			if (Array.isArray(areas.semantic)) for (const area of areas.semantic as (Stored | null)[]) if (area && typeof area.cells === 'string') area.cells = numbers(area.cells, 'area cells');
		}
		const data = (layer as { simulation?: Stored } | null)?.simulation; if (!data || typeof data !== 'object' || typeof data.kind !== 'string') continue;
		for (const key of [...FLOATS[data.kind] ?? [], ...INDEXES[data.kind] ?? []]) if (typeof data[key] === 'string') data[key] = numbers(data[key], key);
		if (data.kind === 'domain') data.mesh = unpackMesh(data.mesh, extent.widthKm / extent.heightKm);
	}
}
