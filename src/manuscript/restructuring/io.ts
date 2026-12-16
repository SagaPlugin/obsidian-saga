import { readdir } from 'node:fs/promises';
import { TFile, TFolder, type App } from 'obsidian';
import type { LoreLinkDocuments } from '../../lore/linking/lore-link-documents';
import { trashVaultEntry } from '../../shared/vault-trash';
import { checkedVaultPath } from '../../shared/checked-vault-path';
import { settleManuscriptCanvasRenames } from '../../planning/canvas/manuscript-rename-adapter';
import { SETTINGS_RECORD } from './planner';
import { applyRecordChanges } from './record-edits';
import type { RestructuringIO, RestructuringPlan, RestructuringStep } from './transaction';
import { inspectMoveEntry, inspectMoveTree, observeManuscriptMove, writeManuscriptMove } from './vault-moves';

type Direction = 'forward' | 'inverse';
type Status = 'before' | 'after' | 'conflict';
const editorText = (text: string) => text.replace(/\r\n?/gu, '\n');

export interface RestructuringIOHost {
	app: App;
	basePath: string;
	documents: LoreLinkDocuments;
	/** Active project, its root and plugin lifetime still match the plan. */
	current(plan: RestructuringPlan): boolean;
	settings(): Record<string, unknown>;
	writeSettings(values: Record<string, unknown>): Promise<void>;
	/** Flush editors, comments and open Planning Canvases before reading any participant. */
	flush(): Promise<void>;
	/** History owner folders whose own transaction lock must be free. */
	assertHistoryAvailable(paths: readonly string[]): Promise<void>;
}

/** Each step's applicable state: records rebase onto later unrelated edits; files compare exact bytes. */
export class ManuscriptRestructuringIO implements RestructuringIO {
	private plan: RestructuringPlan | null = null;
	constructor(private host: RestructuringIOHost) {}

	async authorize(plan: RestructuringPlan): Promise<void> {
		if (!this.host.current(plan)) throw new Error('Switch to the book this restructuring belongs to, with its manuscript available.');
		this.plan = plan;
	}

	async preflight(plan: RestructuringPlan, direction: Direction): Promise<void> {
		await this.host.flush();
		if (plan.steps.some(step => step.kind === 'move')) await settleManuscriptCanvasRenames(this.host.app);
		await this.host.assertHistoryAvailable(plan.steps.flatMap(step => step.kind === 'document' && /\.json$/iu.test(step.path) ? [step.path] : []));
		await this.state(plan, direction === 'forward' ? 'before' : 'after', direction === 'forward');
	}

	async verify(plan: RestructuringPlan, direction: Direction): Promise<void> {
		await this.state(plan, direction === 'forward' ? 'after' : 'before', false);
	}

	/**
	 * Moves through temporary parking names are a chain: only its first source exists before and
	 * only its last destination after. Documents of moved notes are read at their pre-move origin.
	 */
	private async state(plan: RestructuringPlan, expected: 'before' | 'after', content: boolean) {
		// Follow every moved entry through the sequence (forwards from the original state, backwards from the
		// final one): an entry a plan moves in or out of a folder is checked where it actually is.
		const moves = plan.steps.flatMap(step => step.kind === 'move' ? [step] : []);
		const virtual = new Map<string, string>(), vacated = new Set<string>();
		for (const step of expected === 'before' ? moves : [...moves].reverse()) {
			const [source, target] = expected === 'before' ? [step.from, step.to] : [step.to, step.from];
			for (const entry of step.entries) {
				const full = source + entry.suffix, known = virtual.get(full);
				if (known !== undefined ? known !== entry.identity : !await inspectMoveEntry(this.host.basePath, full, entry, content))
					throw new Error(`The restructuring cannot continue: ${full} has changed.`);
				virtual.delete(full); vacated.add(full);
			}
			for (const entry of step.entries) virtual.set(target + entry.suffix, entry.identity);
		}
		if (expected === 'before') for (const path of virtual.keys()) {
			if (!vacated.has(path) && await inspectMoveTree(this.host.basePath, path, false)) throw new Error(`The restructuring cannot continue: ${path} is occupied.`);
		}
		for (const step of plan.steps) {
			if (step.kind === 'move') continue;
			const status = step.kind === 'document' && expected === 'before' && step.origin
				? await this.document(step.origin, step.before, step.after) : await this.observe(step);
			if (status !== expected) throw new Error(`The restructuring cannot continue: ${this.label(step)} has changed.`);
		}
	}

	private label(step: RestructuringStep) {
		return step.kind === 'move' ? step.from : step.path === SETTINGS_RECORD ? 'Saga settings' : step.path;
	}

	async observe(step: RestructuringStep): Promise<Status> {
		const { app } = this.host;
		if (step.kind === 'move') return observeManuscriptMove(this.host.basePath, step);
		if (step.kind === 'folder') {
			const entry = app.vault.getAbstractFileByPath(step.path);
			return entry instanceof TFolder ? 'after' : entry ? 'conflict' : 'before';
		}
		if (step.kind === 'document') return this.document(step.path, step.before, step.after);
		const current = step.path === SETTINGS_RECORD ? this.settingsSubset(step.before) : await this.canvas(step.path);
		if (current === undefined) return 'conflict';
		const before = JSON.parse(step.before) as unknown, after = JSON.parse(step.after) as unknown;
		const applies = (from: unknown, to: unknown) => { try { applyRecordChanges(current, from, to); return true; } catch { return false; } };
		return applies(before, after) ? 'before' : applies(after, before) ? 'after' : 'conflict';
	}

	private async document(path: string, before: string | null, after: string): Promise<Status> {
		const file = this.host.app.vault.getAbstractFileByPath(path);
		if (!file) return before === null ? 'before' : 'conflict';
		if (!(file instanceof TFile)) return 'conflict';
		const stored = await this.host.app.vault.read(file);
		if (/\.md$/iu.test(path)) {
			try {
				const snapshot = await this.host.documents.snapshot(file);
				if (editorText(snapshot.content) !== editorText(snapshot.stored)) return 'conflict';
			} catch { return 'conflict'; }
		}
		return stored === after ? 'after' : stored === before ? 'before' : 'conflict';
	}

	private settingsSubset(before: string): unknown {
		const keys = Object.keys(JSON.parse(before) as Record<string, unknown>), settings = this.host.settings();
		return JSON.parse(JSON.stringify(Object.fromEntries(keys.map(key => [key, settings[key]])))) as unknown;
	}

	private async canvas(path: string): Promise<unknown> {
		const file = this.host.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return undefined;
		try { return JSON.parse(await this.host.app.vault.read(file)) as unknown; } catch { return undefined; }
	}

	async write(step: RestructuringStep, direction: Direction): Promise<void> {
		const { app } = this.host, plan = this.plan;
		if (!plan) throw new Error('The restructuring was not authorized.');
		const current = () => this.host.current(plan);
		const forward = direction === 'forward';
		if (step.kind === 'move') return writeManuscriptMove(app, this.host.basePath, step, forward, current);
		if (step.kind === 'folder') {
			if (forward) { await app.vault.createFolder(step.path); return; }
			const folder = app.vault.getAbstractFileByPath(step.path);
			const disk = await readdir(await checkedVaultPath(this.host.basePath, step.path));
			if (!(folder instanceof TFolder) || folder.children.length || disk.length) throw new Error(`${step.path} is no longer empty; it was kept.`);
			await trashVaultEntry(app, folder);
			return;
		}
		if (step.kind === 'records') {
			const from = JSON.parse(forward ? step.before : step.after) as unknown, to = JSON.parse(forward ? step.after : step.before) as unknown;
			if (step.path === SETTINGS_RECORD) {
				const next = applyRecordChanges(this.settingsSubset(step.before), from, to) as Record<string, unknown>;
				if (!current()) throw new Error('The book changed before its settings were saved.');
				await this.host.writeSettings(next);
				return;
			}
			const file = app.vault.getAbstractFileByPath(step.path);
			if (!(file instanceof TFile)) throw new Error('The Canvas is missing: ' + step.path);
			await app.vault.process(file, raw => {
				if (!current()) throw new Error('The book changed before the Canvas was saved.');
				return JSON.stringify(applyRecordChanges(JSON.parse(raw) as unknown, from, to), null, '\t');
			});
			return;
		}
		const expected = forward ? step.before : step.after, target = forward ? step.after : step.before;
		const file = app.vault.getAbstractFileByPath(step.path);
		if (expected === null) {
			if (file || !current()) throw new Error(`${step.path} is occupied.`);
			await app.vault.create(step.path, target!);
			return;
		}
		if (!(file instanceof TFile)) throw new Error(`${step.path} is missing.`);
		if (target === null) {
			if (await app.vault.read(file) !== expected) throw new Error(`${step.path} changed and was kept.`);
			await trashVaultEntry(app, file);
			return;
		}
		if (/\.md$/iu.test(step.path)) {
			const snapshot = await this.host.documents.snapshot(file);
			if (snapshot.stored !== expected) throw new Error(`${step.path} changed before restructuring.`);
			await this.host.documents.applyStructural(snapshot, target, current);
			return;
		}
		await app.vault.process(file, raw => {
			if (raw !== expected || !current()) throw new Error(`${step.path} changed before restructuring.`);
			return target;
		});
	}
}
