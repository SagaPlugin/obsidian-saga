import { Notice, setIcon, TFile, type App } from 'obsidian';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { compareBinderPaths } from '../../binder/binder-selection';
import { inheritingChapterNames } from '../planning-model';
import { readSagaCanvasMetadata, SAGA_SCENE_SUMMARY_PROPERTY, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import type { BeatAssignment, BeatEntry, BeatInventory } from './beat-inventory';
import type { PlotPointBeat, StoryStructureDefinition } from './planning-plot-structures';
import { beatColorProps } from './story-structure-presentation';

export function renderBeatGuidance(parent: HTMLElement, beat: PlotPointBeat, definition: StoryStructureDefinition,
	inventory: BeatInventory | null, collapsed: Set<string>, select: (beat: PlotPointBeat) => void): void {
	const block = (key: string, icon: string, title: string, fill: (body: HTMLElement) => void) => {
		const section = parent.createDiv('saga-bs-guidance');
		const toggle = section.createEl('button', { cls: 'saga-bs-guidance-header', attr: { type: 'button', 'aria-expanded': String(!collapsed.has(key)) } });
		setIcon(toggle.createSpan({ cls: 'saga-bs-guidance-icon', attr: { 'aria-hidden': 'true' } }), icon);
		toggle.createSpan({ cls: 'saga-bs-guidance-title', text: title });
		setIcon(toggle.createSpan({ cls: 'saga-bs-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
		section.toggleClass('is-collapsed', collapsed.has(key));
		toggle.addEventListener('click', () => {
			if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
			section.toggleClass('is-collapsed', collapsed.has(key));
			toggle.setAttr('aria-expanded', String(!collapsed.has(key)));
		});
		fill(section.createDiv('saga-bs-guidance-body'));
	};
	if (beat.purpose) block('purpose', 'target', 'Narrative purpose', body => body.createEl('p', { text: beat.purpose }));
	const questions = (items: readonly string[]) => (body: HTMLElement) => { const list = body.createEl('ul'); for (const item of items) list.createEl('li', { text: item }); };
	if (beat.development.length) block('questions', 'help-circle', 'Development questions', questions(beat.development));
	if (beat.review.length) block('review', 'clipboard-check', 'Review questions', questions(beat.review));
	const related = (beat.related ?? []).flatMap(ref => {
		const other = definition.points.find(point => point.subtype === ref.subtype);
		return other ? [{ other, reason: ref.reason }] : [];
	});
	if (related.length) block('related', 'link', `Related beats (${related.length})`, body => {
		for (const { other, reason } of related) {
			const row = body.createDiv('saga-bs-related');
			const chip = row.createEl('button', { cls: 'saga-bs-chip', attr: { type: 'button' } });
			chip.createSpan({ cls: 'saga-bs-diamond', attr: { 'aria-hidden': 'true' } }).setCssProps(beatColorProps(other));
			chip.createSpan({ text: `${other.index + 1}. ${other.label}` });
			chip.addEventListener('click', () => select(other));
			if (reason) row.createDiv({ cls: 'saga-bs-muted', text: reason.charAt(0).toUpperCase() + reason.slice(1) });
			const synopsis = inventory?.beats.find(entry => entry.beat.subtype === other.subtype)?.synopsis.trim();
			if (synopsis) row.createDiv({ cls: 'saga-bs-related-synopsis', text: synopsis });
		}
	});
}

interface AssignmentListOptions {
	app: App;
	root: string;
	snapshot: PlanningCanvasSnapshot | null;
	openScene: (path: string) => unknown;
	openChapter?: (path: string) => unknown;
	middleClick?: (button: HTMLButtonElement, path: string) => void;
	menu?: (row: HTMLElement, item: BeatAssignment, primary: boolean) => void;
}

function assignmentLink(row: HTMLElement, name: string, path: string, open: () => unknown): HTMLButtonElement {
	const button = row.createEl('button', { cls: 'saga-bs-assignment-name saga-bs-link', text: name, attr: { type: 'button', title: path } });
	button.addEventListener('click', () => { void Promise.resolve().then(open).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
	return button;
}

/**
 * Both views list the direct assignments in manuscript order, with each assigned Chapter's other scenes beneath it
 * (inherited, muted, naming the Chapter). Only the Beat Sheet supplies editing menus.
 */
export function renderBeatAssignments(parent: HTMLElement, entry: BeatEntry, options: AssignmentListOptions): void {
	const groups = new Map<string, { chapter: BeatAssignment | null; scenes: BeatAssignment[] }>();
	const chapterNames = new Map(entry.assignments.flatMap(item => item.kind === 'chapter' ? [[item.nodeId, stripBinderOrderPrefix(item.name)] as const] : []));
	const items = [...entry.assignments, ...entry.inherited].sort((a, b) => compareBinderPaths(a.path, b.path) || a.nodeId.localeCompare(b.nodeId));
	for (const item of items) {
		const folder = item.kind === 'chapter' ? item.path : item.path.split('/').slice(0, -1).join('/');
		const group = groups.get(folder) ?? { chapter: null, scenes: [] };
		if (item.kind === 'chapter') group.chapter = item; else group.scenes.push(item);
		groups.set(folder, group);
	}
	if (!groups.size) { parent.createDiv({ cls: 'saga-bs-muted', text: 'No scenes or chapters are assigned yet.' }); return; }
	for (const [folder, group] of groups) {
		const box = parent.createDiv('saga-bs-assignment-group');
		const heading = box.createDiv('saga-bs-assignment is-folder');
		// The Binder's own folder icon and names (without the ordering prefix).
		setIcon(heading.createSpan({ cls: 'node-icon is-folder-icon', attr: { 'aria-hidden': 'true' } }), 'folder');
		const folderName = (folder || '/') === options.root ? 'Manuscript' : stripBinderOrderPrefix(folder.split('/').pop() ?? folder);
		if (group.chapter && options.openChapter) {
			const chapter = group.chapter;
			assignmentLink(heading, folderName, chapter.path, () => options.openChapter?.(chapter.path));
		} else heading.createSpan({ cls: 'saga-bs-assignment-name', text: folderName });
		if (group.chapter) {
			const chapter = group.chapter;
			heading.addClass('is-assigned');
			heading.createSpan({ cls: 'saga-story-pill', text: 'Whole chapter' });
			const node = options.snapshot?.nodes.find(item => item.id === chapter.nodeId);
			const marker = node && readSagaCanvasMetadata(node.data);
			const summary = marker?.kind === 'chapter-group' && marker.summary?.trim();
			if (summary) box.createDiv({ cls: 'saga-bs-assignment-summary', text: summary });
			options.menu?.(heading, chapter, false);
		}
		for (const scene of group.scenes) {
			const row = box.createDiv('saga-bs-assignment is-scene');
			setIcon(row.createSpan({ cls: 'node-icon', attr: { 'aria-hidden': 'true' } }), 'file-text');
			const open = assignmentLink(row, stripBinderOrderPrefix(scene.name), scene.path, () => options.openScene(scene.path));
			options.middleClick?.(open, scene.path);
			if (scene.via) {
				row.addClass('is-inherited');
				const from = inheritingChapterNames(scene.via.map(id => ({ id, name: chapterNames.get(id) ?? '' })).filter(chapter => chapter.name));
				if (from) open.setAttribute('title', `From ${from} · ${scene.path}`);
			}
			const primary = entry.primary?.status === 'valid' && entry.primary.assignment?.nodeId === scene.nodeId;
			if (primary) row.createSpan({ cls: 'saga-story-pill is-active', text: 'Primary' });
			const file = options.app.vault.getAbstractFileByPath(scene.path);
			const value: unknown = file instanceof TFile ? options.app.metadataCache.getFileCache(file)?.frontmatter?.[SAGA_SCENE_SUMMARY_PROPERTY] : undefined;
			if (typeof value === 'string' && value.trim()) box.createDiv({ cls: 'saga-bs-assignment-summary is-scene', text: value.trim() });
			options.menu?.(row, scene, primary);
		}
	}
}

/**
 * One manuscript Scene as the Beat Sheet's manuscript section lists it: the Chapter folder under its Binder name
 * (`Manuscript` at the root), the Scene beneath it as a link, then the Scene summary. `book` names another Series member.
 */
export function renderManuscriptScene(parent: HTMLElement, options: { app: App; root: string; path: string; openScene: (path: string) => unknown; book?: string }): void {
	const { app, root, path } = options, folder = path.split('/').slice(0, -1).join('/');
	const box = parent.createDiv('saga-bs-assignment-group');
	const heading = box.createDiv('saga-bs-assignment is-folder');
	setIcon(heading.createSpan({ cls: 'node-icon is-folder-icon', attr: { 'aria-hidden': 'true' } }), 'folder');
	heading.createSpan({ cls: 'saga-bs-assignment-name', text: (folder || '/') === root ? 'Manuscript' : stripBinderOrderPrefix(folder.split('/').pop() ?? folder) });
	if (options.book) heading.createSpan({ cls: 'saga-bs-muted', text: options.book });
	const row = box.createDiv('saga-bs-assignment is-scene');
	setIcon(row.createSpan({ cls: 'node-icon', attr: { 'aria-hidden': 'true' } }), 'file-text');
	assignmentLink(row, stripBinderOrderPrefix(path.split('/').pop()?.replace(/\.md$/iu, '') ?? path), path, () => options.openScene(path));
	const file = app.vault.getAbstractFileByPath(path);
	const value: unknown = file instanceof TFile ? app.metadataCache.getFileCache(file)?.frontmatter?.[SAGA_SCENE_SUMMARY_PROPERTY] : undefined;
	if (typeof value === 'string' && value.trim()) box.createDiv({ cls: 'saga-bs-assignment-summary is-scene', text: value.trim() });
}
