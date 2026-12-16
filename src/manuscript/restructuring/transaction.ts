import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

/** `manuscript-cut`: cutting or returning items rewrites stored Event Chapters (manuscript content exclusion). */
export type Operation = 'split-scene' | 'split-chapter' | 'merge-scenes' | 'merge-chapters' | 'manuscript-cut';
export interface MoveEntry { suffix: string; kind: 'file' | 'folder'; identity: string; digest: string }
export type RestructuringStep =
	| { kind: 'move'; from: string; to: string; entries: MoveEntry[] }
	| { kind: 'folder'; path: string }
	/** `origin` is the pre-move path of a note the same plan also moves. */
	| { kind: 'document'; path: string; before: string | null; after: string; origin?: string }
	| { kind: 'records'; path: string; before: string; after: string };
export interface RestructuringPlan {
	version: 1; token: string; projectId: string; root: string; seriesId: string | null;
	operation: Operation; description: string; steps: RestructuringStep[];
	/**
	 * `false`: journaled and recoverable like any plan, but not the book's latest undoable restructuring. On success
	 * the earlier Undo stays available and this plan is discarded (manuscript cut and return).
	 */
	undoable?: false;
}
type Direction = 'forward' | 'inverse';
interface Pending { token: string; direction: Direction; count: number; attempted: boolean; reversing: boolean }
interface JournalState { version: 1; projectId: string; generation: number; latest: string | null; pending: Pending | null }
export interface RestructuringIO {
	authorize(plan: RestructuringPlan): Promise<void>;
	preflight(plan: RestructuringPlan, direction: Direction): Promise<void>;
	observe(step: RestructuringStep): Promise<'before' | 'after' | 'conflict'>;
	write(step: RestructuringStep, direction: Direction): Promise<void>;
	verify(plan: RestructuringPlan, direction: Direction): Promise<void>;
}
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const id = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{64}$/u.test(value);
const missing = (e: unknown) => e instanceof Error && 'code' in e && e.code === 'ENOENT';
const flip = (direction: Direction): Direction => direction === 'forward' ? 'inverse' : 'forward';
const expected = (direction: Direction) => direction === 'forward' ? 'after' : 'before';

/** Immutable plan payloads, plus small exclusively published progress records.
 * The highest complete generation is authoritative. A failed publication never
 * truncates an earlier undo or exposes a partially written recovery record.
 */
export class ManuscriptJournal {
	private directory: string;
	constructor(pluginDirectory: string, private projectId: string) {
		this.directory = join(pluginDirectory, 'manuscript-restructuring', hash(projectId));
	}
	private async publish(name: string, bytes: string) {
		await mkdir(this.directory, { recursive: true });
		const temp = join(this.directory, randomUUID() + '.tmp'), dest = join(this.directory, name);
		const handle = await open(temp, 'wx', 0o600);
		try {
			try { await handle.writeFile(bytes, 'utf8'); await handle.sync(); } finally { await handle.close(); }
			await link(temp, dest);
			if (await readFile(dest, 'utf8') !== bytes) throw new Error('The restructuring journal could not be verified.');
		} finally { await unlink(temp); }
	}
	async read(): Promise<JournalState> {
		let names: string[];
		try { names = await readdir(this.directory); } catch (e) { if (!missing(e)) throw e; names = []; }
		const generation = names.reduce((highest, name) => {
			const match = /^state-(\d+)\.json$/u.exec(name);
			return match ? Math.max(highest, Number(match[1])) : highest;
		}, 0);
		if (!generation) return { version: 1, projectId: this.projectId, generation, latest: null, pending: null };
		const state = JSON.parse(await readFile(join(this.directory, `state-${generation}.json`), 'utf8')) as JournalState;
		const p = state.pending;
		if (state.version !== 1 || state.generation !== generation || state.projectId !== this.projectId
			|| (state.latest !== null && !id(state.latest)) || (p !== null && (!p || !id(p.token)
				|| !['forward', 'inverse'].includes(p.direction) || !Number.isSafeInteger(p.count) || p.count < 0
				|| typeof p.attempted !== 'boolean' || typeof p.reversing !== 'boolean')))
			throw new Error('Invalid manuscript recovery record. Its evidence has been retained.');
		return state;
	}
	async advance(state: JournalState, pending: Pending | null, latest = state.latest): Promise<JournalState> {
		const next = { ...state, generation: state.generation + 1, pending, latest };
		if ((await this.read()).generation !== state.generation) throw new Error('Another restructuring writer changed the journal.');
		await this.publish(`state-${next.generation}.json`, JSON.stringify(next));
		// Generation names are never reused; pruning cannot change the active record.
		if (state.generation) await unlink(join(this.directory, `state-${state.generation}.json`)).catch(() => {});
		return next;
	}
	async keep(plan: RestructuringPlan) {
		if (plan.projectId !== this.projectId) throw new Error('Foreign manuscript restructuring proposal.');
		const bytes = JSON.stringify(plan), key = hash(bytes);
		await this.publish(key + '.json', bytes);
		return key;
	}
	async plan(key: string) {
		if (!id(key)) throw new Error('Invalid restructuring record identity.');
		const bytes = await readFile(join(this.directory, key + '.json'), 'utf8');
		const plan = JSON.parse(bytes) as RestructuringPlan;
		if (hash(bytes) !== key || plan.version !== 1 || plan.projectId !== this.projectId || !Array.isArray(plan.steps))
			throw new Error('The saved restructuring payload changed. Inspect the retained record.');
		return plan;
	}
	async discard(key: string | null) {
		if (key && id(key)) await unlink(join(this.directory, key + '.json')).catch(() => {});
	}
}

export class RestructuringTransaction {
	constructor(private journal: ManuscriptJournal, private io: RestructuringIO) {}
	async run(plan: RestructuringPlan) {
		const state = await this.journal.read();
		if (state.pending) throw new Error('Review the interrupted manuscript restructuring first.');
		await this.io.authorize(plan);
		await this.io.preflight(plan, 'forward');
		const token = await this.journal.keep(plan);
		const next = await this.journal.advance(state, { token, direction: 'forward', count: 0, attempted: false, reversing: false });
		await this.execute(next, plan);
		return token;
	}
	async undo(token?: string) {
		const state = await this.journal.read();
		if (state.pending) throw new Error('Review the interrupted manuscript restructuring first.');
		if (!state.latest || (token && token !== state.latest)) throw new Error('This restructuring is no longer available to undo.');
		const plan = await this.journal.plan(state.latest);
		await this.io.authorize(plan);
		await this.io.preflight(plan, 'inverse');
		const next = await this.journal.advance(state, { token: state.latest, direction: 'inverse', count: 0, attempted: false, reversing: false });
		await this.execute(next, plan);
	}
	async recover(choice: 'complete' | 'rollback') {
		const state = await this.journal.read();
		if (!state.pending) throw new Error('There is no interrupted restructuring.');
		const plan = await this.journal.plan(state.pending.token);
		await this.io.authorize(plan);
		if (state.pending.reversing && choice === 'complete') throw new Error('Rollback has started. Finish the rollback.');
		await this.execute(state, plan, choice === 'rollback');
	}
	private async execute(initial: JournalState, plan: RestructuringPlan, reverse = false) {
		let state = initial;
		const pending = { ...initial.pending! };
		const steps = pending.direction === 'forward' ? plan.steps : [...plan.steps].reverse();
		const save = async () => { state = await this.journal.advance(state, { ...pending }); };
		if (pending.count > steps.length || pending.attempted && pending.count === steps.length) throw new Error('Invalid restructuring progress.');
		const rollback = async () => {
			pending.reversing = true; await save();
			if (pending.attempted) {
				const status = await this.io.observe(steps[pending.count]!);
				if (status === 'conflict') throw new Error('The attempted write has an intervening change.');
				if (status === expected(pending.direction)) pending.count++;
				pending.attempted = false; await save();
			}
			const direction = flip(pending.direction);
			while (pending.count > 0) {
				const step = steps[pending.count - 1]!, status = await this.io.observe(step);
				if (status === 'conflict') throw new Error('The rollback target has changed.');
				// The durable count also identifies this reverse attempt across a restart.
				if (status !== expected(direction)) await this.io.write(step, direction);
				if (await this.io.observe(step) !== expected(direction)) throw new Error('Could not verify the rollback.');
				pending.count--; await save();
			}
			await this.io.verify(plan, direction);
			await this.journal.advance(state, null);
			if (pending.direction === 'forward') await this.journal.discard(pending.token);
		};
		if (reverse || pending.reversing) { await rollback(); return; }
		try {
			while (pending.count < steps.length) {
				const step = steps[pending.count]!;
				const status = await this.io.observe(step);
				if (status === 'conflict' || (!pending.attempted && status === expected(pending.direction)))
					throw new Error(`The reviewed restructuring target changed at ${'path' in step ? step.path : step.from}.`);
				if (status !== expected(pending.direction)) {
					pending.attempted = true; await save();
					await this.io.write(step, pending.direction);
				}
				if (await this.io.observe(step) !== expected(pending.direction)) throw new Error('The restructuring write failed verification.');
				pending.attempted = false; pending.count++; await save();
			}
			await this.io.verify(plan, pending.direction);
		} catch (error) {
			// A journal write can succeed then reject. Never reverse from speculative in-memory progress.
			const durable = await this.journal.read();
			if (durable.pending?.token !== pending.token) throw error;
			state = durable; Object.assign(pending, durable.pending);
			try { await rollback(); } catch (failure) {
				throw new AggregateError([error, failure], `Restructuring needs repair. ${failure instanceof Error ? failure.message : String(failure)}`);
			}
			throw error;
		}
		// A supporting plan keeps the book's latest Undo; an undoable one replaces it (or clears it after an undo).
		const supporting = pending.direction === 'forward' && plan.undoable === false;
		await this.journal.advance(state, null, supporting ? state.latest : pending.direction === 'forward' ? pending.token : null);
		await this.journal.discard(supporting ? pending.token : state.latest);
	}
}
