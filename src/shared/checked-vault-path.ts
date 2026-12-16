import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

const absent = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Resolve only ordinary descendants of the canonical vault, including every ancestor. */
export async function checkedVaultPath(base: string, path: string, missingLeaf = false): Promise<string> {
	if (path === '/') return base;
	const parts = path.split('/');
	let current = base;
	for (const [index, part] of parts.entries()) {
		if (!part || /[\\:]/u.test(part) || part === '.' || part === '..') throw new Error('Unsafe vault path: ' + path);
		current = join(current, part);
		try {
			const stat = await lstat(current);
			if (stat.isSymbolicLink() || (index < parts.length - 1 && !stat.isDirectory())) throw new Error('Redirected or invalid vault path: ' + path);
		} catch (error) { if (!(missingLeaf && index === parts.length - 1 && absent(error))) throw error; }
	}
	return current;
}
