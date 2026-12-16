// The stack Find bar's replacement workflow: Replace current, the reviewed Replace all batch and Undo last replacement.
// Everything that is not Find-specific (guards, planning, review, dispatch and undo) is the shared
// `ReplacementWorkflow`, which Editorial → Consistency uses too; this controller only turns the stack's Find session
// into exact requests: its current match or every match, with regex groups expanded and the case policy applied.
import { Notice } from 'obsidian';
import type SagaPlugin from '../../main';
import type { FindOptions } from '../manuscript-find-matching';
import { FIND_REGIONS } from '../manuscript-find-matching';
import type { ManuscriptFindSession, SceneMatches } from '../manuscript-find';
import { applyCasePolicy, expandTemplate, literalExpansion } from './replace-text';
import type { ReplacementRequest } from './replace-plan';
import { ReplacementWorkflow, stackGuard, type ReplaceSettings, type ReplaceSurface, type Review } from './replace-workflow';

export { describeApply, replacedRange, type ApplyReport, type ReplaceSettings, type Review, type ReviewScene } from './replace-workflow';

/** The stack's Find session as a replacement surface: its mounted scene editors, its generation and its reveal. */
export function findSessionSurface(plugin: SagaPlugin, session: ManuscriptFindSession): ReplaceSurface {
	return {
		owner: session,
		bodyOnly: true,
		get generation() { return session.generation; },
		get isOpen() { return session.isOpen; },
		target: path => session.target(path),
		subscribe: listener => session.subscribe(listener),
		reveal: (path, range) => session.reveal(path, range),
		guard: path => stackGuard(plugin, path),
	};
}

export class ManuscriptReplaceController {
	readonly workflow: ReplacementWorkflow;

	constructor(plugin: SagaPlugin, private readonly session: ManuscriptFindSession) {
		this.workflow = new ReplacementWorkflow(plugin, findSessionSurface(plugin, session));
	}

	get canUndo(): boolean { return this.workflow.canUndo; }

	// ----- Replace current -----

	replaceCurrent(settings: ReplaceSettings): void {
		const detail = this.session.currentDetail();
		// As natively, Replace without a current match first finds one; the next press replaces it.
		if (!detail) {
			const status = this.session.status;
			if (status.state !== 'ready') new Notice(status.state === 'error' ? status.message : 'The search is still running.');
			else if (!this.session.findNext()) new Notice('There is no match to replace.');
			return;
		}
		const options = this.session.findOptions;
		const scene: SceneMatches = { path: detail.path, doc: detail.doc, matches: [{ from: detail.from, to: detail.to, ...(detail.hit ? { hit: detail.hit } : {}) }] };
		const outcome = this.workflow.applyNow(detail.path, detail.doc, this.requests(scene, settings, options), settings.linkMode,
			`“${this.session.currentQuery}” → “${settings.replacement}”`);
		if (!outcome.applied) {
			new Notice(outcome.skipped ? outcome.reason : `Not replaced: ${outcome.reason}`);
			if (outcome.skipped) this.session.findNext();
			return;
		}
		// Stay on the replaced text for inspection; the next Replace or Next moves on.
		this.session.showReplaced(detail.path, outcome.range);
	}

	// ----- Reviewed batch -----

	/** Build the review for Replace all, or explain why the search cannot be replaced as a whole yet. */
	review(settings: ReplaceSettings): Review | string {
		const collection = this.session.collect();
		if (!collection.complete) return collection.problem;
		if (!collection.total) return 'There are no matches to replace.';
		const options = { ...this.session.findOptions };
		const pills = [options.matchCase && 'Match case', options.wholeWord && 'Whole word', options.regex && 'Regular expression',
			options.region !== 'all' && FIND_REGIONS.find(region => region.id === options.region)?.label,
			settings.preserveCase && options.wholeWord && 'Preserve case'].filter((pill): pill is string => !!pill);
		const query = this.session.currentQuery;
		return this.workflow.review(collection.scenes.map(scene => ({ path: scene.path, doc: scene.doc, requests: this.requests(scene, settings, options) })),
			settings, { find: query, replace: settings.replacement, pills }, `“${query}” → “${settings.replacement}”`, () => this.review(settings));
	}

	// ----- Undo last replacement -----

	undoLast(): Promise<void> { return this.workflow.undoLast(); }

	private requests(scene: SceneMatches, settings: ReplaceSettings, options: FindOptions): ReplacementRequest[] {
		const source = scene.doc.toString();
		return scene.matches.map((match, id) => {
			const expansion = match.hit ? expandTemplate(settings.replacement, match.hit, source) : literalExpansion(settings.replacement);
			if ('error' in expansion) return { id, from: match.from, to: match.to, replacement: '', error: expansion.error };
			return { id, from: match.from, to: match.to, replacement: applyCasePolicy(source.slice(match.from, match.to), expansion.text, settings.preserveCase && options.wholeWord) };
		});
	}
}
