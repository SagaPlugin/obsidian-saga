import { apiVersion, TFile, TFolder, type App, type TAbstractFile } from 'obsidian';

/**
 * The core Canvas of each version below appends [oldPath, file.path] and immediately
 * invokes requestProcessRename. Its debounced disk writer otherwise operates
 * on whichever cards occupy those paths later, including after an inverse.
 * The caller owns explicit, journaled Canvas reference changes for these moves.
 * All ordinary renames still reach the original scheduler.
 */
interface CoreCanvas {
	renames: [string, string][];
	renameQueue: { promise: Promise<unknown> };
	requestProcessRename: { (): unknown; run(): unknown };
}
interface CorePlugin { instance: unknown; enabled: boolean }
interface CorePlugins { getPluginById(id: string): CorePlugin | null }

/**
 * The Obsidian versions whose own rename writer was read and exercised against this guard
 * (`tests/manuscript-restructuring-native-probe.mjs`). Add a version only after doing both for it.
 */
const VERIFIED_VERSIONS: readonly string[] = ['1.15.1', '1.16.2'];

function runtime(app: App) {
	const registry = (app as App & { internalPlugins?: CorePlugins }).internalPlugins;
	if (!VERIFIED_VERSIONS.includes(apiVersion) || typeof registry?.getPluginById !== 'function')
		throw new Error('Manuscript moves require a verified Obsidian Canvas rename adapter for this version.');
	const plugin = registry.getPluginById('canvas');
	const instance = plugin?.instance as Partial<CoreCanvas> | undefined;
	const ownScheduler = instance && Object.getOwnPropertyDescriptor(instance, 'requestProcessRename');
	if (!plugin || typeof plugin.enabled !== 'boolean' || !instance || !Array.isArray(instance.renames)
		|| typeof instance.renameQueue?.promise?.then !== 'function' || typeof instance.requestProcessRename !== 'function'
		|| typeof instance.requestProcessRename.run !== 'function' || !ownScheduler?.writable || ownScheduler.value !== instance.requestProcessRename)
		throw new Error('The native Canvas rename writer could not be verified.');
	return { registry, plugin, canvas: instance as CoreCanvas };
}

/** Call before taking review snapshots. Silence between events is not a completion signal. */
export async function settleManuscriptCanvasRenames(app: App): Promise<void> {
	const { canvas } = runtime(app);
	canvas.requestProcessRename.run();
	const pending = canvas.renameQueue.promise;
	await pending;
	if (runtime(app).canvas !== canvas || canvas.renames.length || canvas.renameQueue.promise !== pending)
		throw new Error('Other Canvas renames arrived during preparation. Retry after they finish.');
}

const activeMoves = new WeakSet<CoreCanvas>();

/**
 * A single attempted move, after its durable attempt marker. File identities
 * come from the verified inventory, including every indexed file under a
 * moved folder. Folder events themselves produce no native Canvas rewrite.
 * A rejected promise can follow a completed move. The journal's observer owns
 * that distinction and rollback. The hook is removed in either case.
 */
export async function moveWithManuscriptCanvasGuard(app: App, item: TAbstractFile, from: string, to: string,
	files: readonly { file: TFile; path: string }[], current: () => boolean, move: () => Promise<void>): Promise<void> {
	const { registry, plugin, canvas } = runtime(app);
	if (activeMoves.has(canvas)) throw new Error('Another manuscript move is in progress.');
	if (item.path !== from || from === to || app.vault.getAbstractFileByPath(from) !== item || app.vault.getAbstractFileByPath(to))
		throw new Error(`The move from ${from} to ${to} is no longer available.`);
	const remaining = new Map<string, { file: TFile; to: string }>();
	for (const { file, path } of files) {
		if (!(file instanceof TFile) || file.path !== path || app.vault.getAbstractFileByPath(path) !== file || remaining.has(path)
			|| (item instanceof TFolder ? !path.startsWith(from + '/') : file !== item))
			throw new Error(`The manuscript move inventory changed at ${path}.`);
		remaining.set(path, { file, to: to + path.slice(from.length) });
	}
	const verifyTree = (entry: TAbstractFile): void => {
		if (entry instanceof TFolder) { for (const child of entry.children) verifyTree(child); }
		else if (remaining.get(entry.path)?.file !== entry) throw new Error(`Missing move participant: ${entry.path}.`);
	};
	verifyTree(item);
	if (!current()) throw new Error('The manuscript move changed after review.');
	const enabled = plugin.enabled;
	const scheduler = canvas.requestProcessRename;
	const intercept = new Proxy(scheduler, {
		apply(target, receiver, args) {
			const pair = canvas.renames.at(-1);
			const expected = pair && remaining.get(pair[0]);
			if (receiver === canvas && args.length === 0 && pair && expected && pair[1] === expected.to
				&& expected.file.path === expected.to && app.vault.getAbstractFileByPath(expected.to) === expected.file) {
				canvas.renames.pop();
				remaining.delete(pair[0]);
				return target;
			}
			const result: unknown = Reflect.apply(target, receiver, args);
			return result;
		},
	});
	activeMoves.add(canvas);
	try {
		canvas.requestProcessRename = intercept;
		await move();
		if (canvas.requestProcessRename !== intercept || registry.getPluginById('canvas') !== plugin || plugin.instance !== canvas
			|| plugin.enabled !== enabled || (enabled && remaining.size) || item.path !== to
			|| app.vault.getAbstractFileByPath(to) !== item || app.vault.getAbstractFileByPath(from))
			throw new Error(`The native move of ${from} needs recovery verification.`);
	} finally {
		if (canvas.requestProcessRename === intercept) canvas.requestProcessRename = scheduler;
		activeMoves.delete(canvas);
	}
}
