import { TFile, TFolder, type Vault } from 'obsidian';
import type { MapsOwnerScope } from '../storage/maps-owner';
import { validateImageAsset, type MapImageAsset } from './maps-image-model';

export interface ImageCapacity { sourceBytes: number; decodedPixels: number; maxDimension?: number; }
/** Provisional bounds below measured Electron 43.7.7 source/decode cases. Native
 * multi-leaf/mixed-workload acceptance remains required; see the Step 4 record. */
export const MAP_IMAGE_CAPACITY: Readonly<ImageCapacity> = { sourceBytes: 60 * 1024 * 1024, decodedPixels: 8192 * 4096, maxDimension: 8192 };
export interface ImageHeader { mime: MapImageAsset['mime']; width: number; height: number; }
export interface PreparedMapImage { readonly bytes: ArrayBuffer; readonly asset: MapImageAsset; }
export type ImageDecoder = (bytes: ArrayBuffer, mime: MapImageAsset['mime'], signal?: AbortSignal) => Promise<{ width: number; height: number }>;
const refuse = (reason: string): never => { throw new Error(`Image unavailable: ${reason}`); };
const text = (b: Uint8Array, start: number, count: number) => String.fromCharCode(...b.subarray(start, start + count));

/** Header inspection bounds allocation before invoking the native decoder. It is
 * never proof of decodability; prepareMapImage always also decodes the exact bytes. */
export function inspectMapImage(buffer: ArrayBuffer): ImageHeader {
	const b = new Uint8Array(buffer), v = new DataView(buffer), size = b.length;
	if (size >= 33 && text(b, 0, 8) === '\x89PNG\r\n\x1a\n') {
		if (text(b, 12, 4) !== 'IHDR' || v.getUint32(8) !== 13) refuse('invalid PNG header.');
		const width = v.getUint32(16), height = v.getUint32(20); let ended = false;
		for (let p = 8; p < size;) {
			if (p + 12 > size) refuse('truncated PNG.'); const length = v.getUint32(p), kind = text(b, p + 4, 4);
			if (length > size - p - 12) refuse('truncated PNG chunk.');
			if (kind === 'acTL' || kind === 'fcTL' || kind === 'fdAT') refuse('animated PNG is unsupported.');
			if (kind === 'eXIf' && exifOrientation(v, p + 8, p + 8 + length) !== 1) refuse('use a PNG with its orientation baked into the pixels.');
			p += length + 12;
			if (kind === 'IEND') { if (length !== 0 || p !== size) refuse('unexpected data after PNG.'); ended = true; break; }
		}
		if (!ended) refuse('PNG has no end.'); return dimensions({ mime: 'image/png', width, height });
	}
	if (size >= 12 && text(b, 0, 4) === 'RIFF' && text(b, 8, 4) === 'WEBP') {
		if (v.getUint32(4, true) !== size - 8) refuse('truncated WebP.');
		let width = 0, height = 0, imageCount = 0;
		const u24 = (p: number) => b[p]! | b[p + 1]! << 8 | b[p + 2]! << 16;
		for (let p = 12; p < size;) {
			if (p + 8 > size) refuse('truncated WebP chunk.'); const kind = text(b, p, 4), length = v.getUint32(p + 4, true), data = p + 8;
			if (length > size - data) refuse('truncated WebP payload.');
			if (kind === 'ANIM' || kind === 'ANMF' || kind === 'VP8X' && length >= 1 && (b[data]! & 2)) refuse('animated WebP is unsupported.');
			if (kind === 'VP8X') { if (length !== 10) refuse('invalid WebP extended header.'); width = u24(data + 4) + 1; height = u24(data + 7) + 1; }
			if (kind === 'VP8 ') {
				if (length < 10 || text(b, data + 3, 3) !== '\x9d\x01\x2a') refuse('invalid WebP frame.');
				const w = v.getUint16(data + 6, true) & 0x3fff, h = v.getUint16(data + 8, true) & 0x3fff;
				if (width && (w !== width || h !== height)) refuse('conflicting WebP dimensions.'); width = w; height = h; imageCount++;
			}
			if (kind === 'VP8L') {
				if (length < 5 || b[data] !== 0x2f) refuse('invalid lossless WebP frame.'); const bits = v.getUint32(data + 1, true), w = (bits & 0x3fff) + 1, h = (bits >>> 14 & 0x3fff) + 1;
				if (width && (w !== width || h !== height)) refuse('conflicting WebP dimensions.'); width = w; height = h; imageCount++;
			}
			p = data + length + (length & 1); if (p > size) refuse('missing WebP padding.');
		}
		if (imageCount !== 1) refuse('WebP must contain one still frame.'); return dimensions({ mime: 'image/webp', width, height });
	}
	if (size >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[size - 2] === 0xff && b[size - 1] === 0xd9) {
		let width = 0, height = 0, orientation = 1;
		for (let p = 2; p + 1 < size;) {
			if (b[p++] !== 0xff) refuse('invalid JPEG marker.'); while (b[p] === 0xff) p++; const marker = b[p++];
			if (marker === 0xd9) break;
			if (p + 2 > size) refuse('truncated JPEG.'); const length = v.getUint16(p), data = p + 2, end = p + length;
			if (length < 2 || end > size) refuse('truncated JPEG segment.');
			if (marker === 0xda) {
				for (let i = end; i < size - 1; i++) if (b[i] === 0xff && b[i + 1] === 0xd9) { if (i !== size - 2) refuse('multiple or trailing JPEG images are unsupported.'); break; }
				break;
			}
			if (marker === 0xe2 && text(b, data, 4) === 'MPF\0') refuse('multi-picture JPEG is unsupported.');
			if (marker === 0xe1 && text(b, data, 6) === 'Exif\0\0') orientation = exifOrientation(v, data + 6, end);
			if (marker !== undefined && [0xc0, 0xc1, 0xc2].includes(marker)) {
				if (length < 8 || b[data] !== 8 || ![1, 3].includes(b[data + 5]!)) refuse('unsupported JPEG colour/precision.');
				height = v.getUint16(data + 1); width = v.getUint16(data + 3);
			}
			p = end;
		}
		return dimensions({ mime: 'image/jpeg', width: orientation >= 5 ? height : width, height: orientation >= 5 ? width : height });
	}
	return refuse('use a still PNG, JPEG or WebP image. PDF, SVG and other formats are unsupported.');
}
function dimensions(header: ImageHeader): ImageHeader {
	if (!Number.isSafeInteger(header.width) || !Number.isSafeInteger(header.height) || header.width < 1 || header.height < 1 || !Number.isSafeInteger(header.width * header.height * 4)) refuse('invalid dimensions.');
	return header;
}
function exifOrientation(v: DataView, start: number, end: number): number {
	if (start + 8 > end) return refuse('truncated EXIF header.');
	const little = v.getUint16(start) === 0x4949;
	if (start + 8 > end || ![0x4949, 0x4d4d].includes(v.getUint16(start)) || v.getUint16(start + 2, little) !== 42) return refuse('invalid EXIF orientation header.');
	const offset = v.getUint32(start + 4, little), table = start + offset;
	if (offset < 8 || table + 2 > end) return refuse('invalid EXIF directory.'); const count = v.getUint16(table, little);
	if (table + 2 + count * 12 > end) return refuse('truncated EXIF directory.');
	let orientation = 1, found = false;
	for (let i = 0; i < count; i++) {
		const row = table + 2 + i * 12; if (v.getUint16(row, little) !== 0x112) continue;
		if (found || v.getUint16(row + 2, little) !== 3 || v.getUint32(row + 4, little) !== 1) return refuse('ambiguous EXIF orientation.'); found = true;
		orientation = v.getUint16(row + 8, little); if (orientation < 1 || orientation > 8) return refuse('unsupported EXIF orientation.');
	}
	return orientation;
}
export async function imageByteProof(bytes: ArrayBuffer): Promise<string> {
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}
/** Decoder URLs are private to the operation and always released, including cancellation. */
export function browserMapImageDecoder(document: Document): ImageDecoder {
	return async (bytes, mime, signal) => {
		const image = document.createElement('img'), url = URL.createObjectURL(new Blob([bytes], { type: mime }));
		const cancel = () => image.removeAttribute('src');
		try {
			if (signal?.aborted) throw new Error('Image import cancelled.'); signal?.addEventListener('abort', cancel, { once: true });
			image.src = url; await image.decode(); if (signal?.aborted) throw new Error('Image import cancelled.');
			return { width: image.naturalWidth, height: image.naturalHeight };
		} finally { signal?.removeEventListener('abort', cancel); cancel(); image.remove(); URL.revokeObjectURL(url); }
	};
}
export async function prepareMapImage(buffer: ArrayBuffer, name: string, mime: string, capacity: ImageCapacity, decode: ImageDecoder, signal?: AbortSignal): Promise<PreparedMapImage> {
	if (!Number.isSafeInteger(capacity.sourceBytes) || capacity.sourceBytes < 1 || !Number.isSafeInteger(capacity.decodedPixels) || capacity.decodedPixels < 1) refuse('image capacity has not been established.');
	if (buffer.byteLength > capacity.sourceBytes) refuse('source file exceeds the supported image capacity.');
	const bytes = buffer.slice(0), header = inspectMapImage(bytes), extension = name.split('.').pop()?.toLowerCase();
	if (header.width * header.height > capacity.decodedPixels || capacity.maxDimension && Math.max(header.width, header.height) > capacity.maxDimension) refuse('decoded dimensions exceed the supported image capacity.');
	if (mime && mime !== header.mime || !extension || (header.mime === 'image/png' ? extension !== 'png' : header.mime === 'image/webp' ? extension !== 'webp' : !['jpg', 'jpeg'].includes(extension))) refuse('filename, MIME and source bytes disagree.');
	if (signal?.aborted) throw new Error('Image import cancelled.');
	const decoded = await decode(bytes, header.mime, signal);
	if (decoded.width !== header.width || decoded.height !== header.height) refuse('decoded orientation/dimensions disagree with the source.');
	const sha256 = await imageByteProof(bytes); if (signal?.aborted) throw new Error('Image import cancelled.');
	const id = `image-${crypto.randomUUID()}`;
	const asset: MapImageAsset = { id, file: `${id}.${extension}`, ...header, bytes: bytes.byteLength, sha256 }; validateImageAsset(asset);
	return { bytes, asset };
}
export function imageAssetPath(owner: Pick<MapsOwnerScope, 'folder'>, asset: MapImageAsset): string { validateImageAsset(asset); return `${owner.folder}/Images/${asset.file}`; }
export function managedImagesFolder(vault: Vault, owner: Pick<MapsOwnerScope, 'folder'>): TFolder | null {
	const root = vault.getAbstractFileByPath(owner.folder); if (!(root instanceof TFolder)) return null;
	const entries = root.children.filter(child => child.name.toLowerCase() === 'images');
	if (entries.length > 1 || entries[0] && (!(entries[0] instanceof TFolder) || entries[0].name !== 'Images')) throw new Error('Maps/Images has an unsafe case or file collision.');
	return entries[0] instanceof TFolder ? entries[0] : null;
}
/** No scan or decode on ordinary map reads. An image leaf verifies only its asset. */
export async function readMapImage(vault: Vault, owner: MapsOwnerScope, asset: MapImageAsset): Promise<{ bytes: ArrayBuffer; current: () => boolean }> {
	if (asset.bytes > MAP_IMAGE_CAPACITY.sourceBytes || asset.width * asset.height > MAP_IMAGE_CAPACITY.decodedPixels || Math.max(asset.width, asset.height) > MAP_IMAGE_CAPACITY.maxDimension!) refuse('this asset exceeds supported image capacity. Replace it with a supported image.');
	managedImagesFolder(vault, owner); const path = imageAssetPath(owner, asset), file = vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) throw new Error('Image missing. Relink image to recover the background; map data is preserved.');
	const { mtime, size } = file.stat;
	if (size !== asset.bytes) throw new Error('Image source changed. Replace or relink it after reviewing alignment.');
	const current = () => vault.getAbstractFileByPath(path) === file && file.path === path && file.stat.mtime === mtime && file.stat.size === size;
	const bytes = await vault.readBinary(file);
	if (!current() || bytes.byteLength !== asset.bytes || await imageByteProof(bytes) !== asset.sha256) throw new Error('Image source changed. Replace or relink it after reviewing alignment.');
	const header = inspectMapImage(bytes);
	if (header.width !== asset.width || header.height !== asset.height || header.mime !== asset.mime) throw new Error('Image source dimensions or format disagree with its recorded proof. Relink after review.');
	if (!current()) throw new Error('Image changed while reading. Reload and review.');
	return { bytes, current };
}
