import type { App, Component } from 'obsidian';

/** Applies per-window state to one document; the returned function undoes it. */
export type WindowSetup = (doc: Document) => void | (() => void);

interface Registration {
	readonly setup: WindowSetup;
	readonly cleanups: Map<Document, () => void>;
}

/**
 * Every open Obsidian window's document: the main window and each pop-out.
 *
 * `document` is the main window's only, and `activeDocument` follows whichever
 * window has focus, so neither reaches a manuscript shown in a pop-out. State that
 * must hold in every window (body classes, root custom properties, capture
 * listeners) is applied to each document here, as pop-outs open, and undone when a
 * window closes or the plugin unloads.
 */
export class WindowDocuments {
	private readonly docs = new Set<Document>();
	private readonly registrations: Registration[] = [];
	private disposed = false;

	constructor(app: App, owner: Component, main: Document = window.document) {
		this.add(main);
		owner.registerEvent(app.workspace.on('window-open', (_container, win) => this.add(win.document)));
		owner.registerEvent(app.workspace.on('window-close', (_container, win) => this.remove(win.document)));
		// Pop-outs restored or opened before the plugin loaded already exist.
		app.workspace.onLayoutReady(() => {
			app.workspace.iterateAllLeaves(leaf => this.add(leaf.getContainer().doc));
		});
		owner.register(() => this.dispose());
	}

	/** Run `setup` on every open window now and on each pop-out that opens later. */
	apply(setup: WindowSetup): void {
		if (this.disposed) return;
		const registration: Registration = { setup, cleanups: new Map() };
		this.registrations.push(registration);
		for (const doc of this.docs) this.run(registration, doc);
	}

	/** Visit every open window's document once. */
	each(visit: (doc: Document) => void): void {
		for (const doc of this.docs) visit(doc);
	}

	/** Elements matching `selector` in every open window. */
	queryAll<T extends Element = Element>(selector: string): T[] {
		const found: T[] = [];
		for (const doc of this.docs) found.push(...Array.from(doc.querySelectorAll<T>(selector)));
		return found;
	}

	/** Undo every setup in every window; later windows receive nothing. */
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const doc of [...this.docs]) this.remove(doc);
		this.registrations.length = 0;
	}

	private add(doc: Document): void {
		if (this.disposed || this.docs.has(doc)) return;
		this.docs.add(doc);
		for (const registration of this.registrations) this.run(registration, doc);
	}

	private remove(doc: Document): void {
		if (!this.docs.delete(doc)) return;
		for (const registration of this.registrations) {
			const cleanup = registration.cleanups.get(doc);
			registration.cleanups.delete(doc);
			try { cleanup?.(); }
			catch (error) { console.error('[Saga] Failed to clean up a window:', error); }
		}
	}

	private run(registration: Registration, doc: Document): void {
		try {
			const cleanup = registration.setup(doc);
			if (cleanup) registration.cleanups.set(doc, cleanup);
		} catch (error) {
			console.error('[Saga] Failed to prepare a window:', error);
		}
	}
}
