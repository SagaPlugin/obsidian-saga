import { createHash } from 'node:crypto';
import { nextBinderOrderPrefix, planBinderRename } from '../binder/binder-items';
import { normalizeConfiguredRoot } from '../core/projects';
import { sceneChapterFolder } from '../planning/scenes/planning-chapter-sync';
import { SCENE_FIELDS } from '../planning/scenes/planning-scene-fields';
import { newSceneId, SAGA_SCENE_ID_PROPERTY } from '../planning/scenes/planning-scene-identity';
import { validMarkdownTitle } from '../shared/safe-file-create';
import { validDateKey, type WritingOwner } from '../writing-history/writing-history';
import { reviewHistory, type HistoryReviewAuthority } from './scrivener-history';
import { convertScrivenerRtf, rtfPlainText } from './scrivener-rtf';
import type { RtfCommentAnchor } from './scrivener-markdown';
import { ScrivenerSource, COMMENTS_LIMIT, INDEX_LIMIT, RTF_LIMIT, SYNOPSIS_LIMIT } from './scrivener-source';
import { onlyChild, readXml, type SourceElement } from './scrivener-xml';

export interface ReviewTarget {
	manuscriptRoot: string;
	owner: WritingOwner;
	today: string;
	history: HistoryReviewAuthority;
}
interface BinderSource { uuid: string; title: string; type: string }
/** A Scrivener linked comment, anchored to `text` at `from`–`to` of the complete scene file (frontmatter included). */
export interface ProposedComment { from: number; to: number; text: string; body: string }
interface ProposedScene extends BinderSource {
	path: string;
	sceneId: string;
	summary: string;
	/** Complete file including frontmatter. Null means required source content could not be established. */
	markdown: string | null;
	comments: ProposedComment[];
	/** Highlighted passages in the body. */
	highlights: number;
	/** The Scrivener status name, imported as the Saga Binder status of the same name. */
	status?: string;
}
interface ProposedFolder extends BinderSource { path: string; synopsis: string; chapterCandidate: boolean; status?: string }
interface Diagnostic extends BinderSource { message: string }
interface SourceComment { body: string; footnote: boolean }
/** Item files that carry nothing beyond what the import reads: Scrivener's style sidecars. */
const ignoredFiles = new Set(['content.rtf', 'synopsis.txt', 'content.comments', 'content.styles', 'notes.styles']);
const deviceName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;

function orderedName(item: BinderSource, lastSibling: string, scene: boolean): string {
	let title = item.title.normalize('NFC').replace(/[\\/:|]+/gu, ' - ').replace(/[<>*?"#[\]^]/gu, '')
		.replace(/\p{Cc}/gu, ' ').replace(/\s+/gu, ' ').trim();
	if (scene) title = title.replace(/(?:\.md)+$/iu, '');
	title = title.replace(/^[. ]+|[. ]+$/gu, '');
	title = [...title].slice(0, 100).join('').replace(/[. ]+$/gu, '') || 'Untitled';
	if (deviceName.test(title)) title = '_' + title;
	const validation = planBinderRename('00_Untitled', '00_Untitled', !scene, scene ? 'md' : undefined, title, []);
	if (validation.kind === 'error') throw new Error(validation.message);
	// Generated siblings are consecutive. The previous sibling alone carries the highest prefix.
	return nextBinderOrderPrefix(lastSibling ? [lastSibling] : []) + '_' + title + (scene ? '.md' : '');
}

function binderChildren(node: SourceElement): SourceElement[] {
	if (node.children.some(child => child.name === 'BinderItem')) throw new Error('Misplaced BinderItem outside Children.');
	const children = onlyChild(node, 'Children')?.children ?? [];
	if (children.some(child => child.name !== 'BinderItem')) throw new Error('Unexpected element in Binder Children.');
	return children;
}

function description(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/** Linked comments of one document. Unreadable comments never block its text; they are reported as not imported. */
async function readComments(source: ScrivenerSource, item: BinderSource, name: string, warnings: Diagnostic[]): Promise<Map<string, SourceComment>> {
	const comments = new Map<string, SourceComment>();
	try {
		const root = readXml(await source.read(['Files', 'Data', item.uuid, name], COMMENTS_LIMIT), 'Comments');
		for (const entry of root.children) {
			const id = entry.attributes.ID?.toUpperCase() ?? '';
			if (entry.name !== 'Comment' || !/^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/u.test(id) || comments.has(id)) throw new Error('Unexpected comment entry.');
			// The body is RTF in CDATA. RTF is 7-bit text; any wider character means an encoding Saga cannot read.
			if (Array.from(entry.text).some(character => character.codePointAt(0)! > 0xff)) throw new Error('Unexpected comment encoding.');
			comments.set(id, { body: rtfPlainText(Buffer.from(entry.text, 'latin1')), footnote: /^yes$/iu.test(entry.attributes.Footnote ?? '') });
		}
	} catch { warnings.push({ ...item, message: 'Comments could not be read and were not imported.' }); comments.clear(); }
	return comments;
}

async function readItem(source: ScrivenerSource, item: BinderSource, inlineSynopsis: string, warnings: Diagnostic[], blockers: Diagnostic[]) {
	let files: string[] = [], body: string | null = null, synopsis = inlineSynopsis;
	let anchors: RtfCommentAnchor[] = [], highlights = 0;
	const data = ['Files', 'Data', item.uuid];
	try {
		files = await source.itemFiles(item.uuid);
		const bodyFile = files.find(name => name.toLowerCase() === 'content.rtf');
		if (bodyFile) {
			const converted = convertScrivenerRtf(await source.read([...data, bodyFile], RTF_LIMIT));
			body = converted.markdown;
			anchors = converted.anchors;
			highlights = converted.highlights;
			for (const message of converted.warnings) warnings.push({ ...item, message });
		} else if (item.type === 'Text' || files.some(name => /^content\./iu.test(name))) {
			throw new Error('Missing content.rtf; manuscript text cannot be verified.');
		}
	} catch (error) { blockers.push({ ...item, message: description(error) }); }
	const commentFile = files.find(name => name.toLowerCase() === 'content.comments');
	const sourceComments = commentFile ? await readComments(source, item, commentFile, warnings) : new Map<string, SourceComment>();
	const comments: Omit<ProposedComment, 'text'>[] = [];
	if (body !== null) {
		for (const anchor of anchors) {
			const comment = sourceComments.get(anchor.id);
			sourceComments.delete(anchor.id);
			if (comment?.footnote) warnings.push({ ...item, message: 'A footnote was not imported; the text it belongs to was kept.' });
			else if (!comment) warnings.push({ ...item, message: 'A comment anchor had no comment text; the anchored text was kept without a comment.' });
			else comments.push({ from: anchor.from, to: anchor.to, body: comment.body });
		}
		for (const comment of sourceComments.values()) warnings.push({ ...item, message: comment.footnote
			? 'A footnote without text in the document was not imported.' : 'A comment without anchored text in the document was not imported.' });
	}
	const synopsisFile = files.find(name => name.toLowerCase() === 'synopsis.txt');
	if (synopsisFile) {
		try {
			const bytes = await source.read([...data, synopsisFile], SYNOPSIS_LIMIT);
			const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/gu, '\n');
			if (synopsis && synopsis !== value) throw new Error('Conflicting inline and file synopses.');
			synopsis = value;
		} catch (error) { blockers.push({ ...item, message: 'Synopsis: ' + description(error) }); }
	}
	for (const name of files) {
		const lower = name.toLowerCase();
		if (lower === 'notes.rtf') warnings.push({ ...item, message: 'Document notes were not imported.' });
		else if (!ignoredFiles.has(lower)) warnings.push({ ...item, message: 'An attached file was not imported: ' + name });
	}
	return { body, synopsis, comments, highlights };
}

/**
 * Identifies what an import would write, not the bytes it was read from: Scrivener rewrites times, cursor positions and
 * settings on every save, and other programs touch files, without changing any of it. Scene IDs are new on each read;
 * their length is fixed, so comment offsets still compare.
 */
function importedContent(folders: readonly ProposedFolder[], scenes: readonly ProposedScene[]): string {
	return createHash('sha256').update(JSON.stringify([
		folders.map(folder => [folder.path, folder.synopsis, folder.status ?? '']),
		scenes.map(scene => [scene.path, scene.markdown?.replace(scene.sceneId, '') ?? null, scene.status ?? '',
			scene.comments.map(comment => [comment.from, comment.to, comment.body])]),
	])).digest('hex');
}

/** A rehearsal has no vault adapter, writer, Canvas or editor. The caller supplies a snapshot of the intended book. */
export async function proposeScrivenerImport(selection: string, target: ReviewTarget) {
	const root = target.manuscriptRoot;
	if (normalizeConfiguredRoot(root) !== root || (root !== '/' && !root.split('/').every(name => validMarkdownTitle(name)
		&& !name.startsWith('.') && !deviceName.test(name)))) throw new Error('Expected a safe, vault-relative manuscript folder.');
	if (!target.owner.projectId || !validDateKey(target.today)) throw new Error('Missing book identity or invalid review date.');
	const source = await ScrivenerSource.open(selection);
	const index = readXml(await source.read([source.indexName], INDEX_LIMIT), 'ScrivenerProject');
	if (index.attributes.Version !== '2.0') throw new Error('Unsupported Scrivener project format. Expected Scrivener 3 (Version 2.0).');
	const binder = onlyChild(index, 'Binder');
	const drafts = binder?.children.filter(node => node.name === 'BinderItem' && node.attributes.Type === 'DraftFolder');
	if (drafts?.length !== 1) throw new Error('Expected exactly one top-level DraftFolder.');

	const scenes: ProposedScene[] = [], folders: ProposedFolder[] = [], skipped: Diagnostic[] = [], warnings: Diagnostic[] = [], blockers: Diagnostic[] = [];
	const names = (settings: string, list: string, entry: string) => new Map((onlyChild(onlyChild(index, settings) ?? index, list)?.children ?? [])
		.filter(child => child.name === entry && child.attributes.ID && child.text.trim()).map(child => [child.attributes.ID!, child.text.trim().slice(0, 100)]));
	const statuses = names('StatusSettings', 'StatusItems', 'Status'), labels = names('LabelSettings', 'Labels', 'Label');
	const ids = new Set<string>(), sceneIds = new Set<string>();
	const paths = new Set<string>(), lastSibling = new Map<string, string>(), parentsWithFolders = new Set<string>();
	function nextPath(parent: string, item: BinderSource, scene: boolean): string {
		const name = orderedName(item, lastSibling.get(parent) ?? '', scene);
		const path = parent === '/' ? name : parent + '/' + name;
		if (path.length > 32000 || paths.has(path.toLowerCase())) throw new Error('Unsafe or conflicting destination: ' + path);
		lastSibling.set(parent, name); paths.add(path.toLowerCase());
		return path;
	}
	function addScene(parent: string, item: BinderSource, body: string | null, summary: string,
		bodyComments: Omit<ProposedComment, 'text'>[], highlights: number, status: string | undefined) {
		const sceneId = newSceneId();
		if (sceneIds.has(sceneId)) throw new Error('Duplicate Saga scene identity.');
		sceneIds.add(sceneId);
		const frontmatter = '---\n' + SAGA_SCENE_ID_PROPERTY + ': ' + sceneId + '\n' + SCENE_FIELDS.summary + ': ' + JSON.stringify(summary) + '\n---\n';
		const markdown = body === null ? null : frontmatter + body;
		const comments: ProposedComment[] = [];
		for (const comment of markdown === null ? [] : bodyComments) {
			const from = frontmatter.length + comment.from, to = frontmatter.length + comment.to, text = markdown!.slice(from, to);
			if (text.trim()) comments.push({ from, to, text, body: comment.body });
			else warnings.push({ ...item, message: 'A comment on empty text was not imported.' });
		}
		scenes.push({ ...item, path: nextPath(parent, item, true), sceneId, summary, markdown, comments, highlights, ...(status ? { status } : {}) });
	}
	/** A set Scrivener status becomes the Binder status of the same name. Labels, keywords and custom metadata are reported. */
	function metadataOf(node: SourceElement, item: BinderSource): string | undefined {
		const metadata = onlyChild(node, 'MetaData');
		const value = (name: string) => metadata && onlyChild(metadata, name)?.text.trim();
		const statusId = value('StatusID'), labelId = value('LabelID');
		if (labelId && labelId !== '-1') warnings.push({ ...item, message: `The label “${labels.get(labelId) ?? labelId}” was not imported.` });
		if ((onlyChild(node, 'Keywords')?.children.length ?? 0) > 0) warnings.push({ ...item, message: 'Keywords were not imported.' });
		if ((metadata && onlyChild(metadata, 'CustomMetaData')?.children.length || 0) > 0) warnings.push({ ...item, message: 'Custom metadata was not imported.' });
		if (!statusId || statusId === '-1') return undefined;
		const status = statuses.get(statusId);
		if (!status) warnings.push({ ...item, message: 'A status missing from the project’s status list was not imported.' });
		return status;
	}

	async function visit(node: SourceElement, parent: string, isDraft = false, excludedBranch = '') {
		const uuid = node.attributes.UUID ?? '', type = node.attributes.Type ?? '';
		if (!type) throw new Error('Missing Binder item type.');
		const title = onlyChild(node, 'Title')?.text.trim() ?? '';
		if (title.length > 4096) throw new Error('Binder title exceeds the supported length.');
		const item = { uuid, type, title };
		if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(uuid) || ids.has(uuid.toLowerCase())) {
			throw new Error('Invalid or duplicate Binder UUID for ' + title);
		}
		ids.add(uuid.toLowerCase());
		if (ids.size > 12000) throw new Error('Too many Draft items.');
		const children = binderChildren(node);
		if (!excludedBranch && (type === 'TrashFolder' || type === 'ResearchFolder')) excludedBranch = type;
		if (excludedBranch) {
			skipped.push({ ...item, message: 'Inside the Draft’s ' + (excludedBranch === 'TrashFolder' ? 'Trash' : 'Research') + ' folder; not imported.' });
			for (const child of children) await visit(child, parent, false, excludedBranch);
			return;
		}
		const supported = isDraft || type === 'Folder' || type === 'Text';
		if (!supported) {
			skipped.push({ ...item, message: (type === 'PDF' ? 'A PDF' : type === 'Image' ? 'An image' : type === 'WebArchive' ? 'A web page' : 'A ' + type)
				+ ' document cannot become a scene and was not imported.' });
			if (!children.length) return;
			// Keep the enclosing position and all eligible descendants of a non-text container.
		}
		if (!title) warnings.push({ ...item, message: 'Missing title; using Untitled.' });
		const status = supported ? metadataOf(node, item) : undefined;

		const container = isDraft || type === 'Folder' || children.length > 0;
		const path = isDraft ? root : container ? nextPath(parent, item, false) : parent;
		const { body, synopsis, comments, highlights } = supported ? await readItem(source, item, onlyChild(node, 'Synopsis')?.text ?? '', warnings, blockers)
			: { body: null, synopsis: '', comments: [], highlights: 0 };
		if (!container) { addScene(parent, item, body, synopsis, comments, highlights, status); return; }
		// A container's status belongs to its folder; its own prose scene inherits it there, as Binder statuses do.
		const folder: ProposedFolder = { ...item, path, synopsis: type === 'Text' ? '' : synopsis, chapterCandidate: false, ...(status && !isDraft ? { status } : {}) };
		if (!isDraft) { folders.push(folder); parentsWithFolders.add(parent); }
		if (type === 'Text' || body) addScene(path, item, body, type === 'Text' ? synopsis : '', comments, highlights, undefined);
		for (const child of children) await visit(child, path);
	}
	await visit(drafts[0]!, root, true);
	const sceneParents = new Set(scenes.map(scene => sceneChapterFolder(root, scene.path)));
	for (const folder of folders) folder.chapterCandidate = sceneParents.has(folder.path) && !parentsWithFolders.has(folder.path);
	const history = await reviewHistory(source, target.owner, target.today, target.history);
	return { source: source.directory, fingerprint: importedContent(folders, scenes), manuscriptRoot: root, folders, scenes, skipped, warnings, blockers, history };
}

export type ScrivenerProposal = Awaited<ReturnType<typeof proposeScrivenerImport>>;
