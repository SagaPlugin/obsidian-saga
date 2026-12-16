/**
 * One small writer-only ZIP for DOCX and EPUB, on Obsidian's desktop `node:zlib`: deflated or stored entries, a
 * CRC-32 table, local headers, the central directory and the end record. UTF-8 names are flagged. Entries keep the
 * given order, so EPUB's uncompressed `mimetype` can be first. Timestamps are fixed, so equal input gives equal bytes.
 */
type Zlib = typeof import('node:zlib');
// Kept behind a function, as Saga's other desktop-only Node access is: nothing loads zlib until a package is written.
const nodeModule = (id: string): unknown => require(id);
const zlibModule = (): Zlib => nodeModule('node:zlib') as Zlib;

export interface ZipEntry {
	readonly name: string;
	readonly data: Uint8Array | string;
	/** Stored without compression (EPUB's `mimetype`). */
	readonly store?: boolean;
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

export function crc32(data: Uint8Array): number {
	let crc = 0xffffffff;
	for (let index = 0; index < data.length; index++) crc = CRC_TABLE[(crc ^ data[index]!) & 0xff]! ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

/** 1980-01-01 00:00 in MS-DOS format: the earliest ZIP time, used for every entry. */
const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1;

export function zip(entries: readonly ZipEntry[]): Uint8Array {
	const encoder = new TextEncoder();
	const zlib = zlibModule();
	const local: Uint8Array[] = [], central: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = encoder.encode(entry.name);
		const raw = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
		const body = entry.store ? raw : new Uint8Array(zlib.deflateRawSync(raw, { level: 9 }));
		const method = entry.store ? 0 : 8, crc = crc32(raw);
		const header = new Uint8Array(30 + name.length), view = new DataView(header.buffer);
		view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true); view.setUint16(6, 0x0800, true); view.setUint16(8, method, true);
		view.setUint16(10, DOS_TIME, true); view.setUint16(12, DOS_DATE, true); view.setUint32(14, crc, true);
		view.setUint32(18, body.length, true); view.setUint32(22, raw.length, true); view.setUint16(26, name.length, true); view.setUint16(28, 0, true);
		header.set(name, 30);
		const record = new Uint8Array(46 + name.length), c = new DataView(record.buffer);
		c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true);
		c.setUint16(12, DOS_TIME, true); c.setUint16(14, DOS_DATE, true); c.setUint32(16, crc, true); c.setUint32(20, body.length, true);
		c.setUint32(24, raw.length, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
		record.set(name, 46);
		local.push(header, body);
		central.push(record);
		offset += header.length + body.length;
		if (offset > 0xffffffff) throw new Error('The package is too large for a ZIP file.');
	}
	const directorySize = central.reduce((sum, part) => sum + part.length, 0);
	const end = new Uint8Array(22), e = new DataView(end.buffer);
	e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
	e.setUint32(12, directorySize, true); e.setUint32(16, offset, true);
	const out = new Uint8Array(offset + directorySize + end.length);
	let position = 0;
	for (const part of [...local, ...central, end]) { out.set(part, position); position += part.length; }
	return out;
}
