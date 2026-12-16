import {
	hasActivity, parseExport, parseImports, parseJournalEntry, parseMeta, parseYear, resolveCancellation, resolveUndo, serializeExport, serializeImports, serializeJournalEntry,
	serializeMeta, serializeYear, WritingHistoryAggregate, yearDataFrom,
	type WritingCounts, type WritingHistoryExport, type WritingHistoryMeta, type WritingImport, type WritingJournalEntry, type WritingOwner, type WritingYearData,
} from './writing-history';

/** The subset of Obsidian's `DataAdapter` the store uses; paths are vault-relative, as the adapter expects. */
export interface WritingHistoryAdapter {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
	append(path: string, data: string): Promise<void>;
	remove(path: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	list(path: string): Promise<{ files: string[]; folders: string[] }>;
}

export interface WritingObservation {
	date: string;
	owner: WritingOwner;
	/** `cancel`: `counts` is one verified replacement contribution to subtract (see `resolveCancellation`). */
	kind: 'write' | 'undo' | 'cancel';
	counts: WritingCounts;
}

export type WritingHistoryState = 'idle' | 'loading' | 'ready' | 'failed' | 'closed';

export interface WritingHistoryStoreOptions {
	now?: () => number;
	/** Journal entries per session file before it is compacted into the year files. */
	compactAfter?: number;
	generation?: () => string;
}

const YEAR_FILE = /^(\d{4})\.json(\.next)?$/u;
const JOURNAL_FILE = /^journal-([A-Za-z0-9-]+)\.jsonl$/u;
const ERROR_LIMIT = 20;
const RETRY_LIMIT = 10_000;
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Durable Writing History storage in `<plugin folder>/writing-history/`:
 *
 * - `journal-<generation>.jsonl`: each plugin session appends its committed observations to its own journal,
 *   one JSON line each, prefixed with a newline so an interrupted append can only tear its own line.
 * - `<year>.json`: compacted day/project totals. Replaced via `<year>.json.next` (written, read back, then
 *   renamed); a revision number and content hash decide between the two after an interruption. Each year file
 *   lists the journal generations it already includes, so recovery never applies an entry twice.
 * - `meta.json`: when tracking began (the baseline: nothing before it was observed).
 * - `imports.json`: daily totals imported from other tools, per project, replaced atomically as one file. They are
 *   part of `live` but never of year files or journals, and undo is resolved against observed writing only.
 *
 * Unreadable files are never overwritten: their year is reported and its journal entries are retained until a
 * valid year file can absorb them. All file work runs on one serialized chain.
 */
export class WritingHistoryStore {
	readonly live = new WritingHistoryAggregate();
	/** The imported part of `live`. */
	readonly imported = new WritingHistoryAggregate();
	private imports: WritingImport[] = [];
	/** Set when `imports.json` is unreadable: it is left untouched and imports, export and restore are refused. */
	importsError: string | null = null;
	state: WritingHistoryState = 'idle';
	meta: WritingHistoryMeta | null = null;
	readonly errors: string[] = [];
	readonly blockedYears = new Map<number, string>();
	private persisted = new Map<number, WritingYearData>();
	private journals = new Map<string, WritingJournalEntry[]>();
	private createdJournals = new Set<string>();
	private ids = new Set<string>();
	private waiting: WritingObservation[] = [];
	private queue: WritingJournalEntry[] = [];
	private chain: Promise<void> = Promise.resolve();
	private active = '';
	private sequence = 0;
	private readonly now: () => number;
	private readonly compactAfter: number;
	private readonly newGeneration: () => string;
	private readonly listeners = new Set<() => void>();

	constructor(private adapter: WritingHistoryAdapter, readonly dir: string, options: WritingHistoryStoreOptions = {}) {
		this.now = options.now ?? (() => Date.now());
		this.compactAfter = options.compactAfter ?? 500;
		this.newGeneration = options.generation ?? (() => `${this.now().toString(36).padStart(9, '0')}-${Math.random().toString(36).slice(2, 8)}`);
	}

	get activeGeneration(): string { return this.active; }
	get pendingJournalEntries(): number { return [...this.journals.values()].reduce((sum, entries) => sum + entries.length, 0) + this.queue.length; }
	get journalGenerations(): string[] { return [...this.journals.keys()].sort(); }
	persistedYear(year: number): WritingYearData | undefined { return this.persisted.get(year); }
	subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
	private changed(): void { for (const listener of this.listeners) listener(); }
	private report(message: string, error?: unknown): void {
		const detail = error instanceof Error ? `${message} ${error.message}` : message;
		this.errors.push(detail);
		if (this.errors.length > ERROR_LIMIT) this.errors.splice(0, this.errors.length - ERROR_LIMIT);
		console.error(`Saga writing history: ${detail}`);
	}
	private path(name: string): string { return `${this.dir}/${name}`; }
	private run<T>(task: () => Promise<T>): Promise<T> {
		const result = this.chain.then(task);
		this.chain = result.then(() => undefined, () => undefined);
		return result;
	}

	/** Loads and recovers; observations submitted before this completes wait and are recorded afterwards. */
	load(): Promise<void> {
		if (this.state !== 'idle') return this.chain;
		this.state = 'loading';
		return this.run(async () => {
			try {
				if (!await this.adapter.exists(this.dir)) await this.adapter.mkdir(this.dir);
				const names = (await this.adapter.list(this.dir)).files.map(basename);
				await this.loadMeta(names);
				await this.loadYears(names);
				await this.loadImports(names);
				await this.loadJournals(names);
				this.active = this.uniqueGeneration();
				this.state = 'ready';
			} catch (error) {
				this.state = 'failed';
				this.report('Could not load writing history; nothing will be recorded until Saga is reloaded.', error);
			}
		}).then(async () => {
			if (this.state !== 'ready') { this.waiting = []; this.changed(); return; }
			for (const observation of this.waiting.splice(0)) this.submit(observation);
			this.changed();
			if (this.journals.size) await this.compact();
		});
	}

	private async readCandidates<T>(names: readonly string[], file: string, parse: (text: string) => T): Promise<{ valid: { value: T; name: string }[]; invalid: string[] }> {
		const valid: { value: T; name: string }[] = [], invalid: string[] = [];
		for (const name of [file, `${file}.next`]) {
			if (!names.includes(name)) continue;
			try { valid.push({ value: parse(await this.adapter.read(this.path(name))), name }); }
			catch (error) { invalid.push(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
		}
		return { valid, invalid };
	}

	/**
	 * Completes a replacement interrupted between removing `<file>` and renaming `<file>.next`, so a later write
	 * of `.next` can never overwrite the only valid copy. A damaged `<file>` is moved aside, not deleted.
	 */
	private async promote(names: readonly string[], file: string, chosen: string): Promise<void> {
		if (chosen === file) return;
		if (names.includes(file)) await this.adapter.rename(this.path(file), this.path(`${file}.damaged-${this.now()}`));
		await this.adapter.rename(this.path(chosen), this.path(file));
	}

	private async loadMeta(names: readonly string[]): Promise<void> {
		const { valid, invalid } = await this.readCandidates(names, 'meta.json', parseMeta);
		const chosen = valid[0];
		if (chosen) { this.meta = chosen.value; await this.promote(names, 'meta.json', chosen.name); return; }
		// Left untouched: tracking continues, only the recorded starting point is unknown until it is repaired.
		if (invalid.length) { this.report(`The writing history metadata is unreadable and was left untouched (${invalid.join('; ')}).`); return; }
		this.meta = { trackingSince: this.now() };
		await this.writeAtomically('meta.json', serializeMeta(this.meta));
	}

	private async loadYears(names: readonly string[]): Promise<void> {
		const years = new Set<number>();
		for (const name of names) { const match = YEAR_FILE.exec(name); if (match) years.add(Number(match[1])); }
		for (const year of [...years].sort((a, b) => a - b)) {
			const { valid, invalid } = await this.readCandidates(names, `${year}.json`, text => parseYear(text, year));
			const candidate = valid.sort((a, b) => b.value.revision - a.value.revision)[0];
			if (!candidate) {
				const message = `Writing history for ${year} is unreadable and was left untouched (${invalid.join('; ')}).`;
				this.blockedYears.set(year, message);
				this.report(message);
				continue;
			}
			if (valid.length > 1 && candidate.name !== `${year}.json`) await this.adapter.remove(this.path(`${year}.json`));
			await this.promote(valid.length > 1 ? names.filter(name => name !== `${year}.json`) : names, `${year}.json`, candidate.name);
			const chosen = candidate.value;
			this.persisted.set(year, chosen);
			for (const [id, name] of Object.entries(chosen.projects)) this.live.projectNames.set(id, name);
			for (const [id, name] of Object.entries(chosen.series)) this.live.seriesNames.set(id, name);
			for (const [date, rows] of Object.entries(chosen.days)) for (const row of rows) this.live.add(date, row.projectId, row.seriesId, row);
		}
	}

	private async loadImports(names: readonly string[]): Promise<void> {
		const { valid, invalid } = await this.readCandidates(names, 'imports.json', parseImports);
		const chosen = valid[0];
		if (!chosen) {
			if (invalid.length) { this.importsError = `Imported writing history is unreadable and was left untouched (${invalid.join('; ')}).`; this.report(this.importsError); }
			return;
		}
		await this.promote(names, 'imports.json', chosen.name);
		this.imports = chosen.value;
		for (const item of this.imports) this.applyImport(item);
	}

	private applyImport(item: WritingImport): void {
		this.live.label(item);
		for (const [date, counts] of Object.entries(item.days)) {
			this.live.add(date, item.projectId, item.seriesId, counts);
			this.imported.add(date, item.projectId, item.seriesId, counts);
		}
	}

	/** Saga-observed totals of one day: `live` without imports. Undo is resolved against these only. */
	private observedBucket(date: string, projectId: string, seriesId: string | null): WritingCounts {
		const live = this.live.bucket(date, projectId, seriesId), imported = this.imported.bucket(date, projectId, seriesId);
		return { wordsAdded: live.wordsAdded - imported.wordsAdded, wordsRemoved: live.wordsRemoved - imported.wordsRemoved,
			charactersAdded: live.charactersAdded - imported.charactersAdded, charactersRemoved: live.charactersRemoved - imported.charactersRemoved };
	}

	/** `live` without imports: what year data (and so a backup's years) is built from. */
	private observedAggregate(): WritingHistoryAggregate {
		const observed = new WritingHistoryAggregate();
		for (const [id, name] of this.live.projectNames) observed.projectNames.set(id, name);
		for (const [id, name] of this.live.seriesNames) observed.seriesNames.set(id, name);
		this.live.forEachRow((date, row) => {
			const counts = this.observedBucket(date, row.projectId, row.seriesId);
			if (hasActivity(counts)) observed.add(date, row.projectId, row.seriesId, counts);
		});
		return observed;
	}

	get importList(): readonly WritingImport[] { return this.imports; }
	/** Days already imported for a project; a later import skips them. */
	importedDates(projectId: string): Set<string> {
		return new Set(this.imports.filter(item => item.projectId === projectId).flatMap(item => Object.keys(item.days)));
	}

	/**
	 * Adds another tool's daily totals to one project. Days already imported for that project and empty days are
	 * skipped, the current history is first saved to `backups/pre-import-<time>.json`, and the import is committed by
	 * one atomic replacement of `imports.json`, so it is either complete or absent.
	 */
	importDays(owner: WritingOwner, days: readonly { date: string; counts: WritingCounts }[], source: string, validate?: () => void): Promise<{ imported: number; skipped: number; backup: string | null }> {
		return this.run(async () => {
			validate?.();
			if (this.state !== 'ready') throw new Error('Writing history is not loaded.');
			if (this.importsError) throw new Error(this.importsError);
			const already = this.importedDates(owner.projectId), fresh: Record<string, WritingCounts> = {};
			for (const day of days)
				if (!already.has(day.date) && !fresh[day.date] && hasActivity(day.counts) && Object.values(day.counts).every(value => value >= 0)) fresh[day.date] = { ...day.counts };
			const imported = Object.keys(fresh).length;
			if (!imported) return { imported, skipped: days.length, backup: null };
			await this.drain();
			const backup = `backups/pre-import-${this.now()}.json`;
			if (!await this.adapter.exists(this.path('backups'))) await this.adapter.mkdir(this.path('backups'));
			await this.adapter.write(this.path(backup), serializeExport(this.exportData()));
			const item: WritingImport = { id: `${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, importedAt: this.now(), source, ...owner, days: fresh };
			const next = [...this.imports, item];
			validate?.();
			await this.writeAtomically('imports.json', serializeImports(next), parseImports);
			this.imports = next;
			this.applyImport(item);
			this.changed();
			return { imported, skipped: days.length - imported, backup: `${this.dir}/${backup}` };
		});
	}

	private async loadJournals(names: readonly string[]): Promise<void> {
		const generations = names.map(name => JOURNAL_FILE.exec(name)?.[1]).filter((value): value is string => !!value).sort();
		for (const generation of generations) {
			const text = await this.adapter.read(this.path(`journal-${generation}.jsonl`));
			const entries: WritingJournalEntry[] = [];
			for (const line of text.split('\n')) {
				const entry = parseJournalEntry(line);
				if (!entry) { if (line.trim()) this.report(`Skipped an unreadable line in journal ${generation} (an interrupted write).`); continue; }
				if (this.ids.has(entry.id)) continue;
				this.ids.add(entry.id);
				entries.push(entry);
				if (this.persisted.get(Number(entry.date.slice(0, 4)))?.appliedJournals.includes(generation)) continue;
				this.applyLive(entry);
			}
			this.journals.set(generation, entries);
			this.createdJournals.add(generation);
		}
	}

	private applyLive(entry: WritingJournalEntry): void {
		this.live.label(entry);
		if (!this.live.add(entry.date, entry.projectId, entry.seriesId, entry))
			this.report(`Journal entry ${entry.id} would make ${entry.date} negative and was not applied.`);
	}

	private uniqueGeneration(): string {
		let generation = this.newGeneration();
		while (this.journals.has(generation) || this.createdJournals.has(generation)) generation = this.newGeneration();
		return generation;
	}

	/**
	 * Records one committed observation: undo is resolved against the same day's live totals, the result is
	 * applied immediately and appended to this session's journal. Returns the entry (null when nothing changed,
	 * or while loading, when the observation waits).
	 */
	submit(observation: WritingObservation): WritingJournalEntry | null {
		if (this.state === 'loading' || this.state === 'idle') { this.waiting.push(observation); return null; }
		if (this.state !== 'ready') return null;
		const { date, owner } = observation;
		const bucket = () => this.observedBucket(date, owner.projectId, owner.seriesId);
		const counts = observation.kind === 'undo' ? resolveUndo(bucket(), observation.counts)
			: observation.kind === 'cancel' ? resolveCancellation(bucket(), observation.counts) : observation.counts;
		if (!hasActivity(counts)) return null;
		const entry: WritingJournalEntry = { id: `${this.active}:${++this.sequence}`, recordedAt: this.now(), date, ...owner, ...counts };
		this.ids.add(entry.id);
		this.applyLive(entry);
		if (this.queue.length >= RETRY_LIMIT) { this.queue.shift(); this.report('The unsaved writing history queue overflowed; the oldest observation was dropped.'); }
		this.queue.push(entry);
		void this.run(() => this.drain());
		this.changed();
		return entry;
	}

	private async drain(): Promise<void> {
		if (!this.queue.length || !this.active) return;
		const batch = this.queue.splice(0), generation = this.active, name = `journal-${generation}.jsonl`;
		try {
			const text = batch.map(entry => `\n${serializeJournalEntry(entry)}`).join('');
			if (this.createdJournals.has(generation)) await this.adapter.append(this.path(name), text);
			else { await this.adapter.write(this.path(name), text); this.createdJournals.add(generation); }
			const entries = this.journals.get(generation) ?? [];
			entries.push(...batch);
			this.journals.set(generation, entries);
		} catch (error) {
			// Retried with the next observation or flush. Entry IDs make a partially written retry harmless.
			this.queue.unshift(...batch);
			this.report('Could not append to the writing history journal; it will be retried.', error);
			return;
		}
		if ((this.journals.get(generation)?.length ?? 0) >= this.compactAfter) await this.compactNow(true);
	}

	/** Waits until every submitted observation has been appended (or has failed and remains queued). */
	flush(): Promise<void> { return this.run(() => this.drain()); }

	compact(rotate = false): Promise<void> { return this.run(async () => { await this.drain(); await this.compactNow(rotate); }); }

	private async compactNow(rotate: boolean): Promise<void> {
		if (this.state !== 'ready') return;
		if (rotate && this.journals.has(this.active)) this.active = this.uniqueGeneration();
		const generations = [...this.journals.keys()].filter(generation => generation !== this.active).sort();
		if (!generations.length) return;
		const byYear = new Map<number, { generation: string; entry: WritingJournalEntry }[]>();
		for (const generation of generations) for (const entry of this.journals.get(generation) ?? []) {
			const year = Number(entry.date.slice(0, 4));
			const list = byYear.get(year) ?? [];
			list.push({ generation, entry });
			byYear.set(year, list);
		}
		const retained = new Set<string>();
		const existing = new Set(this.journals.keys());
		for (const [year, items] of [...byYear].sort((a, b) => a[0] - b[0])) {
			if (this.blockedYears.has(year)) { for (const item of items) retained.add(item.generation); continue; }
			const base = this.persisted.get(year);
			const pending = items.filter(item => !base?.appliedJournals.includes(item.generation));
			if (!pending.length) continue;
			const aggregate = new WritingHistoryAggregate();
			if (base) {
				for (const [id, name] of Object.entries(base.projects)) aggregate.projectNames.set(id, name);
				for (const [id, name] of Object.entries(base.series)) aggregate.seriesNames.set(id, name);
				for (const [date, rows] of Object.entries(base.days)) for (const row of rows) aggregate.add(date, row.projectId, row.seriesId, row);
			}
			for (const { entry } of pending) {
				aggregate.label(entry);
				if (!aggregate.add(entry.date, entry.projectId, entry.seriesId, entry)) this.report(`Journal entry ${entry.id} would make ${entry.date} negative and was not compacted.`);
			}
			const applied = [...new Set([...(base?.appliedJournals ?? []).filter(generation => existing.has(generation)), ...generations])].sort();
			const next = yearDataFrom(aggregate, year, (base?.revision ?? 0) + 1, applied);
			try {
				await this.writeAtomically(`${year}.json`, serializeYear(next), text => parseYear(text, year));
				this.persisted.set(year, next);
			} catch (error) {
				for (const item of items) retained.add(item.generation);
				this.report(`Could not save writing history for ${year}; its journal is kept for the next attempt.`, error);
			}
		}
		for (const generation of generations) {
			if (retained.has(generation)) continue;
			try {
				const path = this.path(`journal-${generation}.jsonl`);
				if (await this.adapter.exists(path)) await this.adapter.remove(path);
				this.journals.delete(generation);
			} catch (error) { this.report(`Could not remove compacted journal ${generation}; its entries stay marked as applied.`, error); }
		}
		this.changed();
	}

	/** Writes `<name>.next`, verifies it, then replaces `<name>`; recovery prefers the valid newest candidate. */
	private async writeAtomically(name: string, content: string, verify?: (text: string) => unknown): Promise<void> {
		const target = this.path(name), next = `${target}.next`;
		await this.adapter.write(next, content);
		const written = await this.adapter.read(next);
		if (written !== content) throw new Error(`${name} did not read back as written.`);
		verify?.(written);
		if (await this.adapter.exists(target)) await this.adapter.remove(target);
		await this.adapter.rename(next, target);
	}

	/** Every recorded year as one validated document. Refused while a year is unreadable, so nothing is silently omitted. */
	exportData(): WritingHistoryExport {
		if (this.state !== 'ready') throw new Error('Writing history is not loaded.');
		if (this.blockedYears.size) throw new Error(`Writing history for ${[...this.blockedYears.keys()].join(', ')} is unreadable; repair or remove it before exporting.`);
		if (this.importsError) throw new Error(this.importsError);
		const observed = this.observedAggregate();
		return { exportedAt: this.now(), trackingSince: this.meta?.trackingSince ?? null, years: observed.years().map(year => yearDataFrom(observed, year, 0, [])), imports: [...this.imports] };
	}

	exportText(): string { return serializeExport(this.exportData()); }

	/**
	 * Replaces all recorded history with a validated backup. The current history is first saved to
	 * `backups/pre-restore-<time>.json`; existing journals are marked applied and removed so nothing is replayed
	 * on top of the restored totals. Observations made after the restore start are recorded normally.
	 */
	async restore(text: string): Promise<string> {
		const backup = parseExport(text);
		return await this.run(async () => {
			if (this.state !== 'ready') throw new Error('Writing history is not loaded.');
			if (this.blockedYears.size) throw new Error(`Writing history for ${[...this.blockedYears.keys()].join(', ')} is unreadable; repair or remove it before restoring.`);
			if (this.importsError) throw new Error(this.importsError);
			await this.drain();
			if (this.queue.length) throw new Error('Recent writing could not be saved; the restore was cancelled.');
			const safety = `backups/pre-restore-${this.now()}.json`;
			if (!await this.adapter.exists(this.path('backups'))) await this.adapter.mkdir(this.path('backups'));
			await this.adapter.write(this.path(safety), serializeExport(this.exportData()));
			if (this.journals.has(this.active)) this.active = this.uniqueGeneration();
			const replaced = [...this.journals.keys()].sort();
			const restored = new Map<number, WritingYearData>();
			for (const year of backup.years) {
				const next: WritingYearData = { ...year, revision: Math.max(year.revision, this.persisted.get(year.year)?.revision ?? 0) + 1, appliedJournals: replaced };
				await this.writeAtomically(`${year.year}.json`, serializeYear(next), text => parseYear(text, year.year));
				restored.set(year.year, next);
			}
			for (const year of this.persisted.keys()) {
				if (restored.has(year)) continue;
				for (const name of [`${year}.json`, `${year}.json.next`]) if (await this.adapter.exists(this.path(name))) await this.adapter.remove(this.path(name));
			}
			for (const generation of replaced) {
				const path = this.path(`journal-${generation}.jsonl`);
				if (await this.adapter.exists(path)) await this.adapter.remove(path);
				this.journals.delete(generation);
			}
			if (backup.imports.length || this.imports.length) await this.writeAtomically('imports.json', serializeImports(backup.imports), parseImports);
			if (backup.trackingSince !== null && backup.trackingSince !== this.meta?.trackingSince) {
				this.meta = { trackingSince: backup.trackingSince };
				await this.writeAtomically('meta.json', serializeMeta(this.meta));
			}
			this.persisted = restored;
			this.live.clear();
			this.imported.clear();
			this.imports = backup.imports;
			for (const item of this.imports) this.applyImport(item);
			for (const year of restored.values()) {
				for (const [id, name] of Object.entries(year.projects)) this.live.projectNames.set(id, name);
				for (const [id, name] of Object.entries(year.series)) this.live.seriesNames.set(id, name);
				for (const [date, rows] of Object.entries(year.days)) for (const row of rows) this.live.add(date, row.projectId, row.seriesId, row);
			}
			this.changed();
			return `${this.dir}/${safety}`;
		});
	}

	/** Stops accepting observations; queued ones are still appended. Resolves when the final append settles. */
	dispose(): Promise<void> {
		if (this.state === 'closed') return this.chain;
		const wasReady = this.state === 'ready';
		this.state = 'closed';
		this.waiting = [];
		this.listeners.clear();
		return wasReady ? this.run(() => this.drain()) : this.chain;
	}
}
