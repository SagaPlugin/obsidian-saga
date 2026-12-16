import { Modal, Notice, Setting, TFile, TFolder, setIcon, type ButtonComponent } from 'obsidian';
import type SagaPlugin from '../../main';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { actionButton } from '../../shared/action-button';
import { bindSearchDropdown, type SearchDropdownBinding, type SearchDropdownIndicator } from '../../shared/search-dropdown';
import { manuscriptScenePaths } from '../../timeline/events/timeline-event';
import { timelineEventFiles, timelineSourceMembers } from '../../timeline/timeline-chronology-source';
import { parseTimelineLink } from '../../timeline/timeline-view-model';
import { timelineEventCharacters } from '../../timeline/events/timeline-event-edit';
import { SCENE_FIELDS } from '../scenes/planning-scene-fields';
import { activeLearnerRules, eligibleKnowledgeLore, type KnowledgeLoreRole, type KnowledgeTarget } from './knowledge-authority';
import { requireKnowledge, type KnowledgeItem, type KnowledgeOwner, type LoreReference } from './knowledge-model';
import type { KnowledgeSnapshot } from './knowledge-storage';

export function issue(error: unknown) { return error instanceof Error ? error.message : String(error); }
/** A contextual action of the flat family; `accent` marks the one contextual primary of its card or object. */
export function command(parent: HTMLElement, label: string, run: () => void | Promise<unknown>, icon?: string, accent = false) {
	const button = actionButton(parent, { text: label, icon, accent });
	button.addEventListener('click', event => { event.stopPropagation(); void Promise.resolve().then(run).catch(error => new Notice(issue(error))); });
	return button;
}
function guarded(run: () => void | Promise<unknown>) { void Promise.resolve().then(run).catch(error => new Notice(issue(error))); }
/** A navigable reference shown as an accent text link (a linked Event, Scene or item), never as an action button. */
export function textLink(parent: HTMLElement, label: string, run: () => void | Promise<unknown>, title?: string) {
	const link = parent.createEl('button', { cls: 'saga-knowledge-link', text: label, attr: { type: 'button', ...(title ? { title } : {}) } });
	link.addEventListener('click', event => { event.stopPropagation(); guarded(run); });
	return link;
}
export interface PillOptions { title?: string; open?: () => void | Promise<unknown>; unresolved?: boolean; dot?: boolean; color?: string | null }
/**
 * An entity pill in Event Details' shell (style guide §8): the name (navigable when `open` is given and it resolves),
 * then separate quiet controls added with `pillControl`. Unresolved references are dashed; a storyline keeps its dot.
 */
export function entityPill(parent: HTMLElement, name: string, options: PillOptions = {}) {
	const pill = parent.createDiv({ cls: 'saga-ted-pill saga-knowledge-pill' + (options.unresolved ? ' is-unresolved' : ''), attr: { title: options.title ?? name } });
	if (options.dot) {
		const dot = pill.createSpan({ cls: 'saga-ted-storyline-dot' + (options.color ? '' : ' is-uncolored'), attr: { 'aria-hidden': 'true' } });
		if (options.color) dot.setCssProps({ '--saga-ted-color': options.color });
	}
	const open = options.open;
	if (open && !options.unresolved) pill.createEl('button', { cls: 'saga-ted-pill-target', text: name, attr: { type: 'button' } }).addEventListener('click', () => guarded(open));
	else pill.createSpan({ cls: 'saga-ted-pill-target', text: name });
	return pill;
}
/** A quiet icon utility of an inspector section (style guide §6): 30 px, muted, labelled by its tooltip. */
export function quietIcon(parent: HTMLElement, icon: string, label: string, run: () => void | Promise<unknown>) {
	const button = parent.createEl('button', { cls: 'clickable-icon saga-knowledge-icon', attr: { type: 'button', 'aria-label': label, title: label } });
	setIcon(button, icon);
	button.addEventListener('click', event => { event.stopPropagation(); guarded(run); });
	return button;
}
/** A quiet icon control inside an entity pill: `x` to detach, `pencil` to edit. */
export function pillControl(pill: HTMLElement, icon: string, label: string, run: () => void | Promise<unknown>) {
	const button = pill.createEl('button', { cls: 'clickable-icon saga-ted-icon-button', attr: { type: 'button', 'aria-label': label, title: label } });
	setIcon(button, icon);
	button.addEventListener('click', event => { event.stopPropagation(); guarded(run); });
	return button;
}
export interface KnowledgeChoice { title: string; path: string; detail?: string; indicator?: SearchDropdownIndicator }
export function chooser<T extends KnowledgeChoice>(parent: HTMLElement, label: string, choices: () => readonly T[], select: (candidate: T) => void) {
	const input = parent.createEl('input', { type: 'search', attr: { placeholder: label, 'aria-label': label } });
	return bindSearchDropdown(parent, input, 'knowledge-' + crypto.randomUUID(), choices, candidate => {input.value = ''; select(candidate);}, undefined, true, false);
}
export function openKnowledgeNote(plugin:SagaPlugin,path:string) {
	const file=plugin.app.vault.getAbstractFileByPath(path);
	requireKnowledge(file instanceof TFile,'This note is unavailable. Refresh Knowledge and review its reference.');
	return plugin.app.workspace.getLeaf(false).openFile(file);
}
export function suggestedLearners(plugin:SagaPlugin,target?:KnowledgeTarget):string[] {
	if (!target) return [];
	const fm: Record<string,unknown> = plugin.app.metadataCache.getFileCache(target.file)?.frontmatter ?? {};
	const characters = fm[SCENE_FIELDS.characters];
	const values = target.kind==='event' ? timelineEventCharacters(fm) : [fm[SCENE_FIELDS.pov], ...Array.isArray(characters) ? characters as unknown[] : [characters]];
	return values.flatMap(value => {
		const link=parseTimelineLink(value), file=link && plugin.app.metadataCache.getFirstLinkpathDest(link.target,target.file.path);
		return file ? [file.path] : [];
	});
}
export function titleOf(path: string) { return stripBinderOrderPrefix(path.split('/').pop()!.replace(/\.md$/iu, '')); }
/** The owner's Events or manuscript Scenes as anchor choices (Knowledge and Lore relationships). Reads no file. */
export function targetChoices(plugin: SagaPlugin, owner: KnowledgeOwner, kind: KnowledgeTarget['kind']) {
	return timelineSourceMembers(plugin.settings, owner).flatMap(project => {
		let files: TFile[] = [];
		if (kind === 'scene' && project.manuscriptRoot) {
			files = manuscriptScenePaths(plugin.app, project.manuscriptRoot).map(path => plugin.app.vault.getAbstractFileByPath(path)).filter((f): f is TFile => f instanceof TFile);
		} else if (kind === 'event') {
			const scope = plugin.getEffectiveTimelineScope(project.id);
			const folder = scope.status === 'ready' && plugin.app.vault.getAbstractFileByPath(scope.folder + '/Events');
			if (folder instanceof TFolder) files = timelineEventFiles(folder);
		}
		return files.map(file => ({ title: kind === 'scene' ? titleOf(file.path) : file.basename, path: file.path, detail: project.name + ' · ' + file.path, file, projectId: project.id, kind }));
	});
}
export function replaceItem(snapshot: KnowledgeSnapshot, next: KnowledgeItem) {
	return snapshot.items.some(item => item.id === next.id) ? snapshot.items.map(item => item.id === next.id ? next : item) : [...snapshot.items, next];
}
export interface KnowledgeContext {
	plugin: SagaPlugin; snapshot: KnowledgeSnapshot; current: () => boolean;
	target?: KnowledgeTarget; scene?: KnowledgeTarget; suggested?: readonly string[];
	anchorPath?: (item: KnowledgeItem, groupId?: string) => string | null;
}
/** A Knowledge authoring dialog. Composes a native `Modal` (as the storyline editors do) rather than extending it,
 * so modules that Plot and Event Details import define no Obsidian subclass at load time. */
export class KnowledgeForm {
	readonly bindings: SearchDropdownBinding[] = [];
	readonly contentEl: HTMLElement;
	private readonly modal: Modal;
	private alive = true;
	private saving = false;
	constructor(readonly ctx: KnowledgeContext, title: string) {
		this.modal = new Modal(ctx.plugin.app);
		this.modal.titleEl.setText(title); this.modal.modalEl.addClass('saga-knowledge-form');
		this.contentEl = this.modal.contentEl;
		this.modal.onClose = () => { this.alive = false; this.clearFields(); };
	}
	open() { this.modal.open(); }
	close() { this.modal.close(); }
	current = () => this.alive && this.ctx.current() && this.ctx.plugin.settings.activeProjectId === this.ctx.snapshot.projectId;
	clearFields() { this.bindings.splice(0).forEach(binding => binding.dispose()); this.contentEl.empty(); }
	pick<T extends KnowledgeChoice>(parent: HTMLElement, label: string, choices: () => readonly T[], select: (candidate: T) => void) {
		this.bindings.push(chooser(parent, label, choices, select));
	}
	/**
	 * Add timeline event's single-select (as its Location): the choice fills the field itself and a quiet `x` clears
	 * it; editing the text away from the choice clears it too. `set` shows a choice made elsewhere.
	 */
	single<T extends KnowledgeChoice>(parent: HTMLElement, label: string, choices: () => readonly T[], chosen: string, select: (candidate: T) => void, clear: () => void) {
		const control = parent.createDiv('saga-timeline-event-lore-control saga-timeline-event-single');
		const field = control.createDiv('saga-timeline-event-single-field');
		const input = field.createEl('input', { cls: 'saga-timeline-event-search', type: 'search', attr: { placeholder: label, 'aria-label': label, autocomplete: 'off' } });
		const reset = field.createEl('button', { cls: 'clickable-icon saga-timeline-event-icon', attr: { type: 'button', 'aria-label': 'Clear ' + label.toLowerCase(), title: 'Clear ' + label.toLowerCase() } });
		setIcon(reset, 'x');
		let current = chosen;
		const show = (title: string) => { current = title; input.value = title; reset.hidden = !title; };
		show(chosen);
		reset.addEventListener('click', () => { show(''); clear(); input.focus(); });
		// Escape closes an open result list first rather than the whole dialog.
		input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation(); });
		input.addEventListener('input', () => { if (current && input.value !== current) { current = ''; reset.hidden = true; clear(); } });
		this.bindings.push(bindSearchDropdown(control, input, 'knowledge-' + crypto.randomUUID(), choices, candidate => { show(candidate.title); select(candidate); }, undefined, true, false));
		return { set: show };
	}
	/**
	 * Lore pills over a search. `known` marks a candidate with what it already records (a learner who already knows
	 * the item), like the mention marker elsewhere; it never changes the order.
	 */
	lore(parent: HTMLElement, refs: LoreReference[], characters: boolean, project: () => string | undefined, added?: () => void, target?: () => KnowledgeTarget | undefined,
		known?: (path: string) => string | undefined, accept?: (path: string) => KnowledgeLoreRole | false) {
		const { plugin, snapshot, suggested } = this.ctx;
		// Learners chosen here start new records: a new learner needs an enabled learner type; `accept` can instead offer
		// a recorded learner (learning again, forgetting) or leave a note out.
		const roleOf = (path: string): KnowledgeLoreRole | false => accept ? accept(path) : characters ? 'learner' : 'lore';
		const pills = parent.createDiv('saga-knowledge-pills');
		const draw = () => {
			pills.empty();
			for (const ref of refs) {
				const name = plugin.loreIndex.get(ref.path)?.title ?? ref.path;
				// The dialog stays in place: its pills name their notes without navigating away.
				const role = roleOf(ref.path);
				const pill = entityPill(pills, name, { title: ref.path, unresolved: !role || !eligibleKnowledgeLore(plugin, snapshot.scope.owner, ref, role, project()) });
				pillControl(pill, 'x', 'Remove ' + name, () => { refs.splice(refs.indexOf(ref), 1); draw(); added?.(); });
			}
		};
		draw();
		this.pick(parent, characters ? 'Search learners' : 'Search Lore', () => {
			const relevant = new Set([...(suggested ?? []), ...suggestedLearners(plugin,target?.())]), rules = activeLearnerRules(plugin);
			return plugin.loreIndex.all()
			.filter(note => { const role = !refs.some(ref => ref.path === note.path) && roleOf(note.path); return !!role && eligibleKnowledgeLore(plugin, snapshot.scope.owner, {path: note.path}, role, project(), rules); })
			.sort((a,b) => Number(relevant.has(b.path)) - Number(relevant.has(a.path)) || a.title.localeCompare(b.title))
			.map(note => { const label = known?.(note.path); return label ? { ...note, indicator: { icon: 'book-key', label } } : note; });
		}, note => {
				refs.push({path: note.path}); draw(); added?.();
			});
	}
	/** The footer: Cancel and the labelled save. Returns a relabel for a dialog whose choice names its save. */
	footer(label: string, save: () => Promise<unknown>): (label: string) => void {
		const status = this.contentEl.createDiv({cls:'saga-knowledge-issue', attr:{role:'status'}});
		let cta: ButtonComponent | undefined;
		new Setting(this.contentEl).addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(b => (cta = b).setCta().setButtonText(label).onClick(async () => {
				if (this.saving) return;
				this.saving = true; this.contentEl.inert = true;
				try { requireKnowledge(this.current(), 'The active project or panel target changed. Reopen this draft in its original context.'); await save(); this.close(); }
				catch (error) { status.setText(issue(error)); }
				finally { this.saving = false; this.contentEl.inert = false; }
			}));
		return text => { cta?.setButtonText(text); };
	}
}

