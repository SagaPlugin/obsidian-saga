import type { AtlasBasemap } from './maps-atlas-model';
import { ATLAS_LOCAL_PROTOCOL, type AtlasLocalSource } from './maps-atlas-stage';

/** The Atlas's basemap from files on this computer: OpenFreeMap's own MBTiles and asset bundles, in a folder the author chose outside the vault, where sync
 * won't try to copy them. Read through Node's built-in SQLite and file system, so this is desktop-only and adds no dependency. Nothing here runs unless asked.
 * The only network use is an explicit download. */
const LOCAL_PROTOCOL = ATLAS_LOCAL_PROTOCOL;
const LOCAL_ORIGIN = `${LOCAL_PROTOCOL}://`;
const PROVIDER = 'https://tiles.openfreemap.org';
export const OFM_ATTRIBUTION = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';
/** OpenFreeMap's terms for an app's area download: at most this per download, with this many parallel requests and a User-Agent naming the app. */
export const OFM_AREA_MAX_TILES = 3000, OFM_AREA_MAX_BYTES = 50_000_000, OFM_AREA_PARALLEL = 4;
export const OFM_MAX_ZOOM = 14;
const ASSETS = 'https://assets.openfreemap.com', AREAS = 'https://btrfs.openfreemap.com/areas';
export type AtlasBundle = 'styles' | 'sprites' | 'fonts' | 'natural_earth';
export const ATLAS_BUNDLES: Record<AtlasBundle, { url: string; label: string; required: boolean }> = {
	styles: { url: `${ASSETS}/styles/ofm.tar.gz`, label: 'map styles', required: true },
	sprites: { url: `${ASSETS}/sprites/ofm_f384.tar.gz`, label: 'map symbols', required: true },
	fonts: { url: `${ASSETS}/fonts/ofm.tar.gz`, label: 'label fonts', required: true },
	natural_earth: { url: `${ASSETS}/natural_earth/ofm.tar.gz`, label: 'relief shading at low zoom', required: false },
};
export const atlasPlanetVersionUrl = `${ASSETS}/deployed_versions/planet.txt`;
/** The deployed version is the provider's answer, so it may only name one plain folder of the same host. */
export const atlasPlanetUrl = (version: string) => {
	const name = version.trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(name) || name.includes('..')) throw new Error('OpenFreeMap sent an unexpected planet version.');
	return `${AREAS}/planet/${name}/tiles.mbtiles`;
};
/** The planet's own file name, which a saved area must never take. */
export const ATLAS_PLANET_FILE = 'tiles.mbtiles';

type Fs = typeof import('node:fs'); type Path = typeof import('node:path'); type Sqlite = typeof import('node:sqlite'); type Zlib = typeof import('node:zlib');
// Kept behind functions, as static imports would break mobile startup. Nothing here is reached unless a local map was asked for.
// Lazy access through Obsidian's desktop CommonJS host.
const nodeModule = (id: string): unknown => require(id);
const fsModule = () => nodeModule('node:fs') as Fs, pathModule = () => nodeModule('node:path') as Path, sqliteModule = () => nodeModule('node:sqlite') as Sqlite, zlibModule = () => nodeModule('node:zlib') as Zlib;
/** Whether this Obsidian can read a local map at all: it needs Node, with SQLite. */
export function atlasLocalSupported(): boolean { try { return typeof sqliteModule().DatabaseSync === 'function'; } catch { return false; } }

export type AtlasBounds = readonly [number, number, number, number];
const tileX = (lng: number, z: number) => Math.floor(((lng + 180) % 360 + 360) % 360 / 360 * 2 ** z);
const tileY = (lat: number, z: number) => { const r = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180; return Math.max(0, Math.min(2 ** z - 1, Math.floor((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * 2 ** z))); };
/** The tiles covering an area at one zoom. West above east crosses the date line. */
export function atlasAreaColumns(bounds: AtlasBounds, z: number): { columns: number[]; top: number; bottom: number } {
	const [west, south, east, north] = bounds, n = 2 ** z, from = tileX(west, z), to = east >= 180 ? n - 1 : tileX(east, z), top = tileY(north, z), bottom = tileY(south, z), columns: number[] = [];
	if (east - west >= 360) for (let x = 0; x < n; x++) columns.push(x);
	else for (let x = from; ; x = (x + 1) % n) { columns.push(x); if (x === to || columns.length >= n) break; }
	return { columns, top, bottom };
}
export function atlasAreaTileCount(bounds: AtlasBounds, maxZoom: number): number {
	let total = 0;
	for (let z = 0; z <= maxZoom; z++) { const { columns, top, bottom } = atlasAreaColumns(bounds, z); total += columns.length * (bottom - top + 1); }
	return total;
}
/** One of OpenFreeMap's styles, pointed at this folder. Only what the folder holds is named, so nothing can reach out. */
export function localAtlasStyle(style: Record<string, unknown>, maxZoom: number, relief: boolean): Record<string, unknown> {
	const local = (value: unknown) => typeof value === 'string' ? value.replace(PROVIDER, LOCAL_PROTOCOL + ':/') : value;
	const sources = { ...(style.sources as Record<string, Record<string, unknown>>) }, layers = style.layers as { source?: string }[];
	sources.openmaptiles = { type: 'vector', tiles: [`${LOCAL_ORIGIN}tiles/{z}/{x}/{y}`], minzoom: 0, maxzoom: maxZoom, attribution: OFM_ATTRIBUTION };
	const dropped = new Set<string>();
	for (const [name, source] of Object.entries(sources)) {
		if (name === 'openmaptiles') continue;
		if (name === 'ne2_shaded' && relief) { sources[name] = { ...source, tiles: (source.tiles as unknown[]).map(local) }; continue; }
		delete sources[name]; dropped.add(name);
	}
	return { ...style, glyphs: local(style.glyphs), sprite: local(style.sprite), sources, layers: layers.filter(layer => !layer.source || !dropped.has(layer.source)) };
}
const STYLE_FILE: Record<AtlasBasemap, string> = { positron: 'positron', bright: 'bright', liberty: 'liberty', dark: 'dark', fiord: 'fiord', '3d': 'liberty' };
export interface AtlasLocalFile { name: string; bytes: number; maxZoom: number; }
type Statement = { get(...args: (string | number)[]): unknown };
interface OpenFile extends AtlasLocalFile { close(): void; tile: Statement; }

/** The local map folder, open read-only. Disposable: it holds handles and nothing of the Atlas's. */
export class AtlasLocalStore implements AtlasLocalSource {
	readonly problem: string;
	readonly files: AtlasLocalFile[] = [];
	readonly maxZoom: number;
	private open: OpenFile[] = [];
	readonly missing: AtlasBundle[];
	readonly skipped: string[] = [];
	constructor(readonly folder: string) {
		const missing = (): string => {
			if (!atlasLocalSupported()) return 'This version of Obsidian can’t read local map files. It needs the desktop app, recently installed.';
			if (!folder) return 'Choose a local map folder in Saga’s settings.';
			try { if (!fsModule().statSync(folder).isDirectory()) return 'The local map folder isn’t a folder.'; } catch { return 'The local map folder can’t be found.'; }
			return '';
		};
		let problem = missing();
		if (!problem) this.scan();
		this.open.sort((a, b) => a.bytes - b.bytes);
		this.maxZoom = this.open.reduce((high, file) => Math.max(high, file.maxZoom), 0);
		this.missing = problem ? (Object.keys(ATLAS_BUNDLES) as AtlasBundle[]).filter(kind => ATLAS_BUNDLES[kind].required) : this.missingBundles();
		if (!problem && !this.open.length) problem = this.skipped.length ? `No usable .mbtiles file: ${this.skipped.join(' ')}` : 'The local map folder has no .mbtiles file yet.';
		if (!problem && this.missing.length) problem = `The local map folder still needs its ${this.missing.map(kind => ATLAS_BUNDLES[kind].label).join(', ')}.`;
		this.problem = problem;
	}
	private inside(...parts: string[]): string { return pathModule().join(this.folder, ...parts); }
	private bundleReady(kind: AtlasBundle): boolean {
		const fs = fsModule();
		return fs.existsSync(kind === 'styles' ? this.inside('styles', 'ofm', 'liberty.json') : kind === 'sprites' ? this.inside('sprites', 'ofm_f384', 'ofm.json') : kind === 'fonts' ? this.inside('fonts', 'ofm', 'Noto Sans Regular', '0-255.pbf') : this.inside('natural_earth', 'ofm'));
	}
	private missingBundles(): AtlasBundle[] { return (Object.keys(ATLAS_BUNDLES) as AtlasBundle[]).filter(kind => ATLAS_BUNDLES[kind].required && !this.bundleReady(kind)); }
	get hasRelief(): boolean { return !!this.folder && this.bundleReady('natural_earth'); }
	private scan(): void {
		const fs = fsModule(), { DatabaseSync } = sqliteModule();
		for (const name of fs.readdirSync(this.folder).filter(item => /\.mbtiles$/iu.test(item))) {
			let database: InstanceType<typeof DatabaseSync> | null = null;
			try {
				database = new DatabaseSync(this.inside(name), { readOnly: true });
				const meta = (key: string) => (database!.prepare('SELECT value FROM metadata WHERE name = ?').get(key) as { value?: unknown } | undefined)?.value;
				const format = meta('format'); if (format !== undefined && format !== 'pbf') throw new Error('it isn’t vector tiles');
				const stated = Number(meta('maxzoom')), maxZoom = Number.isFinite(stated) && stated > 0 ? stated : Number((database.prepare('SELECT MAX(zoom_level) AS z FROM tiles').get() as { z: unknown }).z);
				const open = database, tile = database.prepare('SELECT tile_data AS data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?');
				const file: OpenFile = { name, bytes: fs.statSync(this.inside(name)).size, maxZoom: Math.min(maxZoom, OFM_MAX_ZOOM), tile, close: () => open.close() };
				this.open.push(file); this.files.push({ name, bytes: file.bytes, maxZoom: file.maxZoom });
			} catch (error) { database?.close(); this.skipped.push(`${name} (${error instanceof Error ? error.message : 'unreadable'}).`); }
		}
		this.files.sort((a, b) => a.bytes - b.bytes);
	}
	/** Whichever file holds this tile, smallest first: an area saved by the author, then the planet. MBTiles counts rows from the south. */
	tile(z: number, x: number, y: number): Uint8Array | null {
		const row = 2 ** z - 1 - y;
		for (const file of this.open) { const hit = file.tile.get(z, x, row) as { data?: Uint8Array } | undefined; if (hit?.data) return hit.data; }
		return null;
	}
	covers(bounds: AtlasBounds, z: number): boolean {
		const { columns, top, bottom } = atlasAreaColumns(bounds, z);
		return !!this.tile(z, columns[Math.floor(columns.length / 2)]!, Math.floor((top + bottom) / 2));
	}
	style(basemap: AtlasBasemap): Record<string, unknown> | null {
		if (this.problem) return null;
		try { return localAtlasStyle(JSON.parse(fsModule().readFileSync(this.inside('styles', 'ofm', `${STYLE_FILE[basemap]}.json`), 'utf8')) as Record<string, unknown>, this.maxZoom, this.hasRelief); }
		catch { return null; }
	}
	/** Answers the renderer. An absent tile is simply empty ground; anything else outside the folder is refused. */
	async read(url: string): Promise<ArrayBuffer | null> {
		if (!url.startsWith(LOCAL_ORIGIN)) return null;
		const path = url.slice(LOCAL_ORIGIN.length).split(/[?#]/u)[0]!.split('/').map(decodeURIComponent), kind = path.shift();
		if (path.some(part => !part || part === '.' || part === '..' || /[\\/]/u.test(part))) return null;
		if (kind === 'tiles') {
			const [z, x, y] = path.map(Number); if (!Number.isSafeInteger(z) || !Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return null;
			const data = this.tile(z!, x!, y!); if (!data) return new ArrayBuffer(0);
			const raw = data[0] === 0x1f && data[1] === 0x8b ? await new Promise<Uint8Array>((resolve, reject) => { zlibModule().gunzip(data, (error, out) => { if (error) reject(error); else resolve(out); }); }) : data;
			return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
		}
		if (kind !== 'fonts' && kind !== 'sprites' && kind !== 'natural_earth') return null;
		const within = kind === 'sprites' ? path : ['ofm', ...path];
		try { const data = await fsModule().promises.readFile(this.inside(kind, ...within)); return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength); }
		catch { return null; }
	}
	close(): void { for (const file of this.open.splice(0)) file.close(); }
}
let current: AtlasLocalStore | null = null;
/** Opened on demand, and only reopened when the folder changes or its contents were changed through Saga. */
export function atlasLocalStore(folder: string): AtlasLocalStore { if (current?.folder !== folder) { current?.close(); current = new AtlasLocalStore(folder); } return current; }
export function reopenAtlasLocalStore(): void { current?.close(); current = null; }

const USER_AGENT = 'Saga-Obsidian-plugin';
export interface AtlasDownloadProgress { done: number; total: number; label: string; }
type Report = (progress: AtlasDownloadProgress) => void;
const transport = (url: string) => nodeModule(url.startsWith('http:') ? 'node:http' : 'node:https') as typeof import('node:https');
const aborted = () => new Error('Download cancelled.');
/** Only a success is content. Node follows no redirect, so a 3xx body is a short page, never the file asked for. */
const succeeded = (status: number | undefined) => status !== undefined && status >= 200 && status < 300;
/** A version or TileJSON answer is a few kilobytes; anything far larger is not what was asked for. */
const REMOTE_TEXT_MAX_BYTES = 1024 * 1024;
/** A size and a resume capability, without fetching the file. */
export function atlasRemoteSize(url: string): Promise<number> {
	return new Promise((resolve, reject) => {
		const request = transport(url).request(url, { method: 'HEAD', headers: { 'User-Agent': USER_AGENT } }, response => { response.resume(); if (!succeeded(response.statusCode)) reject(new Error(`OpenFreeMap answered ${response.statusCode}.`)); else resolve(Number(response.headers['content-length'] ?? 0)); });
		request.on('error', () => reject(new Error('OpenFreeMap could not be reached.'))); request.end();
	});
}
export function atlasRemoteText(url: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const request = transport(url).get(url, { headers: { 'User-Agent': USER_AGENT } }, response => {
			if (!succeeded(response.statusCode)) { response.resume(); reject(new Error(`OpenFreeMap answered ${response.statusCode}.`)); return; }
			let text = '', bytes = 0; response.setEncoding('utf8');
			response.on('data', (chunk: string) => { bytes += Buffer.byteLength(chunk); if (bytes > REMOTE_TEXT_MAX_BYTES) { request.destroy(); reject(new Error('OpenFreeMap sent an unexpected answer.')); return; } text += chunk; });
			response.on('end', () => resolve(text)); response.on('error', () => reject(new Error('The download was interrupted.')));
		});
		request.on('error', () => reject(new Error('OpenFreeMap could not be reached.')));
	});
}
/** One tile from OpenFreeMap for an area download. Absent is fine, since most of the world's ocean is. */
export function atlasFetchTile(url: string): Promise<Uint8Array | null> {
	return new Promise((resolve, reject) => {
		transport(url).get(url, { headers: { 'User-Agent': USER_AGENT } }, response => {
			const status = response.statusCode ?? 500;
			if (status === 404 || status === 204) { response.resume(); resolve(null); return; }
			if (!succeeded(status)) { response.resume(); reject(new Error(`OpenFreeMap answered ${status}.`)); return; }
			const chunks: Buffer[] = []; response.on('data', (chunk: Buffer) => chunks.push(chunk)); response.on('end', () => resolve(Buffer.concat(chunks))); response.on('error', () => reject(new Error('The download was interrupted.')));
		}).on('error', () => reject(new Error('OpenFreeMap could not be reached.')));
	});
}
export async function atlasFreeBytes(folder: string): Promise<number | null> {
	try { const stat = await fsModule().promises.statfs(folder); return Number(stat.bavail) * Number(stat.bsize); } catch { return null; }
}
/** A large file, written beside its final name and renamed only when whole. An interrupted download picks up where it stopped.
 * `expectedBytes`, the size confirmed before downloading, must also be the final size, so an answer without a length can't pass as whole. */
export function atlasDownloadFile(url: string, destination: string, report: Report, signal: AbortSignal, expectedBytes?: number): Promise<void> {
	const fs = fsModule(), part = `${destination}.part`;
	return new Promise((resolve, reject) => {
		const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
		const request = transport(url).get(url, { headers: { 'User-Agent': USER_AGENT, ...(have ? { Range: `bytes=${have}-` } : {}) } }, response => {
			const status = response.statusCode ?? 500;
			if (status === 416) { response.resume(); fs.rmSync(part, { force: true }); atlasDownloadFile(url, destination, report, signal, expectedBytes).then(resolve, reject); return; }
			if (!succeeded(status)) { response.resume(); reject(new Error(`OpenFreeMap answered ${status}.`)); return; }
			// A server that ignores the range sends the whole file again, so it starts over rather than appending a second copy.
			const resuming = status === 206 && have > 0, start = resuming ? have : 0, total = start + Number(response.headers['content-length'] ?? 0), out = fs.createWriteStream(part, { flags: resuming ? 'a' : 'w' });
			let done = start, last = 0;
			response.on('data', (chunk: Buffer) => { done += chunk.length; const now = Date.now(); if (now - last > 250) { last = now; report({ done, total, label: 'Downloading' }); } });
			response.pipe(out);
			out.on('finish', () => {
				if (signal.aborted) { reject(aborted()); return; }
				const written = fs.statSync(part).size;
				if ((total && written !== total) || (expectedBytes !== undefined && written !== expectedBytes)) { reject(new Error('The download ended early. Start it again to resume.')); return; }
				// Windows won't replace a file Saga holds open.
				reopenAtlasLocalStore(); fs.renameSync(part, destination); report({ done, total, label: 'Done' }); resolve();
			});
			out.on('error', error => reject(error)); response.on('error', () => { out.close(); reject(new Error('The download was interrupted. Start it again to resume.')); });
		});
		request.on('error', error => { reject(signal.aborted ? aborted() : new Error(`OpenFreeMap could not be reached. ${error.message}`)); });
		const stop = () => request.destroy(aborted()); if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
	});
}
/** An unpacked bundle's ceilings: about six times the largest (relief, 320 MB in 11,000 files), and never more than the drive has free. */
export const ATLAS_BUNDLE_MAX_BYTES = 2 * 1024 ** 3, ATLAS_BUNDLE_MAX_ENTRIES = 100_000;
/** One of OpenFreeMap's asset bundles, unpacked beside its final place and swapped in only when whole. Entries can't escape it. */
export function atlasInstallBundle(kind: AtlasBundle, folder: string, report: Report, signal: AbortSignal, url = ATLAS_BUNDLES[kind].url, limits = { bytes: ATLAS_BUNDLE_MAX_BYTES, entries: ATLAS_BUNDLE_MAX_ENTRIES }): Promise<void> {
	const fs = fsModule(), path = pathModule(), zlib = zlibModule(), target = path.join(folder, kind), work = `${target}.part`;
	return new Promise((resolve, reject) => {
		fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
		// The old bundle is removed only after the new one is whole, so both must fit.
		let free: number | null = null; try { const stat = fs.statfsSync(folder); free = Number(stat.bavail) * Number(stat.bsize); } catch { /* Unknown: the fixed ceiling still applies. */ }
		let expanded = 0, entries = 0;
		const fail = (error: Error) => { fs.rmSync(work, { recursive: true, force: true }); reject(error); };
		const request = transport(url).get(url, { headers: { 'User-Agent': USER_AGENT } }, response => {
			if (!succeeded(response.statusCode)) { response.resume(); fail(new Error(`OpenFreeMap answered ${response.statusCode}.`)); return; }
			const total = Number(response.headers['content-length'] ?? 0), gunzip = zlib.createGunzip(); let done = 0, last = 0, buffer: Buffer = Buffer.alloc(0), name = '', left = 0, padding = 0, chunks: Buffer[] = [];
			const finish = () => { if (name) fs.writeFileSync(name, Buffer.concat(chunks)); name = ''; chunks = []; };
			const take = (chunk: Buffer) => {
				buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
				while (buffer.length) {
					if (left > 0) { const n = Math.min(left, buffer.length); if (name) chunks.push(buffer.subarray(0, n)); buffer = buffer.subarray(n); left -= n; if (!left) finish(); continue; }
					if (padding > 0) { const n = Math.min(padding, buffer.length); buffer = buffer.subarray(n); padding -= n; continue; }
					if (buffer.length < 512) return;
					const text = (from: number, to: number) => buffer.subarray(from, to).toString('utf8').replace(/\0.*$/su, ''), entry = text(0, 100), prefix = text(345, 500), size = parseInt(text(124, 136).trim(), 8) || 0, type = String.fromCharCode(buffer[156]!);
					buffer = buffer.subarray(512); if (!entry) continue;
					const destination = path.resolve(work, (prefix ? `${prefix}/` : '') + entry);
					if (destination !== path.resolve(work) && !destination.startsWith(path.resolve(work) + path.sep)) throw new Error('This bundle holds a path outside its folder, so it was refused.');
					if (++entries > limits.entries) throw new Error(`This bundle holds more than ${limits.entries.toLocaleString()} files, far more than OpenFreeMap’s, so it was refused.`);
					if (type === '0' || type === '\0') {
						expanded += size;
						if (expanded > limits.bytes) throw new Error(`This bundle unpacks to more than ${Math.round(limits.bytes / 1024 ** 3)} GB, far more than OpenFreeMap’s, so it was refused.`);
						if (free !== null && expanded > free) throw new Error('This bundle doesn’t fit on the folder’s drive once unpacked. Free some space and download it again.');
					}
					if (type === '5') fs.mkdirSync(destination, { recursive: true });
					else if (type === '0' || type === '\0') { fs.mkdirSync(path.dirname(destination), { recursive: true }); name = destination; if (!size) { fs.writeFileSync(destination, ''); name = ''; } }
					left = size; padding = (512 - size % 512) % 512;
				}
			};
			response.on('data', (chunk: Buffer) => { done += chunk.length; const now = Date.now(); if (now - last > 250) { last = now; report({ done, total, label: `Installing ${ATLAS_BUNDLES[kind].label}` }); } });
			response.pipe(gunzip);
			gunzip.on('data', (chunk: Buffer) => { try { take(chunk); } catch (error) { request.destroy(); gunzip.destroy(); fail(error instanceof Error ? error : new Error('The bundle could not be read.')); } });
			gunzip.on('error', () => fail(signal.aborted ? aborted() : new Error('The bundle could not be read.')));
			gunzip.on('end', () => {
				// A file cut off inside the archive is refused, so the bundle already in place stays.
				if (left > 0 || name) { fail(new Error('The bundle ended early. Download it again.')); return; }
				fs.rmSync(target, { recursive: true, force: true }); fs.renameSync(work, target); report({ done: total, total, label: 'Done' }); resolve(); });
		});
		request.on('error', error => fail(signal.aborted ? aborted() : new Error(`OpenFreeMap could not be reached. ${error.message}`)));
		const stop = () => request.destroy(aborted()); if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
	});
}
export interface AtlasAreaRequest { name: string; bounds: AtlasBounds; maxZoom: number; folder: string; }
/** The file name an area is saved under, plain enough for any file system. */
export const atlasAreaFileName = (name: string): string => `${name.trim().replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 80) || 'Area'}.mbtiles`;
type TileSource = (z: number, x: number, y: number) => Promise<Uint8Array | null>;
/** Writes an area as a standard MBTiles file, replacing it only when whole. Its tiles come from a local planet, or from OpenFreeMap within its limits. */
export async function atlasSaveArea(request: AtlasAreaRequest, source: TileSource, limits: { tiles: number; bytes: number; parallel: number } | null, report: Report, signal: AbortSignal): Promise<AtlasLocalFile> {
	const fs = fsModule(), path = pathModule(), { DatabaseSync } = sqliteModule(), count = atlasAreaTileCount(request.bounds, request.maxZoom), file = path.join(request.folder, atlasAreaFileName(request.name)), part = `${file}.part`;
	if (path.basename(file).toLowerCase() === ATLAS_PLANET_FILE) throw new Error('“tiles” is the whole planet’s file name. Choose another name for this area.');
	if (limits && count > limits.tiles) throw new Error(`This area needs ${count.toLocaleString()} tiles, and OpenFreeMap allows ${limits.tiles.toLocaleString()} per download. Choose less detail or a smaller area.`);
	fs.rmSync(part, { force: true });
	const database = new DatabaseSync(part);
	let saved = 0, bytes = 0, seen = 0;
	try {
		// The file only counts once renamed, so a crash just loses the part file. Without these, each tile would wait for the disk.
		database.exec('PRAGMA synchronous = OFF; PRAGMA journal_mode = OFF; BEGIN; CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB); CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);');
		const meta = database.prepare('INSERT INTO metadata VALUES (?, ?)'), [west, south, east, north] = request.bounds;
		for (const [key, value] of [['name', request.name], ['format', 'pbf'], ['minzoom', '0'], ['maxzoom', String(request.maxZoom)], ['bounds', `${west},${south},${east},${north}`], ['attribution', OFM_ATTRIBUTION]] as const) meta.run(key, value);
		const insert = database.prepare('INSERT OR REPLACE INTO tiles VALUES (?, ?, ?, ?)'), queue: [number, number, number][] = [];
		for (let z = 0; z <= request.maxZoom; z++) { const { columns, top, bottom } = atlasAreaColumns(request.bounds, z); for (const x of columns) for (let y = top; y <= bottom; y++) queue.push([z, x, y]); }
		let next = 0, reported = 0;
		const worker = async () => {
			while (next < queue.length) {
				if (signal.aborted) throw aborted();
				const [z, x, y] = queue[next++]!, data = await source(z, x, y);
				seen++;
				if (data) {
					bytes += data.byteLength;
					if (limits && bytes > limits.bytes) throw new Error(`This area is more than OpenFreeMap’s ${Math.round(limits.bytes / 1e6)} MB allowance per download. Choose less detail or a smaller area.`);
					insert.run(z, x, 2 ** z - 1 - y, data); saved++;
				}
				// A local source answers without waiting, so a large region must hand back the interface by itself.
				if (seen - reported >= 100 || seen === queue.length) { reported = seen; report({ done: seen, total: queue.length, label: 'Saving area' }); await new Promise(resolve => window.setTimeout(resolve)); }
			}
		};
		await Promise.all(Array.from({ length: limits?.parallel ?? 1 }, worker));
		if (!saved) throw new Error('No map tiles were found for this area.');
		database.exec('COMMIT'); database.close();
		reopenAtlasLocalStore(); fs.renameSync(part, file);
		return { name: path.basename(file), bytes: fs.statSync(file).size, maxZoom: request.maxZoom };
	} catch (error) { try { database.close(); } catch { /* It may already be closed. */ } fs.rmSync(part, { force: true }); throw error; }
}
