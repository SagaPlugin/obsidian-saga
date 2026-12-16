import { Transaction, type Extension, type EditorState, type Text } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { editorInfoField } from 'obsidian';
import { normalizeVisibleText } from '../shared/markdown-visible-text';
import { classifyWritingTransaction, hasActivity, localDateKey, mirrorsContribution, visibleTextDelta, type WritingCounts, type WritingDayRow, type WritingOwner } from './writing-history';
import { provenanceOf, type ReplacementProvenance } from '../manuscript/replace/replace-provenance';
import { recoveryOf } from '../snapshots/review/recovery-provenance';
import type { WritingHistoryStore } from './writing-history-storage';

/** A pause this long ends an observation window, which is then measured and recorded. */
export const WRITING_IDLE_COMMIT_MS = 2000;
/** Continuous writing is still committed at least this often, bounding what an interruption can lose. */
export const WRITING_MAX_WINDOW_MS = 30_000;

export interface WritingHistoryHost {
	store: WritingHistoryStore;
	/** The project owning a path now (any project, active or not), or null. */
	owner(path: string): WritingOwner | null;
	now(): Date;
}

export interface WritingSessionDiagnostics {
	committedWindows: number;
	recordedEntries: number;
	unattributedWindows: number;
	excludedTransactions: number;
	liveEditors: number;
	openWindows: number;
}

interface ObservationWindow { kind: 'write' | 'undo'; date: string; path: string; base: Text; started: number }

/** What one replacement transaction recorded, so its inverse can cancel exactly that and nothing else. */
interface ReplacementContribution { date: string; owner: WritingOwner; counts: WritingCounts }
/** Replacement contributions kept for verification; the oldest are forgotten first (their inverses then count as writing). */
const CONTRIBUTION_LIMIT = 2000;

/**
 * Observes manuscript writing in every CodeMirror editor Saga extends: the stacked manuscript's editors and
 * native Markdown editors, whichever project owns the note. Each editor keeps one observation window of
 * consecutive user changes; when it ends (pause, a different kind of change, a new local day, another file, a
 * programmatic change, or the editor closing) the visible text of the window's start and end documents is
 * compared once and the difference recorded. Documents are immutable CodeMirror `Text`s, so a window holds
 * references, not copies, and keystrokes do no measuring.
 */
export class WritingHistoryTracker {
	private editors = new Set<WritingActivityEditor>();
	private closed = false;
	private readonly session = { committedWindows: 0, recordedEntries: 0, unattributedWindows: 0, excludedTransactions: 0 };
	private contributions = new Map<string, ReplacementContribution>();

	constructor(private host: WritingHistoryHost) {}

	get store(): WritingHistoryStore { return this.host.store; }
	now(): Date { return this.host.now(); }
	get isClosed(): boolean { return this.closed; }

	register(editor: WritingActivityEditor): () => void {
		this.editors.add(editor);
		return () => this.editors.delete(editor);
	}

	excluded(): void { this.session.excludedTransactions++; }

	/** Measures one ended window. Unowned notes are skipped before any text is measured. */
	commit(window: ObservationWindow, after: Text, measure: (doc: Text) => string): void {
		if (this.closed || window.base === after) return;
		this.session.committedWindows++;
		const owner = this.host.owner(window.path);
		if (!owner) { this.session.unattributedWindows++; return; }
		const counts = visibleTextDelta(measure(window.base), measure(after));
		if (!hasActivity(counts)) return;
		if (this.host.store.submit({ date: window.date, owner, kind: window.kind, counts })) this.session.recordedEntries++;
	}

	/**
	 * One replacement transaction, measured on its own (the editor ended any open window before it). Applying a
	 * replacement (or redoing it) is writing and is remembered by provenance and path. Reverting it (Undo batch, or an
	 * ordinary undo of the replacement) cancels that remembered contribution only when it is verified: same local day
	 * and owner, not yet cancelled, and an exact mirror of what was recorded. Otherwise the visible change is ordinary
	 * writing and cancels nothing else.
	 */
	replacement(path: string, provenance: ReplacementProvenance, before: Text, after: Text, measure: (doc: Text) => string): void {
		if (this.closed || before === after) return;
		this.session.committedWindows++;
		const owner = this.host.owner(path);
		if (!owner) { this.session.unattributedWindows++; return; }
		const counts = visibleTextDelta(measure(before), measure(after)), date = localDateKey(this.host.now());
		const key = `${provenance.token}\u0000${path}`, recorded = this.contributions.get(key);
		this.contributions.delete(key);
		if (provenance.direction === 'revert' && recorded && recorded.date === date && recorded.owner.projectId === owner.projectId
			&& recorded.owner.seriesId === owner.seriesId && mirrorsContribution(counts, recorded.counts)) {
			if (this.host.store.submit({ date, owner, kind: 'cancel', counts: recorded.counts })) this.session.recordedEntries++;
			return;
		}
		if (!hasActivity(counts)) return;
		if (this.host.store.submit({ date, owner, kind: 'write', counts })) this.session.recordedEntries++;
		if (provenance.direction === 'apply') {
			this.contributions.set(key, { date, owner, counts });
			if (this.contributions.size > CONTRIBUTION_LIMIT) this.contributions.delete(this.contributions.keys().next().value!);
		}
	}

	/** Ends every open window now (before quitting, export, restore or diagnostics). */
	flushAll(): void { for (const editor of [...this.editors]) editor.flush(); }

	diagnostics(): WritingSessionDiagnostics {
		return { ...this.session, liveEditors: this.editors.size, openWindows: [...this.editors].filter(editor => editor.hasOpenWindow).length };
	}

	/** Records every open window, then stops observing. */
	dispose(): void {
		if (this.closed) return;
		this.flushAll();
		this.closed = true;
		for (const editor of [...this.editors]) editor.detach();
		this.editors.clear();
		this.contributions.clear();
	}
}

export class WritingActivityEditor {
	private window: ObservationWindow | null = null;
	private timer: number | undefined;
	private doc: Text;
	private measured: { doc: Text; text: string } | null = null;
	private unregister: () => void;

	constructor(view: EditorView, private tracker: WritingHistoryTracker, private pathOf: (state: EditorState) => string | undefined, private bodyOnly: boolean) {
		this.doc = view.state.doc;
		this.unregister = tracker.register(this);
	}

	get hasOpenWindow(): boolean { return !!this.window; }

	update(update: ViewUpdate): void {
		if (!update.docChanged || this.tracker.isClosed) { this.doc = update.state.doc; return; }
		for (const transaction of update.transactions) {
			if (!transaction.docChanged) continue;
			if (recoveryOf(transaction)) {
				// Snapshot recovery, its undo and its redo are not writing (docs/writing-history.md): the window ends before it and
				// its result is the next baseline. No replacement contribution is entered, expired or cancelled.
				this.end(transaction.startState.doc);
				this.tracker.excluded();
				continue;
			}
			const provenance = provenanceOf(transaction);
			if (provenance) {
				// A replacement is its own observation: it never merges with surrounding typing or undo.
				this.end(transaction.startState.doc);
				const path = this.pathOf(transaction.startState);
				if (path) this.tracker.replacement(path, provenance, transaction.startState.doc, transaction.state.doc, doc => this.measure(doc));
				continue;
			}
			const kind = classifyWritingTransaction(transaction.annotation(Transaction.userEvent));
			if (kind === 'ignore') {
				// Programmatic: the window ends before it, and its result becomes the next baseline.
				this.end(transaction.startState.doc);
				this.tracker.excluded();
				continue;
			}
			const path = this.pathOf(transaction.startState), now = this.tracker.now(), time = now.getTime(), date = localDateKey(now);
			const open = this.window;
			if (open && (open.kind !== kind || open.date !== date || open.path !== path || time - open.started >= WRITING_MAX_WINDOW_MS))
				this.end(transaction.startState.doc);
			if (path && !this.window) this.window = { kind, date, path, base: transaction.startState.doc, started: time };
		}
		this.doc = update.state.doc;
		window.clearTimeout(this.timer);
		this.timer = this.window ? window.setTimeout(() => this.flush(), WRITING_IDLE_COMMIT_MS) : undefined;
	}

	flush(): void { this.end(this.doc); }

	private end(after: Text): void {
		window.clearTimeout(this.timer);
		this.timer = undefined;
		const open = this.window;
		this.window = null;
		if (open) this.tracker.commit(open, after, doc => this.measure(doc));
	}

	/** Visible text of one document; the last result is reused as the next window's baseline. */
	private measure(doc: Text): string {
		if (this.measured?.doc === doc) return this.measured.text;
		const text = normalizeVisibleText(doc.toString(), { bodyOnly: this.bodyOnly }).text;
		this.measured = { doc, text };
		return text;
	}

	detach(): void {
		window.clearTimeout(this.timer);
		this.timer = undefined;
		this.window = null;
		this.measured = null;
		this.unregister();
	}

	destroy(): void {
		this.flush();
		this.detach();
	}
}

/**
 * The editor half of Writing History, added to Saga's shared writing extension. Manuscript editors report their
 * scene path and body-only text; native editors report the file shown by Obsidian at each change.
 */
export function writingActivityExtension(tracker: () => WritingHistoryTracker | undefined, manuscript: boolean, scenePath?: string): Extension {
	const pathOf = (state: EditorState) => manuscript ? scenePath : state.field(editorInfoField, false)?.file?.path;
	return ViewPlugin.define(view => {
		const current = tracker();
		return current && !current.isClosed ? new WritingActivityEditor(view, current, pathOf, manuscript) : { update() {}, destroy() {} };
	});
}

export interface WritingHistoryReportRow extends WritingDayRow { date: string; projectName: string; seriesName: string | null; netWords: number; netCharacters: number }

/** Read-only snapshot of Writing History for native verification; returned by the diagnostics command and console. */
export interface WritingHistoryReport {
	state: WritingHistoryStore['state'];
	directory: string;
	trackingSince: string | null;
	activeJournal: string;
	journalGenerations: string[];
	pendingJournalEntries: number;
	blockedYears: string[];
	errors: string[];
	session: WritingSessionDiagnostics;
	rows: WritingHistoryReportRow[];
}

/** The most recent `days` recorded days (all days when omitted), newest first, with every project row. */
export function writingHistoryReport(tracker: WritingHistoryTracker, days?: number): WritingHistoryReport {
	const store = tracker.store, live = store.live;
	const dates = live.dates().reverse().slice(0, days ?? Infinity);
	return {
		state: store.state,
		directory: store.dir,
		trackingSince: store.meta ? new Date(store.meta.trackingSince).toISOString() : null,
		activeJournal: store.activeGeneration,
		journalGenerations: store.journalGenerations,
		pendingJournalEntries: store.pendingJournalEntries,
		blockedYears: [...store.blockedYears.values()],
		errors: [...store.errors],
		session: tracker.diagnostics(),
		rows: dates.flatMap(date => live.rows(date).map(row => ({
			...row, date,
			projectName: live.projectNames.get(row.projectId) ?? row.projectId,
			seriesName: row.seriesId ? live.seriesNames.get(row.seriesId) ?? row.seriesId : null,
			netWords: row.wordsAdded - row.wordsRemoved,
			netCharacters: row.charactersAdded - row.charactersRemoved,
		}))),
	};
}
