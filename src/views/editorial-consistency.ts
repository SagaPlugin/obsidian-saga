// Editorial → Consistency: findings for the active writing surface, grouped by category, with the §6.2 actions.
// Rule actions (Set as preferred, Allow variants) edit only the chosen style sheet owner and never prose; Ignore
// lasts for this project's session. Corrections build exact requests from verified current text and go through the
// shared `ReplacementWorkflow` (planner, Replacement options, review dialog, guarded dispatch, Undo last replacement),
// on the stack or on an eligible native note; nothing here edits text any other way.
import { MarkdownView, Menu, Notice, type WorkspaceLeaf } from 'obsidian';
import type { Text } from '@codemirror/state';
import type SagaPlugin from '../main';
import type { ManuscriptFindSession } from '../manuscript/manuscript-find';
import type { FindPrefill } from '../manuscript/manuscript-find-bar';
import type { SceneRange, StackRevealResult } from '../manuscript/manuscript-navigation';
import {
	CONSISTENCY_CATEGORIES, correctionRequests, findingOccurrences, type ConsistencyCategory, type ConsistencyFinding, type FindingCharacter, type FindingKind,
	type LocatedOccurrence,
} from '../analysis/consistency';
import type { VoiceAt } from '../analysis/speaker-attribution';
import { occurrenceLocation, revealOccurrence } from '../analysis/analysis-navigation';
import type { SceneRef } from '../analysis/editorial-analysis';
import { formKey, type StyleChange, type StyleOwnerKind } from '../analysis/style-sheet';
import { createInfoIcon } from '../shared/setting-info';
import { actionButton, actionIconButton } from '../shared/action-button';
import { LINK_MODES, type PlannedOccurrence } from '../manuscript/replace/replace-plan';
import {
	ReplacementWorkflow, nativeGuard, replacementLinkMode, setReplacementLinkMode, stackGuard, type ReplaceSurface, type Review,
} from '../manuscript/replace/replace-workflow';
import { ReplacePreviewModal } from '../manuscript/replace/replace-preview-modal';
import { subscribeBatch } from '../manuscript/replace/replace-batch';
import { expandableCard, fold, quietIcon, segmentedControl } from './editorial-view';

export type ConsistencyKindFilter = 'all' | FindingKind;
export const CONSISTENCY_KINDS: readonly { id: ConsistencyKindFilter; label: string }[] = [
	{ id: 'all', label: 'All' }, { id: 'variant', label: 'Variants' }, { id: 'deviation', label: 'Deviations' },
];
export const isConsistencyKind = (value: unknown): value is ConsistencyKindFilter => CONSISTENCY_KINDS.some(kind => kind.id === value);
export const isConsistencyCategory = (value: unknown): value is ConsistencyCategory | 'all' =>
	value === 'all' || CONSISTENCY_CATEGORIES.some(category => category.id === value);

const OCCURRENCE_LIMIT = 50;
const HELP = 'Variants: several forms of the same expression occur and no rule says which is intended; Consistency never picks one by frequency. '
	+ 'Deviations: text that differs from an explicit rule of the style sheet, even if the preferred form never occurs. '
	+ 'Set as preferred and Allow record rules; they never change text. Replace uses the Replacement options and can be undone with Undo last replacement. '
	+ 'Character style sheets apply in a character’s voice: the narration of their POV scenes, and dialogue Saga attributes to them from a dialogue tag '
	+ '(“Mara said”, or “I said” for the POV character, and other quotes in that paragraph). Attribution is a guess from tags only and can be wrong; '
	+ 'dialogue without a tag is never a character’s voice.';

/** Where an occurrence's voice comes from, for character-rule findings. */
function voiceText(name: string, voice: VoiceAt): string {
	if (voice.source === 'narration') return `${name}’s narration (POV)`;
	return voice.via === 'paragraph' ? `${name}’s dialogue, from a tag in the same paragraph (“${voice.tag ?? ''}”)` : `${name}’s dialogue, from the tag “${voice.tag ?? ''}”`;
}

/** A Set as preferred / Allow owner: this project, the Series, or one owner's sheet for a character (CS-07). */
interface RuleOwner { kind: StyleOwnerKind; label: string; icon: string; character?: FindingCharacter }

// ---------------------------------------------------------------------------------------------------------
// The correction surface: the analysed stack's mounted editors, or the analysed native note's editor.

interface StackView {
	findSession(): ManuscriptFindSession | null;
	revealRange(path: string, resolve: (doc: Text) => SceneRange | null): StackRevealResult;
	showPrefilledSearch(prefill: FindPrefill): boolean;
}
const isStackView = (view: unknown): view is StackView => !!view && typeof (view as Partial<StackView>).findSession === 'function';

export interface CorrectionSurface { surface: ReplaceSurface; stack: StackView | null; leaf: WorkspaceLeaf }

/** The surface Consistency corrects: always the one it analysed, never another stack or note. */
export function correctionSurface(plugin: SagaPlugin): CorrectionSurface | null {
	const analysis = plugin.analysis, leaf = analysis.activeLeaf;
	if (!leaf || !analysis.enabled) return null;
	const view = leaf.view;
	if (analysis.isManuscript) {
		if (!isStackView(view)) return null;
		const session = view.findSession();
		if (!session) return null;
		return { leaf, stack: view, surface: {
			owner: session, bodyOnly: true,
			get generation() { return analysis.surfaceGeneration; },
			get isOpen() { return analysis.activeLeaf === leaf && analysis.isManuscript; },
			target: path => session.target(path),
			subscribe: listener => analysis.subscribe(listener),
			reveal: (path, range) => view.revealRange(path, doc => range.to <= doc.length ? range : null) === 'revealed',
			guard: path => stackGuard(plugin, path),
		} };
	}
	const editor = analysis.nativeEditor();
	if (!(view instanceof MarkdownView) || !view.file || !editor) return null;
	const path = view.file.path;
	return { leaf, stack: null, surface: {
		owner: editor, bodyOnly: false,
		get generation() { return analysis.surfaceGeneration; },
		get isOpen() { return analysis.activeLeaf === leaf && editor.dom.isConnected; },
		target: candidate => candidate === path && editor.dom.isConnected ? { doc: () => editor.state.doc, editor: () => editor } : undefined,
		subscribe: listener => analysis.subscribe(listener),
		reveal: (candidate, range) => {
			if (candidate !== path || view.file?.path !== path || range.to > editor.state.doc.length) return false;
			const from = view.editor.offsetToPos(range.from), to = view.editor.offsetToPos(range.to);
			view.editor.setSelection(from, to);
			view.editor.scrollIntoView({ from, to }, true);
			view.editor.focus();
			return true;
		},
		guard: candidate => nativeGuard(plugin, candidate),
	} };
}

type Located = LocatedOccurrence;
const requestsFor = correctionRequests;

// ---------------------------------------------------------------------------------------------------------
// The tab

export interface ConsistencyState { kind: ConsistencyKindFilter; category: ConsistencyCategory | 'all' }

export class ConsistencyTab {
	kind: ConsistencyKindFilter = 'all';
	category: ConsistencyCategory | 'all' = 'all';
	/** Expanded findings and category disclosures for this view's lifetime. */
	readonly expanded = new Set<string>();
	readonly folds = new Map<string, boolean>();
	private unsubscribe: (() => void)[] = [];

	constructor(private readonly plugin: SagaPlugin, private readonly rerender: () => void, private readonly changed: () => void) {}

	open(schedule: () => void): void {
		// A scene's POV change reaches the tab through the style service, which re-reads only POVs it has resolved.
		this.unsubscribe.push(this.plugin.editorialStyle.subscribe(schedule), subscribeBatch(schedule));
	}

	close(): void {
		for (const cleanup of this.unsubscribe) cleanup();
		this.unsubscribe = [];
		this.plugin.analysis.cache.releaseConsistency();
	}

	render(body: HTMLElement): void {
		const plugin = this.plugin, service = plugin.editorialStyle;
		const style = service.style();
		const report = plugin.analysis.cache.consistency(style, service.rules(), service.voices());
		const refs = plugin.analysis.cache.sceneRefs();
		const correction = correctionSurface(plugin);
		for (const problem of style.stored.problems) body.createDiv({ cls: 'saga-replace-warning', text: problem.message });

		const controls = body.createDiv('saga-editorial-controls');
		segmentedControl(controls, 'Result type', CONSISTENCY_KINDS.map(kind => ({ id: kind.id,
			label: kind.id === 'all' ? kind.label : `${kind.label} ${kind.id === 'variant' ? report.variants : report.deviations}` })),
			this.kind, kind => { this.kind = kind; this.changed(); });
		createInfoIcon(controls, HELP);
		const options = controls.createDiv('saga-consistency-options');
		const mode = LINK_MODES.find(each => each.id === replacementLinkMode())!;
		quietIcon(options, 'sliders-horizontal', `Replacement options — links: ${mode.label}`, () => this.linkMenu(options));
		const workflow = correction ? new ReplacementWorkflow(plugin, correction.surface) : null;
		if (workflow?.canUndo) quietIcon(options, 'undo-2', 'Undo last replacement', () => { void workflow.undoLast(); });

		const select = body.createEl('select', { cls: 'dropdown saga-editorial-report', attr: { 'aria-label': 'Category' } });
		select.createEl('option', { value: 'all', text: 'All categories' });
		for (const category of CONSISTENCY_CATEGORIES) {
			const count = report.findings.filter(finding => finding.category === category.id && !service.isIgnored(finding.key)).length;
			select.createEl('option', { value: category.id, text: count ? `${category.label} (${count})` : category.label });
		}
		select.value = this.category;
		select.addEventListener('change', () => { if (isConsistencyCategory(select.value)) { this.category = select.value; this.changed(); } });

		const visible = report.findings.filter(finding => !service.isIgnored(finding.key)
			&& (this.kind === 'all' || finding.kind === this.kind) && (this.category === 'all' || finding.category === this.category));
		const summary = body.createDiv({ cls: 'saga-editorial-muted saga-consistency-summary', attr: { role: 'status' } });
		summary.appendText(`${report.variants.toLocaleString()} ${report.variants === 1 ? 'variant' : 'variants'} · ${report.deviations.toLocaleString()} ${report.deviations === 1 ? 'deviation' : 'deviations'} · ${report.occurrences.toLocaleString()} occurrences`);
		if (service.ignoredCount) {
			summary.appendText(' · ');
			const restore = summary.createEl('button', { cls: 'saga-consistency-link', text: `${service.ignoredCount} ignored`, attr: { type: 'button', title: 'Show the findings ignored in this session again' } });
			restore.addEventListener('click', () => service.restoreIgnored());
		}
		if (!visible.length) {
			body.createEl('p', { cls: 'wa-panel-empty', text: report.findings.length ? 'No findings match these filters.'
				: style.terms.length || style.characters.length || Object.values(style.conventions).some(convention => convention.value !== null)
					? 'No differences found on this surface.' : 'No differences found. Add conventions in the Style sheet tab to check deviations from them.' });
			return;
		}
		for (const category of CONSISTENCY_CATEGORIES) {
			const findings = visible.filter(finding => finding.category === category.id);
			if (!findings.length) continue;
			const list = fold(body, category.label, this.folds.get(category.id) ?? true, open => { this.folds.set(category.id, open); }, { count: String(findings.length) });
			for (const finding of findings.slice(0, 200)) this.renderFinding(list, finding, refs, correction);
			if (findings.length > 200) list.createDiv({ cls: 'saga-editorial-muted', text: `First 200 of ${findings.length.toLocaleString()}` });
		}
	}

	private linkMenu(anchor: HTMLElement): void {
		const menu = new Menu();
		for (const mode of LINK_MODES) menu.addItem(item => item.setTitle(mode.label).setChecked(replacementLinkMode() === mode.id)
			.onClick(() => { setReplacementLinkMode(mode.id); this.rerender(); }));
		menu.addSeparator();
		menu.addItem(item => item.setTitle('Shared with Find and Replace').setIcon('info').setDisabled(true));
		const box = anchor.getBoundingClientRect();
		menu.showAtPosition({ x: box.left, y: box.bottom }, anchor.ownerDocument);
	}

	private renderFinding(parent: HTMLElement, finding: ConsistencyFinding, refs: readonly SceneRef[], correction: CorrectionSurface | null): void {
		const open = this.expanded.has(finding.key);
		const body = expandableCard(parent, open, () => {
			if (open) this.expanded.delete(finding.key); else this.expanded.add(finding.key);
			this.rerender();
		}, top => {
			const main = top.createDiv('saga-editorial-card-main');
			const line = main.createDiv('saga-editorial-card-line');
			line.createSpan({ cls: 'saga-editorial-card-title', text: finding.title });
			line.createSpan({ cls: `saga-editorial-pill${finding.kind === 'deviation' ? ' is-warning' : ''}`, text: finding.kind === 'deviation' ? 'Deviation' : 'Variant' });
			if (finding.rule) main.createDiv({ cls: 'saga-editorial-card-meta', text: finding.rule.label });
			top.createSpan({ cls: 'saga-editorial-badge', text: `${finding.spans.length.toLocaleString()}×`, attr: { title: 'Occurrences on this surface' } });
		});
		if (!body) return;
		if (finding.forms.length > 1 || finding.kind === 'variant') {
			// A variant's per-voice breakdown (CS-07) shows only when a named character's voice holds some of it.
			const voiced = finding.kind === 'variant' && finding.forms.some(form => form.voices?.length);
			body.createDiv({ cls: 'saga-editorial-muted', text: finding.forms.map(form => {
				const counted = `${form.label} ${form.count.toLocaleString()}`;
				if (!voiced) return counted;
				const voices = (form.voices ?? []).slice(0, 3).map(voice => `${voice.name} ${voice.count.toLocaleString()}`);
				const rest = (form.other ?? 0) + (form.voices ?? []).slice(3).reduce((sum, voice) => sum + voice.count, 0);
				if (rest) voices.push(`${rest.toLocaleString()} other`);
				return `${counted} — ${voices.join(', ')}`;
			}).join(' · ') });
		}
		if (finding.note) body.createDiv({ cls: 'saga-editorial-card-note', text: finding.note });
		if (finding.reviewOnly) body.createDiv({ cls: 'saga-editorial-card-note', text: finding.reviewOnly });
		this.renderActions(body, finding, correction);
		const occurrences = findingOccurrences(refs, finding, OCCURRENCE_LIMIT);
		const effects = correction && !(finding.kind === 'deviation' && finding.reviewOnly) ? this.preview(correction, occurrences) : new Map<Located, PlannedOccurrence | string>();
		const list = body.createDiv('saga-editorial-occurrences');
		const root = this.plugin.getActiveManuscriptRoot();
		for (const entry of occurrences) this.renderOccurrence(list, finding, entry, root, effects.get(entry), correction);
		if (finding.spans.length > occurrences.length) list.createDiv({ cls: 'saga-editorial-muted', text: `First ${occurrences.length} of ${finding.spans.length.toLocaleString()}` });
	}

	/**
	 * Each shown occurrence's planned effect under the current link handling, before any action (§6.2: disclose link
	 * effects). A variant occurrence is planned with its first alternative: the link effect does not depend on the wording.
	 */
	private preview(correction: CorrectionSurface, occurrences: readonly Located[]): Map<Located, PlannedOccurrence | string> {
		const effects = new Map<Located, PlannedOccurrence | string>();
		const planned = occurrences.map(entry => [entry, planningEntry(entry)] as const).filter((pair): pair is readonly [Located, Located] => pair[1] !== null);
		const replaceable = planned.map(([, entry]) => entry);
		const original = new Map(planned.map(([entry, plannedEntry]) => [plannedEntry, entry]));
		const { scenes } = requestsFor(correction.surface, replaceable);
		const workflow = new ReplacementWorkflow(this.plugin, correction.surface);
		for (const scene of scenes) {
			const plan = workflow.plan(scene.path, scene.doc, scene.requests, replacementLinkMode());
			const byId = new Map(plan.occurrences.map(occurrence => [occurrence.id, occurrence]));
			const entries = replaceable.filter(entry => entry.path === scene.path);
			scene.requests.forEach((request, index) => {
				const result = byId.get(request.id), entry = entries[index] && original.get(entries[index]);
				if (result && entry) effects.set(entry, result);
			});
		}
		return effects;
	}

	private renderOccurrence(list: HTMLElement, finding: ConsistencyFinding, entry: Located, root: string | null, effect: PlannedOccurrence | string | undefined,
		correction: CorrectionSurface | null): void {
		const row = list.createDiv({ cls: 'saga-editorial-occurrence saga-consistency-occurrence', attr: { role: 'button', tabindex: '0', title: 'Show this text in the manuscript' } });
		const main = row.createDiv('saga-consistency-occurrence-main');
		main.createDiv({ cls: 'saga-editorial-occurrence-location', text: occurrenceLocation(root, entry.path) });
		const context = main.createDiv('saga-editorial-occurrence-context saga-replace-excerpt');
		if (entry.clippedStart) context.appendText('…');
		context.appendText(entry.context.slice(0, entry.contextFrom));
		const replacing = finding.kind === 'deviation' && entry.span.replacement !== null && !finding.reviewOnly;
		context.createEl(replacing ? 'del' : 'mark', { text: entry.context.slice(entry.contextFrom, entry.contextTo) });
		if (replacing && entry.span.replacement) context.createEl('ins', { text: entry.span.replacement });
		const alternatives = finding.kind === 'variant' ? entry.span.alternatives ?? [] : [];
		context.appendText(entry.context.slice(entry.contextTo));
		if (entry.clippedEnd) context.appendText('…');
		if (finding.voice && entry.span.voice) main.createDiv({ cls: 'saga-replace-detail', text: voiceText(finding.voice.name, entry.span.voice) });
		const detail = effectText(finding, entry, effect);
		if (detail) main.createDiv({ cls: `saga-replace-detail${detail.refused ? ' is-refused' : ''}`, text: detail.text });
		const reveal = (event: Event) => { event.stopPropagation(); revealOccurrence(this.plugin, entry); };
		row.addEventListener('click', reveal);
		row.addEventListener('keydown', event => {
			if (event.target !== row || (event.key !== 'Enter' && event.key !== ' ')) return;
			event.preventDefault(); reveal(event);
		});
		// One click fixes this one occurrence: a deviation's correction, or (a variant) the form the author picks here.
		const blocked = typeof effect === 'object' && (effect.effect === 'refused' || effect.effect === 'skipped');
		if (!correction || blocked || (!replacing && !alternatives.length)) return;
		const options = replacing ? [{ label: entry.span.replacement!, replacement: entry.span.replacement! }] : alternatives;
		// The row-end icon of the shared action family, accent-coloured so it stands out from the card (owner request).
		const label = options.length === 1 ? `Replace with “${options[0]!.label}”` : 'Replace with…';
		const button = actionIconButton(row, 'replace', label, { cls: 'saga-consistency-replace', accent: true });
		button.addEventListener('click', event => {
			event.stopPropagation();
			if (options.length === 1) { this.replaceOne(finding, entry, options[0]!.replacement); return; }
			const menu = new Menu();
			for (const option of options) menu.addItem(item => item.setTitle(`Replace with “${option.label}”`).onClick(() => this.replaceOne(finding, entry, option.replacement)));
			const box = button.getBoundingClientRect();
			menu.showAtPosition({ x: box.left, y: box.bottom }, button.ownerDocument);
		});
		button.addEventListener('keydown', event => event.stopPropagation());
	}

	private renderActions(body: HTMLElement, finding: ConsistencyFinding, correction: CorrectionSurface | null): void {
		const actions = body.createDiv('saga-consistency-actions');
		const button = (text: string, icon: string, title: string, action: (event: MouseEvent) => void, disabled = false, accent = false) => {
			const element = actionButton(actions, { text, icon, title, accent });
			element.disabled = disabled;
			element.addEventListener('click', event => { event.stopPropagation(); action(event); });
		};
		// One accent per card: Replace all where the finding offers it, otherwise the preferred-form rule.
		const correctable = finding.kind === 'deviation' && !finding.reviewOnly;
		const replaceable = correctable ? finding.spans.filter(span => span.replacement !== null).length : 0;
		if (finding.preference) button('Set as preferred…', 'circle-check', 'Record a style sheet rule for one form. The text is not changed.', event => this.preferMenu(event, finding), false, !replaceable);
		if (finding.distinct) button('Different names…', 'arrow-left-right', `Record that ${finding.distinct.forms.map(form => `“${form}”`).join(', ')} and “${finding.distinct.name}” are different names. Only this pairing stops being reported; the text is not changed.`, event => this.distinctMenu(event, finding));
		if (finding.allow) button(finding.kind === 'variant' ? 'Allow variants…' : 'Allow…', 'check', 'Record these forms as permitted exceptions. The text is not changed.', event => this.allowMenu(event, finding));
		button('Ignore', 'eye-off', 'Hide this finding until you switch project', () => this.plugin.editorialStyle.ignore(finding.key));
		if (!correctable) return;
		if (replaceable) button(`Replace all ${replaceable.toLocaleString()}…`, 'replace-all', 'Review every occurrence, its link effect and refusals before replacing', () => this.replaceAll(finding.key), !correction, true);
		if (finding.find && correction?.stack) button('Open in Find', 'search', 'Search for this in the manuscript Find and Replace bar, for your own review there. It does not edit text; use Replace on an occurrence to fix it here.', () => this.openFind(finding, correction));
		if (!correction) actions.createDiv({ cls: 'saga-editorial-muted', text: 'Replacement needs the analysed writing surface to be open.' });
	}

	// ----- Rule actions (never edit text) -----

	/**
	 * This project, the Series, then (CS-07) a sheet for each character whose voice holds the finding's occurrences: in a
	 * member book both the Series sheet and this book's sheet for the character, in a standalone project its one sheet.
	 */
	private ownerChoices(finding?: ConsistencyFinding): RuleOwner[] {
		const scope = this.plugin.editorialStyle.scope();
		// A character's rule outranks general exceptions in their voice (CS-09): only their own sheet can allow its finding.
		const general = finding?.voice ? [] : [{ kind: 'project' as const, label: 'This project', icon: 'book-open' }, ...(scope?.seriesId ? [{ kind: 'series' as const, label: 'This Series', icon: 'layers' }] : [])];
		const owners: RuleOwner[] = [...general];
		for (const character of finding?.voice ? [finding.voice] : finding?.characters ?? []) {
			if (scope?.seriesId) owners.push({ kind: 'series', label: `${character.name} (Series)`, icon: 'user', character }, { kind: 'project', label: `${character.name} (this book)`, icon: 'user', character });
			else owners.push({ kind: 'project', label: character.name, icon: 'user', character });
		}
		// An avoided form is allowed only by this book against the Series sheet: in the rule's own sheet an exception would
		// contradict it, and a Series exception yields to the book's own Avoid rule.
		return finding?.avoided ? owners.filter(owner => owner.kind === 'project') : owners;
	}

	private preferMenu(event: MouseEvent, finding: ConsistencyFinding): void {
		const preference = finding.preference!;
		// A character sheet sets Titles among the conventions; punctuation stays house style (CS-03).
		const owners = this.ownerChoices(finding).filter(owner => !owner.character || preference.kind === 'term' || preference.key === 'titles');
		const menu = new Menu();
		for (const owner of owners) {
			if (owners.length > 1) menu.addItem(item => item.setTitle(owner.label).setIcon(owner.icon).setDisabled(true));
			if (preference.kind === 'term') {
				for (const choice of preference.choices) menu.addItem(item => item.setTitle(`Prefer “${choice}”`).onClick(() => {
					const variants = preference.variants.filter(form => formKey(form, preference.matchCase) !== formKey(choice, preference.matchCase));
					const term = { preferred: choice, variants, matchCase: preference.matchCase };
					void this.save(owner.character ? { kind: 'character-term', owner: owner.kind, character: owner.character.path, previous: null, term }
						: { kind: 'term', owner: owner.kind, previous: null, term }, owner);
				}));
			} else {
				for (const [label, value] of Object.entries(preference.values)) menu.addItem(item => item.setTitle(`Prefer ${label}`).onClick(() => {
					void this.save(owner.character && preference.key === 'titles'
						? { kind: 'character-convention', owner: owner.kind, character: owner.character.path, key: 'titles', entry: { value } }
						: { kind: 'convention', owner: owner.kind, key: preference.key, entry: { value } }, owner);
				}));
			}
			menu.addSeparator();
		}
		menu.showAtMouseEvent(event);
	}

	private distinctMenu(event: MouseEvent, finding: ConsistencyFinding): void {
		const distinct = finding.distinct!;
		const exception = { forms: distinct.forms, matchCase: false, distinctFrom: distinct.name };
		const record = (owner: RuleOwner) => void this.save(owner.character ? { kind: 'character-exception', owner: owner.kind, character: owner.character.path, previous: null, exception }
			: { kind: 'exception', owner: owner.kind, previous: null, exception }, owner);
		const choices = this.ownerChoices(finding);
		if (choices.length === 1) { record(choices[0]!); return; }
		const menu = new Menu();
		menu.addItem(item => item.setTitle(`${distinct.forms.join(', ')} ≠ ${distinct.name} in`).setDisabled(true));
		for (const owner of choices) menu.addItem(item => item.setTitle(owner.label).setIcon(owner.icon).onClick(() => record(owner)));
		menu.showAtMouseEvent(event);
	}

	private allowMenu(event: MouseEvent, finding: ConsistencyFinding): void {
		const allow = finding.allow!;
		const choices = this.ownerChoices(finding);
		const exception = { forms: allow.forms, matchCase: allow.matchCase };
		const record = (owner: RuleOwner) => void this.save(owner.character ? { kind: 'character-exception', owner: owner.kind, character: owner.character.path, previous: null, exception }
			: { kind: 'exception', owner: owner.kind, previous: null, exception }, owner);
		if (choices.length === 1) { record(choices[0]!); return; }
		const menu = new Menu();
		menu.addItem(item => item.setTitle(`Allow ${allow.forms.map(form => `“${form}”`).join(', ')} in`).setDisabled(true));
		for (const owner of choices) menu.addItem(item => item.setTitle(owner.label).setIcon(owner.icon).onClick(() => record(owner)));
		menu.showAtMouseEvent(event);
	}

	private async save(change: StyleChange, owner: RuleOwner): Promise<void> {
		try {
			await this.plugin.editorialStyle.change(change);
			const sheet = owner.character ? `${owner.character.name}’s style sheet (${owner.kind === 'project' ? 'this project' : 'this Series'})`
				: `${owner.kind === 'project' ? 'this project’s' : 'this Series’'} style sheet`;
			new Notice(`Saved in ${sheet}. The text is unchanged.`);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error), 8000);
		}
	}

	// ----- Corrections (the shared replacement workflow only) -----

	private current(key: string): { finding: ConsistencyFinding; refs: SceneRef[] } | null {
		const service = this.plugin.editorialStyle, cache = this.plugin.analysis.cache;
		const finding = cache.consistency(service.style(), service.rules(), service.voices()).findings.find(entry => entry.key === key);
		return finding ? { finding, refs: cache.sceneRefs() } : null;
	}

	private replaceOne(finding: ConsistencyFinding, entry: Located, replacement = entry.span.replacement): void {
		const correction = correctionSurface(this.plugin);
		if (!correction) { new Notice('The analysed writing surface is not open.'); return; }
		if (replacement === null) { new Notice(entry.span.reason ?? 'There is no safe replacement for this occurrence.'); return; }
		const { scenes, loading, changed } = requestsFor(correction.surface, [{ ...entry, span: { ...entry.span, replacement } }]);
		if (loading) { new Notice('That scene is still loading.'); return; }
		const scene = scenes[0];
		if (!scene || changed) { new Notice('That text has changed. The results are refreshing.'); this.plugin.analysis.refresh(); return; }
		const workflow = new ReplacementWorkflow(this.plugin, correction.surface);
		const outcome = workflow.applyNow(scene.path, scene.doc, scene.requests, replacementLinkMode(), `Consistency: ${entry.text} → ${replacement}`);
		if (!outcome.applied) { new Notice(outcome.skipped ? outcome.reason : `Not replaced: ${outcome.reason}`, 8000); return; }
		// Stay on the corrected text for inspection, as Replace current does.
		correction.surface.reveal(scene.path, outcome.range);
		this.plugin.analysis.schedule();
	}

	private replaceAll(key: string): void {
		const correction = correctionSurface(this.plugin);
		if (!correction) { new Notice('The analysed writing surface is not open.'); return; }
		const workflow = new ReplacementWorkflow(this.plugin, correction.surface);
		const build = (): Review | string => {
			const current = this.current(key);
			if (!current) return 'This finding is no longer on the active writing surface.';
			const { finding, refs } = current;
			// Findings come only from scenes that opened; never present one as covering the whole manuscript.
			const analysis = this.plugin.analysis, unavailable = analysis.currentPaths().filter(path => analysis.isUnavailable(path)).length;
			if (unavailable) return `${unavailable.toLocaleString()} ${unavailable === 1 ? 'scene' : 'scenes'} could not be opened, so this finding may be incomplete. Retry ${unavailable === 1 ? 'it' : 'them'} in the manuscript before replacing all.`;
			const occurrences = findingOccurrences(refs, finding).filter(entry => entry.span.replacement !== null);
			if (!occurrences.length) return 'Nothing in this finding can be replaced.';
			const { scenes, loading } = requestsFor(correction.surface, occurrences);
			if (loading) return `${loading.toLocaleString()} ${loading === 1 ? 'scene is' : 'scenes are'} still loading; try again when the manuscript has loaded.`;
			const target = [...new Set(occurrences.map(entry => entry.span.replacement!))];
			const category = CONSISTENCY_CATEGORIES.find(each => each.id === finding.category)!.label;
			return workflow.review(scenes, { replacement: target.join(', '), linkMode: replacementLinkMode(), preserveCase: false },
				{ find: [...new Set(occurrences.map(entry => entry.text))].slice(0, 5).join(', '), replace: target.slice(0, 5).join(', '), pills: ['Consistency', category, ...(finding.rule ? [finding.rule.label] : [])] },
				`Consistency: ${finding.title}`, build);
		};
		const review = build();
		if (typeof review === 'string') { new Notice(review); return; }
		new ReplacePreviewModal(this.plugin, workflow, review, mode => { setReplacementLinkMode(mode); this.rerender(); }).open();
	}

	private openFind(finding: ConsistencyFinding, correction: CorrectionSurface): void {
		const find = finding.find!;
		const opened = correction.stack?.showPrefilledSearch({ query: find.query, replacement: find.replacement,
			options: { matchCase: find.matchCase, wholeWord: find.wholeWord }, preserveCase: find.preserveCase });
		if (!opened) { new Notice('Find and Replace is not available on this surface.'); return; }
		const notes = [find.disclosure, finding.spans.length > 0 ? 'Exceptions, sentence openings and other Consistency restrictions do not apply in Find: Replace all there builds and reviews its own match set.' : null]
			.filter((note): note is string => !!note);
		if (notes.length) new Notice(notes.join('\n'), 10000);
	}
}

/** The occurrence as it would be planned: a deviation's correction, or a variant's first alternative; null if none. */
function planningEntry(entry: Located): Located | null {
	if (entry.span.replacement !== null) return entry;
	const first = entry.span.alternatives?.[0];
	return first ? { ...entry, span: { ...entry.span, replacement: first.replacement } } : null;
}

/** The effect line of one occurrence: its replacement's link effect, or why it cannot be replaced. */
function effectText(finding: ConsistencyFinding, entry: Located, effect: PlannedOccurrence | string | undefined): { text: string; refused: boolean } | null {
	if (finding.kind === 'deviation' && finding.reviewOnly) return null;
	if (finding.kind === 'variant' && !entry.span.alternatives?.length) return null;
	if (finding.kind === 'deviation' && entry.span.replacement === null) return { text: `Not replaceable: ${entry.span.reason ?? 'no safe replacement.'}`, refused: true };
	if (effect === undefined || typeof effect === 'string') return null;
	const target = effect.link?.target ?? '';
	switch (effect.effect) {
		case 'label': return { text: effect.reason ?? `Linked: the link to ${target} is kept; only its label changes.`, refused: false };
		case 'label-added': return { text: `Linked: a label is added; the link to ${target} is kept.`, refused: false };
		case 'unlinked': return { text: `Linked: the link to ${target} is removed; the wording stays.`, refused: false };
		case 'skipped': return { text: 'Linked wording: skipped (Skip links).', refused: true };
		case 'refused': return { text: `Not replaceable: ${effect.reason ?? 'unsafe here.'}`, refused: true };
		default: return null;
	}
}

