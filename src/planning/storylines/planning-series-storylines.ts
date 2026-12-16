import { configuredPathContains, configuredPathKey } from '../../core/projects';
import {
	PlotlineIndex,
	resolveProjectFolder,
	SERIES_STORYLINE_FIELD,
	type NoteFrontmatter,
	type PlotlineRecord,
	type ProjectFolderResolution,
} from './planning-plotlines';
import { ThreadNoteIndex, type ThreadRecord } from './planning-threads';

/**
 * Series storylines: explicit continuity between project-owned Plotlines (or Threads) of the current Series
 * members. A chain is derived, never stored: every local note of one kind carrying the same
 * `saga-series-storyline-id` is one segment, ordered by the authoritative Series order. Local IDs, scene
 * membership, Thread cards and Focus stay project-local; nothing here writes. Names never connect anything.
 */
export type StorylineKind = 'plotline' | 'thread';

/** The active project's Series, members in authoritative Series order (current members only). */
export interface SeriesStorylineContext {
	seriesId: string;
	seriesName: string;
	members: readonly { id: string; name: string }[];
}

/** What a chain segment shows; a Plotline adds its type. */
export type StorylineEntity = Pick<PlotlineRecord, 'id' | 'path' | 'name' | 'status' | 'color' | 'seriesStorylineId' | 'seriesStorylineMalformed' | 'knowledge'>
	& { type?: string; resolved?: boolean };

export interface SeriesStorylineMember {
	id: string;
	name: string;
	/** 0-based position in the Series order. */
	position: number;
	/** `ambiguous`: more than one project folder carries this project's ID; its notes are left out. */
	status: 'ready' | 'missing' | 'ambiguous';
}

export interface SeriesStorylineSegment {
	kind: StorylineKind;
	projectId: string;
	projectName: string;
	position: number;
	record: StorylineEntity;
}

export interface SeriesStorylineChain {
	kind: StorylineKind;
	/** The Series storyline ID (lowercase; the key compares case-insensitively). */
	id: string;
	/** Segments in Series order (several only where the chain is in conflict). */
	segments: readonly SeriesStorylineSegment[];
	/** Projects holding more than one segment: surfaced, never resolved by picking one. */
	conflictProjectIds: readonly string[];
}

export interface SeriesStorylineIssue {
	kind: StorylineKind | null;
	projectId: string;
	path: string | null;
	reason: 'malformed-storyline-id' | 'shared-in-project' | 'project-folder-ambiguous';
	message: string;
}

export interface SeriesStorylines {
	seriesId: string;
	seriesName: string;
	members: readonly SeriesStorylineMember[];
	chains: ReadonlyMap<string, SeriesStorylineChain>;
	issues: readonly SeriesStorylineIssue[];
}

/** Valid local notes of one member project (the active project's come from its own indexes). */
export interface MemberStorylineNotes {
	noteIssues?: readonly string[];
	status: SeriesStorylineMember['status'];
	plotlines: readonly PlotlineRecord[];
	threads: readonly ThreadRecord[];
}

/** Chains are keyed by kind and ID, so a Plotline and a Thread never share one even when their IDs match. */
export function seriesStorylineKey(kind: StorylineKind, storylineId: string): string {
	return `${kind}:${storylineId.toLocaleLowerCase()}`;
}

const noun = (kind: StorylineKind) => kind === 'plotline' ? 'Plotline' : 'Thread';

export function deriveSeriesStorylines(context: SeriesStorylineContext, notes: ReadonlyMap<string, MemberStorylineNotes>): SeriesStorylines {
	const members: SeriesStorylineMember[] = context.members.map((member, position) => ({ id: member.id, name: member.name, position,
		status: notes.get(member.id)?.status ?? 'missing' }));
	const issues: SeriesStorylineIssue[] = [];
	const grouped = new Map<string, SeriesStorylineSegment[]>();
	for (const member of members) {
		const own = notes.get(member.id);
		if (member.status === 'ambiguous') {
			issues.push({ kind: null, projectId: member.id, path: null, reason: 'project-folder-ambiguous',
				message: `${member.name} has more than one project folder; its Plotlines and Threads are left out of Series storylines.` });
			continue;
		}
		if (!own) continue;
		const entries: [StorylineKind, readonly StorylineEntity[]][] = [['plotline', own.plotlines], ['thread', own.threads]];
		for (const [kind, records] of entries) for (const record of records) {
			if (record.seriesStorylineMalformed) issues.push({ kind, projectId: member.id, path: record.path, reason: 'malformed-storyline-id',
				message: `${record.name} (${member.name}) has a malformed ${SERIES_STORYLINE_FIELD}.` });
			if (!record.seriesStorylineId) continue;
			const key = seriesStorylineKey(kind, record.seriesStorylineId);
			grouped.set(key, [...grouped.get(key) ?? [], { kind, projectId: member.id, projectName: member.name, position: member.position, record }]);
		}
	}
	const chains = new Map<string, SeriesStorylineChain>();
	for (const [key, segments] of grouped) {
		segments.sort((left, right) => left.position - right.position
			|| left.record.path.localeCompare(right.record.path, undefined, { numeric: true, sensitivity: 'base' }));
		const counts = new Map<string, number>();
		for (const segment of segments) counts.set(segment.projectId, (counts.get(segment.projectId) ?? 0) + 1);
		const conflictProjectIds = [...counts].filter(([, count]) => count > 1).map(([projectId]) => projectId);
		for (const segment of segments) if (conflictProjectIds.includes(segment.projectId))
			issues.push({ kind: segment.kind, projectId: segment.projectId, path: segment.record.path, reason: 'shared-in-project',
				message: `${segment.record.name} shares its Series storyline with another ${noun(segment.kind)} in ${segment.projectName}.` });
		chains.set(key, { kind: segments[0]!.kind, id: key.slice(key.indexOf(':') + 1), segments, conflictProjectIds });
	}
	return { seriesId: context.seriesId, seriesName: context.seriesName, members, chains, issues };
}

/** The chain a local record belongs to, if its ID is well formed and it is part of the derivation. */
export function storylineChainOf(storylines: SeriesStorylines, kind: StorylineKind, record: Pick<StorylineEntity, 'seriesStorylineId'>): SeriesStorylineChain | null {
	return record.seriesStorylineId ? storylines.chains.get(seriesStorylineKey(kind, record.seriesStorylineId)) ?? null : null;
}

export interface SeriesStorylineCandidate {
	kind: StorylineKind;
	segment: SeriesStorylineSegment;
	/** The chain the candidate already belongs to, or null for an unconnected entity. */
	chain: SeriesStorylineChain | null;
}

export interface SeriesStorylineCandidateGroup {
	project: SeriesStorylineMember;
	candidates: readonly SeriesStorylineCandidate[];
}

/**
 * Continue from earlier project / Connect existing: valid entities of this kind from members **before** the
 * active project, grouped by project in Series order. A chain already holding a segment in the active project,
 * a chain in conflict, and malformed continuity are never offered. A chain is listed once, under its latest
 * earlier segment (the natural source to continue from). An active project outside the Series gets nothing.
 */
export function continuationCandidates(storylines: SeriesStorylines, kind: StorylineKind, projectId: string,
	notes: ReadonlyMap<string, MemberStorylineNotes>): SeriesStorylineCandidateGroup[] {
	const current = storylines.members.find(member => member.id === projectId);
	if (!current) return [];
	const chosen = new Map<string, SeriesStorylineCandidate>();
	const unconnected: SeriesStorylineCandidate[] = [];
	for (const member of storylines.members) {
		if (member.position >= current.position || member.status === 'ambiguous') continue;
		const records: readonly StorylineEntity[] = (kind === 'plotline' ? notes.get(member.id)?.plotlines : notes.get(member.id)?.threads) ?? [];
		for (const record of records) {
			if (record.seriesStorylineMalformed) continue;
			const segment: SeriesStorylineSegment = { kind, projectId: member.id, projectName: member.name, position: member.position, record };
			const chain = storylineChainOf(storylines, kind, record);
			if (!chain) { unconnected.push({ kind, segment, chain: null }); continue; }
			if (chain.conflictProjectIds.length || chain.segments.some(item => item.projectId === projectId)) continue;
			const key = seriesStorylineKey(kind, chain.id), previous = chosen.get(key);
			if (!previous || previous.segment.position < member.position) chosen.set(key, { kind, segment, chain });
		}
	}
	const all = [...unconnected, ...chosen.values()];
	const byName = (left: SeriesStorylineCandidate, right: SeriesStorylineCandidate) =>
		left.segment.record.name.localeCompare(right.segment.record.name, undefined, { numeric: true, sensitivity: 'base' })
		|| left.segment.record.path.localeCompare(right.segment.record.path);
	return storylines.members.flatMap(project => {
		const candidates = all.filter(candidate => candidate.segment.projectId === project.id).sort(byName);
		return candidates.length ? [{ project, candidates }] : [];
	});
}

/** The segments right before and after this project's segment in Series order (skipping conflicted projects). */
export function storylineNeighbors(chain: SeriesStorylineChain, projectId: string): { previous: SeriesStorylineSegment | null; next: SeriesStorylineSegment | null } {
	const own = chain.segments.find(segment => segment.projectId === projectId);
	if (!own) return { previous: null, next: null };
	const others = chain.segments.filter(segment => segment.projectId !== projectId && !chain.conflictProjectIds.includes(segment.projectId));
	return { previous: [...others].reverse().find(segment => segment.position < own.position) ?? null,
		next: others.find(segment => segment.position > own.position) ?? null };
}

/**
 * A Series-level storyline as the Series views show it (Series Timeline filter, Series Plotline timeline lane):
 * a connected chain, or an unconnected local Plotline/Thread qualified by its project. Derived from the chains
 * and member notes only; nothing here is stored, and a same-named local entity never joins a chain.
 */
export interface SeriesStorylineEntry {
	/** Stable per derivation: the chain key (`seriesStorylineKey`), or `localStorylineKey` for a local entity. */
	key: string;
	kind: StorylineKind;
	/** The chain, or null for a local entity (no or malformed `saga-series-storyline-id`). */
	chain: SeriesStorylineChain | null;
	/** Segments in Series order; exactly one for a local entity. */
	segments: readonly SeriesStorylineSegment[];
	/** The earliest segment's name (segment names may differ; `seriesStorylineDetail` lists them). */
	name: string;
	/** The earliest segment color, else null. */
	color: string | null;
	/** Participating projects, distinct, in Series order. */
	projects: readonly { id: string; name: string }[];
}

/** Local entities are keyed by kind, project and local ID, so they never collide with each other or a chain. */
export function localStorylineKey(kind: StorylineKind, projectId: string, localId: string): string {
	return `local:${kind}:${projectId}:${localId}`;
}

function storylineEntry(kind: StorylineKind, key: string, chain: SeriesStorylineChain | null, segments: readonly SeriesStorylineSegment[]): SeriesStorylineEntry {
	const projects: { id: string; name: string }[] = [];
	for (const segment of segments) if (!projects.some(project => project.id === segment.projectId))
		projects.push({ id: segment.projectId, name: segment.projectName });
	return { key, kind, chain, segments, name: segments[0]!.record.name,
		color: segments.find(segment => segment.record.color)?.record.color ?? null, projects };
}

/**
 * Every Series-level storyline of one kind: connected chains first (by their first book, then name), then the
 * unconnected local entities by book in Series order, each book's in its given (Storylines) order. A member whose
 * project folder is ambiguous contributes nothing, as in the derivation.
 */
export function seriesStorylineEntries(storylines: SeriesStorylines, notes: ReadonlyMap<string, MemberStorylineNotes>,
	kind: StorylineKind): SeriesStorylineEntry[] {
	const byName = (left: SeriesStorylineEntry, right: SeriesStorylineEntry) =>
		left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' }) || left.key.localeCompare(right.key);
	const chains = [...storylines.chains.entries()].filter(([, chain]) => chain.kind === kind)
		.map(([key, chain]) => storylineEntry(kind, key, chain, chain.segments))
		.sort((left, right) => left.segments[0]!.position - right.segments[0]!.position || byName(left, right));
	const locals: SeriesStorylineEntry[] = [];
	for (const member of storylines.members) {
		if (member.status === 'ambiguous') continue;
		const records: readonly StorylineEntity[] = (kind === 'plotline' ? notes.get(member.id)?.plotlines : notes.get(member.id)?.threads) ?? [];
		for (const record of records) {
			if (record.seriesStorylineId) continue;
			locals.push(storylineEntry(kind, localStorylineKey(kind, member.id, record.id), null,
				[{ kind, projectId: member.id, projectName: member.name, position: member.position, record }]));
		}
	}
	return [...chains, ...locals];
}

/** Local note path → its entry key and project, for resolving a scene's links (paths are vault-unique). */
export function seriesStorylineKeysByPath(entries: readonly SeriesStorylineEntry[]): Map<string, { key: string; projectId: string }> {
	const keys = new Map<string, { key: string; projectId: string }>();
	for (const entry of entries) for (const segment of entry.segments) keys.set(segment.record.path, { key: entry.key, projectId: segment.projectId });
	return keys;
}

/**
 * A project-local Plotline/Thread's Series context for the project Timeline's chip tooltip (`Series storyline:
 * Book One → Book Two`), or null when it continues in no other book. The chip itself stays the local entity.
 */
export function seriesStorylineContinuity(chain: SeriesStorylineChain | null): string | null {
	const books = [...new Set(chain?.segments.map(segment => segment.projectName) ?? [])];
	return books.length > 1 ? `Series storyline: ${books.join(' → ')}` : null;
}

/** Filter/lane label: `Missing Crown · 3 books` for a chain across books, else qualified by its one book. */
export function seriesStorylineLabel(entry: SeriesStorylineEntry): string {
	return entry.projects.length > 1 ? `${entry.name} · ${entry.projects.length} books` : `${entry.name} · ${entry.projects[0]?.name ?? ''}`;
}

/**
 * Tooltip detail, one line each: what the entry is and where it runs, every segment (book, name, and the
 * Plotline's type/status or the Thread's resolution), a conflict warning, and a Plotline chain's latest status
 * with the book it comes from. Derived for display only.
 */
export function seriesStorylineDetail(entry: SeriesStorylineEntry): string {
	const kind = entry.kind === 'plotline' ? 'plotline' : 'thread';
	const lines: string[] = [];
	if (!entry.chain) lines.push(`${entry.projects[0]?.name ?? ''} ${kind}, not connected to a Series storyline`);
	else if (entry.projects.length > 1) lines.push(`Series ${kind}: ${entry.projects.map(project => project.name).join(' → ')}`);
	else lines.push(`Series ${kind} in ${entry.projects[0]?.name ?? ''} only; no other book continues it yet`);
	if (entry.chain) for (const segment of entry.segments) {
		const record = segment.record;
		const facts = entry.kind === 'plotline' ? [record.type ?? '', record.status] : [record.resolved ? 'Resolved' : 'Unresolved'];
		lines.push(`${segment.projectName}: ${[record.name, ...facts.filter(Boolean)].join(' · ')}`);
	}
	if (entry.chain?.conflictProjectIds.length) {
		const names = entry.projects.filter(project => entry.chain!.conflictProjectIds.includes(project.id)).map(project => project.name);
		lines.push(`Conflict in ${names.join(', ')}: more than one ${kind} there carries this Series storyline`);
	}
	if (entry.chain && entry.kind === 'plotline') {
		const latest = [...entry.segments].reverse().find(segment => segment.record.status.trim());
		if (latest) lines.push(`Latest status: ${latest.record.status.trim()} (${latest.projectName})`);
	}
	return lines.join('\n');
}

/** How the owner lists a member folder's notes (direct child folders of the root, then the folder's Markdown). */
export interface MemberNoteSource {
	/** Direct child folder names of the Planning root, or null when the root is unavailable. */
	childFolders(root: string): readonly string[] | null;
	/** The member's associated project folder (settings-backed); null falls back to legacy-folder recognition. */
	resolveFolder?(memberId: string, root: string): ProjectFolderResolution | null;
	notes(folderPath: string): Iterable<{ path: string; frontmatter: NoteFrontmatter }>;
}

interface MemberBinding {
	id: string;
	status: SeriesStorylineMember['status'];
	folder: string | null;
	plotlines: PlotlineIndex;
	threads: ThreadNoteIndex;
}

/**
 * Read-only Plotline/Thread indexes of the **other** current Series members, reusing the planning-note index
 * (same classification, duplicate/foreign handling and rename behavior as the active project's). Bound lazily
 * when a Series view first needs it, then fed incrementally from the Planning service's existing metadata/
 * rename/delete entry points. Only the member project folders under the shared Planning root are read —
 * never the vault. Any folder-level change there drops the binding; the next read rebuilds it.
 */
export class SeriesMemberNotes {
	private key: string | null = null;
	private root: string | null = null;
	private members = new Map<string, MemberBinding>();
	private stale = true;
	/** Bumped whenever a member's notes may have changed; the owner's derivation cache keys on it. */
	revision = 0;

	/** (Re)binds when the root or member set changed, or after `invalidate()`. */
	ensure(root: string, members: readonly { id: string; name: string }[], source: MemberNoteSource): void {
		const key = [configuredPathKey(root), ...members.map(member => member.id)].join('\u0000');
		if (!this.stale && key === this.key) return;
		this.key = key; this.root = root; this.stale = false; this.members.clear(); this.revision++;
		const children = source.childFolders(root);
		for (const member of members) {
			const resolution: ProjectFolderResolution | null = source.resolveFolder?.(member.id, root)
				?? (children ? resolveProjectFolder(children, member) : null);
			const folder = resolution?.status === 'ready' ? `${configuredPathKey(root) ? `${configuredPathKey(root)}/` : ''}${resolution.name}` : null;
			const notes = folder ? [...source.notes(folder)] : [];
			const plotlines = new PlotlineIndex(), threads = new ThreadNoteIndex();
			plotlines.reset(folder, member.id, notes); threads.reset(folder, member.id, notes);
			this.members.set(member.id, { id: member.id, status: resolution?.status === 'ambiguous' || resolution?.status === 'invalid' ? 'ambiguous' : folder ? 'ready' : 'missing',
				folder, plotlines, threads });
		}
	}

	/** Drops the binding without work; nothing is re-read until the next `ensure`. */
	invalidate(): boolean {
		if (this.stale && !this.members.size) return false;
		this.stale = true; this.members.clear(); this.revision++;
		return true;
	}

	reset(): void { this.invalidate(); this.key = null; this.root = null; }

	get bound(): boolean { return !this.stale; }

	contains(path: string): boolean {
		return !this.stale && [...this.members.values()].some(member => !!member.folder && configuredPathContains(member.folder, path) && path !== member.folder);
	}

	/**
	 * Whether a path change can move, add or remove a member folder: the root itself, a direct child of it,
	 * or anything at or above a member folder. The caller then invalidates instead of patching.
	 */
	affectsBinding(path: string): boolean {
		if (this.stale || this.root === null) return false;
		const root = configuredPathKey(this.root), key = configuredPathKey(path);
		if (configuredPathContains(key, root)) return true;
		if (configuredPathContains(root, key) && !key.slice(root ? root.length + 1 : 0).includes('/')) return true;
		return [...this.members.values()].some(member => !!member.folder && configuredPathContains(key, member.folder));
	}

	set(path: string, frontmatter: NoteFrontmatter): boolean {
		let changed = false;
		for (const member of this.members.values()) {
			if (!member.folder || !configuredPathContains(member.folder, path)) continue;
			changed = member.threads.set(path, frontmatter) || changed;
			changed = member.plotlines.set(path, frontmatter) || changed;
		}
		if (changed) this.revision++;
		return changed;
	}

	/** A note rename or move (never a folder; the caller invalidates for those). */
	rename(oldPath: string, path: string, lookup: () => NoteFrontmatter): boolean {
		let changed = false, looked = false, frontmatter: NoteFrontmatter;
		const once = () => { if (!looked) { looked = true; frontmatter = lookup(); } return frontmatter; };
		for (const member of this.members.values()) {
			if (!member.folder) continue;
			const from = configuredPathContains(member.folder, oldPath), to = configuredPathContains(member.folder, path);
			if (from) {
				changed = member.plotlines.rename(oldPath, path, once) || changed;
				changed = member.threads.rename(oldPath, path, once) || changed;
			} else if (to) {
				changed = member.plotlines.set(path, once()) || changed;
				changed = member.threads.set(path, once()) || changed;
			}
		}
		if (changed) this.revision++;
		return changed;
	}

	removeTree(path: string): boolean {
		let changed = false;
		for (const member of this.members.values()) {
			changed = member.plotlines.removeTree(path) || changed;
			changed = member.threads.removeTree(path) || changed;
		}
		if (changed) this.revision++;
		return changed;
	}

	notes(withIssues = false): Map<string, MemberStorylineNotes> {
		return new Map([...this.members.values()].map(member => [member.id,
			{ status: member.status, plotlines: member.plotlines.plotlines, threads: member.threads.threads,
				...withIssues ? {noteIssues:[...member.plotlines.issues,...member.threads.issues].map(issue => issue.message)} : {} }]));
	}
}

/**
 * Whether a Thread is resolved, and where: its own note (`saga-thread-resolved`), a Resolution card attached to
 * a scene or Chapter on this project's Canvas, or another segment of its Series storyline. Derived only.
 */
export interface ThreadResolution {
	resolved: boolean;
	/** This project's note is checked. */
	here: boolean;
	/** A Resolution card on this project's Canvas resolves it (the note may not be written yet). */
	byCard: boolean;
	/** Other current Series members whose segment is resolved, in Series order. */
	elsewhere: readonly string[];
}

export function threadResolution(record: Pick<ThreadRecord, 'resolved'>, byCard: boolean, chain: SeriesStorylineChain | null,
	projectId: string): ThreadResolution {
	const elsewhere = chain ? chain.segments.filter(segment => segment.projectId !== projectId && segment.record.resolved)
		.map(segment => segment.projectName) : [];
	return { resolved: record.resolved || byCard || elsewhere.length > 0, here: record.resolved, byCard, elsewhere: [...new Set(elsewhere)] };
}

/** Short tooltip/label text for a resolution state. */
export function threadResolutionLabel(state: ThreadResolution): string {
	if (state.byCard) return 'Resolved by a Resolution card';
	if (state.here) return 'Resolved';
	if (state.elsewhere.length) return `Resolved in ${state.elsewhere.join(', ')}`;
	return 'Unresolved';
}
