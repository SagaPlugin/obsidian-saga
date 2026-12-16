// The active project's effective style sheet for the plugin session: resolution is memoized by the stored records and
// the project/Series configuration, Lore names are rebuilt lazily after Lore index changes, and edits are queued with
// project transitions and reverted when saving fails. When the effective dialogue quotation convention changes (D2),
// the one shared recognizer follows it and every consumer that read it is invalidated together. *Ignore finding* is
// session state of the current project only (D12), cleared on a project switch. Character style sheets add the voices
// Consistency reads: each scene's resolved POV (cached per path, refreshed by its metadata) and the character names
// dialogue tags resolve to; renaming or moving a character's note updates the sheets that name it.
import { setDialogueQuotes } from './analysis-rules';
import { compileRules, LoreNames, type ConsistencyRules, type LoreNameInput } from './consistency';
import { SpeakerNames, type SpeakerNameInput, type VoiceSource } from './speaker-attribution';
import { applyStyleChange, renameCharacterPaths, resolveStyle, type EffectiveStyle, type StyleChange, type StyleScope, type StyleSheetRecord } from './style-sheet';

export interface StyleSettingsView {
	editorialStyleSheets?: StyleSheetRecord[];
	activeProjectId: string | null;
	projects: readonly { id: string; seriesId?: string | null }[];
	series: readonly { id: string }[];
}

export interface EditorialStyleHost {
	settings(): StyleSettingsView;
	/** Replace the stored records inside the project-transition queue, saving them; reverts and rethrows on failure. */
	write(update: (stored: StyleSheetRecord[] | undefined) => StyleSheetRecord[]): Promise<void>;
	lore(): readonly LoreNameInput[];
	subscribeLore(listener: () => void): () => void;
	subscribeProjects(listener: () => void): () => void;
	/** The dialogue convention changed: invalidate analysis, decorations and Find matching. */
	dialogueChanged(): void;
	/** Applicable characters of the active Lore (the Plot POV picker's notes), whose names dialogue tags may carry. */
	characters?(): readonly SpeakerNameInput[];
	/** One Lore note's names, or null when the note is not indexed. */
	loreNote?(path: string): SpeakerNameInput | null;
	/** A scene's `saga-pov`, resolved as Plot and the Narrative lens resolve it; null when absent or unresolved, undefined while it cannot be read yet. */
	scenePov?(path: string): string | null | undefined;
	/** A note's metadata changed (its POV may have). */
	subscribeMetadata?(listener: (path: string) => void): () => void;
	/** The active manuscript's scene paths (no text is read). */
	manuscriptScenes?(): readonly string[];
}

export function styleScope(settings: StyleSettingsView): StyleScope | null {
	const project = settings.projects.find(record => record.id === settings.activeProjectId);
	if (!project) return null;
	const seriesId = settings.series.find(record => record.id === project.seriesId)?.id ?? null;
	return { projectId: project.id, seriesId };
}

export class EditorialStyleService {
	private effective: EffectiveStyle | null = null;
	private identity: unknown[] = [];
	private loreNames: LoreNames | null = null;
	private loreDirty = true;
	private compiled: ConsistencyRules | null = null;
	private ignored = new Set<string>();
	private ignoredProject: string | null = null;
	private listeners = new Set<() => void>();
	private cleanup: (() => void)[] = [];
	/** Resolved POV per scene path, read lazily and refreshed when that note's metadata changes. */
	private povs = new Map<string, string | null>();
	/** Changes whenever `povs` changes, so the speaker names' inputs are rebuilt only then. */
	private povVersion = 0;
	private speakers: { style: EffectiveStyle; povVersion: number; names: SpeakerNames } | null = null;
	private speakersDirty = true;

	constructor(private readonly host: EditorialStyleHost) {
		this.cleanup.push(host.subscribeLore(() => { this.loreDirty = true; this.speakersDirty = true; this.clearPovs(); this.notify(); }));
		// Another project's scenes and Lore resolve differently: its POVs are read afresh.
		this.cleanup.push(host.subscribeProjects(() => { this.clearPovs(); this.refresh(); }));
		if (host.subscribeMetadata) this.cleanup.push(host.subscribeMetadata(path => this.metadataChanged(path)));
		this.refresh();
	}

	scope(): StyleScope | null { return styleScope(this.host.settings()); }

	style(): EffectiveStyle {
		const settings = this.host.settings(), scope = styleScope(settings);
		const identity = [settings.editorialStyleSheets, scope?.projectId ?? null, scope?.seriesId ?? null];
		if (!this.effective || identity.some((value, index) => value !== this.identity[index])) {
			this.effective = resolveStyle(settings.editorialStyleSheets, scope);
			this.identity = identity;
			this.speakersDirty = true;
		}
		return this.effective;
	}

	lore(): LoreNames {
		if (this.loreDirty || !this.loreNames) {
			const next = new LoreNames(this.host.lore());
			if (!this.loreNames || next.revision !== this.loreNames.revision) this.loreNames = next;
			this.loreDirty = false;
		}
		return this.loreNames;
	}

	rules(): ConsistencyRules {
		const style = this.style(), lore = this.lore();
		const key = `${style.key}\u0000${lore.revision}`;
		if (this.compiled?.key !== key) this.compiled = compileRules(style, lore);
		return this.compiled;
	}

	/** Each scene's POV and the character names dialogue tags resolve to (D16), for Consistency's voices. */
	voices(): VoiceSource {
		const names = () => this.speakerNames();
		// Names are read on demand, after the surface's POVs: a POV note is a name too.
		return { get names() { return names(); }, pov: path => this.scenePov(path) };
	}

	/** A scene's resolved POV note, cached until its metadata changes. */
	scenePov(path: string): string | null {
		if (!this.host.scenePov) return null;
		if (!this.povs.has(path)) {
			const pov = this.host.scenePov(path);
			// Not readable yet (during start-up): answer without caching, so the next read resolves it.
			if (pov === undefined) return null;
			this.povs.set(path, pov);
			this.povVersion++;
		}
		return this.povs.get(path) ?? null;
	}

	private clearPovs(): void {
		if (!this.povs.size) return;
		this.povs.clear();
		this.povVersion++;
	}

	/** The characters names resolve to: applicable characters, every character with a sheet, and POV notes seen so far. */
	speakerNames(): SpeakerNames {
		const style = this.style();
		if (this.speakersDirty || !this.speakers || this.speakers.style !== style || this.speakers.povVersion !== this.povVersion) {
			const extra = [...new Set([...style.characters.map(sheet => sheet.character), ...[...this.povs.values()].filter((path): path is string => !!path)])].sort();
			const inputs: SpeakerNameInput[] = [...(this.host.characters?.() ?? [])];
			const known = new Set(inputs.map(input => input.path));
			for (const path of extra) {
				if (known.has(path)) continue;
				inputs.push(this.host.loreNote?.(path) ?? { path, title: path.split('/').pop()?.replace(/\.md$/iu, '') ?? path, aliases: [] });
			}
			const names = new SpeakerNames(inputs);
			// The same names keep the same instance, so caches keyed by its identity stay valid.
			this.speakers = { style, povVersion: this.povVersion, names: this.speakers && this.speakers.names.revision === names.revision ? this.speakers.names : names };
			this.speakersDirty = false;
		}
		return this.speakers.names;
	}

	/** Display name of a character note. */
	characterName(path: string): string { return this.speakerNames().title(path); }

	/** POV scenes per character in the active manuscript, from scene properties only; read on demand (CS-09). */
	povCounts(): Map<string, number> {
		const counts = new Map<string, number>();
		for (const path of this.host.manuscriptScenes?.() ?? []) {
			const pov = this.scenePov(path);
			if (pov) counts.set(pov, (counts.get(pov) ?? 0) + 1);
		}
		return counts;
	}

	/** Apply one style sheet change for the active project or its Series; never edits prose. */
	async change(change: StyleChange): Promise<void> {
		const scope = this.scope();
		if (!scope) throw new Error('Choose an active project first.');
		await this.host.write(stored => applyStyleChange(stored, scope, change));
		this.refresh();
	}

	/** A note or folder was renamed or moved: character sheets naming it follow (CS-06), in every owner's well-formed record. */
	async renamed(from: string, to: string): Promise<void> {
		this.clearPovs();
		if (!renameCharacterPaths(this.host.settings().editorialStyleSheets, from, to)) return;
		await this.host.write(stored => renameCharacterPaths(stored, from, to) ?? (stored as StyleSheetRecord[]));
		this.refresh();
	}

	private metadataChanged(path: string): void {
		if (!this.povs.has(path) || !this.host.scenePov) return;
		const pov = this.host.scenePov(path);
		if (pov === undefined || pov === this.povs.get(path)) return;
		this.povs.set(path, pov);
		this.povVersion++;
		this.notify();
	}

	// ----- Ignore finding: this project's session only -----

	isIgnored(key: string): boolean { this.syncIgnored(); return this.ignored.has(key); }
	ignore(key: string): void { this.syncIgnored(); this.ignored.add(key); this.notify(); }
	get ignoredCount(): number { this.syncIgnored(); return this.ignored.size; }
	restoreIgnored(): void { this.ignored.clear(); this.notify(); }

	private syncIgnored(): void {
		const project = this.scope()?.projectId ?? null;
		if (project !== this.ignoredProject) { this.ignored.clear(); this.ignoredProject = project; }
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Re-resolve after settings changed; follow the dialogue convention (D2) and notify consumers. */
	refresh(): void {
		this.syncIgnored();
		const style = this.style();
		if (setDialogueQuotes(style.quotes)) this.host.dialogueChanged();
		this.notify();
	}

	dispose(): void {
		for (const cleanup of this.cleanup) cleanup();
		this.cleanup = [];
		this.listeners.clear();
		this.clearPovs();
		this.speakers = null;
		setDialogueQuotes('double');
	}

	private notify(): void { for (const listener of this.listeners) listener(); }
}
