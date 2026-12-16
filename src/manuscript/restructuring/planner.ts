import { TFile, TFolder, type App } from 'obsidian';
import { binderCoreTitle } from '../../binder/binder-items';
import { compareBinderPaths, orderBinderPaths } from '../../binder/binder-selection';
import { configuredPathContains } from '../../core/projects';
import type { SagaSettings, StoredComment } from '../../core/settings';
import type { HistoryOwnerDomain } from '../../lore/history/storage/lore-history-owner';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot } from '../../planning/canvas/planning-canvas-adapter';
import { ledgerBytes, parseLedger, type KnowledgeClaim } from '../../planning/knowledge/knowledge-model';
import { inspectSceneId, newSceneId } from '../../planning/scenes/planning-scene-identity';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import { measureText } from '../manuscript-metrics';
import { prepareBinderMerge, prepareBinderSplit } from './binder-plan';
import { planBodyJoin } from './body-plan';
import { restructureHistory } from './history-anchors';
import { ManuscriptImpacts, manuscriptOption, manuscriptTitle, type ManuscriptImpact } from './impact';
import { applyManuscriptKnowledgeAnchors, manuscriptKnowledgeAnchors } from './knowledge-anchors';
import { applyManuscriptRelationshipAnchors, manuscriptRelationshipAnchors } from './relationship-anchors';
import { collectionBytes, parseCollection, type RelationshipClaim } from '../../lore/relationships/relationship-model';
import { restructurePlanningGraph } from './planning-graph';
import { manuscriptReferenceSources, restructureReferences, type ReferenceProjection } from './references';
import { mergeSceneMetadata, splitSceneMetadata } from './scene-metadata';
import { restructureSettings } from './settings';
import { transferComment, type Replacement, type TransferredText } from './text-anchors';
import { restructureEvent, restructuringBeyondNumbers, restructuringManuscripts } from './timeline';
import { manuscriptTopology } from './topology';
import type { MoveEntry, Operation, RestructuringPlan, RestructuringStep } from './transaction';
import { inspectMoveTree } from './vault-moves';
import { cutPredicate, type ManuscriptExclusions } from '../manuscript-exclusion';
import type { CutChapterEvents } from '../manuscript-cut';

/** The plugin-settings participant of a plan. Only the keys a plan touches are journaled. */
export const SETTINGS_RECORD = ':settings';

export type RestructuringRequest =
	| { kind: 'split-scene' | 'split-chapter'; file: TFile; raw: string; at: number }
	| { kind: 'merge-scenes' | 'merge-chapters'; destination: TFile | TFolder; selected: readonly (TFile | TFolder)[] };

export interface PlannerHost {
	app: App;
	basePath: string;
	settings: SagaSettings;
	projectId: string;
	seriesId: string | null;
	root: TFolder;
	eligible: (path: string) => boolean;
	/** Authoritative saved content; refuses a note with unsaved editor text. */
	read: (file: TFile) => Promise<string>;
	trash: string | null;
	timelineEvents: string | null;
	historyOwners: readonly HistoryOwnerDomain[];
	knowledge: { path: string; claim: KnowledgeClaim } | null;
	/** The owner's relationship collection, when it has one. */
	relationships: { path: string; claim: RelationshipClaim } | null;
	planningCanvas: string | null;
	loreProperties: readonly string[];
	newCanvasId: () => string;
}

export interface PreparedRestructuring {
	plan: RestructuringPlan;
	impacts: readonly ManuscriptImpact[];
	review: ManuscriptImpacts;
	owned: string[];
	focus: string;
	/** Concise notice text: what happened and accepted consequences. */
	summary: string;
	confirm: string;
	signature: string;
}

type Item = TFile | TFolder;
const md = (file: unknown): file is TFile => file instanceof TFile && file.extension.toLowerCase() === 'md';
const title = (item: Item) => binderCoreTitle(item.name, item instanceof TFolder, item instanceof TFile ? item.extension : undefined) || item.name;
const words = (body: string) => measureText(body, { bodyOnly: true }).words;
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '').toLowerCase();
const parentOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/';

function applyEdits(text: string, edits: readonly Replacement[]): string {
	let result = text;
	for (const edit of [...edits].sort((a, b) => b.from - a.from)) {
		if (edit.from < 0 || edit.to > text.length || edit.to < edit.from) throw new Error('A link edit falls outside its scene.');
		result = result.slice(0, edit.from) + edit.text + result.slice(edit.to);
	}
	return result;
}

/** Case-insensitive occupancy of a vault path, as Windows filesystems resolve names. */
function occupied(app: App, path: string): boolean {
	if (app.vault.getAbstractFileByPath(path)) return true;
	const parent = app.vault.getAbstractFileByPath(parentOf(path) === '/' ? '/' : parentOf(path));
	const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
	return parent instanceof TFolder && parent.children.some(child => child.name.toLowerCase() === name);
}

function manuscriptScenes(root: TFolder, eligible: (path: string) => boolean): string[] {
	const result: string[] = [];
	const visit = (folder: TFolder) => {
		for (const child of folder.children) {
			if (!eligible(child.path)) continue;
			if (child instanceof TFolder) visit(child);
			else if (md(child)) result.push(child.path);
		}
	};
	visit(root);
	return orderBinderPaths(result);
}

function canvasSnapshot(data: { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] }, projectId: string, canvasPath: string): PlanningCanvasSnapshot {
	const objects = (items: Record<string, unknown>[], edge = false): PlanningCanvasObject[] => items.map(item => {
		if (typeof item.id !== 'string' || !edge && typeof item.type !== 'string') throw new Error('Resolve the invalid object in ' + canvasPath);
		return { id: item.id, type: edge ? 'edge' : item.type as string, ...(typeof item.file === 'string' ? { filePath: item.file } : {}), data: { ...item } };
	});
	return { projectId, canvasPath, nodes: objects(data.nodes), edges: objects(data.edges, true), selectedIds: [] };
}

function parseCanvas(raw: string, path: string) {
	let value: unknown;
	try { value = JSON.parse(raw); } catch { throw new Error('Resolve the invalid Canvas JSON in ' + path); }
	const data = value as { nodes?: unknown; edges?: unknown };
	if (!data || typeof data !== 'object' || Array.isArray(data) || data.nodes !== undefined && !Array.isArray(data.nodes) || data.edges !== undefined && !Array.isArray(data.edges))
		throw new Error('Resolve the invalid Canvas data in ' + path);
	return value as { nodes?: Record<string, unknown>[]; edges?: Record<string, unknown>[]; [key: string]: unknown };
}

/**
 * Build one complete, operation-local plan from current authorities. Nothing is written here.
 * Every participant becomes an explicit step with exact before/after evidence; the plan is the
 * journaled inverse. Refusals throw with the reason the author needs to correct.
 */
export async function prepareRestructuring(host: PlannerHost, request: RestructuringRequest, answers: ReadonlyMap<string, string>): Promise<PreparedRestructuring> {
	const { app, root, settings, projectId } = host;
	const review = new ManuscriptImpacts(answers);
	const raw = new Map<string, string>();
	const splitRequest = request.kind === 'split-scene' || request.kind === 'split-chapter' ? request : null;
	const mergeRequest = request.kind === 'merge-scenes' || request.kind === 'merge-chapters' ? request : null;
	const split = !!splitRequest;
	const binder = splitRequest
		? prepareBinderSplit(root, splitRequest.file, splitFrontmatter(splitRequest.raw).body, splitRequest.at, splitRequest.kind === 'split-chapter', host.eligible)
		: prepareBinderMerge(root, mergeRequest!.destination, mergeRequest!.selected, host.eligible);
	if (binder.kind !== request.kind) throw new Error(request.kind === 'merge-scenes' ? 'Right-click a scene to merge scenes.' : 'Right-click a Chapter folder to merge Chapters.');
	if (splitRequest) raw.set(splitRequest.file.path, splitRequest.raw);
	if (binder.kind === 'merge-scenes') for (const scene of binder.scenes) raw.set(scene.path, await host.read(scene));

	let trash: { path: string; foldersToCreate: string[] } | null = null;
	if (!split) {
		if (!host.trash) throw new Error('Saga could not establish this book’s Trash folder.');
		const missing: string[] = [];
		for (const path of [parentOf(host.trash), host.trash]) {
			const entry = app.vault.getAbstractFileByPath(path);
			if (entry && !(entry instanceof TFolder)) throw new Error(`${path} is occupied by a file.`);
			if (!entry && path !== '/') missing.push(path);
		}
		trash = { path: host.trash, foldersToCreate: missing };
	}
	const topology = manuscriptTopology(binder, trash, path => occupied(app, path), review);

	// Stable identities. Missing IDs are assigned through the guarded identity writer on files the plan rewrites.
	const ids = new Map<string, string>();
	for (const [path, content] of raw) {
		const inspection = inspectSceneId(content);
		if (inspection.kind === 'malformed') throw new Error(`Correct the scene ID in ${path} before restructuring.`);
		ids.set(path, inspection.id ?? newSceneId());
	}
	if (new Set(ids.values()).size !== ids.size) throw new Error('Two selected scenes share a scene ID. Repair it before restructuring.');
	const continuationId = topology.continuation ? newSceneId() : null;
	const identities = new Map(ids);
	if (topology.continuation && continuationId) identities.set(topology.continuation, continuationId);

	// Exact body slices and where each lands.
	const transfers = new Map<string, TransferredText[]>();
	let sourcePath: string | null = null, prefix = '', suffix = '', joined: { body: string; starts: number[] } | null = null;
	const survivorItem: Item = splitRequest ? splitRequest.file : mergeRequest!.destination;
	const destinationPath = survivorItem.path;
	const finalDestination = split ? topology.physicalPath(destinationPath) : topology.activePath(destinationPath);
	if ((binder.kind === 'split-scene' || binder.kind === 'split-chapter') && binder.cut.kind === 'middle') {
		sourcePath = destinationPath; prefix = binder.cut.prefix; suffix = binder.cut.suffix;
		transfers.set(sourcePath, [{ from: 0, to: prefix.length, path: finalDestination, start: 0 },
			{ from: prefix.length, to: prefix.length + suffix.length, path: topology.continuation!, start: 0 }]);
	} else if (binder.kind === 'merge-scenes') {
		const bodies = binder.scenes.map(scene => splitFrontmatter(raw.get(scene.path)!).body);
		joined = planBodyJoin(bodies);
		binder.scenes.forEach((scene, index) => transfers.set(scene.path, [{ from: 0, to: bodies[index]!.length, path: finalDestination, start: joined!.starts[index]! }]));
	}

	// Timeline Events own their Scene and Chapter facts; other link maintenance leaves those properties alone.
	const eventFolder = host.timelineEvents ? app.vault.getAbstractFileByPath(host.timelineEvents) : null;
	const events = eventFolder instanceof TFolder ? eventFolder.children.filter(md) : [];
	const eventPaths = new Set(events.map(file => file.path));

	// Reference maintenance from Obsidian's link index, in original coordinates.
	const moves = topology.changes.flatMap(change => change.kind === 'move' ? [change] : []);
	const changedNames = new Set([...moves.map(move => move.to), ...(topology.continuation ? [topology.continuation] : [])]
		.filter(path => /\.md$/iu.test(path)).map(basename));
	const projection: ReferenceProjection = { topology, transfers, changedNames };
	const documents = new Map<string, { before: string; after: string }>();
	const bodyEdits = new Map<string, Replacement[]>();
	for (const path of manuscriptReferenceSources(app, projection)) {
		const file = app.vault.getAbstractFileByPath(path);
		if (!md(file)) continue;
		const content = raw.get(path) ?? await host.read(file);
		const result = restructureReferences(app, file, content, raw, projection,
			eventPaths.has(path) ? key => key.toLowerCase() === 'scene' : undefined);
		const segments = transfers.get(path);
		if (segments) {
			const header = splitFrontmatter(content).frontmatter.length;
			for (const edit of result.edits) {
				if (edit.from < header) throw new Error(`Resolve the property links in ${path} before restructuring it.`);
				const part = segments.find(s => edit.from - header >= s.from && edit.to - header <= s.to);
				if (!part) throw new Error('A link crosses the proposed boundary in ' + path);
				const list = bodyEdits.get(part.path) ?? [];
				list.push({ from: part.start + edit.from - header - part.from, to: part.start + edit.to - header - part.from, text: edit.text });
				bodyEdits.set(part.path, list);
			}
		} else if (result.content !== content) documents.set(path, { before: content, after: result.content });
	}

	// Scene documents with regenerated metadata through the field writers.
	const resolve = (property: string, value: string, from: string, to: string) => {
		const match = /^\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]\s*$/u.exec(value);
		if (!match) return { identity: 'text:' + value.trim().toLowerCase(), value };
		const target = app.metadataCache.getFirstLinkpathDest(match[1]!.trim(), from);
		if (!target) return { identity: 'unresolved:' + match[1]!.trim().toLowerCase(), value };
		if (app.metadataCache.getFirstLinkpathDest(match[1]!.trim(), to) !== target)
			throw new Error(`The ${property} value ${value} in ${from} would resolve to a different note from ${to}.`);
		return { identity: target.path, value };
	};
	const finalBodies = new Map<string, string>();
	const changedBodies = new Map<string, string>();
	let created: { path: string; content: string } | null = null, partialGoal = false;
	if (sourcePath) {
		const content = raw.get(sourcePath)!;
		const finalPrefix = applyEdits(prefix, bodyEdits.get(finalDestination) ?? []);
		const finalSuffix = applyEdits(suffix, bodyEdits.get(topology.continuation!) ?? []);
		const metadata = splitSceneMetadata({ path: sourcePath, content, id: ids.get(sourcePath)! }, { id: continuationId!, path: topology.continuation! },
			prefix, suffix, host.loreProperties, resolve, review);
		if (!metadata.original.endsWith(prefix) || !metadata.continuation.endsWith(suffix)) throw new Error('The split scene metadata could not be separated from its prose.');
		documents.set(sourcePath, { before: content, after: metadata.original.slice(0, metadata.original.length - prefix.length) + finalPrefix });
		created = { path: topology.continuation!, content: metadata.continuation.slice(0, metadata.continuation.length - suffix.length) + finalSuffix };
		finalBodies.set(finalDestination, finalPrefix).set(topology.continuation!, finalSuffix);
		changedBodies.set(sourcePath, ids.get(sourcePath)!);
	} else if (binder.kind === 'merge-scenes' && joined) {
		const body = applyEdits(joined.body, bodyEdits.get(finalDestination) ?? []);
		const sources = binder.scenes.map(scene => ({ path: scene.path, content: raw.get(scene.path)!, id: ids.get(scene.path)! }));
		const destination = sources.find(source => source.path === destinationPath)!;
		const merged = mergeSceneMetadata(sources, destination, body, finalDestination, host.loreProperties, resolve, review);
		documents.set(destinationPath, { before: destination.content, after: merged.content });
		partialGoal = merged.partialGoals;
		finalBodies.set(finalDestination, body);
		changedBodies.set(destinationPath, destination.id);
	}

	// Comments on transferred text; intact moves keep their record and follow the path.
	const commentEdits = new Map<string, StoredComment>();
	for (const comment of settings.comments) {
		const segments = transfers.get(comment.path);
		if (!segments || comment.projectId && comment.projectId !== projectId) continue;
		commentEdits.set(comment.id, transferComment(comment, raw.get(comment.path)!, segments, finalDestination, finalBodies, bodyEdits, review));
	}

	// Plugin settings: statuses, goals, collapsed folders, Revision completion and comments.
	const selected = splitRequest
		? [binder.kind === 'split-chapter' ? binder.chapter.path : destinationPath]
		: [...new Set([mergeRequest!.destination, ...mergeRequest!.selected].map(item => item.path))].sort(compareBinderPaths);
	let splitWords: [number, number] | undefined;
	if (binder.kind === 'split-chapter' && splitRequest && settings.folderWordGoals[binder.chapter.path] !== undefined) {
		const sourceBody = splitFrontmatter(splitRequest.raw).body;
		const count = async (files: readonly TFile[]) => {
			let total = 0;
			for (const file of files) total += file === splitRequest.file ? 0 : words(splitFrontmatter(await host.read(file)).body);
			return total;
		};
		splitWords = [await count(binder.stay) + words(binder.cut.kind === 'middle' ? prefix : binder.cut.kind === 'end' ? sourceBody : ''),
			await count(binder.move) + words(binder.cut.kind === 'middle' ? suffix : binder.cut.kind === 'start' ? sourceBody : '')];
	}
	const settingsChange = restructureSettings(settings, { project: projectId, topology, selected,
		destination: binder.kind === 'split-chapter' ? binder.chapter.path : destinationPath,
		folder: binder.kind === 'split-chapter' || binder.kind === 'merge-chapters', split, splitWords, changedBodies, commentEdits }, review);
	partialGoal ||= settingsChange.partialGoal;

	// Timeline Events: references first, then the Event's own Scene/Chapter facts.
	if (events.length) {
		const marksAfter = (settingsChange.values as { excludedManuscriptPaths?: ManuscriptExclusions }).excludedManuscriptPaths ?? settings.excludedManuscriptPaths ?? {};
		const manuscripts = restructuringManuscripts(root.path, manuscriptScenes(root, host.eligible), topology,
			cutPredicate(settings.excludedManuscriptPaths ?? {}), cutPredicate(marksAfter));
		const remembered = settings.cutChapterEvents ?? {}, cutRecord = new Map<string, string | null>();
		const context = { topology, manuscripts, splitScene: sourcePath, splitChapter: binder.kind === 'split-chapter' ? binder.chapter.path : null,
			resolve: (target: string, source: string) => app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null,
			remembered: (path: string) => remembered[path] ?? null, cutRecord };
		const notes: { path: string; raw: string }[] = [];
		for (const file of events) notes.push({ path: file.path, raw: documents.get(file.path)?.after ?? await host.read(file) });
		const beyond = restructuringBeyondNumbers(notes, context);
		for (const { path, raw } of notes) {
			const next = restructureEvent(path, raw, { ...context, beyond }, review);
			if (next !== raw) documents.set(path, { before: documents.get(path)?.before ?? raw, after: next });
		}
		// The Events' cut-Chapter decisions join the plan's settings record (moves were already migrated there).
		if (cutRecord.size) {
			const values = settingsChange.values as { cutChapterEvents?: CutChapterEvents };
			const next: CutChapterEvents = { ...values.cutChapterEvents ?? remembered };
			for (const [event, folder] of cutRecord) { if (folder === null) delete next[event]; else next[event] = folder; }
			values.cutChapterEvents = next;
		}
	}

	// Lore History of the book and its Series owner.
	const absorbedIds = new Map<string, string>();
	if (binder.kind === 'merge-scenes') for (const scene of binder.absorbed) absorbedIds.set(ids.get(scene.path)!, ids.get(destinationPath)!);
	const historyProjection = { projectId, root: root.path, topology, absorbedIds,
		split: sourcePath ? { sourceId: ids.get(sourcePath)!, continuationId: continuationId!, continuation: topology.continuation! } : null,
		chapterSplit: binder.kind === 'split-chapter' ? { from: binder.chapter.path, to: topology.chapter! } : null,
		survivorPath: binder.kind === 'merge-scenes' ? finalDestination : null };
	for (const owner of host.historyOwners) {
		const folder = app.vault.getAbstractFileByPath(owner.folder);
		if (!(folder instanceof TFolder)) continue;
		for (const file of folder.children) {
			if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'json') continue;
			const before = await app.vault.read(file);
			const after = restructureHistory(file.path, before, owner, historyProjection, review);
			if (after !== before) documents.set(file.path, { before, after });
		}
	}

	// Knowledge: direct scene anchors of absorbed scenes move to the survivor; a split offers the continuation.
	if (host.knowledge && (absorbedIds.size || sourcePath)) {
		const file = app.vault.getAbstractFileByPath(host.knowledge.path);
		if (file instanceof TFile) {
			const before = await app.vault.read(file), ledger = parseLedger(before, host.knowledge.claim);
			const scope = new Set([...absorbedIds.keys(), ...(sourcePath ? [ids.get(sourcePath)!] : [])]);
			const changes = manuscriptKnowledgeAnchors(ledger, projectId, scope).flatMap(anchor => {
				const key = `knowledge/${anchor.itemId}/${anchor.acquisitionId ?? 'revelation'}`;
				const survivor = absorbedIds.get(anchor.sceneId);
				if (survivor) {
					review.add({ key, group: 'Knowledge', subject: anchor.title, consequence: `${anchor.acquisitionId ? 'This acquisition' : 'The reader revelation'} moves to “${manuscriptTitle(finalDestination)}”.` });
					return [{ anchor, to: survivor }];
				}
				const choice = review.choose({ key, group: 'Knowledge', subject: anchor.title, defaultValue: 'original',
					consequence: `Choose the scene ${anchor.acquisitionId ? 'this acquisition' : 'the reader revelation'} belongs to after the split.`,
					options: [manuscriptOption(finalDestination, 'original'), manuscriptOption(topology.continuation!, 'new')] });
				return choice === 'new' ? [{ anchor, to: continuationId! }] : [];
			});
			if (changes.length) documents.set(file.path, { before, after: ledgerBytes(applyManuscriptKnowledgeAnchors(ledger,
				{ owner: host.knowledge.claim.owner, ledgerId: host.knowledge.claim.ledgerId, projectId, changes }, 'forward')) });
		}
	}

	// Relationships: Scene-anchored changes of absorbed scenes move to the survivor; a split offers the continuation.
	// The collection joins the plan only when a change is actually affected.
	if (host.relationships && (absorbedIds.size || sourcePath)) {
		const file = app.vault.getAbstractFileByPath(host.relationships.path);
		if (file instanceof TFile) {
			const before = await app.vault.read(file), collection = parseCollection(before, host.relationships.claim);
			const scope = new Set([...absorbedIds.keys(), ...(sourcePath ? [ids.get(sourcePath)!] : [])]);
			const name = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '');
			const changes = manuscriptRelationshipAnchors(collection, projectId, scope).flatMap(anchor => {
				const key = `relationships/${anchor.relationshipId}/${anchor.changeId}`, subject = `${name(anchor.source)} — ${name(anchor.target)}`;
				const survivor = absorbedIds.get(anchor.sceneId);
				if (survivor) {
					review.add({ key, group: 'Relationships', subject, consequence: `This relationship change moves to “${manuscriptTitle(finalDestination)}”.` });
					return [{ anchor, to: survivor }];
				}
				const choice = review.choose({ key, group: 'Relationships', subject, defaultValue: 'original',
					consequence: 'Choose the scene this relationship change belongs to after the split.',
					options: [manuscriptOption(finalDestination, 'original'), manuscriptOption(topology.continuation!, 'new')] });
				return choice === 'new' ? [{ anchor, to: continuationId! }] : [];
			});
			if (changes.length) documents.set(file.path, { before, after: collectionBytes(applyManuscriptRelationshipAnchors(collection,
				{ owner: host.relationships.claim.owner, collectionId: host.relationships.claim.collectionId, projectId, changes }, 'forward')) });
		}
	}

	// Canvases: the registered Planning Canvas through the Planning projection, others by file card path.
	const records: Extract<RestructuringStep, { kind: 'records' }>[] = [];
	const finalFolders = new Set<string>();
	const visitFolders = (folder: TFolder) => { for (const child of folder.children) if (child instanceof TFolder) { finalFolders.add(topology.physicalPath(child.path)); visitFolders(child); } };
	visitFolders(root);
	for (const change of topology.changes) if (change.kind === 'folder') finalFolders.add(change.path);
	for (const file of app.vault.getFiles()) {
		if (file.extension.toLowerCase() !== 'canvas') continue;
		const before = await app.vault.read(file);
		if (file.path === host.planningCanvas) {
			const data = parseCanvas(before, file.path);
			const snapshot = canvasSnapshot({ nodes: data.nodes ?? [], edges: data.edges ?? [] }, projectId, file.path);
			const final = restructurePlanningGraph(snapshot, { root: root.path, topology, identities, splitScene: sourcePath,
				hasChildFolder: path => [...finalFolders].some(folder => parentOf(folder) === path),
				allocate: key => key.startsWith('chapter-id') ? crypto.randomUUID() : host.newCanvasId() }, review);
			const after = { ...data, nodes: final.nodes.map(node => ({ ...node.data })), edges: final.edges.map(edge => ({ ...edge.data })) };
			if (JSON.stringify(after) !== JSON.stringify(data)) records.push({ kind: 'records', path: file.path, before: JSON.stringify(data), after: JSON.stringify(after) });
			continue;
		}
		if (!moves.some(move => before.includes(JSON.stringify(move.from).slice(1, -1)))) continue;
		const data = parseCanvas(before, file.path);
		let changed = false;
		const nodes = (data.nodes ?? []).map(node => {
			if (typeof node.file !== 'string') return node;
			const next = topology.activePath(node.file);
			if (next === node.file) return node;
			if (readSagaCanvasMetadata(node)?.kind === 'scene') throw new Error(`Resolve the Planning scene card in the unregistered Canvas ${file.path}.`);
			changed = true;
			return { ...node, file: next };
		});
		if (changed) records.push({ kind: 'records', path: file.path, before: JSON.stringify(data), after: JSON.stringify({ ...data, nodes }) });
	}
	const settingsBefore = Object.fromEntries(Object.keys(settingsChange.values).map(key => [key, (settings as unknown as Record<string, unknown>)[key]]));
	if (JSON.stringify(settingsBefore) !== JSON.stringify(settingsChange.values))
		records.push({ kind: 'records', path: SETTINGS_RECORD, before: JSON.stringify(settingsBefore), after: JSON.stringify(settingsChange.values) });

	// Structure: folders and guarded moves with the inventory each move carries at its turn.
	const steps: RestructuringStep[] = [];
	const entries = new Map<string, MoveEntry>();
	const loaded = new Set<string>();
	const load = async (path: string) => {
		const tree = await inspectMoveTree(host.basePath, path);
		if (!tree) throw new Error('The manuscript item is missing: ' + path);
		for (const entry of tree) {
			const full = path + entry.suffix;
			if (loaded.has(full)) continue;
			loaded.add(full);
			const indexed = app.vault.getAbstractFileByPath(full);
			if (!(entry.kind === 'file' ? indexed instanceof TFile : indexed instanceof TFolder))
				throw new Error(`Obsidian has not indexed ${full}. Move or remove it before restructuring.`);
			entries.set(full, { ...entry, suffix: '' });
		}
	};
	const created_ = new Set<string>();
	for (const change of topology.changes) {
		if (change.kind === 'folder') { steps.push({ kind: 'folder', path: change.path }); created_.add(change.path); continue; }
		if (change.kind !== 'move') continue;
		if (!entries.has(change.from)) {
			if ([...created_].some(path => configuredPathContains(path, change.from))) throw new Error('A new folder cannot be moved during restructuring.');
			await load(change.from);
		}
		const moving = [...entries].filter(([path]) => configuredPathContains(change.from, path));
		if (!moving.length) throw new Error('The move inventory is empty at ' + change.from);
		steps.push({ kind: 'move', from: change.from, to: change.to, entries: moving.map(([path, entry]) => ({ ...entry, suffix: path.slice(change.from.length) })) });
		for (const [path, entry] of moving) { entries.delete(path); entries.set(change.to + path.slice(change.from.length), entry); }
	}
	if (created) steps.push({ kind: 'document', path: created.path, before: null, after: created.content });
	for (const [path, change] of documents) steps.push({ kind: 'document', path: topology.physicalPath(path), before: change.before, after: change.after,
		...(topology.physicalPath(path) !== path ? { origin: path } : {}) });
	steps.push(...records);

	const count = selected.length;
	const operation: Operation = request.kind;
	const description = operation === 'merge-scenes' ? `${count} scenes merged into ${title(survivorItem)}`
		: operation === 'merge-chapters' ? `${count} chapters merged into ${title(survivorItem)}`
		: operation === 'split-scene' ? `${title(survivorItem)} split into two scenes`
		: `Chapter ${binder.kind === 'split-chapter' ? title(binder.chapter) : ''} split`;
	const confirm = operation === 'merge-scenes' ? `Merge ${count} scenes` : operation === 'merge-chapters' ? `Merge ${count} chapters`
		: operation === 'split-scene' ? 'Split scene' : 'Split chapter';
	const plan: RestructuringPlan = { version: 1, token: crypto.randomUUID(), projectId, root: root.path, seriesId: host.seriesId,
		operation, description, steps };
	const owned = [...new Set(steps.flatMap(step => step.kind === 'move' ? [step.from, step.to] : 'origin' in step && step.origin ? [step.path, step.origin] : [step.path]))]
		.filter(path => path !== SETTINGS_RECORD);
	const signature = JSON.stringify([review.items, steps.map(step => [step.kind, 'path' in step ? step.path : step.from + '>' + step.to])]);
	return { plan, impacts: review.items, review, owned, signature,
		focus: split ? finalDestination : topology.activePath(destinationPath),
		summary: description + (partialGoal ? '. Only some items had word goals; the combined goal sums those that did.' : ''),
		confirm };
}
