/**
 * Local images for rich exports. Authored targets resolve relative to their scene with Obsidian's link lookup, and
 * every file is read once per export from the vault. PNG and JPEG pass through; GIF, WebP, BMP and AVIF (the other
 * raster types the cover picker accepts) are converted to PNG through a canvas. SVG and undecodable images resolve
 * to null, which the parser turns into the textual alternative. Nothing remote is ever fetched.
 */
import { TFile, type App } from 'obsidian';
import type { ImageAsset } from './compile-model';

const RASTER = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif']);

/** Width and height from a PNG IHDR or a JPEG start-of-frame marker; null when the header is not understood. */
export function imageSize(data: Uint8Array, type: 'png' | 'jpeg'): { width: number; height: number } | null {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	if (type === 'png') {
		if (data.length < 24 || view.getUint32(0) !== 0x89504e47 || view.getUint32(12) !== 0x49484452) return null;
		return { width: view.getUint32(16), height: view.getUint32(20) };
	}
	if (data.length < 4 || view.getUint16(0) !== 0xffd8) return null;
	for (let offset = 2; offset + 9 < data.length;) {
		if (data[offset] !== 0xff) { offset++; continue; }
		const marker = data[offset + 1]!;
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
		const length = view.getUint16(offset + 2);
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
			return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
		offset += 2 + length;
	}
	return null;
}

/** Decode any browser-supported raster and re-encode it as PNG. */
async function convertToPng(data: Uint8Array, mime: string): Promise<{ data: Uint8Array; width: number; height: number } | null> {
	let bitmap: ImageBitmap | null = null;
	try {
		bitmap = await createImageBitmap(new Blob([data.slice()], { type: mime }));
		const canvas = document.createElement('canvas');
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const context = canvas.getContext('2d');
		if (!context || !bitmap.width || !bitmap.height) return null;
		context.drawImage(bitmap, 0, 0);
		const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
		canvas.width = canvas.height = 0;
		return blob ? { data: new Uint8Array(await blob.arrayBuffer()), width: bitmap.width, height: bitmap.height } : null;
	} catch {
		return null;
	} finally {
		bitmap?.close();
	}
}

/** One export's image reads: each file is read and converted at most once. */
export class CompileImages {
	private cache = new Map<string, Promise<ImageAsset | null>>();
	private resolved = new Map<string, ImageAsset | null>();
	private count = 0;
	constructor(private readonly app: App) {}

	/** The vault file an authored target names, relative to its scene first, then by Obsidian's link lookup. */
	resolveFile(target: string, sourcePath: string): TFile | null {
		let linkpath = target.split('#')[0]!.split('|')[0]!.trim();
		try { linkpath = decodeURI(linkpath); } catch { /* A literal % stays as written. */ }
		if (!linkpath) return null;
		const folder = sourcePath.includes('/') ? sourcePath.slice(0, sourcePath.lastIndexOf('/')) : '';
		const relative = [...(folder ? folder.split('/') : []), ...linkpath.split('/')].reduce<string[]>((parts, part) => {
			if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part);
			return parts;
		}, []).join('/');
		const direct = this.app.vault.getAbstractFileByPath(relative);
		if (direct instanceof TFile) return direct;
		return this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
	}

	/** Synchronous lookup for the parser: undefined until `load` has run for this target. */
	lookup(sourcePath: string, target: string): ImageAsset | null | undefined {
		return this.resolved.get(sourcePath + '\n' + target);
	}

	async load(sourcePath: string, target: string): Promise<void> {
		const file = this.resolveFile(target, sourcePath);
		this.resolved.set(sourcePath + '\n' + target, file ? await this.file(file) : null);
	}

	file(file: TFile): Promise<ImageAsset | null> {
		let pending = this.cache.get(file.path);
		if (!pending) {
			pending = this.read(file);
			this.cache.set(file.path, pending);
		}
		return pending;
	}

	private async read(file: TFile): Promise<ImageAsset | null> {
		const extension = file.extension.toLowerCase();
		if (!RASTER.has(extension)) return null;
		let data: Uint8Array;
		try { data = new Uint8Array(await this.app.vault.readBinary(file)); } catch { return null; }
		const id = `image-${++this.count}`;
		if (extension === 'png' || extension === 'jpg' || extension === 'jpeg') {
			const type = extension === 'png' ? 'png' : 'jpeg';
			const size = imageSize(data, type);
			if (size && size.width > 0 && size.height > 0) return { id, type, data, ...size };
		}
		const converted = await convertToPng(data, extension === 'jpg' ? 'image/jpeg' : `image/${extension}`);
		return converted ? { id, type: 'png', ...converted } : null;
	}

	dispose(): void {
		this.cache.clear();
		this.resolved.clear();
	}
}
