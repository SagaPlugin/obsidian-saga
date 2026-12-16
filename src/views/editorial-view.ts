// Editorial: the sidebar that replaces Prose Analysis under the same view type and panel key. Metrics is a
// quantitative overview; Prose holds the detailed reports; Consistency lists usage differences and style
// deviations with their corrections; Style sheet shows the effective editorial conventions. All follow the
// analysed writing surface (the style sheet follows the active project), render only while shown, and only an
// explicit correction changes text.
// Presentation follows the Comments and Plot panels: a one-line header, a segmented control, Plot's bordered
// disclosures and Comments-style cards, with explanations behind "i" icons.
import { ItemView, setIcon, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type SagaPlugin from '../main';
import { VIEW_TYPE_PROSE_ANALYSIS } from '../main';
import { editorialNumber } from '../analysis/editorial-settings';
import { isCommonWord, type NoteProseResults } from '../analysis/analysis';
import {
	occurrence, sensoryOccurrences, wordOccurrences,
	type EditorialMetrics, type Occurrence, type ProseFilter, type RhythmBand, type RhythmRun, type RhythmSentence, type SceneRef,
} from '../analysis/editorial-analysis';
import { SENSORY_LABELS } from '../analysis/editorial-lexicon';
import { occurrenceLocation, revealOccurrence } from '../analysis/analysis-navigation';
import { createInfoIcon } from '../shared/setting-info';
import { dialogueBasis } from '../analysis/analysis-rules';
import type { ConsistencyCategory } from '../analysis/consistency';
import type { HighlightMode } from './analysis-toolbar';
import { ConsistencyTab, isConsistencyCategory, isConsistencyKind, type ConsistencyKindFilter } from './editorial-consistency';
import { StyleSheetTab } from './editorial-style-sheet';

type EditorialTab = 'metrics' | 'prose' | 'consistency' | 'style';
type ProseReport = 'vocabulary' | 'starters' | 'rhythm' | 'dialogue' | 'sensory';

const TABS: readonly { id: EditorialTab; label: string }[] = [
	{ id: 'metrics', label: 'Metrics' }, { id: 'prose', label: 'Prose' }, { id: 'consistency', label: 'Consistency' }, { id: 'style', label: 'Style sheet' },
];
const REPORTS: readonly { id: ProseReport; label: string }[] = [
	{ id: 'vocabulary', label: 'Vocabulary' }, { id: 'starters', label: 'Sentence starters' }, { id: 'rhythm', label: 'Sentence rhythm' },
	{ id: 'dialogue', label: 'Dialogue' }, { id: 'sensory', label: 'Sensory language' },
];
export const PROSE_FILTERS: readonly { id: ProseFilter; label: string }[] = [
	{ id: 'all', label: 'All prose' }, { id: 'narration', label: 'Narration' }, { id: 'dialogue', label: 'Dialogue' },
];
const METRIC_SECTIONS = ['structure', 'vocabulary', 'composition', 'stylistic', 'punctuation'] as const;
type MetricSection = typeof METRIC_SECTIONS[number];

/** What counts as dialogue now: double quotes, or single quotes when the effective style sheet sets them (D2). */
export const filterHelp = (): string => `${dialogueBasis()} Narration and Dialogue use only words, sentences or paragraphs wholly on that side; a sentence that mixes both counts under All prose only.`;
/** The icons Saga uses for these actions elsewhere: the formatting Highlight and Plot's "Open scene in manuscript". */
export const HIGHLIGHT_ICON = 'highlighter';
export const REVEAL_ICON = 'file-search';
const OCCURRENCE_LIMIT = 50;
const RHYTHM_BAR_MIN = 5, RHYTHM_BAR_GAP = 2;

const isTab = (value: unknown): value is EditorialTab => TABS.some(tab => tab.id === value);
const isReport = (value: unknown): value is ProseReport => REPORTS.some(report => report.id === value);
export const isProseFilter = (value: unknown): value is ProseFilter => PROSE_FILTERS.some(filter => filter.id === value);

const formatNumber = (value: number | null, digits = 1): string => value === null ? '—' : value.toLocaleString(undefined, { maximumFractionDigits: digits });
const formatPercent = (value: number | null): string => value === null ? '—' : `${formatNumber(value)}%`;
function formatMinutes(minutes: number): string {
	if (minutes < 1) return minutes > 0 ? '<1 min' : '0 min';
	const hours = Math.floor(minutes / 60), rest = Math.round(minutes % 60);
	return hours ? `${hours} h ${rest} min` : `${Math.round(minutes)} min`;
}
const sceneName = (path: string): string => path.split('/').pop()?.replace(/\.md$/iu, '') ?? path;

/** A full-width segmented control (the Comments filter). With `tabs`, it is the panel's tablist. */
export function segmentedControl<T extends string>(parent: HTMLElement, label: string, options: readonly { id: T; label: string }[], value: T,
	choose: (id: T) => void, settings: { disabled?: boolean; tabs?: boolean } = {}): HTMLElement {
	const group = parent.createDiv({ cls: 'saga-editorial-segmented', attr: { role: settings.tabs ? 'tablist' : 'group', 'aria-label': label } });
	const buttons = options.map(option => {
		const selected = option.id === value;
		const button = group.createEl('button', { cls: `saga-editorial-segment${selected ? ' is-active' : ''}`, text: option.label,
			attr: settings.tabs ? { type: 'button', role: 'tab', 'aria-selected': String(selected), tabindex: selected ? '0' : '-1' }
				: { type: 'button', 'aria-pressed': String(selected) } });
		button.disabled = !!settings.disabled;
		button.addEventListener('click', () => { if (!selected) choose(option.id); });
		return button;
	});
	if (settings.tabs) group.addEventListener('keydown', event => {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		const index = options.findIndex(option => option.id === value);
		const next = (index + (event.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length;
		event.preventDefault();
		choose(options[next]!.id);
		buttons[next]?.focus();
	});
	return group;
}

/** The one-line panel header: title left; the analysed surface, lens and loading pills right. */
export function panelHeader(container: HTMLElement, plugin: SagaPlugin, title: string): HTMLElement {
	const header = container.createDiv('saga-editorial-header');
	header.createEl('h3', { cls: 'saga-editorial-title', text: title });
	const analysis = plugin.analysis;
	if (!analysis.enabled) return header;
	const paths = analysis.currentPaths();
	const scope = header.createDiv({ cls: 'saga-editorial-scope', attr: { role: 'status' } });
	setIcon(scope.createSpan('saga-editorial-scope-icon'), analysis.isManuscript ? 'layers' : 'file-text');
	if (analysis.isManuscript) {
		scope.createSpan({ text: `${paths.length} ${paths.length === 1 ? 'scene' : 'scenes'}`, attr: { title: 'The scenes selected in the Binder' } });
		if (plugin.narrativeLens?.appliedQuery) scope.createSpan({ cls: 'saga-editorial-pill', text: 'Lens', attr: { title: 'The Narrative lens narrows the selected scenes.' } });
		const missing = paths.filter(path => analysis.documentText(path) === null);
		const unavailable = missing.filter(path => analysis.isUnavailable(path)).length, loading = missing.length - unavailable;
		if (loading) scope.createSpan({ cls: 'saga-editorial-pill is-warning', text: `${loading} loading`, attr: { title: 'Figures cover the scenes that have loaded so far.' } });
		if (unavailable) scope.createSpan({ cls: 'saga-editorial-pill is-warning', text: `${unavailable} unavailable`,
			attr: { title: `${unavailable === 1 ? 'A scene' : `${unavailable} scenes`} could not be opened, so the figures leave ${unavailable === 1 ? 'it' : 'them'} out. Retry in the manuscript.` } });
	} else {
		scope.createSpan({ cls: 'saga-editorial-scope-name', text: sceneName(paths[0] ?? ''), attr: { title: paths[0] ?? '' } });
	}
	return header;
}

/** Plot's bordered disclosure: quiet chevron, title, optional info and count; open state kept by the caller. */
export function fold(parent: HTMLElement, label: string, open: boolean, onToggle: (open: boolean) => void,
	extra: { count?: string; info?: string } = {}): HTMLElement {
	const details = parent.createEl('details', { cls: 'saga-editorial-fold' });
	details.open = open;
	const summary = details.createEl('summary', { cls: 'saga-editorial-fold-heading' });
	setIcon(summary.createSpan({ cls: 'saga-editorial-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
	summary.createEl('h4', { text: label });
	if (extra.info) createInfoIcon(summary, extra.info);
	if (extra.count !== undefined) summary.createSpan({ cls: 'saga-editorial-fold-count', text: extra.count });
	details.addEventListener('toggle', () => { if (details.isConnected) onToggle(details.open); });
	return details.createDiv('saga-editorial-fold-body');
}

/** A quiet 22 px icon button (Plot's), optionally a pressed toggle. */
export function quietIcon(parent: HTMLElement, icon: string, label: string, action: () => void, pressed?: boolean): HTMLButtonElement {
	const button = parent.createEl('button', { cls: `saga-editorial-icon${pressed ? ' is-active' : ''}`,
		attr: { type: 'button', 'aria-label': label, title: label, ...(pressed === undefined ? {} : { 'aria-pressed': String(pressed) }) } });
	setIcon(button, icon);
	button.addEventListener('click', event => { event.stopPropagation(); action(); });
	return button;
}

/**
 * A Comments-style card whose header toggles its body. Returns the body when expanded. `highlighted` marks the
 * card like a selected comment.
 */
export function expandableCard(parent: HTMLElement, open: boolean, toggle: () => void, header: (top: HTMLElement) => void,
	highlighted = false): HTMLElement | null {
	const card = parent.createDiv({ cls: `saga-editorial-card${open ? ' is-open' : ''}${highlighted ? ' is-selected' : ''}` });
	const top = card.createDiv({ cls: 'saga-editorial-card-top', attr: { role: 'button', tabindex: '0', 'aria-expanded': String(open) } });
	setIcon(top.createSpan({ cls: 'saga-editorial-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
	header(top);
	top.addEventListener('click', toggle);
	top.addEventListener('keydown', event => {
		if (event.target !== top || (event.key !== 'Enter' && event.key !== ' ')) return;
		event.preventDefault(); toggle();
	});
	return open ? card.createDiv('saga-editorial-card-body') : null;
}

/** Occurrences in manuscript order with `Chapter › Scene`; each reveals and revalidates its exact text. */
export function renderOccurrences(parent: HTMLElement, plugin: SagaPlugin, occurrences: readonly Occurrence[], total: number, detail?: (index: number) => string): void {
	const list = parent.createDiv({ cls: 'saga-editorial-occurrences' });
	if (!occurrences.length) { list.createDiv({ cls: 'saga-editorial-muted', text: 'No occurrences.' }); return; }
	const root = plugin.getActiveManuscriptRoot();
	occurrences.forEach((entry, index) => {
		const row = list.createDiv({ cls: 'saga-editorial-occurrence', attr: { role: 'button', tabindex: '0', title: 'Show this text in the manuscript' } });
		const location = row.createDiv({ cls: 'saga-editorial-occurrence-location', text: occurrenceLocation(root, entry.path) });
		if (detail) location.createSpan({ cls: 'saga-editorial-occurrence-detail', text: detail(index) });
		const context = row.createDiv('saga-editorial-occurrence-context');
		if (entry.clippedStart) context.appendText('…');
		context.appendText(entry.context.slice(0, entry.contextFrom));
		context.createEl('mark', { text: entry.context.slice(entry.contextFrom, entry.contextTo) });
		context.appendText(entry.context.slice(entry.contextTo));
		if (entry.clippedEnd) context.appendText('…');
		const reveal = (event: Event) => { event.stopPropagation(); revealOccurrence(plugin, entry); };
		row.addEventListener('click', reveal);
		row.addEventListener('keydown', event => {
			if (event.target !== row || (event.key !== 'Enter' && event.key !== ' ')) return;
			event.preventDefault(); reveal(event);
		});
	});
	if (total > occurrences.length) list.createDiv({ cls: 'saga-editorial-muted', text: `First ${occurrences.length} of ${total.toLocaleString()}` });
}

interface EditorialState { tab: EditorialTab; report: ProseReport; filter: ProseFilter; excludeCommonWords: boolean; sections: MetricSection[];
	consistencyKind: ConsistencyKindFilter; consistencyCategory: ConsistencyCategory | 'all'; }
interface EditorialMemory extends EditorialState { folds: [string, boolean][]; expanded: string[]; rhythmScene: string | null; scroll: number;
	consistencyExpanded: string[]; consistencyFolds: [string, boolean][]; styleFolds: [string, boolean][]; }

/**
 * Where the author was in Editorial, kept for the plugin session. Participating panels detach each other, so
 * hopping to Comments and back opens a new view; it resumes here. A plugin reload or restart starts fresh
 * (Obsidian's saved workspace still restores the tab, report and filters through `getState`).
 */
let editorialMemory: EditorialMemory | null = null;

/** Scroll to `target` once the reopened panel has laid out its content. */
export function restoreScroll(container: HTMLElement, target: number): void {
	container.scrollTop = target;
	window.requestAnimationFrame(() => { if (container.isConnected) container.scrollTop = target; });
}

export class EditorialView extends ItemView {
	private tab: EditorialTab = 'metrics';
	private report: ProseReport = 'vocabulary';
	private filter: ProseFilter = 'all';
	private excludeCommonWords = true;
	private openSections = new Set<MetricSection>(['structure']);
	/** Report disclosure and card state for this view's lifetime; never persisted. */
	private folds = new Map<string, boolean>();
	private expanded = new Set<string>();
	/** The scene whose sentence sequence Rhythm draws; follows the edited scene until chosen. */
	private rhythmScene: string | null = null;
	private unsubscribe?: () => void;
	private resize?: ResizeObserver;
	/** A refresh arrived while the panel was hidden; render once it is shown again. */
	private dirty = false;
	/** A scroll position restored from session memory, applied after the next render. */
	private pendingScroll: number | null = null;
	private readonly consistency: ConsistencyTab;
	private readonly styleSheet: StyleSheetTab;

	constructor(leaf: WorkspaceLeaf, private readonly plugin: SagaPlugin) {
		super(leaf);
		this.consistency = new ConsistencyTab(plugin, () => this.renderView(), () => this.change(() => {}));
		this.styleSheet = new StyleSheetTab(plugin);
		const memory = editorialMemory;
		if (!memory) return;
		this.tab = memory.tab; this.report = memory.report; this.filter = memory.filter; this.excludeCommonWords = memory.excludeCommonWords;
		this.openSections = new Set(memory.sections); this.folds = new Map(memory.folds); this.expanded = new Set(memory.expanded);
		this.rhythmScene = memory.rhythmScene; this.pendingScroll = memory.scroll;
		this.consistency.kind = memory.consistencyKind; this.consistency.category = memory.consistencyCategory;
		for (const key of memory.consistencyExpanded) this.consistency.expanded.add(key);
		for (const [key, open] of memory.consistencyFolds) this.consistency.folds.set(key, open);
		for (const [key, open] of memory.styleFolds) this.styleSheet.folds.set(key, open);
	}

	getViewType(): string { return VIEW_TYPE_PROSE_ANALYSIS; }
	getDisplayText(): string { return 'Editorial'; }
	getIcon(): string { return 'scan-text'; }

	getState(): Record<string, unknown> {
		const state: EditorialState = { tab: this.tab, report: this.report, filter: this.filter, excludeCommonWords: this.excludeCommonWords, sections: [...this.openSections],
			consistencyKind: this.consistency.kind, consistencyCategory: this.consistency.category };
		return { ...state };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		if (state && typeof state === 'object') {
			const value = state as Record<string, unknown>;
			if (isTab(value.tab)) this.tab = value.tab;
			if (isReport(value.report)) this.report = value.report;
			if (isProseFilter(value.filter)) this.filter = value.filter;
			if (typeof value.excludeCommonWords === 'boolean') this.excludeCommonWords = value.excludeCommonWords;
			if (Array.isArray(value.sections)) this.openSections = new Set(value.sections.filter((section): section is MetricSection => METRIC_SECTIONS.includes(section as MetricSection)));
			if (isConsistencyKind(value.consistencyKind)) this.consistency.kind = value.consistencyKind;
			if (isConsistencyCategory(value.consistencyCategory)) this.consistency.category = value.consistencyCategory;
		}
		await super.setState(state, result);
		this.schedule();
	}

	async onOpen(): Promise<void> {
		this.plugin.participatingPanelOpened('proseAnalysis');
		this.unsubscribe = this.plugin.analysis.subscribe(() => this.schedule());
		this.consistency.open(() => this.schedule());
		this.resize = new ResizeObserver(() => { if (this.dirty && this.contentEl.isShown()) this.renderView(); });
		this.resize.observe(this.contentEl);
		this.renderView();
	}

	async onClose(): Promise<void> {
		this.unsubscribe?.(); this.unsubscribe = undefined;
		this.resize?.disconnect(); this.resize = undefined;
		editorialMemory = { tab: this.tab, report: this.report, filter: this.filter, excludeCommonWords: this.excludeCommonWords,
			sections: [...this.openSections], folds: [...this.folds], expanded: [...this.expanded], rhythmScene: this.rhythmScene,
			scroll: this.contentEl.scrollTop, consistencyKind: this.consistency.kind, consistencyCategory: this.consistency.category,
			consistencyExpanded: [...this.consistency.expanded], consistencyFolds: [...this.consistency.folds], styleFolds: [...this.styleSheet.folds] };
		this.expanded.clear(); this.folds.clear();
		this.consistency.close();
		this.plugin.participatingPanelClosed('proseAnalysis');
	}

	/** Hidden panels do no analysis work; the next show renders once. */
	private schedule(): void {
		if (!this.contentEl.isShown()) { this.dirty = true; return; }
		this.renderView();
	}

	private change(update: () => void): void {
		update();
		this.app.workspace.requestSaveLayout();
		this.renderView();
	}

	renderView(): void {
		const container = this.contentEl;
		if (!container) return;
		this.dirty = false;
		const scroll = this.pendingScroll ?? container.scrollTop, resumed = this.pendingScroll !== null;
		this.pendingScroll = null;
		container.empty();
		container.addClass('wa-sidebar-panel-container', 'saga-editorial-panel');
		panelHeader(container, this.plugin, 'Editorial');
		const analysis = this.plugin.analysis;
		if (!analysis.enabled) {
			container.createEl('p', { cls: 'wa-panel-empty', text: 'Open a manuscript note, or select scenes in the Binder, to analyse their prose.' });
			return;
		}
		segmentedControl(container, 'Editorial views', TABS, this.tab, tab => this.change(() => {
			// Consistency's per-scene hits are disposable: released when its tab is left.
			if (this.tab === 'consistency') analysis.cache.releaseConsistency();
			this.tab = tab;
		}), { tabs: true });
		const body = container.createDiv({ cls: 'saga-editorial-body', attr: { role: 'tabpanel' } });
		if (this.tab === 'style') this.styleSheet.render(body);
		else if (!analysis.cache.hasText) {
			body.createEl('p', { cls: 'wa-panel-empty', text: 'Write some text to generate statistics.' });
			return;
		}
		else if (this.tab === 'metrics') this.renderMetrics(body);
		else if (this.tab === 'consistency') this.consistency.render(body);
		else this.renderProse(body);
		if (resumed) restoreScroll(container, scroll); else container.scrollTop = scroll;
	}

	private reportFold(parent: HTMLElement, key: string, label: string, defaultOpen: boolean, extra: { count?: string; info?: string } = {}): HTMLElement {
		const id = `${this.report}:${key}`;
		return fold(parent, label, this.folds.get(id) ?? defaultOpen, open => { this.folds.set(id, open); }, extra);
	}

	private toggleExpanded(key: string): void {
		if (this.expanded.has(key)) this.expanded.delete(key); else this.expanded.add(key);
		this.renderView();
	}

	// -----------------------------------------------------------------------------------------------------
	// Metrics

	private metrics(): EditorialMetrics {
		const settings = this.plugin.settings;
		return this.plugin.analysis.cache.metrics(settings, {
			sentenceShortMax: settings.sentenceShortMax, sentenceMedMax: settings.sentenceMedMax, paragraphMedMax: settings.paragraphMedMax,
			wordsPerMinute: editorialNumber(settings, 'editorialReadingSpeed'), mattrWindow: editorialNumber(settings, 'editorialMattrWindow'),
		});
	}

	private renderMetrics(body: HTMLElement): void {
		const metrics = this.metrics(), prose = metrics.prose, settings = this.plugin.settings;
		const cache = this.plugin.analysis.cache;
		const cards = body.createDiv('saga-editorial-cards');
		this.card(cards, 'FK grade', String(prose.fleschKincaidGrade), 'Flesch–Kincaid grade level, an estimate: 0.39 × words per sentence + 11.8 × syllables per word − 15.59 (at least 0). Invented names, unusual language and dialogue affect it.');
		this.card(cards, 'Reading ease', String(prose.fleschReadingEase), 'Flesch reading ease, an estimate from 0 to 100: 206.835 − 1.015 × words per sentence − 84.6 × syllables per word. Higher reads more easily.');
		this.card(cards, 'Avg sentence', `${prose.avgSentenceLength} w`, 'Words per sentence. Sentences end at . ! or ?; for this measure line breaks are joined, as before.');
		this.card(cards, 'Avg word', `${prose.avgWordLength} c`, 'Characters per word.');
		this.card(cards, 'Avg paragraph', metrics.averageParagraph === null ? '—' : `${formatNumber(metrics.averageParagraph)} w`, 'Words per paragraph. A paragraph is a non-empty line, as in Paragraph length highlighting.');
		this.card(cards, 'Reading time', formatMinutes(metrics.readingMinutes), `${metrics.words.toLocaleString()} words ÷ ${metrics.wordsPerMinute} words per minute (Settings → Sentence & Paragraph pacing).`);

		const dialogue = cache.dialogue(), passive = cache.passiveCounts();
		const passivePercent = passive.sentences ? Math.round(passive.passive / passive.sentences * 100) : 0;
		const composition = body.createDiv('saga-editorial-composition');
		this.meter(composition, `Dialogue ${dialogue.dialogue}%`, `Narration ${dialogue.description}%`, dialogue.dialogue, 'is-dialogue',
			`Share of visible characters inside dialogue, and the rest. ${dialogueBasis()}`, 'dialogueHighlight', 'Dialogue highlight');
		this.meter(composition, `Passive sentences ${passivePercent}%`, `${passive.passive.toLocaleString()} of ${passive.sentences.toLocaleString()}`, passivePercent, 'is-passive',
			'Sentences containing at least one passive-voice candidate, out of all sentences. The highlight marks the candidate phrase itself. A heuristic candidate, not a verdict.',
			'passiveHighlight', 'Passive voice highlight');

		this.section(body, 'structure', 'Structure', list => {
			this.row(list, 'Sentences', metrics.sentences.toLocaleString(), 'Word-containing sentences; here line breaks also end a sentence, as in Sentence length highlighting.');
			this.row(list, 'Median sentence', metrics.medianSentence === null ? '—' : `${formatNumber(metrics.medianSentence)} w`, 'The middle sentence length in words.');
			this.row(list, 'Length variation', metrics.sentenceDeviation === null ? '—' : `± ${formatNumber(metrics.sentenceDeviation)} w`, 'Standard deviation of sentence lengths in words (population). Descriptive, not a quality score.');
			this.row(list, 'Short sentences', formatPercent(metrics.shortSentencePercent), `Sentences of at most ${settings.sentenceShortMax} words.`, row => this.highlightToggle(row, 'sentenceLength', 'Sentence length highlight'));
			this.row(list, 'Long sentences', formatPercent(metrics.longSentencePercent), `Sentences of more than ${settings.sentenceMedMax} words.`);
			this.row(list, 'Long paragraphs', formatPercent(metrics.longParagraphPercent), `Paragraphs (non-empty lines) of more than ${settings.paragraphMedMax} words.`, row => this.highlightToggle(row, 'paragraphLength', 'Paragraph length highlight'));
			this.positionRow(list, 'Longest sentence', metrics.longestSentence);
			this.positionRow(list, 'Longest paragraph', metrics.longestParagraph);
			this.row(list, 'Sentence rhythm', '', 'Sentence lengths in manuscript order, with stretches of similar lengths.', row => this.reportLink(row, 'rhythm'));
		});
		this.section(body, 'vocabulary', 'Vocabulary', list => {
			this.row(list, 'Words', metrics.words.toLocaleString(), 'Visible words.');
			this.row(list, 'Unique words', metrics.uniqueWords.toLocaleString(), 'Distinct word forms, ignoring case and apostrophe style.');
			this.row(list, 'Single-use words', metrics.singleUseWords.toLocaleString(), 'Distinct word forms used exactly once here.');
			this.row(list, 'Diversity (MATTR)', metrics.mattr === null ? 'Too little text' : formatNumber(metrics.mattr, 3),
				`The mean share of distinct words in every ${metrics.mattrWindow}-word window inside one scene. Compare only values with the same window. ${metrics.mattr === null ? `No scene has ${metrics.mattrWindow} words yet.` : ''}`);
			this.row(list, 'Common words', formatPercent(metrics.commonPercent), 'Share of words in the built-in common-word list (articles, pronouns, auxiliaries…).');
			this.row(list, 'Syllables per word', formatNumber(metrics.syllablesPerWord, 2), 'Estimated syllables per word, as readability counts them.');
			this.row(list, 'Polysyllabic words', formatPercent(metrics.polysyllabicPercent), 'Words estimated to have three or more syllables.');
			this.row(list, 'Word frequencies', '', 'Ranked word frequencies.', row => this.reportLink(row, 'vocabulary'));
		});
		this.section(body, 'composition', 'Composition', list => {
			this.row(list, 'Dialogue passages', metrics.dialoguePassages.toLocaleString(), `Quoted passages containing words. ${dialogueBasis()}`);
			this.row(list, 'Average passage', metrics.averageDialoguePassage === null ? '—' : `${formatNumber(metrics.averageDialoguePassage)} w`, 'Words per quoted passage.');
			this.row(list, 'Dialogue report', '', 'Passage lengths, dialogue tags and long speeches.', row => this.reportLink(row, 'dialogue'));
		});
		this.section(body, 'stylistic', 'Stylistic patterns', list => {
			this.row(list, 'Adverbs', this.rate(metrics.adverbsPer1000), 'Word watcher’s -ly adverb candidates per 1,000 words (adverb exceptions excluded).', row => this.highlightToggle(row, 'wordWatcher', 'Word watcher highlight'));
			this.row(list, 'Forbidden words', metrics.forbidden.toLocaleString(), 'Matches to the Forbidden Words list.', row => this.highlightToggle(row, 'wordWatcher', 'Word watcher highlight'));
			this.row(list, 'Filter words', this.rate(metrics.filterWordsPer1000), 'Filter-word candidates per 1,000 words.', row => this.highlightToggle(row, 'filterWords', 'Filter words highlight'));
			this.row(list, 'Show vs Tell', this.rate(metrics.showVsTellPer1000), 'Show vs Tell candidates per 1,000 words. Heuristic candidates, not errors.', row => this.highlightToggle(row, 'showVsTell', 'Show vs Tell highlight'));
			this.row(list, 'Repeated starters', formatPercent(metrics.repeatedStarterPercent), 'Sentences in a cluster where the same first word opens at least 3 of 5 consecutive sentences in a scene.', row => this.reportLink(row, 'starters'));
		});
		this.section(body, 'punctuation', 'Punctuation', list => {
			this.row(list, 'Questions', formatPercent(metrics.questionPercent), 'Sentences ending with a question mark.');
			this.row(list, 'Exclamations', formatPercent(metrics.exclamationPercent), 'Sentences ending with an exclamation mark.');
			this.row(list, 'Em dashes', this.rate(metrics.emDashesPer1000), 'Each — or -- per 1,000 words.');
			this.row(list, 'Ellipses', this.rate(metrics.ellipsesPer1000), 'Each … or run of three or more periods per 1,000 words.');
			this.row(list, 'Semicolons', this.rate(metrics.semicolonsPer1000), 'Semicolons per 1,000 words.');
			this.row(list, 'Contractions', this.rate(metrics.contractionsPer1000), 'Contracted words (n’t, ’re, ’ve, ’ll, ’d, ’m and non-possessive ’s forms such as it’s) per 1,000 words.');
		});
	}

	private rate(value: number | null): string { return value === null ? '—' : `${formatNumber(value)} / 1k`; }

	/** A static figure: no hover or pointer cue, because it does nothing when clicked. */
	private card(parent: HTMLElement, label: string, value: string, tooltip: string): void {
		const card = parent.createDiv({ cls: 'saga-editorial-figure', attr: { title: tooltip } });
		card.createDiv({ cls: 'saga-editorial-figure-value', text: value });
		card.createDiv({ cls: 'saga-editorial-figure-label', text: label });
	}

	/** A labelled proportion bar with its highlight toggle. */
	private meter(parent: HTMLElement, label: string, detail: string, percent: number, cls: string, info: string, mode: HighlightMode, modeLabel: string): void {
		const meter = parent.createDiv('saga-editorial-meter');
		const top = meter.createDiv('saga-editorial-meter-top');
		top.createSpan({ cls: 'saga-editorial-meter-label', text: label });
		createInfoIcon(top, info);
		top.createSpan({ cls: 'saga-editorial-meter-detail', text: detail });
		this.highlightToggle(top, mode, modeLabel);
		const bar = meter.createDiv({ cls: `saga-editorial-meter-bar ${cls}`, attr: { role: 'img', 'aria-label': `${label}, ${detail}` } });
		bar.createDiv('saga-editorial-meter-fill').setCssProps({ width: `${Math.max(0, Math.min(100, percent))}%` });
	}

	private section(parent: HTMLElement, id: MetricSection, title: string, build: (list: HTMLElement) => void): void {
		const body = fold(parent, title, this.openSections.has(id), open => {
			if (open) this.openSections.add(id); else this.openSections.delete(id);
			this.app.workspace.requestSaveLayout();
		});
		build(body.createDiv('saga-editorial-rows'));
	}

	private row(parent: HTMLElement, label: string, value: string, tooltip: string, action?: (row: HTMLElement) => void): HTMLElement {
		const row = parent.createDiv('saga-editorial-row');
		row.createSpan({ cls: 'saga-editorial-row-label', text: label, attr: { title: tooltip } });
		row.createSpan({ cls: 'saga-editorial-row-value', text: value, attr: { title: tooltip } });
		const actions = row.createDiv('saga-editorial-row-actions');
		action?.(actions);
		return row;
	}

	private positionRow(parent: HTMLElement, label: string, position: EditorialMetrics['longestSentence']): void {
		this.row(parent, label, position ? `${position.words.toLocaleString()} w` : '—', `The ${label.toLowerCase()} in words.`, actions => {
			if (!position) return;
			quietIcon(actions, REVEAL_ICON, `Show the ${label.toLowerCase()} in the manuscript`, () => {
				const scene = this.plugin.analysis.cache.sceneRefs().find(ref => ref.path === position.path);
				if (scene) revealOccurrence(this.plugin, occurrence(scene, position.from, position.to));
			});
		});
	}

	/** Activates through the Highlighting menu's state action: identical combinations, exclusions and refresh. */
	private highlightToggle(parent: HTMLElement, key: HighlightMode, label: string): void {
		const active = this.plugin.states[key];
		quietIcon(parent, HIGHLIGHT_ICON, active ? `${label}: on` : `${label}: off`, () => this.plugin.setHighlightMode(key, !this.plugin.states[key]), active);
	}

	private reportLink(parent: HTMLElement, report: ProseReport): void {
		const label = REPORTS.find(item => item.id === report)!.label;
		quietIcon(parent, 'arrow-up-right', `Open the ${label} report`, () => this.change(() => { this.tab = 'prose'; this.report = report; }));
	}

	// -----------------------------------------------------------------------------------------------------
	// Prose

	private renderProse(body: HTMLElement): void {
		const controls = body.createDiv('saga-editorial-controls');
		const select = controls.createEl('select', { cls: 'dropdown saga-editorial-report', attr: { 'aria-label': 'Report' } });
		for (const report of REPORTS) select.createEl('option', { value: report.id, text: report.label });
		select.value = this.report;
		select.addEventListener('change', () => { if (isReport(select.value)) this.change(() => { this.report = select.value as ProseReport; }); });
		const filterApplies = this.report !== 'dialogue';
		createInfoIcon(controls, filterApplies ? filterHelp() : `The Dialogue report always covers all prose. ${dialogueBasis()} Speakers are never inferred.`);
		segmentedControl(body, 'Text', PROSE_FILTERS, filterApplies ? this.filter : 'all', filter => this.change(() => { this.filter = filter; }), { disabled: !filterApplies });
		const refs = this.plugin.analysis.cache.sceneRefs();
		if (this.report === 'vocabulary') this.renderVocabulary(body, refs);
		else if (this.report === 'starters') this.renderStarters(body);
		else if (this.report === 'rhythm') this.renderRhythm(body, refs);
		else if (this.report === 'dialogue') this.renderDialogue(body);
		else this.renderSensory(body, refs);
	}

	private renderVocabulary(body: HTMLElement, refs: readonly SceneRef[]): void {
		const cache = this.plugin.analysis.cache;
		const section = body.createDiv('saga-editorial-vocabulary');
		const header = section.createDiv('saga-editorial-list-heading');
		header.createEl('h4', { text: 'Vocabulary density' });
		const toggle = header.createEl('label', { cls: 'wa-toggle-control-label' });
		const checkbox = toggle.createEl('input', { type: 'checkbox' });
		checkbox.checked = this.excludeCommonWords;
		toggle.createSpan({ text: ' Filter common words' });
		checkbox.addEventListener('change', () => this.change(() => { this.excludeCommonWords = checkbox.checked; }));
		let dataset: [string, number][];
		if (this.filter === 'all') {
			const results: NoteProseResults = cache.prose();
			dataset = (this.excludeCommonWords ? results.wordFreq : results.allWordFreq).slice(0, 20);
		} else {
			const counts = cache.vocabulary(this.filter);
			dataset = (this.excludeCommonWords ? counts.filter(([word]) => !isCommonWord(word)) : counts).slice(0, 20);
		}
		const list = section.createDiv('wa-freq-bars-list');
		if (!dataset.length) {
			list.setCssProps({ '--wa-freq-count-width': '5ch' });
			list.createEl('p', { cls: 'wa-panel-empty', text: 'No words matched filters.' });
			return;
		}
		const max = dataset[0]![1];
		const rows = dataset.map(([word, count]) => ({ word, count, label: `${count.toLocaleString()}×` }));
		list.setCssProps({ '--wa-freq-count-width': `${Math.max(4, ...rows.map(item => item.label.length))}ch` });
		for (const { word, count, label } of rows) {
			const key = `vocabulary:${this.filter}:${word}`;
			const open = this.expanded.has(key);
			const row = list.createDiv({ cls: `wa-freq-bar-row saga-editorial-freq-row${open ? ' is-open' : ''}`,
				attr: { role: 'button', tabindex: '0', 'aria-expanded': String(open), title: open ? 'Hide occurrences' : 'Show occurrences' } });
			row.createSpan({ cls: 'wa-freq-row-word', text: word });
			row.createSpan({ cls: 'wa-freq-row-count', text: label });
			row.createDiv('wa-freq-bar-graph-track').createDiv('wa-freq-bar-graph-fill').setCssProps({ width: `${(count / max) * 100}%` });
			row.addEventListener('click', () => this.toggleExpanded(key));
			row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.toggleExpanded(key); } });
			if (open) {
				const found = wordOccurrences(refs, word, this.filter, OCCURRENCE_LIMIT);
				renderOccurrences(list.createDiv('saga-editorial-freq-occurrences'), this.plugin, found.occurrences, found.total);
			}
		}
	}

	private renderStarters(body: HTMLElement): void {
		const report = this.plugin.analysis.cache.starters(this.filter);
		if (!report.eligible) { body.createEl('p', { cls: 'wa-panel-empty', text: 'No sentences match this filter.' }); return; }
		const table = (key: string, title: string, rows: typeof report.words, unit: string, total: number, open: boolean) => {
			const list = this.reportFold(body, key, title, open, { count: rows.length ? String(rows.length) : '', info: `Repeated first ${key === 'phrases' ? 'two words' : 'words'} of ${total.toLocaleString()} ${unit}s, with their share.` })
				.createDiv('saga-editorial-rows');
			if (!rows.length) { list.createDiv({ cls: 'saga-editorial-muted', text: 'No repeated openings.' }); return; }
			for (const row of rows) this.row(list, row.opening, `${row.count.toLocaleString()} · ${formatPercent(row.percent)}`, `${row.count} of the ${unit}s here start this way.`);
		};
		table('words', 'Opening words', report.words, 'sentence', report.eligible, true);
		table('phrases', 'Two-word openings', report.phrases, 'sentence', report.eligible, false);
		table('paragraphs', 'Paragraph openings', report.paragraphWords, 'paragraph', report.paragraphsEligible, false);
		const clusters = (key: string, title: string, entries: typeof report.clusters, describe: (count: number) => string, info: string) => {
			const list = this.reportFold(body, key, title, true, { count: String(entries.length), info });
			if (!entries.length) { list.createDiv({ cls: 'saga-editorial-muted', text: 'None found.' }); return; }
			const root = this.plugin.getActiveManuscriptRoot();
			entries.slice(0, 100).forEach((entry, index) => {
				const id = `${key}:${this.filter}:${index}:${entry.cluster.word}`;
				const card = expandableCard(list, this.expanded.has(id), () => this.toggleExpanded(id), top => {
					const main = top.createDiv('saga-editorial-card-main');
					const line = main.createDiv('saga-editorial-card-line');
					line.createSpan({ cls: 'saga-editorial-card-title', text: `“${entry.cluster.word}”` });
					line.createSpan({ cls: 'saga-editorial-card-note', text: describe(entry.cluster.members.length) });
					main.createDiv({ cls: 'saga-editorial-card-meta', text: occurrenceLocation(root, entry.examples[0]!.path) });
				});
				if (card) renderOccurrences(card, this.plugin, entry.examples, entry.examples.length);
			});
			if (entries.length > 100) list.createDiv({ cls: 'saga-editorial-muted', text: `First 100 of ${entries.length}` });
		};
		clusters('sentence-clusters', 'Repeated sentence openings', report.clusters, count => `opens ${count} nearby sentences`,
			'The same first word opens at least 3 of 5 consecutive sentences in one scene. A pattern, not an error.');
		clusters('paragraph-clusters', 'Repeated paragraph openings', report.paragraphClusters, count => `opens ${count} paragraphs in a row`,
			'The same first word opens 3 or more consecutive paragraphs in one scene. A pattern, not an error.');
	}

	private renderRhythm(body: HTMLElement, refs: readonly SceneRef[]): void {
		const settings = this.plugin.settings;
		const short = settings.sentenceShortMax, medium = settings.sentenceMedMax;
		const report = this.plugin.analysis.cache.rhythm(this.filter, short, medium);
		if (!report.sentences.length) { body.createEl('p', { cls: 'wa-panel-empty', text: 'No sentences match this filter.' }); return; }
		const bandInfo = `Short: at most ${short} words; long: more than ${medium} words (Settings → Sentence & Paragraph pacing).`;

		// Distribution: sentence counts per length range, readable at any panel width.
		const distribution = this.reportFold(body, 'distribution', 'Length distribution', true,
			{ count: `${report.sentences.length.toLocaleString()} sentences`, info: `How many sentences fall in each length range. ${bandInfo}` });
		const edges = [...new Set([0, 5, 10, 15, 20, 25, 30, 40, short, medium])].filter(edge => edge >= 0).sort((a, b) => a - b);
		const bins = edges.map((low, index) => ({ low: low + 1, high: edges[index + 1] ?? Infinity, count: 0 }));
		for (const sentence of report.sentences) bins.find(bin => sentence.words >= bin.low && sentence.words <= bin.high)!.count++;
		const shown = bins.filter((bin, index) => bin.count || bins.slice(index + 1).some(next => next.count));
		const max = Math.max(1, ...shown.map(bin => bin.count));
		const list = distribution.createDiv('wa-freq-bars-list saga-editorial-distribution');
		list.setCssProps({ '--wa-freq-count-width': `${Math.max(3, String(max).length + 1)}ch` });
		for (const bin of shown) {
			const label = bin.high === Infinity ? `${bin.low}+ w` : bin.low === bin.high ? `${bin.low} w` : `${bin.low}–${bin.high} w`;
			const band: RhythmBand = bin.high <= short ? 'short' : bin.low > medium ? 'long' : 'medium';
			const row = list.createDiv({ cls: 'wa-freq-bar-row', attr: { title: `${bin.count} sentences of ${label.replace(' w', ' words')}` } });
			row.createSpan({ cls: 'wa-freq-row-word', text: label });
			row.createSpan({ cls: 'wa-freq-row-count', text: bin.count.toLocaleString() });
			row.createDiv('wa-freq-bar-graph-track').createDiv(`wa-freq-bar-graph-fill saga-rhythm-band is-${band}`).setCssProps({ width: `${bin.count / max * 100}%` });
		}

		// Sequence: one scene at a time, wrapped into rows so every sentence keeps a readable bar.
		const scenes = [...new Set(report.sentences.map(sentence => sentence.scene))];
		const target = this.plugin.analysis.manuscriptTarget()?.path;
		const current = scenes.find(scene => refs[scene]?.path === this.rhythmScene)
			?? scenes.find(scene => refs[scene]?.path === target) ?? scenes[0]!;
		const sequence = this.reportFold(body, 'sequence', 'Sentence sequence', true,
			{ info: `Each bar is one sentence of the scene, in order. Dashed lines mark the short and long limits. ${bandInfo} Click a bar to show its sentence.` });
		const stepper = sequence.createDiv('saga-editorial-stepper');
		const position = scenes.indexOf(current);
		const step = (offset: number) => { this.rhythmScene = refs[scenes[position + offset]!]?.path ?? null; this.renderView(); };
		const previous = quietIcon(stepper, 'chevron-left', 'Previous scene', () => step(-1));
		previous.disabled = position <= 0;
		const root = this.plugin.getActiveManuscriptRoot();
		stepper.createDiv({ cls: 'saga-editorial-stepper-label', text: occurrenceLocation(root, refs[current]!.path), attr: { title: `Scene ${position + 1} of ${scenes.length}` } });
		stepper.createSpan({ cls: 'saga-editorial-fold-count', text: `${position + 1}/${scenes.length}` });
		const next = quietIcon(stepper, 'chevron-right', 'Next scene', () => step(1));
		next.disabled = position >= scenes.length - 1;
		const sentences = report.sentences.filter(sentence => sentence.scene === current);
		this.rhythmChart(sequence, refs[current]!, sentences, short, medium);

		const groups: { kind: RhythmRun['kind']; title: string; tooltip: string }[] = [
			{ kind: 'similar', title: 'Similar-length stretches', tooltip: 'Four or more consecutive sentences within two words of each other.' },
			{ kind: 'short', title: 'Short clusters', tooltip: 'Three or more consecutive short sentences.' },
			{ kind: 'long', title: 'Long clusters', tooltip: 'Three or more consecutive long sentences.' },
			{ kind: 'shift', title: 'Abrupt shifts', tooltip: 'A short sentence directly beside a long one.' },
		];
		for (const group of groups) {
			const runs = report.runs.filter(run => run.kind === group.kind);
			const groupBody = this.reportFold(body, `runs:${group.kind}`, group.title, false,
				{ count: runs.length.toLocaleString(), info: `${group.tooltip} Sequences never cross a scene; patterns are descriptive.` });
			if (!runs.length) { groupBody.createDiv({ cls: 'saga-editorial-muted', text: 'None found.' }); continue; }
			const listed = runs.slice(0, OCCURRENCE_LIMIT);
			renderOccurrences(groupBody, this.plugin, listed.map(run => run.example), runs.length,
				index => ` · ${listed[index]!.members.map(member => member.words).join(', ')} w`);
		}
	}

	/** Bars at a readable width, wrapped into rows; dashed guides at the configured limits. */
	private rhythmChart(parent: HTMLElement, scene: SceneRef, sentences: readonly RhythmSentence[], short: number, medium: number): void {
		const chart = parent.createDiv({ cls: 'saga-editorial-rhythm', attr: { role: 'group', 'aria-label': 'Sentence lengths in order' } });
		const width = Math.max(160, chart.clientWidth || parent.clientWidth || 240);
		const perRow = Math.max(8, Math.floor((width + RHYTHM_BAR_GAP) / (RHYTHM_BAR_MIN + RHYTHM_BAR_GAP)));
		const max = Math.max(medium + 2, ...sentences.map(sentence => sentence.words));
		for (let start = 0; start < sentences.length; start += perRow) {
			const row = chart.createDiv('saga-editorial-rhythm-row');
			row.createDiv('saga-editorial-rhythm-guide').setCssProps({ bottom: `${short / max * 100}%` });
			row.createDiv('saga-editorial-rhythm-guide').setCssProps({ bottom: `${medium / max * 100}%` });
			sentences.slice(start, start + perRow).forEach((sentence, offset) => {
				const number = start + offset + 1;
				const bar = row.createEl('button', { cls: `saga-editorial-rhythm-bar saga-rhythm-band is-${sentence.band}`,
					attr: { type: 'button', title: `Sentence ${number}: ${sentence.words} words`, 'aria-label': `Sentence ${number}, ${sentence.words} words` } });
				bar.setCssProps({ '--saga-rhythm-height': `${Math.max(4, sentence.words / max * 100)}%` });
				bar.addEventListener('click', () => {
					const part = scene.parts.sentences[sentence.index];
					if (part) revealOccurrence(this.plugin, occurrence(scene, part.from, part.to));
				});
			});
		}
	}

	private renderDialogue(body: HTMLElement): void {
		const cache = this.plugin.analysis.cache;
		const report = cache.dialogueReport(this.plugin.settings.adverbExceptions ?? []);
		const share = cache.dialogue();
		const overview = this.reportFold(body, 'overview', 'Overview', true).createDiv('saga-editorial-rows');
		this.row(overview, 'Dialogue', `${share.dialogue}%`, `Share of visible characters inside dialogue. ${dialogueBasis()}`, actions => this.highlightToggle(actions, 'dialogueHighlight', 'Dialogue highlight'));
		this.row(overview, 'Narration', `${share.description}%`, 'The remaining share.');
		this.row(overview, 'Passages', report.passages.toLocaleString(), 'Quoted passages containing words.');
		this.row(overview, 'Average passage', report.passages ? `${formatNumber(report.passageWords / report.passages)} w` : '—', 'Words per quoted passage.');
		this.row(overview, 'Longest passage', report.longestPassage ? `${report.longestPassage.words.toLocaleString()} w` : '—', 'The longest quoted passage.', actions => {
			const longest = report.longestPassage;
			if (longest) quietIcon(actions, REVEAL_ICON, 'Show the longest passage in the manuscript', () => revealOccurrence(this.plugin, longest.occurrence));
		});
		if (!report.passages) return;
		const tags = this.reportFold(body, 'tags', 'Dialogue tags', true, { count: String(report.tags.length),
			info: 'Speech verbs from a built-in list within four words before or after a quoted passage, on the same line. Speakers are never inferred.' });
		if (!report.tags.length) tags.createDiv({ cls: 'saga-editorial-muted', text: 'No recognized dialogue tags.' });
		for (const tag of report.tags.slice(0, 30)) {
			const id = `tag:${tag.tag}`;
			const card = expandableCard(tags, this.expanded.has(id), () => this.toggleExpanded(id), top => {
				const line = top.createDiv('saga-editorial-card-main').createDiv('saga-editorial-card-line');
				line.createSpan({ cls: 'saga-editorial-card-title', text: tag.tag });
				if (tag.adverbial) line.createSpan({ cls: 'saga-editorial-card-note', text: `${tag.adverbial} with an adverb` });
				top.createSpan({ cls: 'saga-editorial-badge', text: `${tag.count.toLocaleString()}×` });
			});
			if (card) {
				const found = report.tagOccurrences.get(tag.tag) ?? [];
				renderOccurrences(card, this.plugin, found.slice(0, OCCURRENCE_LIMIT), found.length);
			}
		}
		const lists: [string, string, string, Occurrence[], number][] = [
			['adverbial', 'Adverbial tags', 'A dialogue tag with an -ly adverb directly beside it.', report.adverbialTags.slice(0, OCCURRENCE_LIMIT), report.adverbialTags.length],
			['speeches', 'Long speeches', 'Quoted passages of more than 100 words.', report.longSpeeches.slice(0, OCCURRENCE_LIMIT).map(speech => speech.occurrence), report.longSpeeches.length],
		];
		for (const [id, title, info, occurrences, total] of lists) {
			renderOccurrences(this.reportFold(body, id, title, false, { count: String(total), info }), this.plugin, occurrences, total);
		}
	}

	private renderSensory(body: HTMLElement, refs: readonly SceneRef[]): void {
		const report = this.plugin.analysis.cache.sensory(this.filter);
		const heading = body.createDiv('saga-editorial-list-heading');
		heading.createEl('h4', { text: 'Senses' });
		createInfoIcon(heading, 'Candidates from a built-in word list, per 1,000 words; a word can belong to several senses. Counts show vocabulary, not whether a passage evokes a sense.');
		const max = Math.max(1, ...report.categories.map(category => category.count));
		for (const entry of report.categories) {
			const id = `sensory:${this.filter}:${entry.category}`;
			const card = expandableCard(body, this.expanded.has(id), () => this.toggleExpanded(id), top => {
				const main = top.createDiv('saga-editorial-card-main');
				const line = main.createDiv('saga-editorial-card-line');
				line.createSpan({ cls: 'saga-editorial-card-title', text: SENSORY_LABELS[entry.category] });
				line.createSpan({ cls: 'saga-editorial-card-note', text: this.rate(entry.per1000) });
				main.createDiv('wa-freq-bar-graph-track saga-editorial-card-bar').createDiv('wa-freq-bar-graph-fill').setCssProps({ width: `${entry.count / max * 100}%` });
				top.createSpan({ cls: 'saga-editorial-badge', text: entry.count.toLocaleString() });
			});
			if (!card) continue;
			if (entry.top.length) card.createDiv({ cls: 'saga-editorial-muted', text: entry.top.map(([word, count]) => `${word} ${count}`).join(' · ') });
			const found = sensoryOccurrences(refs, entry.category, this.filter, OCCURRENCE_LIMIT);
			renderOccurrences(card, this.plugin, found.occurrences, found.total);
		}
	}
}
