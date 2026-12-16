import { ItemView, Notice, WorkspaceLeaf, setIcon } from 'obsidian';
import type { ViewStateResult } from 'obsidian';
import SagaPlugin from '../main';
import {
	VIEW_TYPE_ECHO_FINDER,
	VIEW_TYPE_COMMENTS,
	VIEW_TYPE_DICTIONARY,
	VIEW_TYPE_THESAURUS,
	VIEW_TYPE_INTERNAL_LINKS,
} from '../main';
import { echoWordOccurrences, phraseOccurrences, type EchoMode, type ProseFilter } from '../analysis/editorial-analysis';
import { editorialNumber, echoPhraseRange } from '../analysis/editorial-settings';
import { filterHelp, PROSE_FILTERS, expandableCard, isProseFilter, panelHeader, quietIcon, renderOccurrences, restoreScroll, segmentedControl } from './editorial-view';
import { occurrenceLocation } from '../analysis/analysis-navigation';
import { createInfoIcon } from '../shared/setting-info';
import { isSafeLookupUrl, type LookupKind } from '../manuscript/editor/writing-surface-actions';
import { COMMENT_COLORS, commentColorClass, isCommentColor, type CommentColor, type CommentEntry } from '../manuscript/editor/comments';
import { isDomInstance } from '../shared/dom-instance';
import { actionButton } from '../shared/action-button';
import { confirmAction } from '../shared/confirm-action';
import {
	activeLinkGroups,
	excludedOccurrences,
	exclusionContextParts,
	internalLinkIssues,
	occurrenceContextParts,
	sameOccurrence,
	showInternalLinkError,
	type ContextParts,
	type InternalLinksMode,
	type LinkOccurrenceLocator,
} from '../lore/linking/internal-links';
import { LINK_FORMAT_LOCATION, linkFormatState, onLinkFormatChange, requestFullPathLinkFormat } from '../lore/linking/obsidian-links';

const INTERNAL_LINKS_TABS: readonly { id: InternalLinksMode; label: string }[] = [
	{ id: 'active', label: 'Active links' }, { id: 'issues', label: 'Issues' }, { id: 'excluded', label: 'Kept unlinked' },
];

interface LookupPanelState {
	url: string;
	query: string;
}

abstract class LookupPanelView extends ItemView {
	private state: LookupPanelState | null = null;

	constructor(leaf: WorkspaceLeaf, protected plugin: SagaPlugin, private kind: LookupKind) {
		super(leaf);
	}

	getDisplayText(): string { return this.kind === 'dictionary' ? 'Dictionary' : 'Thesaurus'; }
	getIcon(): string { return this.kind === 'dictionary' ? 'book-open' : 'book-copy'; }
	getState(): Record<string, unknown> { return {}; }

	async setState(state: unknown, _result: ViewStateResult): Promise<void> {
		this.state = this.readState(state);
		this.renderView();
	}

	async onOpen(): Promise<void> {
		this.plugin.participatingPanelOpened(this.kind);
		this.renderView();
	}

	async onClose(): Promise<void> {
		this.state = null;
		this.plugin.participatingPanelClosed(this.kind);
	}

	private readState(value: unknown): LookupPanelState | null {
		if (!value || typeof value !== 'object') return null;
		const state = value as Record<string, unknown>;
		return typeof state.url === 'string' && isSafeLookupUrl(state.url) && typeof state.query === 'string'
			? { url: state.url, query: state.query }
			: null;
	}

	private renderView(): void {
		const container = this.contentEl;
		container.empty();
		container.addClass('wa-lookup-panel');
		const title = this.getDisplayText();
		const header = container.createDiv('wa-panel-header wa-lookup-header');
		header.createEl('h3', { text: title });
		if (!this.state) {
			container.createEl('p', { cls: 'wa-panel-empty', text: `Select text and choose ${title} from its context menu.` });
			return;
		}
		if (this.state.query) header.createDiv({ cls: 'wa-lookup-query', text: this.state.query });
		header.createEl('a', {
			cls: 'external-link wa-lookup-external-link',
			text: 'Open in browser',
			href: this.state.url,
			attr: { target: '_blank', rel: 'noopener noreferrer' },
		});
		const loading = container.createDiv({ cls: 'wa-lookup-loading', text: `Loading ${title.toLowerCase()}…` });
		const frame = container.createEl('iframe', {
			cls: 'wa-lookup-frame',
			attr: {
				title: this.state.query ? `${title} result for ${this.state.query}` : `${title} home page`,
				sandbox: 'allow-same-origin allow-forms allow-popups',
				referrerpolicy: 'no-referrer',
			},
		});
		frame.addEventListener('load', () => loading.remove());
		frame.addEventListener('error', () => {
			loading.setText(`${title} could not load this page. The configured site may prevent embedded viewing.`);
			loading.addClass('wa-lookup-error');
		});
		frame.src = this.state.url;
	}
}

export class DictionaryView extends LookupPanelView {
	constructor(leaf: WorkspaceLeaf, plugin: SagaPlugin) { super(leaf, plugin, 'dictionary'); }
	getViewType(): string { return VIEW_TYPE_DICTIONARY; }
}

export class ThesaurusView extends LookupPanelView {
	constructor(leaf: WorkspaceLeaf, plugin: SagaPlugin) { super(leaf, plugin, 'thesaurus'); }
	getViewType(): string { return VIEW_TYPE_THESAURUS; }
}

/** Live Stage 13 overview over Stage 12 inspections and its single job. */
export class InternalLinksView extends ItemView {
	private unsubscribeModel?: () => void;
	private unsubscribeJob?: () => void;
	private unsubscribePause?: () => void;
	private unsubscribeLinkFormat?: () => void;
	private renderFrame: number | undefined;
	private actionPending = false;
	private navigationPending = false;
	private expandedTargets = new Set<string>();
	private autoExpandedSelection = '';

	constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) { super(leaf); }
	getViewType(): string { return VIEW_TYPE_INTERNAL_LINKS; }
	getDisplayText(): string { return 'Internal links'; }
	getIcon(): string { return 'link'; }
	getState(): Record<string, unknown> { return { mode: this.plugin.internalLinks.mode }; }
	async setState(state: unknown, _result: ViewStateResult): Promise<void> {
		if (state && typeof state === 'object') {
			const mode = (state as Record<string, unknown>).mode;
			if (mode === 'active' || mode === 'issues' || mode === 'excluded') this.plugin.internalLinks.setMode(mode);
		}
		this.scheduleRender();
	}
	async onOpen(): Promise<void> {
		this.plugin.participatingPanelOpened('internalLinks');
		this.unsubscribeModel = this.plugin.internalLinks.connect(() => this.scheduleRender());
		this.unsubscribeJob = this.plugin.loreLinker.job.subscribe(() => this.scheduleRender());
		this.unsubscribePause = this.plugin.loreLinker.subscribePause(() => this.scheduleRender());
		this.unsubscribeLinkFormat = onLinkFormatChange(this.app, () => this.scheduleRender());
		this.renderView();
	}
	async onClose(): Promise<void> {
		this.unsubscribeLinkFormat?.(); this.unsubscribeLinkFormat = undefined;
		this.unsubscribeModel?.(); this.unsubscribeModel = undefined;
		this.unsubscribeJob?.(); this.unsubscribeJob = undefined;
		this.unsubscribePause?.(); this.unsubscribePause = undefined;
		if (this.renderFrame !== undefined) window.cancelAnimationFrame(this.renderFrame);
		this.renderFrame = undefined;
		this.expandedTargets.clear();
		this.autoExpandedSelection = '';
		this.plugin.participatingPanelClosed('internalLinks');
	}

	private scheduleRender(): void {
		if (this.renderFrame !== undefined) return;
		this.renderFrame = window.requestAnimationFrame(() => { this.renderFrame = undefined; this.renderView(); });
	}

	private renderView(): void {
		const controller = this.plugin.internalLinks;
		const container = this.contentEl;
		// The panel is rebuilt on every refresh and job step; the list must not move under the reader.
		const scroll = container.scrollTop;
		container.empty();
		container.addClass('wa-sidebar-panel-container', 'saga-editorial-panel', 'saga-internal-links-panel');
		// Editorial's one-line header: title, then the analysed surface (scenes or note, Lens, loading) on the right.
		const header = panelHeader(container, this.plugin, 'Internal links');
		// Only a scope's first read is announced; later refreshes update the list in place without a blinking cue.
		if (controller.loading && !controller.currentFiles.some(file => file.inspection || file.error))
			header.querySelector('.saga-editorial-scope')?.createSpan({ cls: 'saga-editorial-pill', text: 'Reading', attr: { title: 'Reading the links of the active view' } });

		const actions = container.createDiv('saga-editorial-controls saga-internal-links-actions');
		const scan = actions.createEl('button', { cls: 'mod-cta saga-internal-links-scan', text: 'Scan active view',
			attr: { type: 'button', title: 'Scan only the active note or current manuscript stack' } });
		scan.disabled = !this.plugin.analysis.currentPaths().length;
		scan.addEventListener('click', () => this.plugin.loreLinker.scanActiveScope());
		this.renderPauseToggle(actions);
		const clear = this.iconButton(actions, 'unlink', 'Clear Lore links in the active view… (keeps their wording)', 'Clear Lore links');
		clear.disabled ||= !this.plugin.getActiveProject() || !this.plugin.analysis.currentPaths().length || controller.manualScanRunning;
		clear.addEventListener('click', () => this.runAction(() => this.clearLoreLinks()));
		this.renderProgress(container);

		segmentedControl(container, 'Internal links views', INTERNAL_LINKS_TABS, controller.mode, mode => controller.setMode(mode), { tabs: true });

		if (!this.plugin.analysis.enabled || !this.plugin.analysis.currentPaths().length) {
			container.createEl('p', { cls: 'wa-panel-empty', text: 'Open a manuscript note or stack to review its internal links.' });
			return;
		}
		if (controller.mode === 'active') this.renderActiveLinks(container);
		else if (controller.mode === 'issues') this.renderIssues(container);
		else this.renderExcluded(container);
		container.scrollTop = scroll;
	}

	/** Session-only pause of the active project's automatic linking; manual scans stay available. */
	private renderPauseToggle(parent: HTMLElement): void {
		const linker = this.plugin.loreLinker, project = this.plugin.getActiveProject();
		const paused = linker.automaticPaused, enabled = project?.automaticLoreLinking === true;
		const label = paused ? 'Resume automatic linking' : 'Pause automatic linking';
		const title = !project ? 'No active project'
			: paused ? `Automatic linking is paused for this session.${enabled ? '' : ' It is also turned off in this project’s settings.'}`
				: enabled ? 'Pause automatic linking for this project until you resume it or reload the plugin'
					: 'Automatic linking is turned off in this project’s settings. Pausing still applies for this session.';
		// Plot's quiet icon as a pressed toggle: accent while paused.
		const toggle = parent.createEl('button', { cls: 'saga-editorial-icon saga-internal-links-pause',
			attr: { type: 'button', 'aria-label': label, 'aria-pressed': String(paused), title } });
		toggle.toggleClass('is-active', paused);
		toggle.disabled = !project;
		setIcon(toggle, paused ? 'play' : 'pause');
		toggle.addEventListener('click', () => linker.setAutomaticPaused(!linker.automaticPaused));
	}

	/**
	 * Clear Lore links: a fresh review of the active view, a warning naming its scope and count, then the controller's
	 * guarded removal, which pauses automatic linking first so the links are recreated only when the author chooses.
	 */
	private async clearLoreLinks(): Promise<void> {
		const controller = this.plugin.internalLinks;
		const plan = await controller.prepareClearLinks();
		const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
		const scope = this.plugin.analysis.isManuscript
			? `the ${plural(plan.paths.length, 'scene')} of this manuscript stack${this.plugin.narrativeLens?.appliedQuery ? ' (narrowed by the Narrative lens)' : ''}`
			: `the note “${this.noteName(plan.paths[0] ?? '')}”`;
		const unavailable = plan.unavailable ? ` ${plural(plan.unavailable, 'note')} could not be read and ${plan.unavailable === 1 ? 'is' : 'are'} left as ${plan.unavailable === 1 ? 'it is' : 'they are'}.` : '';
		const kept = plan.kept ? ` ${plural(plan.kept, 'link')} to a heading or block without a label ${plan.kept === 1 ? 'is' : 'are'} kept, since ${plan.kept === 1 ? 'its' : 'their'} wording could not stay exactly the same.` : '';
		if (!plan.count) { new Notice(`No Lore links to clear in ${scope}.${kept}${unavailable}`); return; }
		const confirmed = await confirmAction(this.app, 'Clear Lore links',
			`Remove ${plural(plan.count, 'Lore link')} from ${scope} (${plural(plan.files.length, 'note')})? The linked wording stays exactly as it reads.`,
			'Clear links', { destructive: true, detail: 'Properties, Lore notes and their applicability, links to other notes, embeds and kept-unlinked occurrences '
				+ 'are not changed. Automatic linking is paused for this project until you resume it here or reload the plugin; resuming, or Scan active view, '
				+ 'links eligible wording again with explicit labels. Wording that matches several Lore notes then waits under Issues, and a label that is '
				+ `not a Lore title or alias stays unlinked. There is no single undo: each note can be undone in its own editor.${kept}${unavailable}` });
		if (!confirmed) return;
		const result = await controller.clearLinks(plan);
		new Notice([`Cleared ${plural(result.removed, 'Lore link')} in ${plural(result.files, 'note')}. Automatic linking is paused.`,
			result.changed ? `${plural(result.changed, 'note')} changed after the review and ${result.changed === 1 ? 'was' : 'were'} left as ${result.changed === 1 ? 'it was' : 'they were'}${result.error ? ` (${result.error})` : ''}.` : '']
			.filter(Boolean).join(' '));
	}

	private renderProgress(container: HTMLElement): void {
		const job = this.plugin.loreLinker.job, state = job.progress;
		if (!['running', 'waiting', 'paused'].includes(state.status)) return;
		// A fixed-height strip: one line of label, count and controls, a meter, and one ellipsized scene line that is
		// always present, so changing paths and counts never resize it or move the panel below.
		const paused = state.status === 'paused';
		const progress = container.createDiv({ cls: 'saga-internal-links-progress', attr: { role: 'status' } });
		const top = progress.createDiv('saga-internal-links-progress-top');
		top.createSpan({ cls: 'saga-internal-links-progress-label', text: `${state.mode === 'manual' ? 'Active-view scan' : 'Background scan'}${paused ? ' (paused)' : ''}` });
		top.createSpan({ cls: 'saga-internal-links-progress-count', text: `${state.processed.toLocaleString()}/${state.total.toLocaleString()}` });
		quietIcon(top, paused ? 'play' : 'pause', paused ? 'Resume scan' : 'Pause scan', () => paused ? job.resume() : job.pause());
		quietIcon(top, 'x', 'Cancel scan', () => job.cancel());
		const percent = state.total ? Math.min(100, (state.processed / state.total) * 100) : 0;
		progress.createDiv('saga-editorial-meter-bar').createDiv('saga-editorial-meter-fill saga-internal-links-progress-fill').setCssProps({ width: `${percent}%` });
		progress.createDiv({ cls: 'saga-internal-links-current', text: state.current ? occurrenceLocation(this.plugin.getActiveManuscriptRoot(), state.current) : ' ',
			attr: state.current ? { title: state.current } : {} });
	}

	/** Active links: one Comments-style card per target (Echo's expandable card), its occurrences as Editorial rows. */
	private renderActiveLinks(container: HTMLElement): void {
		const controller = this.plugin.internalLinks;
		const groups = activeLinkGroups(controller.currentFiles, controller.isManuscript, controller.selectedFolder);
		if (!groups.length) {
			if (!controller.loading) container.createEl('p', { cls: 'wa-panel-empty', text: 'No resolved internal links in the active view.' });
			return;
		}
		const list = container.createDiv('saga-editorial-cards-list saga-internal-links-list');
		for (const group of groups) {
			if (group.folder) list.createDiv('saga-editorial-list-heading saga-internal-links-folder').createEl('h4', { text: group.folder });
			for (const target of group.targets) {
				const key = JSON.stringify([group.folder, target.target]);
				const selectedTarget = target.occurrences.some(entry => sameOccurrence(controller.selected, entry.locator));
				const selectedIdentity = controller.selected ? JSON.stringify(controller.selected) : '';
				if (selectedTarget && selectedIdentity !== this.autoExpandedSelection) {
					this.expandedTargets.add(key);
					this.autoExpandedSelection = selectedIdentity;
				} else if (!selectedIdentity) this.autoExpandedSelection = '';
				const count = target.occurrences.length;
				const body = expandableCard(list, this.expandedTargets.has(key), () => {
					if (this.expandedTargets.has(key)) this.expandedTargets.delete(key);
					else this.expandedTargets.add(key);
					this.scheduleRender();
				}, top => {
					top.createDiv('saga-editorial-card-main').createSpan({ cls: 'saga-editorial-card-title', text: this.noteName(target.target) });
					top.createSpan({ cls: 'saga-editorial-badge', text: `${count.toLocaleString()}×`, attr: { title: `${count.toLocaleString()} ${count === 1 ? 'occurrence' : 'occurrences'}` } });
					const open = this.iconButton(top, 'external-link', `Open linked note: ${target.target}`);
					open.addEventListener('click', () => this.runAction(() => controller.openOccurrence(target.occurrences[0]!.locator)));
				}, selectedTarget);
				if (!body) continue;
				const occurrences = body.createDiv('saga-editorial-occurrences');
				for (const entry of target.occurrences) {
					const selected = sameOccurrence(controller.selected, entry.locator);
					const row = occurrences.createDiv({ cls: `saga-editorial-occurrence saga-internal-link-occurrence${selected ? ' is-selected' : ''}`,
						attr: { 'data-saga-link-selected': selected ? 'true' : 'false', role: 'button', tabindex: '0',
							title: selected ? 'Clear occurrence highlight' : 'Show and highlight this occurrence' } });
					this.bindOccurrenceNavigation(row, entry.locator, true);
					this.renderLocation(row, entry.occurrence.path);
					this.renderContext(row, occurrenceContextParts(entry.inspection.snapshot.content, entry.occurrence));
					const actions = row.createDiv('saga-internal-link-actions');
					const occurrenceOpen = actionButton(actions, { text: 'Open', icon: 'external-link', title: 'Open linked note' });
					occurrenceOpen.addEventListener('click', event => { event.stopPropagation(); this.runAction(() => controller.openOccurrence(entry.locator)); });
					const unlink = actionButton(actions, { text: 'Unlink', icon: 'unlink', title: 'Remove only this link and preserve its visible text' });
					unlink.addEventListener('click', event => { event.stopPropagation(); this.runAction(() => controller.unlink(entry.locator)); });
					const keep = actionButton(actions, { text: 'Unlink and keep unlinked', icon: 'shield',
						title: 'Remove only this link, preserve its visible text and never link this occurrence again' });
					keep.addEventListener('click', event => { event.stopPropagation(); this.runAction(() => controller.unlink(entry.locator, true)); });
				}
			}
		}
		this.scrollSelectionIntoView(container);
	}

	/** Issues: Comments-style cards with a warning pill, the scene, the message and the marked wording; candidates below. */
	private renderIssues(container: HTMLElement): void {
		const controller = this.plugin.internalLinks;
		const paths = this.plugin.analysis.currentPaths();
		const issues = internalLinkIssues(controller.currentFiles, this.plugin.loreLinker.getIssues(paths));
		const shortened = linkFormatState(this.app) === 'shortened';
		if (!issues.length && !shortened) {
			if (!controller.loading) container.createEl('p', { cls: 'wa-panel-empty', text: 'No internal-link issues in the active view.' });
			return;
		}
		const list = container.createDiv('saga-editorial-cards-list saga-internal-link-issues');
		if (shortened) this.renderLinkFormatSuggestion(list);
		if (!issues.length && !controller.loading) container.createEl('p', { cls: 'wa-panel-empty', text: 'No internal-link issues in the active view.' });
		for (const issue of issues) {
			const selected = sameOccurrence(controller.selected, issue.locator);
			const card = list.createDiv({ cls: `saga-editorial-card saga-internal-link-issue${selected ? ' is-selected' : ''}`,
				attr: { 'data-saga-link-selected': selected ? 'true' : 'false' } });
			const located = issue.occurrence && issue.inspection && issue.locator;
			const area = card.createDiv({ cls: `saga-internal-link-issue-occurrence${located ? ' is-navigable' : ''}`,
				attr: located ? { role: 'button', tabindex: '0', title: selected ? 'Clear occurrence highlight' : 'Show and highlight this occurrence' } : {} });
			if (located) this.bindOccurrenceNavigation(area, located, true);
			const line = area.createDiv('saga-editorial-card-line');
			line.createSpan({ cls: 'saga-editorial-pill is-warning', text: issue.kind === 'conflict' ? 'Ambiguous'
				: issue.kind === 'ambiguous-link' ? 'Ambiguous link' : issue.kind === 'applicability' ? 'Applicability' : 'Issue' });
			this.renderLocation(line, issue.path);
			area.createDiv({ cls: 'saga-internal-link-issue-message', text: issue.message });
			if (issue.occurrence && issue.inspection) this.renderContext(area, occurrenceContextParts(issue.inspection.snapshot.content, issue.occurrence));
			if (issue.kind === 'ambiguous-link' && issue.occurrence && issue.inspection && issue.locator) {
				this.renderLinkCandidates(card, issue.occurrence.candidates, issue.locator);
				continue;
			}
			if (issue.occurrence?.kind !== 'conflict' || !issue.inspection || !issue.locator) continue;
			const candidates = card.createDiv('saga-internal-link-candidates');
			for (const path of issue.occurrence.candidates) {
				const candidate = this.plugin.loreIndex.get(path);
				const row = candidates.createDiv('saga-internal-link-candidate');
				row.createDiv({ cls: 'saga-editorial-card-title', text: candidate?.title ?? this.noteName(path) });
				row.createDiv({ cls: 'saga-editorial-card-meta', text: path });
				if (candidate) row.createDiv({ cls: 'saga-editorial-card-meta', text: [candidate.loreType ?? 'Unclassified', candidate.applicability.kind].join(' / ') });
				const actions = row.createDiv('saga-internal-link-actions');
				const open = actionButton(actions, { text: 'Open', icon: 'external-link', title: 'Open candidate note' });
				open.addEventListener('click', () => this.runAction(() => controller.openPath(path)));
				const local = actionButton(actions, { text: 'Link this occurrence', icon: 'link' });
				local.addEventListener('click', () => this.runAction(() => controller.resolve(issue.locator!, path, false)));
				const remember = actionButton(actions, { text: 'Link this occurrence and remember for this manuscript', icon: 'bookmark-plus' });
				remember.addEventListener('click', () => this.runAction(() => controller.resolve(issue.locator!, path, true)));
			}
		}
		this.scrollSelectionIntoView(container);
	}

	/**
	 * The candidates of an existing link by name, Obsidian's current choice marked: each can be opened, or chosen,
	 * which rewrites the link to that note's full path and keeps its wording.
	 */
	private renderLinkCandidates(card: HTMLElement, candidates: readonly string[], locator: LinkOccurrenceLocator): void {
		const controller = this.plugin.internalLinks;
		const list = card.createDiv('saga-internal-link-candidates');
		candidates.forEach((path, index) => {
			const candidate = this.plugin.loreIndex.get(path);
			const row = list.createDiv('saga-internal-link-candidate');
			const title = row.createDiv('saga-editorial-card-line');
			title.createSpan({ cls: 'saga-editorial-card-title', text: candidate?.title ?? this.noteName(path) });
			if (index === 0) title.createSpan({ cls: 'saga-editorial-badge', text: 'Opens now', attr: { title: 'Obsidian opens this note for the link as written' } });
			row.createDiv({ cls: 'saga-editorial-card-meta', text: path });
			if (candidate) row.createDiv({ cls: 'saga-editorial-card-meta', text: [candidate.loreType ?? 'Unclassified', candidate.applicability.kind].join(' / ') });
			const actions = row.createDiv('saga-internal-link-actions');
			const open = actionButton(actions, { text: 'Open', icon: 'external-link', title: 'Open candidate note' });
			open.addEventListener('click', () => this.runAction(() => controller.openPath(path)));
			const choose = actionButton(actions, { text: 'Link to this note', icon: 'link',
				title: 'Point this link at this note by its full path; its wording stays the same' });
			choose.addEventListener('click', () => this.runAction(() => controller.qualify(locator, path)));
		});
	}

	/**
	 * Shown first under Issues while Obsidian shortens link paths: native rename updates then drop the full paths
	 * Saga writes. The button changes Obsidian's setting only when clicked.
	 */
	private renderLinkFormatSuggestion(list: HTMLElement): void {
		const card = list.createDiv('saga-editorial-card saga-internal-link-issue saga-internal-link-format');
		const area = card.createDiv('saga-internal-link-issue-occurrence');
		area.createDiv('saga-editorial-card-line').createSpan({ cls: 'saga-editorial-pill is-warning', text: 'Link format' });
		area.createDiv({ cls: 'saga-internal-link-issue-message',
			text: 'Obsidian shortens link paths when it updates links after a rename, so Lore links lose their full paths. '
				+ 'Use Obsidian\'s "Path from vault folder" link format to keep them.' });
		const actions = card.createDiv('saga-internal-link-actions');
		const apply = actionButton(actions, { text: 'Use full link paths', icon: 'folder-tree', accent: true,
			title: `Set ${LINK_FORMAT_LOCATION}` });
		apply.disabled = this.actionPending;
		apply.addEventListener('click', () => { if (requestFullPathLinkFormat(this.app)) this.scheduleRender(); });
	}

	/** Kept unlinked: the same cards, titled by the kept wording (or an Inactive pill), with Allow linking below. */
	private renderExcluded(container: HTMLElement): void {
		const controller = this.plugin.internalLinks;
		const entries = excludedOccurrences(controller.currentFiles);
		if (!entries.length) {
			if (!controller.loading) container.createEl('p', { cls: 'wa-panel-empty', text: 'No occurrences are kept unlinked in the active view.' });
			return;
		}
		const list = container.createDiv('saga-editorial-cards-list saga-internal-link-issues');
		for (const entry of entries) {
			const card = list.createDiv('saga-editorial-card saga-internal-link-issue');
			const area = card.createDiv({ cls: 'saga-internal-link-issue-occurrence is-navigable', attr: { role: 'button', tabindex: '0', title: 'Show this occurrence' } });
			const navigate = () => this.runNavigation(() => controller.navigateExclusion(entry.locator));
			area.addEventListener('click', navigate);
			area.addEventListener('keydown', event => {
				if (event.target !== area || (event.key !== 'Enter' && event.key !== ' ')) return;
				event.preventDefault(); navigate();
			});
			const line = area.createDiv('saga-editorial-card-line');
			if (entry.exclusion.valid) line.createSpan({ cls: 'saga-editorial-card-title', text: entry.exclusion.text });
			else line.createSpan({ cls: 'saga-editorial-pill is-warning', text: 'Inactive' });
			this.renderLocation(line, entry.locator.path);
			if (!entry.exclusion.valid) area.createDiv({ cls: 'saga-internal-link-issue-message',
				text: `The text after this marker no longer reads “${entry.exclusion.text}”, so it excludes nothing.` });
			this.renderContext(area, exclusionContextParts(entry.inspection.snapshot.content, entry.exclusion));
			const actions = card.createDiv('saga-internal-link-actions');
			const allow = actionButton(actions, { text: entry.exclusion.valid ? 'Allow linking' : 'Remove marker', icon: entry.exclusion.valid ? 'link' : 'eraser',
				accent: entry.exclusion.valid, title: entry.exclusion.valid ? 'Let this occurrence be linked again; its wording is unchanged' : 'Remove this inactive marker' });
			allow.disabled = this.actionPending;
			allow.addEventListener('click', () => this.runAction(() => controller.allowLinking(entry.locator)));
		}
	}

	/** Editorial's `Chapter › Scene` location; the full path is the tooltip. */
	private renderLocation(parent: HTMLElement, path: string): void {
		parent.createDiv({ cls: 'saga-editorial-occurrence-location saga-internal-link-source', text: occurrenceLocation(this.plugin.getActiveManuscriptRoot(), path), attr: { title: path } });
	}

	/** Editorial's occurrence context, with the linked or kept wording marked. */
	private renderContext(parent: HTMLElement, parts: ContextParts): void {
		const context = parent.createDiv('saga-editorial-occurrence-context saga-internal-link-context');
		context.appendText(parts.before);
		context.createEl('mark', { text: parts.current });
		context.appendText(parts.after);
	}

	private bindOccurrenceNavigation(element: HTMLElement, locator: LinkOccurrenceLocator, toggle: boolean): void {
		const navigate = () => this.runNavigation(() => this.plugin.internalLinks.navigateOccurrence(locator, toggle));
		element.addEventListener('click', event => {
			if (isDomInstance(event.target, HTMLElement) && event.target.closest('button')) return;
			navigate();
		});
		element.addEventListener('keydown', event => {
			if (event.target !== element) return;
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			navigate();
		});
	}

	private runNavigation(action: () => Promise<void>): void {
		if (this.navigationPending) return;
		this.navigationPending = true;
		void action().catch(showInternalLinkError).finally(() => { this.navigationPending = false; });
	}

	private runAction(action: () => Promise<void>): void {
		if (this.actionPending) return;
		this.actionPending = true; this.scheduleRender();
		void action().catch(showInternalLinkError).finally(() => { this.actionPending = false; this.scheduleRender(); });
	}

	/** Plot's quiet icon; a click never reaches the card header it sits in. */
	private iconButton(parent: HTMLElement, icon: string, tooltip: string, ariaLabel = tooltip): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-editorial-icon', attr: { type: 'button', title: tooltip, 'aria-label': ariaLabel } });
		button.disabled = this.actionPending;
		setIcon(button, icon);
		button.addEventListener('click', event => event.stopPropagation());
		return button;
	}

	private scrollSelectionIntoView(container: HTMLElement): void {
		window.requestAnimationFrame(() => container.querySelector<HTMLElement>('[data-saga-link-selected="true"]')
			?.scrollIntoView({ block: 'nearest' }));
	}

	private noteName(path: string): string { return path.split('/').pop()?.replace(/\.md$/iu, '') ?? path; }
}

type EchoTab = 'words' | 'phrases';
const ECHO_TABS: readonly { id: EchoTab; label: string }[] = [{ id: 'words', label: 'Words' }, { id: 'phrases', label: 'Phrases' }];
const ECHO_MODES: readonly { id: EchoMode; label: string }[] = [{ id: 'nearby', label: 'Nearby' }, { id: 'all', label: 'All occurrences' }];
const ECHO_RESULT_LIMIT = 200;
const ECHO_OCCURRENCE_LIMIT = 50;

/** Where the author was in Echo Finder, kept for the plugin session (see Editorial's session memory). */
let echoMemory: { tab: EchoTab; mode: EchoMode; filter: ProseFilter; includeCommonPhrases: boolean; expanded: string[]; scroll: number } | null = null;

/**
 * Echo Finder: Words keeps the existing Nearby echoes and their editor highlight; Phrases finds repeated
 * word sequences. Both offer Nearby and All occurrences, narration/dialogue filters and exact occurrences.
 * Presentation shares Editorial's header, segmented controls, "i" help and Comments-style cards.
 */
export class NoteEchoFinderView extends ItemView {
	plugin: SagaPlugin;
	private unsubscribe?: () => void;
	private resize?: ResizeObserver;
	private dirty = false;
	private tab: EchoTab = 'words';
	private mode: EchoMode = 'nearby';
	private filter: ProseFilter = 'all';
	private includeCommonPhrases = false;
	private expanded = new Set<string>();
	private pendingScroll: number | null = null;
	constructor(leaf: WorkspaceLeaf, plugin: SagaPlugin) {
		super(leaf);
		this.plugin = plugin;
		const memory = echoMemory;
		if (!memory) return;
		this.tab = memory.tab; this.mode = memory.mode; this.filter = memory.filter; this.includeCommonPhrases = memory.includeCommonPhrases;
		this.expanded = new Set(memory.expanded); this.pendingScroll = memory.scroll;
	}
	getViewType(): string { return VIEW_TYPE_ECHO_FINDER; }
	getDisplayText(): string { return 'Note echo finder'; }
	getIcon(): string { return 'refresh-cw'; }
	getState(): Record<string, unknown> {
		return { tab: this.tab, mode: this.mode, filter: this.filter, includeCommonPhrases: this.includeCommonPhrases };
	}
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		if (state && typeof state === 'object') {
			const value = state as Record<string, unknown>;
			if (value.tab === 'words' || value.tab === 'phrases') this.tab = value.tab;
			if (value.mode === 'nearby' || value.mode === 'all') this.mode = value.mode;
			if (isProseFilter(value.filter)) this.filter = value.filter;
			if (typeof value.includeCommonPhrases === 'boolean') this.includeCommonPhrases = value.includeCommonPhrases;
		}
		await super.setState(state, result);
		this.schedule();
	}

	async onOpen(): Promise<void> {
		this.plugin.participatingPanelOpened('echoFinder');
		this.unsubscribe = this.plugin.analysis.subscribe(() => this.schedule());
		this.resize = new ResizeObserver(() => { if (this.dirty && this.contentEl.isShown()) this.renderView(); });
		this.resize.observe(this.contentEl);
		this.renderView();
	}
	async onClose(): Promise<void> {
		this.unsubscribe?.(); this.unsubscribe = undefined;
		this.resize?.disconnect(); this.resize = undefined;
		echoMemory = { tab: this.tab, mode: this.mode, filter: this.filter, includeCommonPhrases: this.includeCommonPhrases,
			expanded: [...this.expanded], scroll: this.contentEl.scrollTop };
		this.expanded.clear();
		this.plugin.analysis.cache.releasePhrases();
		this.plugin.participatingPanelClosed('echoFinder');
	}

	/** Hidden panels do no work; the next show renders once. */
	private schedule(): void {
		if (!this.contentEl.isShown()) { this.dirty = true; return; }
		this.renderView();
	}

	private change(update: () => void): void {
		const wasPhrases = this.tab === 'phrases';
		update();
		this.expanded.clear();
		if (wasPhrases && this.tab !== 'phrases') this.plugin.analysis.cache.releasePhrases();
		this.app.workspace.requestSaveLayout();
		this.renderView();
	}

	private toggleExpanded(key: string): void {
		if (this.expanded.has(key)) this.expanded.delete(key); else this.expanded.add(key);
	}

	renderView(): void {
		const container = this.contentEl;
		if (!container) return;
		this.dirty = false;
		const scroll = this.pendingScroll ?? container.scrollTop, resumed = this.pendingScroll !== null;
		this.pendingScroll = null;
		container.empty();
		container.addClass('wa-sidebar-panel-container', 'saga-editorial-panel', 'saga-echo-panel');
		panelHeader(container, this.plugin, 'Echo finder');

		if (!this.plugin.analysis.enabled) {
			container.createEl('p', { cls: 'wa-panel-empty', text: 'Open a note to scan for phrase echoes.' });
			return;
		}
		segmentedControl(container, 'Echo finder views', ECHO_TABS, this.tab, tab => this.change(() => { this.tab = tab; }), { tabs: true });
		const controls = container.createDiv('saga-editorial-controls');
		segmentedControl(controls, 'Repetition', ECHO_MODES, this.mode, mode => this.change(() => { this.mode = mode; }));
		createInfoIcon(controls, this.help());
		segmentedControl(container, 'Text', PROSE_FILTERS, this.filter, filter => this.change(() => { this.filter = filter; }));
		if (this.tab === 'phrases') {
			const toggle = container.createEl('label', { cls: 'wa-toggle-control-label saga-editorial-checkbox' });
			const checkbox = toggle.createEl('input', { type: 'checkbox' });
			checkbox.checked = this.includeCommonPhrases;
			toggle.createSpan({ text: ' Include common phrases', attr: { title: 'Show phrases made only of common words, such as “in the” or “it was a”.' } });
			checkbox.addEventListener('change', () => this.change(() => { this.includeCommonPhrases = checkbox.checked; }));
		}

		if (!this.plugin.analysis.cache.hasText) {
			container.createEl('p', { cls: 'wa-panel-empty', text: 'Write some text to analyze word loops.' });
			return;
		}
		if (this.tab === 'words') this.renderWords(container);
		else this.renderPhrases(container);
		if (resumed) restoreScroll(container, scroll); else container.scrollTop = scroll;
	}

	/** What the current tab, mode and filter list; shown behind the "i" beside the mode control. */
	private help(): string {
		const filter = this.filter === 'all' ? '' : ` ${filterHelp()}`;
		if (this.tab === 'words') return (this.mode === 'nearby'
			? 'Words repeated within the two preceding sentences, across adjacent scenes too. Click a word to list its occurrences; with All prose it is also highlighted in your note or manuscript.'
			: 'Every word used more than once here, however far apart. Click a word to list its occurrences.') + filter;
		const settings = this.plugin.settings;
		const range = echoPhraseRange(settings), distance = editorialNumber(settings, 'echoPhraseDistance');
		const lengths = range.minWords === range.maxWords ? `${range.minWords}` : `${range.minWords}–${range.maxWords}`;
		return (this.mode === 'nearby'
			? `Phrases of ${lengths} words repeated within ${distance} words, in the same or an adjacent scene.`
			: `Phrases of ${lengths} words used more than once here, however far apart.`)
			+ ' A phrase stays inside one sentence and one dialogue or narration passage. A shorter phrase is hidden when a longer listed phrase contains every one of its occurrences. Lengths and distance are in Settings → Sentence & Paragraph pacing.' + filter;
	}

	private renderWords(container: HTMLElement): void {
		const cache = this.plugin.analysis.cache;
		const words = cache.wordEchoes(this.mode, this.filter);
		if (!words.length) {
			container.createEl('p', { cls: 'wa-panel-empty', text: 'No repeated words found.' });
			return;
		}
		const list = container.createDiv('saga-editorial-cards-list');
		for (const entry of words.slice(0, ECHO_RESULT_LIMIT)) {
			const key = `word:${entry.word}`;
			const highlighted = this.filter === 'all' && this.plugin.activeEchoHighlightWord === entry.word;
			const body = expandableCard(list, this.expanded.has(key), () => {
				this.toggleExpanded(key);
				if (this.filter === 'all') {
					// Unfiltered, a word keeps the established editor highlight of all its occurrences.
					this.plugin.activeEchoHighlightWord = highlighted ? null : entry.word;
					this.plugin.refreshEditor();
				}
				this.renderView();
			}, top => {
				top.createDiv('saga-editorial-card-main').createSpan({ cls: 'saga-editorial-card-title', text: entry.word });
				top.createSpan({ cls: 'saga-editorial-badge', text: this.mode === 'nearby' ? `${entry.count} echoes` : `${entry.count}×`,
					attr: { title: this.mode === 'nearby' ? `${entry.count} nearby repeats; ${entry.total} uses in all` : `${entry.count} uses` } });
			}, highlighted);
			if (body) {
				const found = echoWordOccurrences(cache.sceneRefs(), entry.word, this.mode, this.filter, ECHO_OCCURRENCE_LIMIT);
				renderOccurrences(body, this.plugin, found.occurrences, found.total);
			}
		}
		if (words.length > ECHO_RESULT_LIMIT) list.createDiv({ cls: 'saga-editorial-muted', text: `First ${ECHO_RESULT_LIMIT} of ${words.length.toLocaleString()}` });
	}

	private renderPhrases(container: HTMLElement): void {
		const settings = this.plugin.settings;
		const range = echoPhraseRange(settings), distance = editorialNumber(settings, 'echoPhraseDistance');
		const { scenes, results, total } = this.plugin.analysis.cache.phrases(range,
			{ mode: this.mode, filter: this.filter, includeCommon: this.includeCommonPhrases, distance, limit: ECHO_RESULT_LIMIT });
		if (!results.length) {
			container.createEl('p', { cls: 'wa-panel-empty', text: 'No repeated phrases found.' });
			return;
		}
		const list = container.createDiv('saga-editorial-cards-list');
		for (const result of results) {
			const key = `phrase:${result.phrase}`;
			const body = expandableCard(list, this.expanded.has(key), () => { this.toggleExpanded(key); this.renderView(); }, top => {
				top.createDiv('saga-editorial-card-main').createSpan({ cls: 'saga-editorial-card-title', text: result.phrase });
				top.createSpan({ cls: 'saga-editorial-badge', text: `${result.count}×` });
			});
			if (body) renderOccurrences(body, this.plugin, phraseOccurrences(scenes, result, ECHO_OCCURRENCE_LIMIT), result.count);
		}
		if (total > results.length) list.createDiv({ cls: 'saga-editorial-muted', text: `First ${results.length} of ${total.toLocaleString()} phrases` });
	}
}

type CommentFilter = 'open' | 'resolved' | 'all';

const COMMENT_FILTERS: readonly { id: CommentFilter; label: string }[] = [
	{ id: 'open', label: 'Open' }, { id: 'resolved', label: 'Resolved' }, { id: 'all', label: 'All' },
];

const colorLabel = (color: CommentColor): string => color.charAt(0).toUpperCase() + color.slice(1);

/** Persistent comments for the active note or the currently stacked manuscript. */
export class CommentsView extends ItemView {
	plugin: SagaPlugin;
	private unsubscribeComments?: () => void;
	private unsubscribeAnalysis?: () => void;
	/** Observes rendered comment bodies; a height change after the first measurement is a user resize. */
	private resizeObserver: ResizeObserver | null = null;
	private bodyIds = new WeakMap<Element, string>();
	private bodyHeights = new WeakMap<Element, number>();
	/** Which comments are listed; a view choice that never touches stored comments. */
	private filter: CommentFilter = 'open';

	constructor(leaf: WorkspaceLeaf, plugin: SagaPlugin) { super(leaf); this.plugin = plugin; }
	getViewType(): string { return VIEW_TYPE_COMMENTS; }
	getDisplayText(): string { return 'Comments'; }
	getIcon(): string { return 'message-square'; }
	async onOpen(): Promise<void> {
		this.plugin.participatingPanelOpened('comments');
		this.resizeObserver = new ResizeObserver(entries => this.bodiesResized(entries));
		this.unsubscribeComments = this.plugin.comments.subscribe(() => this.renderView());
		this.unsubscribeAnalysis = this.plugin.analysis.subscribe(() => this.renderView());
		this.renderView();
	}
	async onClose(): Promise<void> {
		this.unsubscribeComments?.();
		this.unsubscribeAnalysis?.();
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.plugin.participatingPanelClosed('comments');
	}

	private bodiesResized(entries: readonly ResizeObserverEntry[]): void {
		for (const entry of entries) {
			const body = entry.target as HTMLElement;
			const id = this.bodyIds.get(body);
			const height = body.offsetHeight;
			// A hidden panel measures 0; the first visible measurement is the rendered baseline.
			if (!id || !body.isConnected || height <= 0) continue;
			const baseline = this.bodyHeights.get(body);
			this.bodyHeights.set(body, height);
			if (baseline !== undefined && baseline !== height) this.plugin.comments.setBodyHeight(id, height);
		}
	}

	private async revealComment(id: string): Promise<void> {
		const result = await this.plugin.comments.reveal(id);
		if (result === 'missing-file') new Notice('The note for this comment no longer exists.');
		else if (result === 'missing-text') new Notice('The commented text is no longer in its note.');
		else if (result === 'loading') new Notice('The manuscript is still loading this scene. Try again in a moment.');
	}

	renderView(): void {
		const container = this.contentEl;
		const comments = this.plugin.comments;
		// The panel is rebuilt on every change; an edit elsewhere must not move the list or drop a half-written body.
		const scrollTop = container.scrollTop;
		const active = container.ownerDocument.activeElement;
		const focused = active && active.tagName === 'TEXTAREA' && container.contains(active) ? active as HTMLTextAreaElement : null;
		const editing = focused ? { id: this.bodyIds.get(focused), start: focused.selectionStart, end: focused.selectionEnd } : null;
		this.resizeObserver?.disconnect();
		container.empty();
		container.addClass('wa-sidebar-panel-container', 'wa-comments-panel');
		const header = container.createDiv('wa-panel-header wa-comments-header');
		header.createEl('h3', { text: 'Comments' });
		const controls = header.createDiv('wa-comments-controls');
		const highlightLabel = comments.highlightsVisible ? 'Hide comment highlights' : 'Show comment highlights';
		const highlight = controls.createEl('button', { cls: 'clickable-icon wa-comments-highlight-toggle',
			attr: { 'aria-label': highlightLabel, title: highlightLabel, 'aria-pressed': String(comments.highlightsVisible) } });
		setIcon(highlight, comments.highlightsVisible ? 'eye' : 'eye-off');
		highlight.addEventListener('click', () => comments.setHighlightsVisible(!comments.highlightsVisible));
		const add = controls.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Add comment', title: 'Add comment' } });
		add.setText('+');
		add.addEventListener('click', () => {
			void comments.createFromSelection().then(created => {
				if (!created) new Notice('Select text in the active note before adding a comment.');
			});
		});
		// Removing a comment deletes its authored text: a danger trash (R-10). Removal stays direct, without confirmation (D-08).
		const remove = controls.createEl('button', { cls: 'clickable-icon is-disabled wa-comments-remove', attr: { 'aria-label': 'Remove selected comment', title: 'Remove selected comment' } });
		setIcon(remove, 'trash');
		remove.disabled = true;
		remove.addEventListener('click', () => { void comments.removeSelected(); });

		if (!this.plugin.analysis.enabled) {
			container.createEl('p', { cls: 'wa-panel-empty', text: 'Open a note or manuscript to view comments.' });
			return;
		}
		const entries = comments.panelEntries();
		if (!entries.length) {
			container.createEl('p', { cls: 'wa-panel-empty', text: 'Select text and add a comment to begin.' });
			return;
		}
		// A comment that was just created is open; its card must be listed to be written.
		if (this.filter === 'resolved' && entries.some(entry => entry.comment.id === comments.pendingFocusId)) this.filter = 'open';
		const resolvedCount = entries.filter(entry => entry.comment.resolved).length;
		const counts: Record<CommentFilter, number> = { open: entries.length - resolvedCount, resolved: resolvedCount, all: entries.length };
		const filterBar = container.createDiv({ cls: 'wa-comments-filter', attr: { role: 'group', 'aria-label': 'Show comments' } });
		for (const { id, label } of COMMENT_FILTERS) {
			const button = filterBar.createEl('button', { cls: `wa-comments-filter-button${this.filter === id ? ' is-active' : ''}`,
				attr: { 'aria-pressed': String(this.filter === id) } });
			button.createSpan({ text: label });
			button.createSpan({ cls: 'wa-comments-filter-count', text: String(counts[id]) });
			button.addEventListener('click', () => {
				if (this.filter === id) return;
				this.filter = id;
				this.renderView();
			});
		}
		const matches = (entry: CommentEntry): boolean => this.filter === 'all' || !!entry.comment.resolved === (this.filter === 'resolved');
		// A comment opened from the manuscript is listed whatever the filter was.
		const requested = entries.find(entry => entry.comment.id === comments.pendingShowId);
		if (requested && !matches(requested)) this.filter = 'all';
		const shown = entries.filter(matches);
		// Only a listed comment can be removed, never one the filter hides.
		const removable = shown.some(entry => entry.comment.id === comments.selectedId);
		remove.toggleClass('is-disabled', !removable);
		remove.disabled = !removable;
		if (!shown.length) {
			container.createEl('p', { cls: 'wa-panel-empty', text: this.filter === 'open' ? 'No open comments.' : 'No resolved comments.' });
			return;
		}
		const list = container.createDiv('wa-comments-list');
		let requestedCard: HTMLElement | null = null;
		for (const entry of shown) {
			const card = this.renderCard(list, entry);
			if (entry === requested) requestedCard = card;
		}
		container.scrollTop = scrollTop;
		if (requested && requestedCard && comments.consumeShowRequest(requested.comment.id)) requestedCard.scrollIntoView({ block: 'nearest' });
		if (!editing?.id) return;
		for (const body of Array.from(list.querySelectorAll<HTMLTextAreaElement>('textarea.wa-comment-body'))) {
			if (this.bodyIds.get(body) !== editing.id) continue;
			body.focus({ preventScroll: true });
			body.setSelectionRange(editing.start, editing.end);
			break;
		}
	}

	private renderCard(list: HTMLElement, entry: CommentEntry): HTMLElement {
		const { comment, state } = entry;
		const comments = this.plugin.comments;
		const selected = comment.id === comments.selectedId;
		const collapsed = !comment.expanded;
		const unavailable = state === 'missing-text' || state === 'missing-note';
		const card = list.createDiv({ cls: ['wa-comment-card', selected ? 'wa-comment-card-selected' : '', collapsed ? 'is-collapsed' : '',
			comment.resolved ? 'is-resolved' : '', unavailable ? 'is-unavailable' : '', commentColorClass(comment)].filter(Boolean).join(' ') });
		card.addEventListener('click', () => { void this.revealComment(comment.id); });
		/** Card controls act on the comment without navigating to it. */
		const control = (element: HTMLElement, action: () => void): void => {
			element.addEventListener('click', event => { event.stopPropagation(); action(); });
		};

		const top = card.createDiv('wa-comment-top');
		const toggleLabel = collapsed ? 'Expand comment' : 'Collapse comment';
		const toggle = top.createEl('button', { cls: 'clickable-icon wa-comment-toggle',
			attr: { 'aria-label': toggleLabel, title: toggleLabel, 'aria-expanded': String(!collapsed) } });
		setIcon(toggle, collapsed ? 'chevron-right' : 'chevron-down');
		control(toggle, () => comments.setExpanded(comment.id, collapsed));
		const quote = top.createDiv({ cls: 'wa-comment-quote', text: comment.text || 'Highlighted text is no longer available.',
			attr: { tabindex: '0', role: 'button', 'aria-label': 'Show commented text', title: 'Show commented text' } });
		quote.addEventListener('keydown', event => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			void this.revealComment(comment.id);
		});

		const meta = card.createDiv('wa-comment-meta');
		const location = comments.location(comment);
		const label = meta.createDiv({ cls: 'wa-comment-file', attr: { title: comment.path } });
		if (location.chapter !== null) {
			label.createSpan({ cls: 'wa-comment-chapter', text: location.chapter });
			label.createSpan({ cls: 'wa-comment-separator', text: ' › ', attr: { 'aria-hidden': 'true' } });
		}
		label.createSpan({ cls: 'wa-comment-scene', text: location.scene });
		const unavailableReason = state === 'missing-note' ? 'The note for this comment no longer exists.'
			: 'The commented text was deleted or can no longer be located.';
		if (unavailable) meta.createSpan({ cls: 'wa-comment-badge is-unavailable', text: state === 'missing-note' ? 'Note missing' : 'Unavailable',
			attr: { title: unavailableReason } });
		if (comment.resolved) meta.createSpan({ cls: 'wa-comment-badge is-resolved', text: 'Resolved' });

		if (collapsed) {
			const excerpt = comment.body.split('\n').find(line => line.trim())?.trim();
			if (excerpt) card.createDiv({ cls: 'wa-comment-excerpt', text: excerpt });
			return card;
		}

		if (unavailable) {
			const notice = card.createDiv('wa-comment-reattach');
			notice.createSpan({ text: `${unavailableReason} Select new text in the manuscript to reattach this comment.` });
			const reattach = actionButton(notice, { text: 'Reattach to selection', icon: 'text-cursor-input', accent: true });
			control(reattach, () => {
				void comments.reattachToSelection(comment.id).then(done => {
					if (!done) new Notice('Select the new text in the manuscript before reattaching the comment.');
				});
			});
		}

		const input = card.createEl('textarea', { cls: 'wa-comment-body', attr: { placeholder: 'Write a comment…', 'aria-label': 'Comment text' } });
		input.value = comment.body;
		if (comment.bodyHeight) input.style.height = `${comment.bodyHeight}px`;
		input.addEventListener('click', event => event.stopPropagation());
		input.addEventListener('input', () => comments.updateBody(comment.id, input.value));
		input.addEventListener('keydown', event => {
			// Enter saves and leaves editing; Shift+Enter keeps the native newline. IME composition keeps its Enter.
			if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
				|| event.isComposing) return;
			event.preventDefault();
			void comments.commitBody(comment.id, input.value);
			input.blur();
		});
		this.bodyIds.set(input, comment.id);
		this.resizeObserver?.observe(input);

		const footer = card.createDiv('wa-comment-footer');
		footer.addEventListener('click', event => event.stopPropagation());
		// Legacy comments without a usable timestamp show none; it is never invented.
		if (Number.isFinite(comment.createdAt) && comment.createdAt > 0) {
			const created = new Date(comment.createdAt);
			footer.createEl('time', { cls: 'wa-comment-time', text: created.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
				attr: { datetime: created.toISOString(), title: `Created ${created.toLocaleString()}` } });
		}
		const actions = footer.createDiv('wa-comment-actions');
		const swatches = actions.createDiv({ cls: 'wa-comment-swatches', attr: { role: 'group', 'aria-label': 'Comment color' } });
		for (const color of [null, ...COMMENT_COLORS]) {
			const active = (isCommentColor(comment.color) ? comment.color : null) === color;
			const name = color === null ? 'Default color' : colorLabel(color);
			const swatch = swatches.createEl('button', { cls: `wa-comment-swatch${color ? ` saga-comment-color-${color}` : ''}${active ? ' is-active' : ''}`,
				attr: { 'aria-label': name, title: name, 'aria-pressed': String(active) } });
			swatch.addEventListener('click', () => comments.setColor(comment.id, color));
		}
		const resolveLabel = comment.resolved ? 'Reopen comment' : 'Resolve comment';
		const resolve = actions.createEl('button', { cls: 'clickable-icon wa-comment-resolve', attr: { 'aria-label': resolveLabel, title: resolveLabel } });
		setIcon(resolve, comment.resolved ? 'rotate-ccw' : 'check');
		resolve.addEventListener('click', () => comments.setResolved(comment.id, !comment.resolved));

		// Creating a comment re-renders more than once; only the body that is still in the panel takes the focus.
		if (selected && comments.pendingFocusId === comment.id) window.setTimeout(() => {
			if (input.isConnected && comments.consumeFocusRequest(comment.id)) input.focus();
		}, 0);
		return card;
	}
}
