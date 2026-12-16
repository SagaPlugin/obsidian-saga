// The one replacement workflow behind every correction: manuscript Find and Replace and Editorial → Consistency, on
// the stack or on an eligible native note. It owns no matching rules: callers hand it exact source ranges with their
// final wording; every scene is planned by the shared planner and dispatched through `applyScenePlan`, revalidated
// against the reviewed document identity and the surface's guards (snapshot lock, missing file, dual native/manuscript
// representation). The latest replacement action is kept for Undo last replacement under the surface's owner.
import { MarkdownView, Notice, TFile } from 'obsidian';
import type { Text } from '@codemirror/state';
import type SagaPlugin from '../../main';
import { occurrenceLocation } from '../../analysis/analysis-navigation';
import { normalizeVisibleText } from '../../shared/markdown-visible-text';
import { changesText, planSceneReplacement, type LinkMode, type PlannedOccurrence, type ReplacementRequest, type ScenePlan } from './replace-plan';
import {
	applyScenePlan, batchUndoable, currentBatch, ReplacementBatch, setCurrentBatch, STALE_REASON, undoBatchScene,
	type BatchScene, type ReplaceEditor,
} from './replace-batch';
import { nextReplacementToken } from './replace-provenance';

export interface ReplaceSettings { replacement: string; linkMode: LinkMode; preserveCase: boolean }

/**
 * The Replacement options link handling, one choice for the plugin session shared by the Find bar, its review dialog and
 * Editorial → Consistency (no second link policy). Preserve links is the default.
 */
let sessionLinkMode: LinkMode = 'preserve';
export const replacementLinkMode = (): LinkMode => sessionLinkMode;
export function setReplacementLinkMode(mode: LinkMode): void { sessionLinkMode = mode; }

/** The whole batch's expanded replacement text may not exceed this many characters. */
export const BATCH_EXPANSION_LIMIT = 2_000_000;

export interface ReplaceTarget { doc(): Text; editor?(): ReplaceEditor | null }

/** Where replacements happen: the stack's mounted scene editors, or one eligible native Markdown editor. */
export interface ReplaceSurface {
	/** Owns the Undo last replacement record of replacements made here. */
	readonly owner: object;
	/** Stacked scene bodies (true), or a full native document whose frontmatter is protected (false). */
	readonly bodyOnly: boolean;
	/** Changes whenever a pending review becomes obsolete (a new query, options or selection). */
	readonly generation: number;
	readonly isOpen: boolean;
	target(path: string): ReplaceTarget | undefined;
	/** Notified when targets may have changed; a review dialog rechecks staleness. */
	subscribe(listener: () => void): () => void;
	/** Show an exact source range on this surface (a review's "show in manuscript"). */
	reveal(path: string, range: { from: number; to: number }): boolean;
	/** Why `path` cannot be replaced now, or null. */
	guard(path: string): string | null;
}

/** One scene of a reviewed batch: exactly this document, these requests and the occurrences the author excluded. */
export interface ReviewScene {
	path: string;
	label: string;
	doc: Text;
	requests: ReplacementRequest[];
	excluded: Set<number>;
	/** Every occurrence, planned together, for presentation. */
	full: ScenePlan;
	/** What will be applied: the included occurrences only. */
	plan: ScenePlan;
	/** Why nothing in this scene can be applied now (locked, open natively), if so. */
	blocked: string | null;
}

export interface Review {
	generation: number;
	/** What the dialog summarizes: the searched text, its replacement and the active restrictions. */
	summary: { find: string; replace: string; pills: string[] };
	/** The Undo last replacement label. */
	label: string;
	settings: ReplaceSettings;
	scenes: ReviewScene[];
	/** Rebuild the review from the live text (Review again), or explain why it cannot be. */
	again?: () => Review | string;
}

export interface ApplyReport { replaced: number; scenes: number; refused: { label: string; reason: string }[]; unsaved: string[] }

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** Where an occurrence's new wording is in the plan's result: its visible range mapped back to source. */
export function replacedRange(plan: ScenePlan, occurrence: PlannedOccurrence, bodyOnly = true): { from: number; to: number } {
	const visible = normalizeVisibleText(plan.result, { bodyOnly });
	const ranges = visible.sourceRanges(occurrence.visibleFrom, occurrence.visibleFrom + occurrence.replacement.length);
	if (ranges.length) return { from: ranges[0]!.from, to: ranges[ranges.length - 1]!.to };
	const at = plan.edits[0]?.from ?? occurrence.from;
	return { from: at, to: at };
}

/** Snapshot locks and the dual native/manuscript representation refusal for a stacked scene, as the Lore linker applies them. */
export function stackGuard(plugin: SagaPlugin, path: string): string | null {
	if (plugin.documents.isLocked(path)) return 'The scene is locked while a snapshot operation runs.';
	const file = plugin.app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) return 'The scene file no longer exists.';
	const native = plugin.app.workspace.getLeavesOfType('markdown').some(leaf => leaf.view instanceof MarkdownView && leaf.view.file === file);
	if (native) return 'This scene is also open in a native editor. Close one of them before replacing.';
	return null;
}

/** The same rules for a native note: it may not also be loaded in a manuscript stack. */
export function nativeGuard(plugin: SagaPlugin, path: string): string | null {
	if (plugin.documents.isLocked(path)) return 'The note is locked while a snapshot operation runs.';
	const file = plugin.app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) return 'The note no longer exists.';
	if (plugin.documents.get(file)) return 'This note is also open in the manuscript stack. Close one of them before replacing.';
	return null;
}

export type SingleOutcome = { applied: true; plan: ScenePlan; occurrence: PlannedOccurrence; range: { from: number; to: number } } | { applied: false; reason: string; skipped?: boolean };

export class ReplacementWorkflow {
	constructor(private readonly plugin: SagaPlugin, readonly surface: ReplaceSurface) {}

	get canUndo(): boolean { return batchUndoable(this.surface.owner); }

	editor(path: string): ReplaceEditor | null { return this.surface.target(path)?.editor?.() ?? null; }

	plan(path: string, doc: Text, requests: readonly ReplacementRequest[], linkMode: LinkMode, excluded: ReadonlySet<number> = new Set()): ScenePlan {
		return planSceneReplacement({ source: doc.toString(), bodyOnly: this.surface.bodyOnly, linkMode,
			requests: excluded.size ? requests.filter(request => !excluded.has(request.id)) : requests,
			anchors: this.plugin.comments?.anchoredRanges(path, doc) ?? [] });
	}

	/**
	 * Replace exactly these occurrences of one scene now (Replace current, a Consistency single correction), recorded
	 * as the latest replacement action. Returns the first occurrence's new range for inspection.
	 */
	applyNow(path: string, doc: Text, requests: readonly ReplacementRequest[], linkMode: LinkMode, label: string): SingleOutcome {
		const editor = this.editor(path);
		if (!editor) return { applied: false, reason: 'That scene is not loaded.' };
		const blocked = this.surface.guard(path);
		if (blocked) return { applied: false, reason: blocked };
		const plan = this.plan(path, doc, requests, linkMode);
		const occurrence = plan.occurrences[0];
		if (!occurrence || occurrence.effect === 'skipped') return { applied: false, reason: 'Skipped: this match is linked and Skip links is on.', skipped: true };
		if (occurrence.effect === 'refused') return { applied: false, reason: occurrence.reason ?? 'The replacement is not safe here.' };
		const token = nextReplacementToken();
		const outcome = applyScenePlan(editor, plan, doc, token, true);
		if (!outcome.applied) return { applied: false, reason: outcome.reason };
		// The latest replacement action, so Undo last replacement works even after focus moved to another editor.
		setCurrentBatch(new ReplacementBatch(token, label, [{ path, editor, edits: outcome.edits, connected: () => this.editor(path) === editor }], this.surface.owner, true));
		return { applied: true, plan, occurrence, range: replacedRange(plan, occurrence, this.surface.bodyOnly) };
	}

	/** A review over exact per-scene requests in surface order; refuses over-budget expansions. */
	review(scenes: readonly { path: string; doc: Text; requests: ReplacementRequest[] }[], settings: ReplaceSettings,
		summary: Review['summary'], label: string, again?: () => Review | string): Review | string {
		let expanded = 0;
		const reviewed: ReviewScene[] = [];
		for (const scene of scenes) {
			expanded += scene.requests.reduce((sum, request) => sum + request.replacement.length, 0);
			if (expanded > BATCH_EXPANSION_LIMIT) return `The replacements would add more than ${BATCH_EXPANSION_LIMIT.toLocaleString()} characters. Narrow the search.`;
			const full = this.plan(scene.path, scene.doc, scene.requests, settings.linkMode);
			reviewed.push({ path: scene.path, label: occurrenceLocation(this.plugin.getActiveManuscriptRoot(), scene.path), doc: scene.doc,
				requests: scene.requests, excluded: new Set(), full, plan: full, blocked: this.surface.guard(scene.path) });
		}
		return { generation: this.surface.generation, summary, label, settings: { ...settings }, scenes: reviewed, ...(again ? { again } : {}) };
	}

	/** Re-plan after the link handling or the included occurrences changed. */
	replan(review: Review, scene: ReviewScene, linkMode: LinkMode = review.settings.linkMode): void {
		if (linkMode !== review.settings.linkMode) {
			review.settings = { ...review.settings, linkMode };
			for (const each of review.scenes) {
				each.full = this.plan(each.path, each.doc, each.requests, linkMode);
				each.plan = each.excluded.size ? this.plan(each.path, each.doc, each.requests, linkMode, each.excluded) : each.full;
			}
			return;
		}
		scene.plan = scene.excluded.size ? this.plan(scene.path, scene.doc, scene.requests, linkMode, scene.excluded) : scene.full;
	}

	/** Scenes whose live text is no longer the reviewed document. */
	staleScenes(review: Review): ReviewScene[] {
		return review.scenes.filter(scene => this.surface.target(scene.path)?.doc() !== scene.doc);
	}

	isObsolete(review: Review): boolean { return review.generation !== this.surface.generation || !this.surface.isOpen; }

	/** Apply exactly the reviewed occurrences; scenes that changed since review, or became unsafe, are left untouched. */
	async apply(review: Review): Promise<ApplyReport> {
		const report: ApplyReport = { replaced: 0, scenes: 0, refused: [], unsaved: [] };
		if (this.isObsolete(review)) {
			report.refused.push({ label: 'Review', reason: 'The search or the writing surface changed; review the replacements again.' });
			return report;
		}
		const token = nextReplacementToken();
		const applied: BatchScene[] = [];
		for (const scene of review.scenes) {
			const count = scene.plan.occurrences.filter(changesText).length;
			if (!count) continue;
			const editor = this.editor(scene.path);
			const blocked = !editor ? 'The scene is no longer loaded.' : this.surface.guard(scene.path);
			if (blocked) { report.refused.push({ label: scene.label, reason: blocked }); continue; }
			const outcome = applyScenePlan(editor!, scene.plan, scene.doc, token, true);
			if (!outcome.applied) { report.refused.push({ label: scene.label, reason: outcome.reason === STALE_REASON ? 'The scene changed after it was reviewed; it was not replaced.' : outcome.reason }); continue; }
			report.replaced += count;
			report.scenes++;
			const path = scene.path, held = editor!;
			applied.push({ path, editor: held, edits: outcome.edits, connected: () => this.editor(path) === held });
		}
		if (applied.length) setCurrentBatch(new ReplacementBatch(token, review.label, applied, this.surface.owner));
		report.unsaved = await this.save(applied.map(scene => scene.path));
		return report;
	}

	/** Reverse the latest replacement action made on this surface, a single replacement or a whole batch, wherever focus is now. */
	async undoLast(): Promise<void> {
		const batch = currentBatch();
		if (!batch || batch.owner !== this.surface.owner) { new Notice('There is no replacement to undo here.'); return; }
		let restored = 0, already = 0;
		const refused = new Map<string, number>();
		for (const scene of batch.scenes) {
			const result = undoBatchScene(scene, batch.token, scene.connected() ? this.surface.guard(scene.path) : null);
			restored += result.restored;
			already += result.alreadyRestored;
			for (const reason of result.refused) refused.set(reason, (refused.get(reason) ?? 0) + 1);
		}
		setCurrentBatch(null);
		const unsaved = await this.save(batch.scenes.map(scene => scene.path));
		const lines = [`${batch.single ? 'Undo replacement' : 'Undo batch'}: restored ${plural(restored, 'replacement')}.`];
		if (already) lines.push(`${plural(already, 'replacement was', 'replacements were')} already undone.`);
		for (const [reason, count] of refused) lines.push(`${plural(count, 'replacement')} not restored: ${reason}`);
		if (unsaved.length) lines.push(`${plural(unsaved.length, 'scene has', 'scenes have')} not saved yet; the text is kept in the manuscript.`);
		new Notice(lines.join('\n'), refused.size ? 10000 : 5000);
	}

	/** Save stacked scenes through their own session; returns the paths whose text is still unsaved. Native editors save themselves. */
	private async save(paths: readonly string[]): Promise<string[]> {
		const unsaved: string[] = [];
		for (const path of new Set(paths)) {
			const file = this.plugin.app.vault.getAbstractFileByPath(path);
			const document = file instanceof TFile ? this.plugin.documents.get(file) : undefined;
			if (!document) continue;
			await document.flush();
			if (document.hasUnsavedChanges) unsaved.push(path);
		}
		return unsaved;
	}
}

/** The notice after a reviewed batch: actual edits, refusals and unsaved scenes. */
export function describeApply(report: ApplyReport): string {
	const lines = [report.replaced ? `Replaced ${plural(report.replaced, 'occurrence')} in ${plural(report.scenes, 'scene')}.` : 'Nothing was replaced.'];
	for (const refusal of report.refused.slice(0, 4)) lines.push(`${refusal.label}: ${refusal.reason}`);
	if (report.refused.length > 4) lines.push(`${plural(report.refused.length - 4, 'more scene was', 'more scenes were')} not replaced.`);
	if (report.unsaved.length) lines.push(`${plural(report.unsaved.length, 'scene has', 'scenes have')} not saved yet; the text is kept in the manuscript.`);
	if (report.replaced) lines.push('Undo last replacement reverses this batch.');
	return lines.join('\n');
}
