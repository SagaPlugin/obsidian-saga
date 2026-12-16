const BINDER_ORDER_PREFIX = /^(\d+)_+/u;

export function stripBinderOrderPrefix(name: string): string {
	return name.replace(BINDER_ORDER_PREFIX, '');
}

/** The leading Binder ordering prefix including its underscores (`03_`), or null when the name has none. */
export function binderOrderPrefix(name: string): string | null {
	return BINDER_ORDER_PREFIX.exec(name)?.[0] ?? null;
}

function binderOrderValue(name: string): number | null {
	const digits = BINDER_ORDER_PREFIX.exec(name)?.[1];
	const value = digits ? Number.parseInt(digits, 10) : Number.NaN;
	return Number.isSafeInteger(value) ? value : null;
}

/** Return an unused numeric prefix after every ordered sibling without renumbering them. */
export function nextBinderOrderPrefix(siblingNames: readonly string[]): string {
	let highest = 0;
	let width = 2;
	for (const name of siblingNames) {
		const match = BINDER_ORDER_PREFIX.exec(name);
		if (!match?.[1]) continue;
		const value = Number.parseInt(match[1], 10);
		if (!Number.isSafeInteger(value)) continue;
		highest = Math.max(highest, value);
		width = Math.max(width, match[1].length);
	}
	const next = highest + 1;
	return String(next).padStart(Math.max(width, String(next).length), '0');
}

export function newBinderItemName(
	requestedName: string,
	siblingNames: readonly string[],
	extension?: string,
): string {
	let coreTitle = requestedName.trim();
	if (extension && coreTitle.toLocaleLowerCase().endsWith(`.${extension.toLocaleLowerCase()}`)) {
		coreTitle = coreTitle.slice(0, -(extension.length + 1));
	}
	coreTitle = stripBinderOrderPrefix(coreTitle);
	const suffix = extension ? `.${extension}` : '';
	return `${nextBinderOrderPrefix(siblingNames)}_${coreTitle}${suffix}`;
}

/**
 * The ordered name for an item that entered the manuscript without a Binder prefix, or null when
 * it already has one (kept as is). Existing siblings are never renumbered. A `preferredPrefix`
 * (the prefix the item was just given, lost again by a native rename) is reused while no other
 * sibling holds that number.
 */
export function autoOrderedBinderName(
	name: string,
	siblingNames: readonly string[],
	extension?: string,
	preferredPrefix?: string,
): string | null {
	if (binderOrderPrefix(name) !== null) return null;
	const preferredValue = preferredPrefix ? binderOrderValue(preferredPrefix) : null;
	const candidate = preferredPrefix && preferredValue !== null
		&& !siblingNames.some(sibling => binderOrderValue(sibling) === preferredValue)
		? `${preferredPrefix}${name.trim()}`
		: newBinderItemName(name, siblingNames, extension);
	const key = candidate.toLocaleLowerCase();
	return siblingNames.some(sibling => sibling.toLocaleLowerCase() === key) ? null : candidate;
}

export type BinderRenamePlan =
	| { kind: 'rename'; path: string; name: string; title: string }
	| { kind: 'noop'; title: string }
	| { kind: 'error'; message: string };

function sourceStem(sourceName: string, isFolder: boolean, extension?: string): string {
	if (isFolder || !extension) return sourceName;
	const suffix = `.${extension}`;
	return sourceName.toLocaleLowerCase().endsWith(suffix.toLocaleLowerCase())
		? sourceName.slice(0, -suffix.length)
		: sourceName;
}

export function binderCoreTitle(sourceName: string, isFolder: boolean, extension?: string): string {
	return stripBinderOrderPrefix(sourceStem(sourceName, isFolder, extension));
}

function invalidBinderTitle(title: string): string | null {
	if (!title) return 'Enter a name.';
	if (title === '.' || title === '..') return 'Enter a valid single item name.';
	if (title.startsWith('.')) return 'Names beginning with a period are not supported in the Binder.';
	if (title.endsWith('.')) return 'Names cannot end with a period.';
	if (Array.from(title).some(character => character.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(character))) {
		return 'Names cannot contain path separators or reserved characters.';
	}
	const firstSegment = title.split('.')[0]?.toLocaleUpperCase();
	if (firstSegment && /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(firstSegment)) {
		return 'That name is reserved by the file system.';
	}
	return null;
}

/** Build one safe same-parent rename while retaining the item's ordering prefix and extension. */
export function planBinderRename(
	sourcePath: string,
	sourceName: string,
	isFolder: boolean,
	extension: string | undefined,
	requestedTitle: string,
	siblingNames: readonly string[],
): BinderRenamePlan {
	if (!sourcePath || sourcePath === '/') return { kind: 'error', message: 'The vault root cannot be renamed from the Binder.' };
	const title = requestedTitle.trim();
	const invalid = invalidBinderTitle(title);
	if (invalid) return { kind: 'error', message: invalid };
	if (!isFolder && extension && title.toLocaleLowerCase().endsWith(`.${extension.toLocaleLowerCase()}`)) {
		return { kind: 'error', message: `Enter the scene title without .${extension}; Saga preserves the extension.` };
	}

	const stem = sourceStem(sourceName, isFolder, extension);
	const prefix = BINDER_ORDER_PREFIX.exec(stem)?.[0] ?? '';
	const currentTitle = stripBinderOrderPrefix(stem);
	if (title === currentTitle) return { kind: 'noop', title };

	const suffix = isFolder || !extension ? '' : sourceName.slice(-(extension.length + 1));
	const name = `${prefix}${title}${suffix}`;
	const conflict = siblingNames.some(sibling => sibling.toLocaleLowerCase() === name.toLocaleLowerCase());
	if (conflict) return { kind: 'error', message: `An item named "${name}" already exists in this folder.` };
	const separator = sourcePath.lastIndexOf('/');
	const parentPath = separator < 0 ? '' : sourcePath.slice(0, separator);
	return { kind: 'rename', path: parentPath ? `${parentPath}/${name}` : name, name, title };
}

export interface BinderReorderItem {
	/** Current vault path; a dragged item may still be in another folder. */
	path: string;
	name: string;
}

/**
 * Renames that renumber `ordered` as `01_`, `02_`, ... inside `destinationPath`, in an order
 * in which no step targets a name that is still occupied. Items sharing a title (two Scenes
 * called "Scene") trade prefixes when reordered, so a plain in-order pass would rename each
 * onto the other's current name and fail. A step waits until its target is free; a cycle (a
 * swap) is broken by parking one item under an unused higher prefix, which keeps it a valid
 * Binder name throughout. Names are compared case-insensitively, as the file system may.
 */
export function planBinderReorder(ordered: readonly BinderReorderItem[], destinationPath: string): { from: string; to: string }[] {
	const inDestination = (name: string) => destinationPath ? `${destinationPath}/${name}` : name;
	const key = (path: string) => path.toLowerCase();
	const pending = ordered
		.map((item, index) => ({ from: item.path, title: stripBinderOrderPrefix(item.name), to: inDestination(`${String(index + 1).padStart(2, '0')}_${stripBinderOrderPrefix(item.name)}`) }))
		.filter(move => move.from !== move.to);
	const occupied = new Set(ordered.map(item => key(item.path)));
	const steps: { from: string; to: string }[] = [];
	const rename = (move: { from: string }, to: string) => {
		steps.push({ from: move.from, to });
		occupied.delete(key(move.from));
		occupied.add(key(to));
		move.from = to;
	};
	let parkingNumber = ordered.length;
	while (pending.length) {
		const ready = pending.findIndex(move => !occupied.has(key(move.to)) || key(move.to) === key(move.from));
		if (ready >= 0) {
			const [move] = pending.splice(ready, 1);
			if (move) rename(move, move.to);
			continue;
		}
		const blocked = pending[0];
		if (!blocked) break;
		let parked: string;
		do parked = inDestination(`${String(++parkingNumber).padStart(2, '0')}_${blocked.title}`);
		while (occupied.has(key(parked)) || pending.some(move => key(move.to) === key(parked)));
		rename(blocked, parked);
	}
	return steps;
}
