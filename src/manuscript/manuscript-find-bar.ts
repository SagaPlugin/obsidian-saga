import { Menu, Notice, Platform, Scope, debounce, setIcon, setTooltip } from 'obsidian';
import type { App, Modifier } from 'obsidian';
import type SagaPlugin from '../main';
import type { ManuscriptFindSession } from './manuscript-find';
import { DEFAULT_FIND_OPTIONS, FIND_REGIONS, type FindOptions } from './manuscript-find-matching';
import { dialogueQuotes } from '../analysis/analysis-rules';
import { LINK_MODES } from './replace/replace-plan';
import { ManuscriptReplaceController, type ReplaceSettings } from './replace/replace-controller';
import { replacementLinkMode, setReplacementLinkMode } from './replace/replace-workflow';
import { ReplacePreviewModal } from './replace/replace-preview-modal';
import { subscribeBatch } from './replace/replace-batch';

const MODIFIER_ORDER: Modifier[] = ['Mod', 'Ctrl', 'Meta', 'Alt', 'Shift'];

function hotkeyLabel(modifiers: Modifier[], key: string): string {
	const names: Record<Modifier, string> = Platform.isMacOS
		? { Mod: '⌘', Ctrl: '⌃', Meta: '⌘', Alt: '⌥', Shift: '⇧' }
		: { Mod: 'Ctrl', Ctrl: 'Ctrl', Meta: 'Win', Alt: 'Alt', Shift: 'Shift' };
	const parts = MODIFIER_ORDER.filter(modifier => modifiers.includes(modifier)).map(modifier => names[modifier]);
	parts.push(key);
	return parts.join(Platform.isMacOS ? ' ' : ' + ');
}

// Preserve case is remembered for the plugin session, like the panels' places. The link handling is the shared
// session choice in `replace-workflow.ts` (Preserve links by default), which Editorial → Consistency uses too.
let rememberedPreserveCase = false;

/** What another workflow (Consistency's *Open in Find and Replace*) hands the bar: never an edit, only a search. */
export interface FindPrefill { query: string; replacement: string; options: Partial<FindOptions>; preserveCase?: boolean }

/**
 * The manuscript's Find bar. It reproduces Obsidian's native editor Find and Replace markup,
 * classes, and key bindings; all matching and navigation belong to the stack's
 * `ManuscriptFindSession`, and replacement to its `ManuscriptReplaceController`.
 */
export class ManuscriptFindBar {
	private readonly containerEl: HTMLElement;
	private readonly inputEl: HTMLInputElement;
	private readonly countEl: HTMLElement;
	private readonly replaceInputEl: HTMLInputElement;
	private readonly statusEl: HTMLElement;
	private readonly toggleEl: HTMLButtonElement;
	private readonly optionButtons = new Map<'matchCase' | 'wholeWord' | 'regex', HTMLButtonElement>();
	private readonly regionEl: HTMLButtonElement;
	private readonly replaceOptionsEl: HTMLButtonElement;
	private readonly undoEl: HTMLButtonElement;
	private readonly scope: Scope;
	private readonly requestCount = debounce(() => this.updateCount(), 20, true);
	private session: ManuscriptFindSession | null = null;
	private controller: ManuscriptReplaceController | null = null;
	private unsubscribe: (() => void) | null = null;
	private readonly unsubscribeBatch: () => void;
	private shown = false;
	private replaceMode = false;
	private scopePushed = false;
	private keyboardActive = true;

	constructor(private readonly app: App, private readonly hostEl: HTMLElement, private readonly plugin: SagaPlugin, extendScope?: (scope: Scope) => void) {
		this.containerEl = createDiv('document-search-container saga-find-container');
		const searchEl = this.containerEl.createDiv('document-search');
		const inputContainerEl = searchEl.createDiv('search-input-container document-search-input');
		this.inputEl = inputContainerEl.createEl('input', { type: 'text', placeholder: 'Find...' });
		this.countEl = inputContainerEl.createDiv('document-search-count');
		this.countEl.hide();
		this.inputEl.addEventListener('input', () => this.onSearchInput());

		const buttonsEl = searchEl.createDiv('document-search-buttons');
		this.createButton(buttonsEl, 'arrow-up', `Previous\n${hotkeyLabel(['Shift'], 'F3')}`, () => this.findPrevious());
		this.createButton(buttonsEl, 'arrow-down', `Next\n${hotkeyLabel([], 'F3')}`, () => this.findNext());
		this.createButton(buttonsEl, 'text-select', `Find all\n${hotkeyLabel(['Alt'], 'Enter')}`, () => this.findAll());
		this.optionButtons.set('matchCase', this.createButton(buttonsEl, 'case-sensitive', 'Match case', () => this.toggleOption('matchCase')));
		this.optionButtons.set('wholeWord', this.createButton(buttonsEl, 'whole-word', 'Whole word', () => this.toggleOption('wholeWord')));
		this.optionButtons.set('regex', this.createButton(buttonsEl, 'regex', 'Regular expression', () => this.toggleOption('regex')));
		this.regionEl = this.createButton(buttonsEl, 'message-square-quote', 'Search in: all prose', event => this.showRegionMenu(event));
		this.toggleEl = this.createButton(buttonsEl, 'chevron-down', 'Show replace', () => this.setReplaceMode(!this.replaceMode, true));
		const closeEl = searchEl.createDiv('clickable-icon document-search-close-button');
		setIcon(closeEl, 'x');
		setTooltip(closeEl, 'Exit search', { placement: 'top' });
		closeEl.addEventListener('click', event => {
			event.preventDefault();
			this.hide();
		});

		const replaceEl = this.containerEl.createDiv('document-replace');
		this.replaceInputEl = replaceEl.createEl('input', { cls: 'document-replace-input', type: 'text', placeholder: 'Replace...' });
		this.replaceInputEl.addEventListener('input', () => this.updateStatus());
		const replaceButtonsEl = replaceEl.createDiv('document-replace-buttons');
		this.createButton(replaceButtonsEl, 'arrow-up-down', 'Swap find and replace text', () => this.swapFields());
		this.createButton(replaceButtonsEl, 'replace', `Replace\n${hotkeyLabel([], 'Enter')}`, () => this.replaceCurrent());
		this.createButton(replaceButtonsEl, 'replace-all', `Replace all…\n${hotkeyLabel(['Mod', 'Alt'], 'Enter')}`, () => this.replaceAll());
		this.replaceOptionsEl = this.createButton(replaceButtonsEl, 'sliders-horizontal', '', event => this.showReplaceMenu(event));
		this.undoEl = this.createButton(replaceButtonsEl, 'undo-2', 'Undo last replacement', () => { void this.controller?.undoLast().then(() => this.updateStatus()); });
		this.undoEl.hide();
		this.statusEl = this.containerEl.createDiv({ cls: 'saga-find-status', attr: { role: 'status', 'aria-live': 'polite' } });
		this.statusEl.hide();
		this.unsubscribeBatch = subscribeBatch(() => this.updateStatus());

		const scope = this.scope = new Scope(app.scope);
		const always = (action: () => void) => () => { action(); return false; };
		const fromInput = (action: () => void) => (event: KeyboardEvent) => {
			if (event.isComposing || !this.inputFocused()) return undefined;
			action();
			return false;
		};
		scope.register([], 'F3', always(() => this.findNext()));
		scope.register(['Mod'], 'G', always(() => this.findNext()));
		scope.register(['Shift'], 'F3', always(() => this.findPrevious()));
		scope.register(['Mod', 'Shift'], 'G', always(() => this.findPrevious()));
		// Native: Enter in a non-empty Replace field replaces the current match and moves on; otherwise it finds the next.
		scope.register([], 'Enter', fromInput(() => {
			if (this.replaceMode && this.replaceInputEl.isActiveElement() && this.replaceInputEl.value !== '') this.replaceCurrent();
			else this.findNext();
		}));
		scope.register(['Shift'], 'Enter', fromInput(() => this.findPrevious()));
		scope.register(['Alt'], 'Enter', fromInput(() => this.findAll()));
		scope.register(['Mod', 'Alt'], 'Enter', (event: KeyboardEvent) => {
			if (event.isComposing || !this.replaceMode || !this.replaceInputEl.isActiveElement()) return undefined;
			this.replaceAll();
			return false;
		});
		const nextInput = (event: KeyboardEvent) => {
			if (!this.replaceMode) return undefined;
			if (this.inputEl.isActiveElement()) this.replaceInputEl.focus();
			else if (this.replaceInputEl.isActiveElement()) this.inputEl.focus();
			else return undefined;
			event.preventDefault();
			return false;
		};
		scope.register([], 'Tab', nextInput);
		scope.register(['Shift'], 'Tab', nextInput);
		scope.register([], 'Escape', always(() => this.hide()));
		extendScope?.(scope);
	}

	get isShown(): boolean { return this.shown; }

	/** Native `show`: prefill from the active scene's selection, focus, and search again. `replace` opens the Replace row. */
	show(session: ManuscriptFindSession, replace = false): void {
		if (this.session !== session) {
			this.unsubscribe?.();
			this.session = session;
			this.controller = new ManuscriptReplaceController(this.plugin, session);
			this.unsubscribe = session.subscribe(() => this.onSessionChange());
		}
		const selected = session.show();
		if (!this.shown) {
			this.shown = true;
			this.hostEl.prepend(this.containerEl);
		}
		// As natively: Find shows the search row only, Find and replace both rows; the chevron toggles in between.
		this.setReplaceMode(replace, false);
		if (selected) this.inputEl.value = selected;
		this.inputEl.focus();
		this.inputEl.select();
		this.pushScope();
		this.syncOptions();
		this.onSearchInput();
	}

	/**
	 * Open Find and Replace with another workflow's query, replacement and options (all others default), and search.
	 * Opening the bar never edits text; Replace all still builds its own reviewed match set.
	 */
	showPrefilled(session: ManuscriptFindSession, prefill: FindPrefill): void {
		this.show(session, true);
		if (prefill.preserveCase !== undefined) rememberedPreserveCase = prefill.preserveCase;
		session.setOptions({ ...DEFAULT_FIND_OPTIONS, ...prefill.options });
		this.inputEl.value = prefill.query;
		this.replaceInputEl.value = prefill.replacement;
		this.syncOptions();
		this.onSearchInput();
		this.replaceInputEl.focus();
	}

	/** Native dismissal: select the current match when focus is in Find, then refocus the scene. */
	hide(): void {
		if (!this.shown) return;
		const selectCurrent = this.inputFocused();
		this.detach();
		this.session?.hide(selectCurrent);
	}

	/** Close without moving focus (view closure, project switch). */
	close(): void {
		if (!this.shown) return;
		this.detach();
		this.session?.reset();
	}

	/** Find keys apply only while the manuscript leaf is the active leaf. */
	setKeyboardActive(active: boolean): void {
		this.keyboardActive = active;
		if (active && this.shown) this.pushScope();
		else this.popScope();
	}

	destroy(): void {
		this.close();
		this.requestCount.cancel();
		this.unsubscribe?.();
		this.unsubscribeBatch();
		this.unsubscribe = null;
		this.session = null;
		this.controller = null;
		this.containerEl.remove();
	}

	private inputFocused(): boolean { return this.inputEl.isActiveElement() || this.replaceInputEl.isActiveElement(); }

	private createButton(parentEl: HTMLElement, icon: string, tooltip: string, action: (event: MouseEvent) => void): HTMLButtonElement {
		return parentEl.createEl('button', { cls: 'clickable-icon document-search-button', attr: { type: 'button' } }, buttonEl => {
			setIcon(buttonEl, icon);
			if (tooltip) setTooltip(buttonEl, tooltip, { placement: 'top' });
			buttonEl.addEventListener('mousedown', event => event.preventDefault());
			buttonEl.addEventListener('click', event => {
				event.preventDefault();
				action(event);
			});
		});
	}

	private settings(): ReplaceSettings {
		return { replacement: this.replaceInputEl.value, linkMode: replacementLinkMode(), preserveCase: rememberedPreserveCase };
	}

	private setReplaceMode(on: boolean, focus: boolean): void {
		this.replaceMode = on;
		this.containerEl.toggleClass('mod-replace-mode', on);
		setIcon(this.toggleEl, on ? 'chevron-up' : 'chevron-down');
		setTooltip(this.toggleEl, on ? 'Hide replace' : 'Show replace', { placement: 'top' });
		this.toggleEl.setAttribute('aria-expanded', String(on));
		if (focus) (on ? this.replaceInputEl : this.inputEl).focus();
		this.updateStatus();
	}

	private toggleOption(key: 'matchCase' | 'wholeWord' | 'regex'): void {
		if (!this.session) return;
		const match = this.session.setOptions({ [key]: !this.session.findOptions[key] });
		this.syncOptions();
		this.inputEl.toggleClass('mod-no-match', !!this.inputEl.value && !match && !this.session.findOptions.regex);
		this.requestCount();
	}

	private showRegionMenu(event: MouseEvent): void {
		const session = this.session;
		if (!session) return;
		const menu = new Menu();
		for (const region of FIND_REGIONS) menu.addItem(item => item.setTitle(region.label).setChecked(session.findOptions.region === region.id)
			.onClick(() => { session.setOptions({ region: region.id }); this.syncOptions(); this.requestCount(); }));
		menu.addSeparator();
		// Off by default: link destinations are not prose. Matches there are found, never replaced.
		menu.addItem(item => item.setTitle('Include hidden link text').setChecked(session.findOptions.hiddenLinks)
			.onClick(() => { session.setOptions({ hiddenLinks: !session.findOptions.hiddenLinks }); this.syncOptions(); this.requestCount(); }));
		menu.addSeparator();
		menu.addItem(item => item.setTitle(dialogueQuotes() === 'single' ? 'Dialogue is text inside single quotes (style sheet)' : 'Dialogue is text inside double quotes').setIcon('info').setDisabled(true));
		menu.showAtMouseEvent(event);
	}

	private showReplaceMenu(event: MouseEvent): void {
		const wholeWord = !!this.session?.findOptions.wholeWord;
		const menu = new Menu();
		for (const mode of LINK_MODES) menu.addItem(item => item.setTitle(mode.label).setChecked(replacementLinkMode() === mode.id)
			.onClick(() => { setReplacementLinkMode(mode.id); this.updateStatus(); }));
		menu.addSeparator();
		menu.addItem(item => item.setTitle(wholeWord ? 'Preserve case' : 'Preserve case (needs Whole word)')
			.setChecked(rememberedPreserveCase && wholeWord).setDisabled(!wholeWord)
			.onClick(() => { rememberedPreserveCase = !rememberedPreserveCase; this.updateStatus(); }));
		menu.showAtMouseEvent(event);
	}

	private syncOptions(): void {
		const options = this.session?.findOptions;
		if (!options) return;
		for (const [key, button] of this.optionButtons) {
			button.toggleClass('is-active', options[key]);
			button.setAttribute('aria-pressed', String(options[key]));
		}
		const region = FIND_REGIONS.find(each => each.id === options.region)!;
		const restricted = options.region !== 'all' || options.hiddenLinks;
		this.regionEl.toggleClass('is-active', restricted);
		this.regionEl.setAttribute('aria-pressed', String(restricted));
		setTooltip(this.regionEl, `Search in: ${region.label.toLowerCase()}${options.hiddenLinks ? ', including hidden link text' : ''}`, { placement: 'top' });
		this.updateStatus();
	}

	/** Exchange the two fields' text (to reverse a replacement by hand), then search for the new query. */
	private swapFields(): void {
		if (!this.shown) return;
		const find = this.inputEl.value;
		this.inputEl.value = this.replaceInputEl.value;
		this.replaceInputEl.value = find;
		this.onSearchInput();
	}

	private replaceCurrent(): void {
		if (!this.shown || !this.controller) return;
		this.controller.replaceCurrent(this.settings());
		this.requestCount();
	}

	private replaceAll(): void {
		if (!this.shown || !this.controller || !this.session) return;
		const review = this.controller.review(this.settings());
		if (typeof review === 'string') { new Notice(review); return; }
		new ReplacePreviewModal(this.plugin, this.controller.workflow, review, mode => { setReplacementLinkMode(mode); this.updateStatus(); }).open();
	}

	private onSearchInput(): void {
		const query = this.inputEl.value;
		const match = this.session?.setQuery(query) ?? null;
		this.inputEl.toggleClass('mod-no-match', !!query && !match && !this.session?.findOptions.regex);
		this.requestCount();
	}

	private findNext(): void {
		if (!this.shown || !this.session) return;
		this.session.findNext();
		this.requestCount();
	}

	private findPrevious(): void {
		if (!this.shown || !this.session) return;
		this.session.findPrevious();
		this.requestCount();
	}

	private findAll(): void {
		if (!this.shown || !this.session) return;
		this.session.findAll();
	}

	private onSessionChange(): void {
		if (!this.shown) return;
		if (!this.session?.isOpen) {
			this.detach();
			return;
		}
		this.requestCount();
	}

	private updateCount(): void {
		if (!this.shown) return;
		const query = this.inputEl.value;
		const status = query && this.session ? this.session.status : { state: 'ready' as const };
		const [index, count] = query && this.session && status.state === 'ready' ? this.session.indexAndCount() : [0, 0];
		this.countEl.toggle(!!query);
		this.countEl.setText(status.state === 'searching' ? '…' : status.state === 'error' ? '!' : `${index} / ${count}`);
		if (this.session?.findOptions.regex) this.inputEl.toggleClass('mod-no-match', !!query && (status.state === 'error' || status.state === 'ready' && !count));
		this.updateStatus();
	}

	/**
	 * One line under the bar, only when there is something to say: a regex problem, scenes the count leaves out, a
	 * match in hidden link text, or the current match's link handling.
	 */
	private updateStatus(): void {
		const session = this.session;
		const mode = LINK_MODES.find(each => each.id === replacementLinkMode())!;
		setTooltip(this.replaceOptionsEl, `Replacement options\nLinks: ${mode.label}${rememberedPreserveCase && session?.findOptions.wholeWord ? '\nPreserve case' : ''}`, { placement: 'top' });
		this.undoEl.toggle(this.replaceMode && !!this.controller?.canUndo);
		let text = '', error = false;
		const status = this.inputEl.value && session ? session.status : null;
		// The count covers only scenes Find can read; say which are left out rather than presenting it as complete.
		const missing = ({ loading, unavailable }: { loading: number; unavailable: number }): string | null => {
			if (unavailable) { error = true; return `${unavailable.toLocaleString()} ${unavailable === 1 ? 'scene' : 'scenes'} could not be opened and ${unavailable === 1 ? 'is' : 'are'} not searched.`; }
			return loading ? `${loading.toLocaleString()} ${loading === 1 ? 'scene is' : 'scenes are'} still loading and not yet searched.` : null;
		};
		const gap = status?.state === 'ready' && session ? missing(session.coverage()) : null;
		if (status?.state === 'error') { text = status.message; error = true; }
		else if (status?.state === 'searching') text = 'Searching…';
		else if (gap) text = gap;
		else if (session?.current) {
			const link = session.currentLink();
			if (link?.hidden) text = `This match is in hidden link text: ${link.markup}. Find only; replacement never changes link destinations.`;
			else if (link && this.replaceMode) text = link.kind === 'external' && replacementLinkMode() === 'remove'
				? 'The current match is an external link label; Remove links keeps external links.'
				: `The current match is linked: ${mode.label.toLowerCase()}.`;
		}
		this.statusEl.setText(text);
		this.statusEl.toggleClass('is-error', error);
		this.statusEl.toggle(!!text);
	}

	private detach(): void {
		this.shown = false;
		this.requestCount.cancel();
		this.popScope();
		this.containerEl.detach();
		this.inputEl.value = '';
		this.inputEl.removeClass('mod-no-match');
		this.countEl.hide();
		this.statusEl.hide();
	}

	private pushScope(): void {
		if (this.scopePushed || !this.keyboardActive) return;
		this.app.keymap.pushScope(this.scope);
		this.scopePushed = true;
	}

	private popScope(): void {
		if (!this.scopePushed) return;
		this.app.keymap.popScope(this.scope);
		this.scopePushed = false;
	}
}
