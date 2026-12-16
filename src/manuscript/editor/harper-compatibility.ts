import { Compartment, EditorState, StateField, Transaction, type Extension, type Facet, type StateEffectType, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin, type DecorationSet, type PluginValue, type ViewUpdate } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { Component, TFile, editorInfoField, type MarkdownFileInfo } from 'obsidian';
import type SagaPlugin from '../../main';
import { manuscriptLinkDecorations } from './manuscript-links';
import { htmlMarkupRanges } from './manuscript-html';

// One identity, independent empty compartments in each editor state. No registry.
const compartment = new Compartment();
export const harperManuscriptExtension = compartment.of([]);

interface Diagnostic {
	from: number;
	to: number;
	actions?: readonly { apply: (view: EditorView, from: number, to: number) => unknown }[];
	ignore?: () => unknown;
	disable?: () => unknown;
}
type Source = (view: EditorView) => readonly Diagnostic[] | Promise<readonly Diagnostic[]>;
interface Config { delay: number; sources: readonly Source[]; }
interface Provider { facet: Facet<{ source: Source; config: { delay: number } }, Config>; value: { source: Source; config: { delay: number } }; }
interface Runner extends PluginValue {
	run: () => void;
	lintTime: number;
	set: boolean;
	timeout: number;
	update: (update: ViewUpdate) => void;
	destroy: () => void;
}
interface HarperState {
	getCMEditorExtensions: () => Extension[];
	initializeFromSettings: (...args: unknown[]) => unknown;
}
interface Peer extends Component { state: HarperState | null; }
interface Profile {
	identity: Extension;
	provider: Provider;
	runner: { create: (view: EditorView) => Runner };
	presentation: Extension;
	diagnostics: StateEffectType<readonly Diagnostic[]>;
}

const cancelled = new Error('Saga Harper cancelled');
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// This profile handles a single linter. Check the list even when Harper reuses
// its first extension, so a changed configuration immediately revokes actions.
function activeLinter(state: HarperState | null): Extension | undefined {
	const extensions = state?.getCMEditorExtensions();
	return Array.isArray(extensions) && extensions.length === 1 ? extensions[0] : undefined;
}

/** Verify the installed linter against the host CodeMirror before attaching. */
function lintProfile(lint: Extension): Profile {
	if (!Array.isArray(lint) || lint.length !== 3) throw new Error('Invalid linter');
	const [provider, runner, presentation] = lint as unknown[];
	if (!record(provider) || !record(provider.facet) || typeof provider.facet.of !== 'function'
		|| !record(provider.value) || typeof provider.value.source !== 'function' || !record(provider.value.config)
		|| typeof provider.value.config.delay !== 'number' || !Number.isFinite(provider.value.config.delay)
		|| !(runner instanceof ViewPlugin) || !Array.isArray(presentation)
		|| !(presentation[1] instanceof StateField)) throw new Error('Unsupported CodeMirror host or linter shape');
	// Validate in the actual host, and identify the presentation's diagnostics effect
	// with an inert probe. Its first effect comparison is setDiagnosticsEffect.
	// This lets the local runner guard publication itself, including the microtask gap
	// after source completion. No global Promise/event hooks or copied lint UI are needed.
	const field = presentation[1] as StateField<unknown>;
	const probe = EditorState.create({ doc: 'x', extensions: [provider as unknown as Extension, presentation, editorInfoField] });
	const config = probe.facet((provider as unknown as Provider).facet);
	if (config.sources.length !== 1 || config.sources[0] !== provider.value.source) throw new Error('Invalid source configuration');
	const initial: unknown = probe.field(field);
	if (!record(initial) || !record(initial.diagnostics) || typeof initial.diagnostics.between !== 'function'
		|| initial.selected !== null) throw new Error('Invalid lint state');
	let effect: StateEffectType<readonly Diagnostic[]> | undefined;
	const privateField = field as unknown as { spec: { update: (value: unknown, transaction: Transaction) => unknown } };
	if (typeof privateField.spec?.update !== 'function' || typeof (runner as unknown as Profile['runner']).create !== 'function') throw new Error('Missing host internals');
	privateField.spec.update(initial, {
		docChanged: false,
		effects: [{ is: (candidate: StateEffectType<readonly Diagnostic[]>) => { effect ??= candidate; return false; } }],
	} as unknown as Transaction);
	if (!effect || typeof effect.of !== 'function') throw new Error('Missing diagnostics effect');
	const sample = { from: 0, to: 1, severity: 'error', message: 'Saga compatibility probe' };
	const trial = probe.update({ effects: effect.of([sample]) });
	const installed = trial.state.field(field) as { diagnostics: DecorationSet };
	let presented = false;
	installed.diagnostics.between(0, 1, (from, to, decoration) => {
		const spec = decoration.spec as Record<string, unknown>;
		if (from === 0 && to === 1 && spec.diagnostic === sample) presented = true;
	});
	if (!presented) throw new Error('Invalid diagnostics presentation');
	return { identity: lint, provider: provider as unknown as Provider,
		runner: runner as unknown as Profile['runner'], presentation, diagnostics: effect };
}

/** A method observer preserves the original return (including Promise identity). */
function observe<T extends object, K extends keyof T>(owner: T, key: K, before: () => void, after: (ok: boolean) => void): () => void {
	const descriptor = Object.getOwnPropertyDescriptor(owner, key);
	if (descriptor && (!('value' in descriptor) || !descriptor.writable)) throw new Error(`Cannot observe ${String(key)}`);
	const original = owner[key];
	if (typeof original !== 'function') throw new Error(`Cannot observe ${String(key)}`);
	let callbacks: { before: () => void; after: (ok: boolean) => void } | null = { before, after };
	const safe = (call: (() => void) | undefined) => { try { call?.(); } catch { /* Observation never changes native execution. */ } };
	const wrapper = function(this: unknown, ...args: unknown[]): unknown {
		safe(callbacks?.before);
		let result: unknown;
		try { result = Reflect.apply(original, this, args); }
		catch (error) { safe(() => callbacks?.after(false)); throw error; }
		try {
			if (record(result) && typeof result.then === 'function') {
				void Promise.resolve(result).then(() => safe(() => callbacks?.after(true)), () => safe(() => callbacks?.after(false)));
			} else safe(() => callbacks?.after(true));
		} catch { safe(() => callbacks?.after(false)); }
		return result;
	};
	owner[key] = wrapper as T[K];
	if (owner[key] !== wrapper) { callbacks = null; throw new Error('Method is not observable'); }
	return () => {
		callbacks = null; // A later wrapper may retain this function: leave only forwarding state.
		try {
			if (owner[key] === wrapper) {
				if (descriptor) Object.defineProperty(owner, key, descriptor);
				else delete owner[key];
			}
		} catch { /* A frozen/later-owned slot can safely keep the inert wrapper. */ }
	};
}

function observeUnload(peer: Component, callback: () => void): () => void {
	let listener: (() => void) | null = callback;
	let unloaded = false;
	const child = new Component();
	child.register(() => { unloaded = true; listener?.(); });
	try { peer.addChild(child); }
	catch (error) {
		listener = null;
		try { peer.removeChild(child); } catch { /* No observer remains even if removal fails. */ }
		throw error;
	}
	return () => { listener = null; if (!unloaded) peer.removeChild(child); };
}

interface Request {
	valid: () => boolean;
	run: () => Promise<readonly Diagnostic[]>;
	resolve: (diagnostics: readonly Diagnostic[]) => void;
	reject: (error: unknown) => void;
}

/** One submitted call and one latest waiter, shared across scene switches. */
class RequestGate {
	private running = false;
	private active: Request | null = null;
	private pending: Request | null = null;
	request(valid: () => boolean, run: Request['run']): Promise<readonly Diagnostic[]> {
		return new Promise((resolve, reject) => {
			const request = { valid, run, resolve, reject };
			this.cancelPending();
			if (this.running) this.pending = request;
			else this.start(request);
		});
	}
	cancelPending(): void { this.pending?.reject(cancelled); this.pending = null; }
	cancel(): void {
		this.cancelPending();
		if (this.active) {
			this.active.reject(cancelled);
			this.active.valid = () => false;
			this.active.run = async () => [];
			this.active.resolve = () => {};
			this.active.reject = () => {};
			this.active = null;
		}
	}
	private start(request: Request): void {
		if (!request.valid()) { request.reject(cancelled); return; }
		this.running = true;
		this.active = request;
		void (async () => {
			try {
				const result = await request.run();
				if (!request.valid()) throw cancelled;
				request.resolve(result);
			} catch (error) { request.reject(error); }
			finally {
				this.running = false;
				this.active = null;
				const pending = this.pending;
				this.pending = null;
				if (pending) this.start(pending);
			}
		})();
	}
}

interface Attachment { view: EditorView | null; file: TFile; path: string; profile: Profile; epoch: number; }

// Keep submitted work outside the runner's closure, which contains the real view.
function sourceRequest(source: Source, state: EditorState, file: TFile): Request['run'] {
	const requestState = new Proxy(state, { get(target, key) {
		if (key === 'field') return (field: StateField<unknown>, required?: boolean) => field === editorInfoField
			? { file } : required === false ? target.field(field, false) : target.field(field);
		return Reflect.get(target, key, target) as unknown;
	} });
	const requestView = { state: requestState } as EditorView;
	return async () => source(requestView);
}

export class HarperCompatibility {
	private plugin: SagaPlugin | null;
	private peer: Peer | null = null;
	private state: HarperState | null = null;
	private profile: Profile | null = null;
	private attachment: Attachment | null = null;
	private physical: EditorView | null = null;
	private unobservePeer: (() => void) | null = null;
	private retired = new WeakSet<object>();
	private warned = new WeakSet<object>();
	private cleanups: (() => void)[] = [];
	private unobserveState: (() => void) | null = null;
	private gate = new RequestGate();
	private busy = 0;
	private failed = false;
	private failedIdentity: unknown;
	private queued = false;
	private disposed = false;
	/** Surfaces whose editors receive no Harper (snapshot review's session-only switch). */
	private suppressed = new Set<Pick<Node, 'contains'>>();

	constructor(plugin: SagaPlugin) {
		this.plugin = plugin;
		try {
			this.cleanups.push(observe(plugin.app.workspace, 'updateOptions', () => {}, () => this.optionsChanged()));
			this.cleanups.push(plugin.analysis.subscribeTarget(() => this.targetChanged()));
			this.cleanups.push(plugin.subscribeProjectSettings(() => this.invalidate()));
			this.cleanups.push(plugin.snapshots.subscribe(() => this.invalidate()));
			const fileChanged = (file: { path: string }, oldPath?: string) => {
				const attached = this.attachment;
				if (attached && [file.path, oldPath].some(path => path && (attached.path === path || attached.path.startsWith(path + '/')))) this.invalidate();
			};
			const rename = plugin.app.vault.on('rename', fileChanged);
			this.cleanups.push(() => plugin.app.vault.offref(rename));
			const deletion = plugin.app.vault.on('delete', fileChanged);
			this.cleanups.push(() => plugin.app.vault.offref(deletion));
			plugin.app.workspace.onLayoutReady(() => { if (!this.disposed) this.optionsChanged(); });
			this.optionsChanged();
		} catch (error) { this.warn(error); this.dispose(); }
	}

	private warn(error: unknown): void {
		if (this.peer && !this.warned.has(this.peer)) {
			this.warned.add(this.peer);
			console.warn('Saga: Harper manuscript compatibility detached', error);
		}
	}
	private safely(operation: () => void): void {
		if (this.disposed) return;
		try { operation(); }
		catch (error) {
			this.failed = true;
			try { this.failedIdentity = activeLinter(this.state); } catch { this.failedIdentity = undefined; }
			this.warn(error); this.invalidate();
		}
	}
	private optionsChanged(): void {
		this.safely(() => {
			// Obsidian's plugin registry is private. No plugin-manager events or polling.
			const candidate = this.lookupPeer();
			const peer = record(candidate)
				&& typeof candidate.addChild === 'function' && typeof candidate.removeChild === 'function'
				&& !this.retired.has(candidate) ? candidate as unknown as Peer : null;
			if (peer !== this.peer) {
				this.releasePeer();
				this.peer = peer;
				if (peer) {
					try {
						this.unobservePeer = observeUnload(peer, () => {
							if (this.peer !== peer || this.disposed) return;
							this.retired.add(peer);
							this.releasePeer();
							this.queue();
						});
					} catch (error) {
						this.warn(error); this.retired.add(peer); this.releasePeer();
						throw error;
					}
				}
			}
			const state = peer?.state ?? null;
			if (state !== this.state) {
				this.unobserveState?.(); this.unobserveState = null;
				this.state = state; this.busy = 0; this.failed = false;
				this.profile = null; this.failedIdentity = undefined;
				this.invalidate();
			}
			if (state && !this.unobserveState) {
				if (typeof state.getCMEditorExtensions !== 'function') throw new Error('Invalid Harper state');
				this.unobserveState = observe(state, 'initializeFromSettings', () => {
					this.busy++; this.failed = false; this.invalidate();
				}, ok => {
					this.busy--; this.failed ||= !ok;
					if (!ok) this.failedIdentity = activeLinter(state);
					this.optionsChanged();
				});
			}
			const identity = activeLinter(state);
			if (this.failed && identity !== this.failedIdentity && !this.busy) { this.failed = false; this.profile = null; }
			if (identity !== this.profile?.identity || this.busy || this.failed) this.invalidate();
			this.queue();
		});
	}
	/** Whether an enabled Harper instance is present, eligible or not. */
	get available(): boolean {
		try { return !this.disposed && record(this.lookupPeer()); } catch { return false; }
	}
	/**
	 * Detaches Harper from editors inside `host` until the returned release runs. Uses the ordinary
	 * invalidation and reconciliation path; Harper's own settings and native editors are untouched.
	 */
	suppress(host: Pick<Node, 'contains'>): () => void {
		this.suppressed.add(host);
		this.invalidate();
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.suppressed.delete(host);
			if (!this.disposed) this.invalidate();
		};
	}
	private isSuppressed(view: EditorView): boolean {
		for (const host of this.suppressed) if (host.contains(view.dom)) return true;
		return false;
	}
	private lookupPeer(): unknown {
		return (this.plugin?.app as unknown as { plugins?: { plugins?: Record<string, unknown> } } | undefined)?.plugins?.plugins?.harper;
	}
	private releasePeer(): void {
		this.invalidate();
		this.unobserveState?.(); this.unobserveState = null;
		const unobservePeer = this.unobservePeer;
		this.unobservePeer = null;
		try { unobservePeer?.(); } catch (error) { this.warn(error); }
		this.peer = null; this.state = null; this.profile = null;
		this.busy = 0; this.failed = false; this.failedIdentity = undefined;
	}
	private targetChanged(): void {
		this.safely(() => {
			const next = this.plugin!.analysis.manuscriptTarget();
			if (next?.view === this.attachment?.view && next?.path === this.attachment?.path) return;
			this.invalidate();
		});
	}
	private invalidate(): void {
		if (this.attachment) { this.attachment.epoch++; this.attachment.view = null; this.attachment = null; }
		this.gate.cancel();
		this.queue();
	}
	private queue(): void {
		if (this.queued || this.disposed) return;
		this.queued = true;
		queueMicrotask(() => { this.queued = false; this.safely(() => this.reconcile()); });
	}
	private removePhysical(): void {
		const view = this.physical;
		this.physical = null;
		if (view && !destroyed(view) && compartment.get(view.state) !== undefined) view.dispatch({ effects: compartment.reconfigure([]) });
	}
	private reconcile(): void {
		const plugin = this.plugin!;
		if (!this.attachment) this.removePhysical();
		if (!this.peer || !this.state || !this.unobserveState || this.busy || this.failed || plugin.snapshots.busy) return;
		const identity = activeLinter(this.state);
		if (identity !== this.profile?.identity) this.profile = identity === undefined ? null : lintProfile(identity);
		if (!this.profile || this.attachment) return;
		const target = plugin.analysis.manuscriptTarget();
		if (!target || destroyed(target.view) || compartment.get(target.view.state) === undefined || this.isSuppressed(target.view)) return;
		const file = plugin.app.vault.getAbstractFileByPath(target.path);
		if (!(file instanceof TFile) || plugin.documents.isLocked(target.path)) return;
		const attachment: Attachment = { ...target, file, profile: this.profile, epoch: 0 };
		this.attachment = attachment;
		this.physical = target.view;
		target.view.dispatch({ effects: compartment.reconfigure(this.extension(attachment)) });
	}
	private valid(attachment: Attachment, doc: EditorState['doc'], epoch: number): boolean {
		try {
			const plugin = this.plugin, view = attachment.view;
			return !!plugin && !this.disposed && this.attachment === attachment && !!view && !destroyed(view)
				&& this.lookupPeer() === this.peer && this.peer?.state === this.state
				&& activeLinter(this.state) === attachment.profile.identity
				&& attachment.epoch === epoch && view.state.doc === doc && view.dom.isConnected
				&& !view.state.readOnly && view.state.facet(EditorView.editable) && !this.isSuppressed(view)
				&& !this.busy && !this.failed && !plugin.snapshots.busy && !plugin.documents.isLocked(attachment.path)
				&& attachment.file.path === attachment.path && plugin.app.vault.getAbstractFileByPath(attachment.path) === attachment.file
				&& plugin.analysis.ownsEditor(view, true, attachment.path) && plugin.analysis.includesPath(attachment.path);
		} catch (error) { this.safely(() => { throw error; }); return false; }
	}
	private freshness(attachment: Attachment, doc: EditorState['doc'], epoch: number): () => boolean {
		return () => this.valid(attachment, doc, epoch);
	}
	private extension(attachment: Attachment): Extension {
		const profile = attachment.profile;
		const checking = ViewPlugin.define(view => {
			// Reuse Harper's scheduling/update/destroy implementation. Replace only the
			// run boundary: the upstream run broadcasts before freshness validation.
			let runner: Runner;
			try { runner = profile.runner.create(view); }
			catch (error) { this.safely(() => { throw error; }); return {}; }
			const run = () => this.safely(() => {
				window.clearTimeout(runner.timeout);
				const now = Date.now();
				if (now < runner.lintTime - 10) { runner.timeout = window.setTimeout(run, runner.lintTime - now); return; }
				runner.set = false;
				if (!this.valid(attachment, view.state.doc, attachment.epoch)) return;
				this.gate.cancel();
				const doc = view.state.doc, epoch = ++attachment.epoch;
				const valid = this.freshness(attachment, doc, epoch);
				if (!valid()) return;
				// Request-local state/view facade: Harper reads the live body and real file,
				// but submitted work cannot keep an old editor alive after detachment.
				void this.gate.request(valid, sourceRequest(profile.provider.value.source, view.state, attachment.file)).then(diagnostics => {
					if (!valid()) return;
					const guarded = this.diagnostics(attachment, diagnostics, valid);
					if (!valid()) return;
					// This is the same publication as Harper's runner, confined to a fresh
					// manuscript result. The shared native runner remains untouched.
					this.plugin!.app.workspace.trigger('harper:lint-updated', guarded, view);
					if (valid()) view.dispatch({ effects: profile.diagnostics.of(guarded) });
				}, error => {
					if (error !== cancelled && valid()) this.safely(() => { throw error; });
				}).catch(error => this.safely(() => { throw error; }));
			});
			let timer: number | undefined;
			try {
				if (!runner || typeof runner.run !== 'function' || typeof runner.destroy !== 'function'
					|| typeof runner.update !== 'function' || typeof runner.set !== 'boolean'
					|| !Number.isFinite(runner.lintTime) || !Number.isFinite(runner.timeout)) throw new Error('Invalid Harper runner');
				window.clearTimeout(runner.timeout);
				runner.run = run;
				timer = window.setTimeout(run, stateDelay(view.state, profile));
				runner.timeout = timer;
			} catch (error) {
				window.clearTimeout(timer);
				window.clearTimeout(runner?.timeout);
				try { runner?.destroy?.(); } catch (cleanupError) { this.warn(cleanupError); }
				this.safely(() => { throw error; });
				return {};
			}
			return {
				update: update => this.safely(() => {
					if (update.docChanged) { attachment.epoch++; this.gate.cancel(); }
					runner.update(update);
				}),
				destroy: () => {
					attachment.epoch++;
					window.clearTimeout(runner.timeout);
					try { runner.destroy(); } catch (error) { this.warn(error); }
				},
			};
		});
		const fileInfo: MarkdownFileInfo = { app: this.plugin!.app, file: attachment.file, hoverPopover: null };
		return [profile.provider as unknown as Extension, profile.presentation, checking, editorInfoField.init(() => fileInfo)];
	}
	private diagnostics(attachment: Attachment, diagnostics: readonly Diagnostic[], valid: () => boolean): Diagnostic[] {
		return diagnostics.filter(diagnostic => visibleRange(attachment.view!.state, diagnostic.from, diagnostic.to)).map(diagnostic => ({
			...diagnostic,
			actions: diagnostic.actions?.map(action => ({ ...action, apply: (target: EditorView, from: number, to: number) => {
				if (!valid() || target !== attachment.view || from !== diagnostic.from || to !== diagnostic.to) return;
				const proxy = new Proxy(target, { get: (editor, key) => {
					if (key === 'dispatch') return (...specs: TransactionSpec[]) => {
						if (!valid()) return;
						// Add annotations before filters run; link preservation sees input.harper.
						editor.dispatch({ userEvent: 'input.harper', annotations: isolateHistory.of('full') }, ...specs);
					};
					const value: unknown = Reflect.get(editor, key, editor);
					return typeof value === 'function' ? value.bind(editor) as unknown : value;
				} });
				return this.performAction(() => action.apply(proxy, from, to));
			} })),
			ignore: diagnostic.ignore ? () => valid() ? this.performAction(() => diagnostic.ignore!()) : undefined : undefined,
			disable: diagnostic.disable ? () => valid() ? this.performAction(() => diagnostic.disable!()) : undefined : undefined,
		}));
	}
	private performAction(action: () => unknown): unknown {
		try {
			const result = action();
			return result instanceof Promise ? result.catch(error => this.safely(() => { throw error; })) : result;
		} catch (error) { this.safely(() => { throw error; }); return undefined; }
	}
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.suppressed.clear();
		this.releasePeer();
		for (const cleanup of this.cleanups.splice(0).reverse()) { try { cleanup(); } catch { /* Continue owned cleanup. */ } }
		this.plugin = null;
		// A teardown can occur during an editor update. Guards are already inactive.
		queueMicrotask(() => { try { this.removePhysical(); } catch (error) { this.warn(error); } });
	}
}

function stateDelay(state: EditorState, profile: Profile): number { return state.facet(profile.provider.facet).delay; }
function destroyed(view: EditorView): boolean { return (view as unknown as { destroyed: boolean }).destroyed; }

function visibleRange(state: EditorState, from: number, to: number): boolean {
	if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > state.doc.length) return false;
	let visible = true;
	const overlaps = (start: number, end: number) => {
		if (from === to ? from >= start && from <= end : from < end && to > start) visible = false;
	};
	state.field(manuscriptLinkDecorations, false)?.between(from, to, overlaps);
	if (visible) htmlMarkupRanges(state).between(from, to, overlaps);
	return visible;
}
