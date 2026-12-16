// Revision passes: independent editorial work items (Structure, Line edit, Proofread…) tracked per scene, separately
// from Binder statuses. Pass definitions are owner records in settings (`revisionPasses`), like style sheets: a
// standalone project owns one; a Series record is inherited live by its member books, which can hide inherited passes
// and add local ones (D14). Completion is durable per book, verified Saga scene ID and pass ID (`revisionCompletion`),
// with the last verified path kept beside each scene record as its ownership locator (R16). Records are validated
// strictly and never repaired: a malformed record is ignored and reported, and cannot be edited until it is fixed.
// Pure: no Obsidian access, no vault reads; nothing here changes a note.
import { validSceneId } from '../planning/scenes/planning-scene-identity';

export type RevisionOwnerKind = 'project' | 'series';
export interface RevisionOwner { kind: RevisionOwnerKind; id: string }
export interface RevisionScope { projectId: string; seriesId: string | null }

/** One pass definition. `monitored` turns on *Modified since review* for it (§8.3). */
export interface RevisionPass { id: string; name: string; monitored: boolean }
/** One owner's passes in its order; a member project's `hidden` lists the inherited Series passes it hides. */
export interface RevisionPassRecord { owner: RevisionOwner; passes: RevisionPass[]; hidden?: string[] }

/** The latest completion of one pass: when it was marked and, when it could be taken, the reviewed prose's fingerprint. */
export interface RevisionCompletion { completedAt: number; fingerprint?: string }
/** One verified scene's completions; `path` is the last verified location (ownership locator). */
export interface RevisionSceneRecord { path: string; passes: Record<string, RevisionCompletion> }
/** One book's completion records, keyed by Saga scene ID. */
export interface RevisionBookRecord { projectId: string; scenes: Record<string, RevisionSceneRecord> }

export const MAX_PASS_NAME = 60;
/** D14: the suggested starter passes; monitoring is on by default only for Line edit and Proofread. */
export const SUGGESTED_PASSES: readonly { name: string; monitored: boolean }[] = [
	{ name: 'Structure', monitored: false },
	{ name: 'Continuity', monitored: false },
	{ name: 'Dialogue', monitored: false },
	{ name: 'Line edit', monitored: true },
	{ name: 'Proofread', monitored: true },
];

// ---------------------------------------------------------------------------------------------------------------
// Validation (strict; never repairs)

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value === value.trim() && !/[\r\n]/u.test(value);
const nameKey = (name: string): string => name.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase();

/** A pass name the author may save: trimmed, non-empty, one line, at most 60 characters. */
export function passNameProblem(name: string): string | null {
	const text = name.trim();
	if (!text) return 'Enter a pass name.';
	if (/[\r\n]/u.test(text)) return 'A pass name is one line.';
	if (text.length > MAX_PASS_NAME) return `A pass name has at most ${MAX_PASS_NAME} characters.`;
	return null;
}

function passValid(value: unknown): value is RevisionPass {
	return isRecord(value) && isText(value.id) && isText(value.name) && value.name.length <= MAX_PASS_NAME && typeof value.monitored === 'boolean';
}

/** Why a pass record is malformed, or null. */
export function passRecordProblem(value: unknown): string | null {
	if (!isRecord(value) || !isRecord(value.owner)) return 'it is not a revision pass record';
	const owner = value.owner;
	if ((owner.kind !== 'project' && owner.kind !== 'series') || !isText(owner.id)) return 'its owner is invalid';
	if (!Array.isArray(value.passes) || !value.passes.every(passValid)) return 'a pass is invalid';
	const passes: RevisionPass[] = value.passes;
	if (new Set(passes.map(pass => pass.id)).size !== passes.length) return 'two passes share an ID';
	if (new Set(passes.map(pass => nameKey(pass.name))).size !== passes.length) return 'two passes share a name';
	if (value.hidden !== undefined) {
		if (owner.kind !== 'project') return 'a Series cannot hide passes';
		if (!Array.isArray(value.hidden) || !value.hidden.every(isText)) return 'its hidden passes are invalid';
	}
	return null;
}

function completionValid(value: unknown): value is RevisionCompletion {
	return isRecord(value) && typeof value.completedAt === 'number' && Number.isFinite(value.completedAt) && value.completedAt > 0
		&& (value.fingerprint === undefined || isText(value.fingerprint))
		&& Object.keys(value).every(key => key === 'completedAt' || key === 'fingerprint');
}

/** Why a book's completion record is malformed, or null. */
export function bookRecordProblem(value: unknown): string | null {
	if (!isRecord(value) || !isText(value.projectId) || !isRecord(value.scenes)) return 'it is not a revision record';
	for (const [id, scene] of Object.entries(value.scenes)) {
		const key: unknown = id;
		if (!validSceneId(key)) return `“${id}” is not a Saga scene ID`;
		if (!isRecord(scene) || !isText(scene.path) || !isRecord(scene.passes)) return `the record of ${id} is invalid`;
		for (const [pass, completion] of Object.entries(scene.passes)) {
			if (!isText(pass) || !completionValid(completion)) return `a completion of ${id} is invalid`;
		}
	}
	return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Pass definitions: reading and resolution (D14: Series passes inherited live by ID, member books hide or add)

export interface EffectivePass extends RevisionPass { owner: RevisionOwnerKind }
export interface EffectivePasses {
	/** Applicable passes in display order: the Series' visible passes (Series order), then the book's own. */
	passes: EffectivePass[];
	/** Inherited Series passes this book hides; their records stay dormant. */
	hidden: EffectivePass[];
	/** The stored records of this scope (null when absent or malformed). */
	project: RevisionPassRecord | null;
	series: RevisionPassRecord | null;
	/** Malformed or duplicated records of these owners: ignored, never repaired. */
	problems: { owner: RevisionOwnerKind; message: string }[];
}

function ownerRecords(stored: unknown, kind: RevisionOwnerKind, id: string, label: string, problems: EffectivePasses['problems']): RevisionPassRecord | null {
	if (!Array.isArray(stored)) return null;
	const owned = stored.filter(value => isRecord(value) && isRecord(value.owner) && value.owner.kind === kind && value.owner.id === id);
	if (owned.length > 1) { problems.push({ owner: kind, message: `${label} revision passes are saved twice, so neither copy is used. Remove one copy from the plugin data.` }); return null; }
	if (!owned.length) return null;
	const problem = passRecordProblem(owned[0]);
	if (problem) { problems.push({ owner: kind, message: `${label} revision passes are ignored because ${problem}. They are not changed.` }); return null; }
	return owned[0] as RevisionPassRecord;
}

/** The active book's applicable passes. A project that left its Series stops inheriting; its own record is unaffected. */
export function resolvePasses(stored: unknown, scope: RevisionScope | null): EffectivePasses {
	const result: EffectivePasses = { passes: [], hidden: [], project: null, series: null, problems: [] };
	if (!scope) return result;
	if (stored !== undefined && !Array.isArray(stored)) { result.problems.push({ owner: 'project', message: 'The saved revision passes are not a list; they are ignored.' }); return result; }
	result.project = ownerRecords(stored, 'project', scope.projectId, 'This book’s', result.problems);
	if (scope.seriesId) result.series = ownerRecords(stored, 'series', scope.seriesId, 'This Series’', result.problems);
	const hidden = new Set(result.project?.hidden ?? []);
	for (const pass of result.series?.passes ?? []) (hidden.has(pass.id) ? result.hidden : result.passes).push({ ...pass, owner: 'series' });
	for (const pass of result.project?.passes ?? []) result.passes.push({ ...pass, owner: 'project' });
	return result;
}

export type RevisionPassChange =
	| { kind: 'add'; owner: RevisionOwnerKind; passes: readonly { name: string; monitored: boolean }[] }
	| { kind: 'rename'; owner: RevisionOwnerKind; passId: string; name: string }
	| { kind: 'move'; owner: RevisionOwnerKind; passId: string; offset: -1 | 1 }
	| { kind: 'monitor'; owner: RevisionOwnerKind; passId: string; monitored: boolean }
	| { kind: 'remove'; owner: RevisionOwnerKind; passId: string }
	/** A member book hides or shows an inherited Series pass. */
	| { kind: 'hide'; passId: string; hidden: boolean };

/**
 * One pass definition change for the active book or its Series, returning the new stored list (other owners' records
 * untouched). Throws for a malformed owner record (fix it first), an invalid or duplicate name, or an unknown pass.
 * Removing a pass does not touch completion here; `removePassCompletion` drops its records in the same save.
 */
export function applyPassChange(stored: unknown, scope: RevisionScope, change: RevisionPassChange, newId: () => string): RevisionPassRecord[] {
	if (stored !== undefined && !Array.isArray(stored)) throw new Error('The saved revision passes are not a list; fix the plugin data first.');
	const list = (stored ?? []) as unknown[];
	const kind: RevisionOwnerKind = change.kind === 'hide' ? 'project' : change.owner;
	const id = kind === 'project' ? scope.projectId : scope.seriesId;
	if (!id) throw new Error('This book is not in a Series.');
	const problems: EffectivePasses['problems'] = [];
	const current = ownerRecords(list, kind, id, kind === 'project' ? 'This book’s' : 'This Series’', problems);
	if (problems.length) throw new Error(problems[0]!.message);
	const record: RevisionPassRecord = current
		? { owner: { ...current.owner }, passes: current.passes.map(pass => ({ ...pass })), ...(current.hidden ? { hidden: [...current.hidden] } : {}) }
		: { owner: { kind, id }, passes: [] };
	const index = change.kind === 'add' ? -1 : change.kind === 'hide' ? -1 : record.passes.findIndex(pass => pass.id === change.passId);
	if (change.kind !== 'add' && change.kind !== 'hide' && index < 0) throw new Error('This pass no longer exists. Reopen Manage passes.');
	// Names stay unique within the owner, and a book's own pass never repeats a visible inherited name.
	const taken = (name: string, except?: string): boolean => {
		const key = nameKey(name);
		if (record.passes.some(pass => pass.id !== except && nameKey(pass.name) === key)) return true;
		if (kind !== 'project' || !scope.seriesId) return false;
		const series = ownerRecords(list, 'series', scope.seriesId, '', []);
		return !!series?.passes.some(pass => nameKey(pass.name) === key);
	};
	switch (change.kind) {
		case 'add':
			for (const pass of change.passes) {
				const problem = passNameProblem(pass.name);
				if (problem) throw new Error(problem);
				if (taken(pass.name)) throw new Error(`A pass named “${pass.name.trim()}” already exists.`);
				record.passes.push({ id: newId(), name: pass.name.trim(), monitored: pass.monitored });
			}
			break;
		case 'rename': {
			const problem = passNameProblem(change.name);
			if (problem) throw new Error(problem);
			if (taken(change.name, change.passId)) throw new Error(`A pass named “${change.name.trim()}” already exists.`);
			record.passes[index] = { ...record.passes[index]!, name: change.name.trim() };
			break;
		}
		case 'move': {
			const target = index + change.offset;
			if (target < 0 || target >= record.passes.length) return list as RevisionPassRecord[];
			const [pass] = record.passes.splice(index, 1);
			record.passes.splice(target, 0, pass!);
			break;
		}
		case 'monitor': record.passes[index] = { ...record.passes[index]!, monitored: change.monitored }; break;
		case 'remove': record.passes.splice(index, 1); break;
		case 'hide': {
			const hidden = new Set(record.hidden ?? []);
			if (change.hidden) hidden.add(change.passId); else hidden.delete(change.passId);
			if (hidden.size) record.hidden = [...hidden]; else delete record.hidden;
			break;
		}
	}
	const others = list.filter(value => !(isRecord(value) && isRecord(value.owner) && value.owner.kind === kind && value.owner.id === id));
	const empty = !record.passes.length && !record.hidden?.length;
	return [...others, ...(empty ? [] : [record])] as RevisionPassRecord[];
}

/** Passes `SUGGESTED_PASSES` would add for an owner: those whose name is not taken yet. */
export function missingSuggestedPasses(names: readonly string[]): { name: string; monitored: boolean }[] {
	const taken = new Set(names.map(nameKey));
	return SUGGESTED_PASSES.filter(pass => !taken.has(nameKey(pass.name)));
}

// ---------------------------------------------------------------------------------------------------------------
// Completion records

export interface StoredBook { record: RevisionBookRecord | null; problem: string | null }

/** One book's completion record, validated; malformed or duplicated records are reported and not used. */
export function readBook(stored: unknown, projectId: string): StoredBook {
	if (stored === undefined) return { record: null, problem: null };
	if (!Array.isArray(stored)) return { record: null, problem: 'The saved revision progress is not a list; it is ignored and not changed.' };
	const owned = stored.filter(value => isRecord(value) && value.projectId === projectId);
	if (owned.length > 1) return { record: null, problem: 'This book’s revision progress is saved twice, so neither copy is used. Remove one copy from the plugin data.' };
	if (!owned.length) return { record: null, problem: null };
	const problem = bookRecordProblem(owned[0]);
	return problem ? { record: null, problem: `This book’s revision progress is ignored because ${problem}. It is not changed.` } : { record: owned[0] as RevisionBookRecord, problem: null };
}

function writableBook(stored: unknown, projectId: string): { list: unknown[]; record: RevisionBookRecord } {
	if (stored !== undefined && !Array.isArray(stored)) throw new Error('The saved revision progress is not a list; fix the plugin data first.');
	const book = readBook(stored, projectId);
	if (book.problem) throw new Error(book.problem);
	const record: RevisionBookRecord = { projectId, scenes: {} };
	for (const [id, scene] of Object.entries(book.record?.scenes ?? {})) record.scenes[id] = { path: scene.path, passes: { ...scene.passes } };
	return { list: (stored ?? []) as unknown[], record };
}

function withBook(list: readonly unknown[], record: RevisionBookRecord): RevisionBookRecord[] {
	const others = list.filter(value => !(isRecord(value) && value.projectId === record.projectId));
	return [...others, ...(Object.keys(record.scenes).length ? [record] : [])] as RevisionBookRecord[];
}

/**
 * One scene to mark: its verified ID and current path, the passes to mark, the fingerprint of its current prose, and
 * whether earlier completions recorded under that ID elsewhere are dropped (they were never verified here).
 */
export interface RevisionMark { sceneId: string; path: string; passIds: readonly string[]; fingerprint: string | null; fresh?: boolean }

/** Marks passes complete for verified scenes (re-marking acknowledges the current text); updates each locator. */
export function markCompletion(stored: unknown, projectId: string, marks: readonly RevisionMark[], completedAt: number): RevisionBookRecord[] {
	const { list, record } = writableBook(stored, projectId);
	for (const mark of marks) {
		if (!validSceneId(mark.sceneId)) throw new Error('Invalid scene ID.');
		const scene = record.scenes[mark.sceneId] && !mark.fresh ? record.scenes[mark.sceneId]! : { path: mark.path, passes: {} };
		scene.path = mark.path;
		for (const pass of mark.passIds) scene.passes[pass] = { completedAt, ...(mark.fingerprint ? { fingerprint: mark.fingerprint } : {}) };
		record.scenes[mark.sceneId] = scene;
	}
	return withBook(list, record);
}

/** Marks passes not reviewed for verified scenes; a scene record without completions is removed. */
export function resetCompletion(stored: unknown, projectId: string, resets: readonly { sceneId: string; passIds: readonly string[] }[]): RevisionBookRecord[] {
	const { list, record } = writableBook(stored, projectId);
	for (const reset of resets) {
		const scene = record.scenes[reset.sceneId];
		if (!scene) continue;
		for (const pass of reset.passIds) delete scene.passes[pass];
		if (!Object.keys(scene.passes).length) delete record.scenes[reset.sceneId];
	}
	return withBook(list, record);
}

const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

/**
 * Locators after a verified rename or move (a folder moves everything under it, including into and out of Saga
 * Trash). Malformed records are left untouched. Returns the input when nothing moved.
 */
export function migrateCompletionPaths(stored: unknown, from: string, to: string): unknown {
	if (!Array.isArray(stored) || !from || from === to) return stored;
	let changed = false;
	const next = (stored as unknown[]).map(value => {
		if (bookRecordProblem(value)) return value;
		const book = value as RevisionBookRecord;
		let moved = false;
		const scenes: Record<string, RevisionSceneRecord> = {};
		for (const [id, scene] of Object.entries(book.scenes)) {
			if (under(scene.path, from)) { scenes[id] = { ...scene, path: `${to}${scene.path.slice(from.length)}` }; moved = true; }
			else scenes[id] = scene;
		}
		if (!moved) return value;
		changed = true;
		return { ...book, scenes };
	});
	return changed ? next : stored;
}

/**
 * Permanent deletion of a path (or folder): every record located there is cleared, including records left dormant
 * because a restore gave that file a different ID, so a later file at the reused path inherits nothing.
 */
export function removeCompletionPaths(stored: unknown, path: string): unknown {
	if (!Array.isArray(stored) || !path) return stored;
	let changed = false;
	const next = (stored as unknown[]).flatMap(value => {
		if (bookRecordProblem(value)) return [value];
		const book = value as RevisionBookRecord;
		const scenes = Object.fromEntries(Object.entries(book.scenes).filter(([, scene]) => !under(scene.path, path)));
		if (Object.keys(scenes).length === Object.keys(book.scenes).length) return [value];
		changed = true;
		return Object.keys(scenes).length ? [{ ...book, scenes }] : [];
	});
	return changed ? next : stored;
}

/** Drops one pass's completions from every book (the pass was removed; its ID is never reused). */
export function removePassCompletion(stored: unknown, passId: string): unknown {
	if (!Array.isArray(stored)) return stored;
	let changed = false;
	const next = (stored as unknown[]).flatMap(value => {
		if (bookRecordProblem(value)) return [value];
		const book = value as RevisionBookRecord;
		const scenes: Record<string, RevisionSceneRecord> = {};
		for (const [id, scene] of Object.entries(book.scenes)) {
			if (!(passId in scene.passes)) { scenes[id] = scene; continue; }
			changed = true;
			const { [passId]: _removed, ...passes } = scene.passes;
			if (Object.keys(passes).length) scenes[id] = { ...scene, passes };
		}
		return Object.keys(scenes).length ? [{ ...book, scenes }] : [];
	});
	return changed ? next : stored;
}

/** How many completions of a pass are recorded (in one book, or in every book), for the removal disclosure. */
export function passCompletionCount(stored: unknown, passId: string, projectId?: string): number {
	if (!Array.isArray(stored)) return 0;
	let count = 0;
	for (const value of stored) {
		if (bookRecordProblem(value)) continue;
		const book = value as RevisionBookRecord;
		if (projectId !== undefined && book.projectId !== projectId) continue;
		for (const scene of Object.values(book.scenes)) if (passId in scene.passes) count++;
	}
	return count;
}

/** All completions recorded for a book (the project-removal disclosure). */
export function bookCompletionCount(stored: unknown, projectId: string): number {
	const book = readBook(stored, projectId).record;
	return book ? Object.values(book.scenes).reduce((sum, scene) => sum + Object.keys(scene.passes).length, 0) : 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Scene identity (R16): verified scene ID plus ownership locator

export type SceneIdState = 'valid' | 'missing' | 'malformed';
export interface RevisionSceneIdentity { path: string; idState: SceneIdState; id: string | null }

/**
 * Why a scene's completion cannot be shown or recorded:
 * - `malformed`: its `saga-scene-id` needs repair;
 * - `duplicate`: another scene in the book carries the same ID and this one is not the verified owner (a copy);
 * - `elsewhere`: its ID's record belongs to a different existing location, so it is not verified here;
 * - `changed`: a review record is located at this path under another ID (a restore gave the file a different or no ID).
 */
export type RevisionIdentityIssue = 'malformed' | 'duplicate' | 'elsewhere' | 'changed';

export interface ResolvedScene {
	path: string;
	/** The verified scene ID, or null. */
	id: string | null;
	idState: SceneIdState;
	/** The verified record, or null. */
	record: RevisionSceneRecord | null;
	/** The record's locator is stale (the file moved without a rename Saga saw); the next mark updates it. */
	relocated: boolean;
	issue: RevisionIdentityIssue | null;
	/** Completions not counted because of `issue` (`elsewhere`, `changed`). */
	dormant: number;
}

/**
 * Verifies each scene's ownership of its completion record. A record counts for a scene only when the scene holds the
 * record's ID and sits at its locator, or when it is the only holder of that ID and the locator no longer exists
 * (a move). A copy, a new file at a reused path, or a duplicate ID never inherits completion.
 */
export function resolveRevisionScenes(scenes: readonly RevisionSceneIdentity[], book: RevisionBookRecord | null,
	exists: (path: string) => boolean): Map<string, ResolvedScene> {
	const holders = new Map<string, string[]>();
	for (const scene of scenes) if (scene.idState === 'valid' && scene.id) holders.set(scene.id, [...holders.get(scene.id) ?? [], scene.path]);
	const located = new Map<string, number>();
	for (const record of Object.values(book?.scenes ?? {})) located.set(record.path, (located.get(record.path) ?? 0) + Object.keys(record.passes).length);
	const result = new Map<string, ResolvedScene>();
	for (const scene of scenes) {
		const entry: ResolvedScene = { path: scene.path, id: null, idState: scene.idState, record: null, relocated: false, issue: null, dormant: 0 };
		result.set(scene.path, entry);
		if (scene.idState === 'malformed') { entry.issue = 'malformed'; entry.dormant = located.get(scene.path) ?? 0; continue; }
		const id = scene.idState === 'valid' ? scene.id : null;
		const record = id ? book?.scenes[id] ?? null : null;
		const shared = id ? (holders.get(id)?.length ?? 0) > 1 : false;
		if (id && record && record.path === scene.path) { entry.id = id; entry.record = record; }
		else if (id && record && !shared && !exists(record.path)) { entry.id = id; entry.record = record; entry.relocated = true; }
		else if (id && shared) entry.issue = 'duplicate';
		else if (id && record) { entry.id = id; entry.issue = 'elsewhere'; entry.dormant = Object.keys(record.passes).length; }
		else entry.id = id;
		if (!entry.record && !entry.issue && located.has(scene.path)) { entry.issue = 'changed'; entry.dormant = located.get(scene.path)!; }
	}
	return result;
}

/** Why a scene cannot be marked, or null. `elsewhere` and `changed` are marked as a new record here. */
export function revisionMarkRefusal(scene: ResolvedScene): string | null {
	if (scene.issue === 'malformed') return 'Its scene ID needs repair in Properties first.';
	if (scene.issue === 'duplicate') return 'Another scene has the same scene ID (a copy). Give the copy its own ID before recording reviews.';
	return null;
}

export function revisionIssueText(scene: ResolvedScene): string | null {
	const dormant = scene.dormant ? ` ${scene.dormant === 1 ? '1 earlier review is' : `${scene.dormant} earlier reviews are`} not counted.` : '';
	switch (scene.issue) {
		case 'malformed': return `This scene’s ID needs repair in Properties before reviews can be recorded.${dormant}`;
		case 'duplicate': return 'Another scene has the same scene ID, so this copy starts unreviewed and cannot record reviews until it has its own ID.';
		case 'elsewhere': return `This scene’s review record belongs to another note.${dormant} Marking a pass here starts a new record.`;
		case 'changed': return `This scene’s ID changed (for example by a snapshot restore).${dormant} Marking a pass records it under the current ID.`;
		default: return null;
	}
}

// ---------------------------------------------------------------------------------------------------------------
// States, roll-ups and progress (§8.3, §8.4, D15)

export type RevisionState = 'none' | 'complete' | 'modified' | 'unavailable';

/**
 * A scene/pass state. Without monitoring a recorded completion is complete. With monitoring it is complete while the
 * current visible prose matches the reviewed fingerprint, modified when it differs, and unavailable when either side
 * is missing (the record is kept).
 */
export function revisionState(completion: RevisionCompletion | undefined, monitored: boolean, current: string | null | undefined): RevisionState {
	if (!completion) return 'none';
	if (!monitored) return 'complete';
	if (!completion.fingerprint || !current) return 'unavailable';
	return completion.fingerprint === current ? 'complete' : 'modified';
}

export interface RevisionCounts { pairs: number; complete: number; modified: number; unavailable: number; none: number }
export const emptyCounts = (): RevisionCounts => ({ pairs: 0, complete: 0, modified: 0, unavailable: 0, none: 0 });

export function addState(counts: RevisionCounts, state: RevisionState): void {
	counts.pairs++;
	counts[state]++;
}

/** A folder cell: descendant scene states only (a folder owns no completion). */
export type RevisionRollup = 'empty' | 'none' | 'partial' | 'complete';
export function revisionRollup(counts: RevisionCounts): RevisionRollup {
	if (!counts.pairs) return 'empty';
	if (counts.complete === counts.pairs) return 'complete';
	return counts.complete || counts.modified || counts.unavailable ? 'partial' : 'none';
}

export interface RevisionProgress {
	totals: RevisionCounts;
	perPass: Map<string, RevisionCounts>;
	scenes: number;
	/** Scenes with every applicable pass currently complete (none without passes). */
	completeScenes: number;
	/** Scenes whose identity keeps their records from counting. */
	unresolved: number;
}

/** Progress over applicable scene/pass pairs; never fabricates completion for empty pass lists or manuscripts. */
export function revisionProgress(scenes: readonly string[], passes: readonly { id: string }[], stateOf: (path: string, passId: string) => RevisionState,
	issueOf: (path: string) => RevisionIdentityIssue | null = () => null): RevisionProgress {
	const progress: RevisionProgress = { totals: emptyCounts(), perPass: new Map(passes.map(pass => [pass.id, emptyCounts()])), scenes: scenes.length, completeScenes: 0, unresolved: 0 };
	for (const path of scenes) {
		let all = passes.length > 0;
		for (const pass of passes) {
			const state = stateOf(path, pass.id);
			addState(progress.totals, state);
			addState(progress.perPass.get(pass.id)!, state);
			if (state !== 'complete') all = false;
		}
		if (all) progress.completeScenes++;
		const issue = issueOf(path);
		if (issue && issue !== 'duplicate') progress.unresolved++;
	}
	return progress;
}

/** Whole-number percentage of currently complete pairs, or null without pairs (no fabricated 100%). */
export function revisionPercent(counts: RevisionCounts): number | null {
	return counts.pairs ? Math.floor(counts.complete / counts.pairs * 100) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Statistics: one book over its tracked scenes, and Series aggregation by shared pass ID

export interface RevisionBookInput {
	projectId: string;
	name: string;
	scenes: readonly (RevisionSceneIdentity & { fingerprint: string | null })[];
	passes: EffectivePasses;
	book: StoredBook;
}

export interface RevisionBookStatistics {
	projectId: string;
	name: string;
	passes: readonly EffectivePass[];
	progress: RevisionProgress;
	problems: readonly string[];
}

export function revisionBookStatistics(input: RevisionBookInput, exists: (path: string) => boolean): RevisionBookStatistics {
	const resolved = resolveRevisionScenes(input.scenes, input.book.record, exists);
	const fingerprints = new Map(input.scenes.map(scene => [scene.path, scene.fingerprint]));
	const monitored = new Map(input.passes.passes.map(pass => [pass.id, pass.monitored]));
	const progress = revisionProgress(input.scenes.map(scene => scene.path), input.passes.passes,
		(path, pass) => revisionState(resolved.get(path)?.record?.passes[pass], monitored.get(pass) ?? false, fingerprints.get(path)),
		path => resolved.get(path)?.issue ?? null);
	return { projectId: input.projectId, name: input.name, passes: input.passes.passes, progress,
		problems: [...input.passes.problems.map(problem => problem.message), ...(input.book.problem ? [input.book.problem] : [])] };
}

export interface SeriesRevisionRow { passId: string; name: string; owner: RevisionOwnerKind; projectId: string | null; counts: RevisionCounts; books: number }

/**
 * Series rows: a Series pass aggregated across the member books where it applies (by its shared ID, never by name),
 * then each book's own passes separately.
 */
export function seriesRevisionRows(books: readonly RevisionBookStatistics[]): SeriesRevisionRow[] {
	const shared = new Map<string, SeriesRevisionRow>();
	const local: SeriesRevisionRow[] = [];
	for (const book of books) {
		for (const pass of book.passes) {
			const counts = book.progress.perPass.get(pass.id) ?? emptyCounts();
			if (pass.owner === 'series') {
				const row = shared.get(pass.id) ?? { passId: pass.id, name: pass.name, owner: 'series' as const, projectId: null, counts: emptyCounts(), books: 0 };
				for (const key of ['pairs', 'complete', 'modified', 'unavailable', 'none'] as const) row.counts[key] += counts[key];
				row.books++;
				shared.set(pass.id, row);
			} else local.push({ passId: pass.id, name: pass.name, owner: 'project', projectId: book.projectId, counts, books: 1 });
		}
	}
	return [...shared.values(), ...local];
}
