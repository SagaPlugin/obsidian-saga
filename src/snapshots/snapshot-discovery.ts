const ORDERING_PREFIX = /^\d+_+/;
const SNAPSHOT_DATE = /^(\d{4})-(\d{2})-(\d{2})(?=$|_)/;

export interface SnapshotNameMatch {
	coreTitle: string;
	date: string;
	dateValue: number;
}

export interface SnapshotCandidate<T> {
	item: T;
	path: string;
	name: string;
	createdTime: number;
}

export interface SnapshotMetadata<T> extends SnapshotCandidate<T> {
	coreTitle: string | null;
	date: string | null;
	dateValue: number;
	collisionSequence: number;
}

function withoutExtension(name: string, extension: string): string {
	if (!extension) return name;
	const suffix = `.${extension}`;
	return name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}

/** Derives a current source's core title by removing its extension and Binder ordering prefix. */
export function sourceCoreTitle(sourceName: string, extension = ''): string {
	return withoutExtension(sourceName, extension).replace(ORDERING_PREFIX, '');
}

function validDateValue(year: number, month: number, day: number): number | null {
	const value = Date.UTC(year, month - 1, day);
	const date = new Date(value);
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
		? value
		: null;
}

/**
 * Matches a snapshot against a known source title. The known title makes the
 * structural date boundary unambiguous even when titles and labels contain underscores.
 */
export function matchSnapshotName(snapshotName: string, sourceName: string, extension = ''): SnapshotNameMatch | null {
	const coreTitle = sourceCoreTitle(sourceName, extension);
	const snapshotStem = sourceCoreTitle(snapshotName, extension);
	if (snapshotStem.length <= coreTitle.length || snapshotStem[coreTitle.length] !== '_'
		|| snapshotStem.slice(0, coreTitle.length).localeCompare(coreTitle, undefined, { sensitivity: 'base' }) !== 0) return null;
	const match = SNAPSHOT_DATE.exec(snapshotStem.slice(coreTitle.length + 1));
	if (!match) return null;
	const dateValue = validDateValue(Number(match[1]), Number(match[2]), Number(match[3]));
	if (dateValue === null) return null;
	return { coreTitle, date: match[0], dateValue };
}

function collisionSequence(name: string, extension: string, archiveNames: ReadonlySet<string>): number {
	const stem = withoutExtension(name, extension);
	const match = /_(\d+)$/.exec(stem);
	if (!match || Number(match[1]) < 2) return 1;
	const unsuffixedName = `${stem.slice(0, match.index)}${extension ? `.${extension}` : ''}`;
	return archiveNames.has(unsuffixedName) ? Number(match[1]) : 1;
}

/** Builds the complete eligible archive metadata once for one restore interaction. */
export function buildSnapshotMetadata<T>(candidates: readonly SnapshotCandidate<T>[], sourceName: string, extension = ''): SnapshotMetadata<T>[] {
	const archiveNames = new Set(candidates.map(candidate => candidate.name));
	return candidates.map(candidate => {
		const parsed = matchSnapshotName(candidate.name, sourceName, extension);
		return {
			...candidate,
			coreTitle: parsed?.coreTitle ?? null,
			date: parsed?.date ?? null,
			dateValue: parsed?.dateValue ?? Number.NEGATIVE_INFINITY,
			collisionSequence: collisionSequence(candidate.name, extension, archiveNames),
		};
	});
}

/** Selects only the newest same-core entries for the modal's empty-query suggestions. */
export function rankSnapshotSuggestions<T>(metadata: readonly SnapshotMetadata<T>[], limit = 3): SnapshotMetadata<T>[] {
	return metadata.filter(entry => entry.coreTitle !== null)
		.sort((a, b) => b.dateValue - a.dateValue
			|| b.createdTime - a.createdTime
			|| b.collisionSequence - a.collisionSequence
			|| b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' })
			|| b.path.localeCompare(a.path, undefined, { numeric: true, sensitivity: 'base' }))
		.slice(0, limit);
}

/** Empty queries show suggestions; non-empty queries always search the full eligible archive. */
export function snapshotDiscoveryResults<T>(
	metadata: readonly SnapshotMetadata<T>[],
	query: string,
	matches: (entry: SnapshotMetadata<T>, query: string) => boolean,
	limit = 3,
): SnapshotMetadata<T>[] {
	const normalizedQuery = query.trim();
	return normalizedQuery ? metadata.filter(entry => matches(entry, normalizedQuery)) : rankSnapshotSuggestions(metadata, limit);
}
