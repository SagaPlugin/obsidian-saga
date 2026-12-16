// The reviewed Replace all dialog: every affected scene in Binder order with its occurrences, old and new excerpts,
// each occurrence's link effect, skipped and refused occurrences with their reasons, and per-occurrence exclusion.
// Changing the link handling or the included occurrences re-plans the affected scenes before the single
// confirmation. Presentation reuses the Editorial vocabulary (segmented control, Comments-style cards, "i" help).
// Find and Replace and Editorial → Consistency open the same dialog over the shared `ReplacementWorkflow`.
import { Modal, Notice, Setting } from 'obsidian';
import type SagaPlugin from '../../main';
import { expandableCard, quietIcon, REVEAL_ICON, segmentedControl } from '../../views/editorial-view';
import { createInfoIcon } from '../../shared/setting-info';
import { changesText, LINK_MODES, type LinkMode, type PlannedOccurrence } from './replace-plan';
import { describeApply, type ReplacementWorkflow, type Review, type ReviewScene } from './replace-workflow';

const CONTEXT = 60;
type InspectKind = 'refused' | 'skipped';
/** Scenes start expanded when the whole batch is this small. */
const OPEN_LIMIT = 30;
const LINK_HELP = LINK_MODES.map(mode => `${mode.label}: ${mode.description}`).join('\n\n')
	+ '\n\nReplacement never chooses a new link destination, creates a Lore association or adds an exclusion marker.';

function excerpt(visible: string, from: number, to: number): { before: string; after: string; clippedStart: boolean; clippedEnd: boolean } {
	const lineStart = visible.lastIndexOf('\n', from - 1) + 1, lineEnd = visible.indexOf('\n', to);
	const start = Math.max(lineStart, from - CONTEXT), end = Math.min(lineEnd < 0 ? visible.length : lineEnd, to + CONTEXT);
	return { before: visible.slice(start, from), after: visible.slice(to, end), clippedStart: start > lineStart, clippedEnd: end < (lineEnd < 0 ? visible.length : lineEnd) };
}

export class ReplacePreviewModal extends Modal {
	private expanded = new Map<string, boolean>();
	/** Show only refused or skipped occurrences, for inspection; null shows all. */
	private focus: InspectKind | null = null;
	private unsubscribe: (() => void) | null = null;
	private applying = false;
	private listEl!: HTMLElement;
	private staleEl!: HTMLElement;
	private countEl!: HTMLElement;
	private linksEl!: HTMLElement;
	private confirm: ((count: number) => void) | null = null;

	constructor(plugin: SagaPlugin, private readonly controller: ReplacementWorkflow, private review: Review,
		private readonly linkModeChanged: (mode: LinkMode) => void) {
		super(plugin.app);
	}

	onOpen(): void {
		this.modalEl.addClass('saga-replace-modal');
		this.titleEl.setText('Replace all');
		this.contentEl.addClass('saga-editorial-panel', 'saga-replace-preview');
		const total = this.review.scenes.reduce((sum, scene) => sum + scene.full.occurrences.length, 0);
		for (const scene of this.review.scenes) this.expanded.set(scene.path, total <= OPEN_LIMIT);
		this.renderSummary();
		this.linksEl = this.contentEl.createDiv('saga-replace-links');
		this.staleEl = this.contentEl.createDiv({ cls: 'saga-replace-stale', attr: { role: 'status' } });
		this.countEl = this.contentEl.createDiv({ cls: 'saga-replace-counts', attr: { role: 'status' } });
		this.listEl = this.contentEl.createDiv('saga-replace-scenes');
		new Setting(this.contentEl).setClass('saga-replace-buttons')
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => {
				button.setCta().onClick(() => { void this.apply(); });
				this.confirm = count => { button.setButtonText(count ? `Replace ${count.toLocaleString()}` : 'Replace'); button.setDisabled(!count || this.applying); };
			});
		this.renderLinks();
		this.renderAll();
		// The modal blocks typing, but saves, reloads and Lore linking can still change a scene meanwhile.
		this.unsubscribe = this.controller.surface.subscribe(() => this.checkStale());
	}

	onClose(): void {
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.contentEl.empty();
	}

	private renderSummary(): void {
		const summary = this.contentEl.createDiv('saga-replace-summary');
		const line = summary.createDiv('saga-replace-summary-line');
		line.appendText('Replace ');
		line.createEl('code', { text: this.review.summary.find });
		line.appendText(' with ');
		line.createEl('code', { text: this.review.summary.replace || '(nothing)' });
		const pills = this.review.summary.pills;
		if (pills.length) {
			const row = summary.createDiv('saga-replace-pills');
			for (const pill of pills) row.createSpan({ cls: 'saga-editorial-pill', text: pill });
		}
	}

	private renderLinks(): void {
		this.linksEl.empty();
		const row = this.linksEl.createDiv('saga-replace-links-row');
		row.createSpan({ cls: 'saga-replace-links-label', text: 'Links' });
		segmentedControl(row, 'Link handling', LINK_MODES.map(mode => ({ id: mode.id, label: mode.label })), this.review.settings.linkMode, mode => {
			this.controller.replan(this.review, this.review.scenes[0]!, mode);
			this.linkModeChanged(mode);
			this.renderLinks();
			this.renderAll();
		});
		createInfoIcon(row, LINK_HELP);
	}

	private renderAll(): void {
		this.listEl.empty();
		for (const scene of this.review.scenes) this.renderScene(this.listEl.createDiv(), scene);
		this.renderCounts();
		this.checkStale();
	}

	private renderCounts(): void {
		let change = 0, skipped = 0, refused = 0, excluded = 0, linked = 0;
		for (const scene of this.review.scenes) {
			excluded += scene.excluded.size;
			for (const occurrence of scene.plan.occurrences) {
				const kind = this.kind(scene, occurrence);
				if (kind === 'refused') refused++;
				else if (kind === 'skipped') skipped++;
				else if (changesText(occurrence)) { change++; if (occurrence.link) linked++; }
			}
		}
		if (this.focus === 'refused' && !refused || this.focus === 'skipped' && !skipped) this.focus = null;
		this.countEl.empty();
		const separate = () => { if (this.countEl.childElementCount) this.countEl.appendText(' · '); };
		const part = (text: string) => { separate(); this.countEl.createSpan({ text }); };
		// Skipped and refused counts are toggles that show only those occurrences, for inspection.
		const toggle = (kind: InspectKind, text: string, title: string) => {
			separate();
			const button = this.countEl.createEl('button', { cls: 'saga-replace-count-toggle' + (this.focus === kind ? ' is-active' : ''), text,
				attr: { type: 'button', 'aria-pressed': String(this.focus === kind), title } });
			button.addEventListener('click', () => { this.focus = this.focus === kind ? null : kind; this.renderAll(); });
		};
		part(change.toLocaleString() + ' will change');
		if (linked) part(linked.toLocaleString() + ' in links');
		if (skipped) toggle('skipped', skipped.toLocaleString() + ' linked, skipped',
			this.focus === 'skipped' ? 'Show every occurrence' : 'Show only the skipped linked occurrences');
		if (refused) toggle('refused', refused.toLocaleString() + ' not replaceable',
			this.focus === 'refused' ? 'Show every occurrence' : 'Show only the occurrences that cannot be replaced, with their reasons');
		if (excluded) part(excluded.toLocaleString() + ' excluded');
		this.confirm?.(change);
	}

	/** Whether an occurrence (as it will be applied) is refused, skipped or neither. Excluded ones are neither. */
	private kind(scene: ReviewScene, occurrence: PlannedOccurrence): InspectKind | null {
		if (scene.excluded.has(occurrence.id)) return null;
		if (occurrence.effect === 'refused' || scene.blocked && changesText(occurrence)) return 'refused';
		return occurrence.effect === 'skipped' ? 'skipped' : null;
	}

	private renderScene(holder: HTMLElement, scene: ReviewScene): void {
		holder.empty();
		const planned = new Map(scene.plan.occurrences.map(occurrence => [occurrence.id, occurrence]));
		const rows = scene.full.occurrences.map(full => {
			const excluded = scene.excluded.has(full.id);
			return { occurrence: excluded ? full : planned.get(full.id) ?? full, excluded };
		});
		const focus = this.focus;
		const shown = focus ? rows.filter(row => this.kind(scene, row.occurrence) === focus) : rows;
		// While inspecting, scenes without such occurrences are hidden and the others are open.
		if (focus && !shown.length) return;
		const total = scene.full.occurrences.length;
		const changing = scene.blocked ? 0 : scene.plan.occurrences.filter(changesText).length;
		const open = focus ? true : this.expanded.get(scene.path) ?? false;
		const body = expandableCard(holder, open, () => {
			if (focus) return;
			this.expanded.set(scene.path, !open);
			this.renderScene(holder, scene);
		}, top => {
			const main = top.createDiv('saga-editorial-card-main');
			const titleLine = main.createDiv('saga-editorial-card-line');
			titleLine.createSpan({ cls: 'saga-editorial-card-title', text: scene.label });
			if (scene.blocked) main.createDiv({ cls: 'saga-replace-warning', text: scene.blocked });
			top.createSpan({ cls: 'saga-editorial-pill', text: changing.toLocaleString() + ' of ' + total.toLocaleString(), attr: { title: 'Occurrences that will change, of those found in this scene' } });
		});
		if (!body) return;
		for (const row of shown) this.renderOccurrence(body, scene, row.occurrence, row.excluded, holder);
	}

	private renderOccurrence(body: HTMLElement, scene: ReviewScene, occurrence: PlannedOccurrence, excluded: boolean, holder: HTMLElement): void {
		const flagged = !!this.focus && this.kind(scene, occurrence) === this.focus;
		const row = body.createDiv({ cls: 'saga-replace-occurrence' + (excluded ? ' is-excluded' : '') + (flagged ? ' is-flagged' : '') });
		const selectable = !scene.blocked && (excluded || changesText(occurrence));
		const box = row.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Include this occurrence' } });
		box.checked = selectable && !excluded;
		box.disabled = !selectable || this.applying;
		box.addEventListener('change', () => {
			if (box.checked) scene.excluded.delete(occurrence.id); else scene.excluded.add(occurrence.id);
			this.controller.replan(this.review, scene);
			this.renderScene(holder, scene);
			this.renderCounts();
		});
		const main = row.createDiv('saga-replace-occurrence-main');
		const context = excerpt(scene.full.visibleText, occurrence.visibleFrom, occurrence.visibleTo);
		const text = main.createDiv('saga-replace-excerpt saga-editorial-occurrence-context');
		if (context.clippedStart) text.appendText('…');
		text.appendText(context.before);
		const changes = changesText(occurrence) && !excluded && !scene.blocked;
		text.createEl(changes ? 'del' : 'mark', { text: occurrence.original });
		if (changes && occurrence.replacement) text.createEl('ins', { text: occurrence.replacement });
		text.appendText(context.after);
		if (context.clippedEnd) text.appendText('…');
		const detail = this.detail(occurrence, excluded);
		if (detail) main.createDiv({ cls: 'saga-replace-detail' + (occurrence.effect === 'refused' ? ' is-refused' : ''), text: detail });
		// The link's source shows what will change, or (refused or skipped) what is left alone.
		const result = occurrence.link && occurrence.link.result !== null && changes ? occurrence.link.result : null;
		if (occurrence.link && (result !== null || this.kind(scene, occurrence))) {
			const markup = main.createDiv('saga-replace-markup');
			markup.createEl('code', { text: occurrence.link.markup });
			if (result !== null) {
				markup.appendText(' → ');
				markup.createEl('code', { text: result || '(nothing)' });
			}
		}
		quietIcon(row, REVEAL_ICON, 'Show in manuscript (closes this review)', () => this.reveal(scene, occurrence));
	}

	/** Close the review and select this exact occurrence in the stack, when its scene is unchanged since review. */
	private reveal(scene: ReviewScene, occurrence: PlannedOccurrence): void {
		if (this.controller.surface.target(scene.path)?.doc() !== scene.doc) { new Notice('That scene changed after this review. Review again to see it.'); return; }
		this.close();
		if (!this.controller.surface.reveal(scene.path, { from: occurrence.from, to: occurrence.to })) new Notice('That text is not available in the manuscript now.');
	}

	private detail(occurrence: PlannedOccurrence, excluded: boolean): string {
		if (excluded) return 'Excluded';
		const target = occurrence.link?.target ?? '';
		switch (occurrence.effect) {
			case 'label': return occurrence.reason ?? `Link to ${target} kept; only its label changes.`;
			case 'label-added': return `Label added; the link to ${target} is kept.`;
			case 'unlinked': return `Link to ${target} removed; the wording stays.`;
			case 'skipped': return 'Linked wording: skipped.';
			case 'refused': return `Not replaced: ${occurrence.reason ?? 'unsafe here.'}`;
			default: return '';
		}
	}

	private checkStale(): void {
		if (this.applying || !this.staleEl) return;
		if (this.controller.isObsolete(this.review)) {
			new Notice('The search or the writing surface changed. Review the replacements again.');
			this.close();
			return;
		}
		const stale = this.controller.staleScenes(this.review);
		this.staleEl.empty();
		this.staleEl.toggle(stale.length > 0);
		if (!stale.length) return;
		this.staleEl.createSpan({ text: `${stale.length.toLocaleString()} ${stale.length === 1 ? 'scene has' : 'scenes have'} changed since this review and will not be replaced. ` });
		const rebuild = this.review.again;
		if (!rebuild) return;
		const again = this.staleEl.createEl('button', { cls: 'mod-muted', text: 'Review again' });
		again.addEventListener('click', () => {
			const next = rebuild();
			if (typeof next === 'string') { new Notice(next); return; }
			this.review = next;
			this.renderLinks();
			this.renderAll();
		});
	}

	private async apply(): Promise<void> {
		if (this.applying) return;
		this.applying = true;
		this.confirm?.(0);
		try {
			const report = await this.controller.apply(this.review);
			new Notice(describeApply(report), report.refused.length || report.unsaved.length ? 10000 : 5000);
		} finally {
			this.applying = false;
			this.close();
		}
	}
}
