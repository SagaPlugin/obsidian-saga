import { combinePreparedEchoes, prepareEchoes, combineProseCounts, computeProseCounts, findPassivePhrases, tokenizeEchoes } from './analysis';
import type { PreparedEchoes, ProseCounts, NoteProseResults, NoteEchoCluster } from './analysis';
import { dialogueRanges, type RuleSettings } from './analysis-rules';
import {
	PhraseIndex, allWordEchoes, combineMetrics, dialogueReport, filteredFrequencies, parseScene, prepareFilteredEchoes, rhythmReport,
	sceneMattr, sceneMetricCounts, scenePhrases, sceneRuleCounts, sensoryReport, starterReport,
	type DialogueReport, type EchoMode, type EchoWord, type EditorialMetrics, type MetricsOptions, type PhraseOptions, type PhraseQuery,
	type PhraseResult, type PhraseScene, type ProseFilter, type RhythmReport, type SceneMattr, type SceneMetricCounts, type SceneParts,
	type ScenePhrases, type SceneRef, type SceneRuleCounts, type SensoryReport, type StarterReport,
} from './editorial-analysis';
import { normalizeVisibleText, visibleWords, type VisibleText } from '../shared/markdown-visible-text';
import { combineConsistency, sceneHits, type ConsistencyReport, type ConsistencyRules, type ConsistencyScene, type SceneHits } from './consistency';
import { sceneVoices, type SceneVoices, type VoiceSource } from './speaker-attribution';
import type { EffectiveStyle } from './style-sheet';
export { splitFrontmatter } from '../shared/markdown-visible-text';

interface SceneCache {
	id: number;
	path: string;
	text: string;
	bodyOnly?: boolean;
	visible?: VisibleText;
	prose?: ProseCounts;
	echo?: PreparedEchoes;
	dialogue?: { characters: number; dialogue: number };
	passive?: { sentences: number; passive: number };
	parts?: SceneParts;
	metricCounts?: SceneMetricCounts;
	rules?: { key: string; counts: SceneRuleCounts };
	mattr?: { window: number; value: SceneMattr };
	filteredEchoes?: Partial<Record<'narration' | 'dialogue', PreparedEchoes>>;
	phrases?: ScenePhrases;
	consistency?: { key: string; hits: SceneHits };
	/** The scene's voices (POV and attributed passages), keyed by its POV and the character names. */
	voices?: { key: string; value: SceneVoices };
}

let nextSceneId = 1;

/** Retain only selected scenes; tokenize a scene only when its text changes and a consumer asks. */
export class AnalysisCache {
	private scenes = new Map<string, SceneCache>();
	private ordered: SceneCache[] = [];
	private proseResult?: NoteProseResults;
	private echoResult?: NoteEchoCluster[];
	/** Combined Editorial results for the current scene snapshot, keyed by consumer and options. */
	private combined = new Map<string, unknown>();
	private phraseIndex = new PhraseIndex();

	update(parts: { path: string; text: string; bodyOnly?: boolean }[]): void {
		const next = new Map<string, SceneCache>();
		const ordered = parts.map(({ path, text, bodyOnly }) => {
			const old = this.scenes.get(path);
			const scene = old?.text === text && old.bodyOnly === bodyOnly ? old : { id: nextSceneId++, path, text, bodyOnly };
			next.set(path, scene);
			return scene;
		});
		if (ordered.length !== this.ordered.length || ordered.some((scene, index) => scene !== this.ordered[index])) {
			this.proseResult = undefined;
			this.echoResult = undefined;
			this.combined.clear();
			// Evicted and edited scenes leave the phrase index at once, also while no consumer queries it.
			if (this.phraseIndex.size) this.phraseIndex.prune(new Set(ordered.map(scene => scene.id)));
		}
		this.ordered = ordered;
		this.scenes = next;
	}

	private visible(scene: SceneCache): VisibleText { return scene.visible ??= normalizeVisibleText(scene.text, scene); }
	private parts(scene: SceneCache): SceneParts { return scene.parts ??= parseScene(this.visible(scene).text); }
	private memo<T>(key: string, compute: () => T): T {
		if (this.combined.has(key)) return this.combined.get(key) as T;
		const value = compute();
		this.combined.set(key, value);
		return value;
	}

	get hasText(): boolean { return this.ordered.some(scene => this.visible(scene).text.trim().length > 0); }
	/** The analysed scenes in surface order. */
	get paths(): string[] { return this.ordered.map(scene => scene.path); }

	prose() {
		return this.proseResult ??= combineProseCounts(this.ordered.map(scene => scene.prose ??= computeProseCounts(this.visible(scene))));
	}

	echoes() {
		return this.echoResult ??= combinePreparedEchoes(this.ordered.map(scene => scene.echo ??= prepareEchoes(tokenizeEchoes(this.visible(scene)))));
	}

	dialogue() {
		let characters = 0, dialogue = 0;
		for (const scene of this.ordered) {
			const text = this.visible(scene).text;
			const counts = scene.dialogue ??= {
				characters: text.trim().length,
				dialogue: dialogueRanges(text).reduce((sum, range) => sum + range.to - range.from, 0)
			};
			characters += counts.characters;
			dialogue += counts.dialogue;
		}
		const percent = characters ? Math.round(dialogue / characters * 100) : 0;
		return { dialogue: percent, description: characters ? 100 - percent : 0 };
	}

	passive() {
		const { sentences, passive } = this.passiveCounts();
		return sentences ? Math.round(passive / sentences * 100) : 0;
	}

	/** Word-containing sentence fragments, and those with at least one passive candidate (the percentage's counts). */
	passiveCounts(): { sentences: number; passive: number } {
		let sentences = 0, passive = 0;
		for (const scene of this.ordered) {
			if (!scene.passive) {
				const parts = (this.visible(scene).text.match(/[^.!?\n]+[.!?\n]*/g) ?? []).filter(part => visibleWords(part).length);
				scene.passive = { sentences: parts.length, passive: parts.filter(part => findPassivePhrases(part).length > 0).length };
			}
			sentences += scene.passive.sentences;
			passive += scene.passive.passive;
		}
		return { sentences, passive };
	}

	/** Positioned scene parts in surface order, parsed lazily per changed scene. */
	sceneRefs(): SceneRef[] {
		return this.ordered.map(scene => ({ path: scene.path, parts: this.parts(scene) }));
	}

	/** Editorial Metrics: per-scene counts, rule counts and MATTR windows are cached; combining sums counts. */
	metrics(settings: RuleSettings, options: MetricsOptions): EditorialMetrics {
		const ruleKey = JSON.stringify([settings.forbiddenWords, settings.adverbExceptions, settings.filterWords, settings.showVsTellVerbs, settings.showVsTellLinkingVerbs]);
		return this.memo(`metrics:${ruleKey}:${JSON.stringify(options)}`, () => combineMetrics(this.ordered.map(scene => {
			const parts = this.parts(scene);
			if (scene.rules?.key !== ruleKey) scene.rules = { key: ruleKey, counts: sceneRuleCounts(parts, settings) };
			if (scene.mattr?.window !== options.mattrWindow) scene.mattr = { window: options.mattrWindow, value: sceneMattr(parts, options.mattrWindow) };
			return { path: scene.path, counts: scene.metricCounts ??= sceneMetricCounts(parts), rules: scene.rules.counts, mattr: scene.mattr.value };
		}), this.prose(), options));
	}

	vocabulary(filter: Exclude<ProseFilter, 'all'>): [string, number][] {
		return this.memo(`vocabulary:${filter}`, () => filteredFrequencies(this.sceneRefs(), filter));
	}
	starters(filter: ProseFilter): StarterReport { return this.memo(`starters:${filter}`, () => starterReport(this.sceneRefs(), filter)); }
	rhythm(filter: ProseFilter, shortMax: number, mediumMax: number): RhythmReport {
		return this.memo(`rhythm:${filter}:${shortMax}:${mediumMax}`, () => rhythmReport(this.sceneRefs(), filter, shortMax, mediumMax));
	}
	dialogueReport(adverbExceptions: readonly string[]): DialogueReport {
		return this.memo(`dialogue:${JSON.stringify(adverbExceptions)}`, () => dialogueReport(this.sceneRefs(), adverbExceptions));
	}
	sensory(filter: ProseFilter): SensoryReport { return this.memo(`sensory:${filter}`, () => sensoryReport(this.sceneRefs(), filter)); }

	/** Echo words. Unfiltered Nearby is the existing Echo Finder result; filters rerun the same proximity on filtered words. */
	wordEchoes(mode: EchoMode, filter: ProseFilter): EchoWord[] {
		return this.memo(`echo-words:${mode}:${filter}`, () => {
			if (mode === 'all') return allWordEchoes(this.sceneRefs(), filter);
			const clusters = filter === 'all' ? this.echoes() : combinePreparedEchoes(this.ordered.map(scene => {
				const cache = scene.filteredEchoes ??= {};
				return cache[filter] ??= prepareFilteredEchoes(this.parts(scene), filter);
			}));
			return clusters.map(cluster => ({ word: cluster.word, count: cluster.proximityHits, total: cluster.totalInNote }));
		});
	}

	/** The surface's phrase scenes, synchronizing the incremental phrase index with changed scenes only. */
	phraseScenes(options: PhraseOptions): PhraseScene[] {
		const config = `${options.minWords}-${options.maxWords}`;
		const scenes = this.ordered.map(scene => {
			const parts = this.parts(scene);
			if (scene.phrases?.config !== config) scene.phrases = scenePhrases(parts, options);
			return { id: scene.id, path: scene.path, parts, phrases: scene.phrases };
		});
		this.phraseIndex.sync(scenes, config);
		return scenes;
	}

	phrases(options: PhraseOptions, query: PhraseQuery): { scenes: PhraseScene[]; results: PhraseResult[]; total: number } {
		const scenes = this.phraseScenes(options);
		const result = this.memo(`phrases:${options.minWords}-${options.maxWords}:${JSON.stringify(query)}`, () => this.phraseIndex.query(scenes, query));
		return { scenes, ...result };
	}

	/**
	 * Consistency findings: per-scene hits are cached by their rules and Lore names; combining applies the style sheet.
	 * With `voices`, each scene's voices are derived from its POV and dialogue tags and cached by them, so a POV change
	 * recomputes only that scene's voices; hits never depend on voices.
	 */
	consistency(style: EffectiveStyle, rules: ConsistencyRules, voices?: VoiceSource): ConsistencyReport {
		const povs = voices ? this.ordered.map(scene => voices.pov(scene.path)) : null;
		// Names are read after the POVs: a POV note is a name too.
		const names = voices?.names;
		const key = `consistency:${rules.key}${names ? `\u0000${names.id}\u0000${povs!.map(pov => pov ?? '').join('\u0001')}` : ''}`;
		// Only the latest combination is kept: a POV change leaves no stale result behind.
		if (!this.combined.has(key)) for (const other of [...this.combined.keys()]) if (other.startsWith('consistency:')) this.combined.delete(other);
		return this.memo(key, () => combineConsistency(this.ordered.map((scene, index): ConsistencyScene => {
			const parts = this.parts(scene);
			if (scene.consistency?.key !== rules.hitsKey) scene.consistency = { key: rules.hitsKey, hits: sceneHits(parts, rules) };
			const entry: ConsistencyScene = { ref: { path: scene.path, parts }, hits: scene.consistency.hits };
			if (names) {
				const pov = povs![index] ?? null, voiceKey = `${pov ?? ''}\u0000${names.id}`;
				if (scene.voices?.key !== voiceKey) scene.voices = { key: voiceKey, value: sceneVoices(parts, pov, names) };
				entry.voices = scene.voices.value;
			}
			return entry;
		}), style, rules, names));
	}

	/** Consistency hits are disposable like phrases: released when no consumer shows Consistency. */
	releaseConsistency(): void {
		for (const scene of this.ordered) { scene.consistency = undefined; scene.voices = undefined; }
		for (const key of [...this.combined.keys()]) if (key.startsWith('consistency:')) this.combined.delete(key);
	}

	/** Phrase indexes are disposable: released when no consumer shows Phrases. */
	releasePhrases(): void {
		this.phraseIndex.clear();
		for (const scene of this.ordered) scene.phrases = undefined;
		for (const key of [...this.combined.keys()]) if (key.startsWith('phrases:')) this.combined.delete(key);
	}

	/**
	 * The dialogue convention changed (D2): every layer that read the recognizer is dropped, so the next consumer
	 * re-parses. Visible text, prose counts, word echoes and passive counts do not depend on it and stay.
	 */
	invalidateDialogue(): void {
		for (const scene of this.scenes.values()) {
			scene.dialogue = undefined; scene.parts = undefined; scene.metricCounts = undefined; scene.rules = undefined;
			scene.mattr = undefined; scene.filteredEchoes = undefined; scene.phrases = undefined; scene.consistency = undefined; scene.voices = undefined;
		}
		this.combined.clear();
		this.phraseIndex.clear();
	}

	clear(): void {
		this.scenes.clear(); this.ordered = [];
		this.proseResult = undefined; this.echoResult = undefined;
		this.combined.clear(); this.phraseIndex.clear();
	}
}
