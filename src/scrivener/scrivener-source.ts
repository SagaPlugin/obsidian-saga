import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';

const MIB = 1024 * 1024;
export const INDEX_LIMIT = 8 * MIB, RTF_LIMIT = 8 * MIB, HISTORY_LIMIT = 4 * MIB, SYNOPSIS_LIMIT = 256 * 1024, COMMENTS_LIMIT = 4 * MIB;

function absent(error: unknown): boolean {
	return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** Scoped, read-only desktop access. All dynamic names are either validated UUIDs or actual directory entries. */
export class ScrivenerSource {
	private bytesRead = 0;
	private entriesRead = 0;
	private constructor(readonly directory: string, readonly indexName: string) {}

	static async open(selection: string): Promise<ScrivenerSource> {
		const selected = resolve(selection);
		const indexSelected = /\.scrivx$/iu.test(selected);
		const folder = indexSelected ? dirname(selected) : selected;
		let directory = false;
		try { directory = (await lstat(folder)).isDirectory(); }
		catch (error) { if (!absent(error)) throw error; }
		if (!/\.scriv$/iu.test(folder) || !directory) throw new Error('Select an existing Scrivener 3 .scriv folder.');
		const root = await realpath(folder);
		const indexes = (await directoryNames(root)).filter(name => /\.scrivx$/iu.test(name));
		if (indexes.length !== 1 || (indexSelected && basename(selected).toLowerCase() !== indexes[0]!.toLowerCase())) {
			throw new Error('Expected one matching project index (.scrivx).');
		}
		const source = new ScrivenerSource(root, indexes[0]!);
		await source.checked(['Files', 'Data'], true);
		return source;
	}

	private async checked(parts: string[], directory: boolean): Promise<string> {
		let current = this.directory;
		for (const [index, name] of parts.entries()) {
			if (!name || name === '.' || name === '..' || /[\\/:]/u.test(name)) throw new Error('Unsafe source path component.');
			current = join(current, name);
			const stat = await lstat(current);
			const wantDirectory = index < parts.length - 1 || directory;
			if (stat.isSymbolicLink() || (wantDirectory ? !stat.isDirectory() : !stat.isFile())) {
				throw new Error('Expected an ordinary ' + (wantDirectory ? 'directory' : 'file') + ' at ' + parts.slice(0, index + 1).join('/'));
			}
		}
		if (relative(current, await realpath(current)) !== '') throw new Error('Redirected source path: ' + parts.join('/'));
		return current;
	}

	async itemFiles(uuid: string): Promise<string[]> {
		try {
			const entries = await directoryNames(await this.checked(['Files', 'Data', uuid], true));
			this.entriesRead += entries.length;
			if (this.entriesRead > 100_000) throw new Error('Too many item files in the manuscript.');
			if (new Set(entries.map(name => name.toLowerCase())).size !== entries.length) throw new Error('Ambiguous item filenames for ' + uuid);
			return entries;
		}
		catch (error) { if (absent(error)) return []; throw error; }
	}

	async read(parts: string[], limit: number): Promise<Uint8Array> {
		const file = await this.checked(parts, false);
		const handle = await open(file, 'r');
		try {
			const before = await handle.stat();
			if (!before.isFile() || before.size > limit || this.bytesRead + before.size > 96 * MIB) {
				throw new Error('Source exceeds the rehearsal size limit at ' + parts.join('/'));
			}
			this.bytesRead += before.size;
			const bytes = new Uint8Array(before.size);
			let offset = 0;
			while (offset < bytes.length) {
				const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
				if (!bytesRead) throw new Error('Source shortened while reading ' + parts.join('/'));
				offset += bytesRead;
			}
			const after = await lstat(await this.checked(parts, false));
			if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
				throw new Error('Source changed while reading ' + parts.join('/'));
			}
			return bytes;
		} finally { await handle.close(); }
	}

	async history(): Promise<Uint8Array | null> {
		try { return await this.read(['Files', 'writing.history'], HISTORY_LIMIT); }
		catch (error) { if (absent(error)) return null; throw error; }
	}
}

async function directoryNames(path: string): Promise<string[]> {
	const names: string[] = [];
	for await (const entry of await opendir(path)) {
		if (names.length >= 2048) throw new Error('Too many source directory entries.');
		names.push(entry.name);
	}
	return names;
}
