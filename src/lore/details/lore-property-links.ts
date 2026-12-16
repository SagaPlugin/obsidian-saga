import { Keymap, type App, type TFile } from 'obsidian';
import { bindSearchDropdown } from '../../shared/search-dropdown';

interface PropertyLink { start: number; end: number; target: string; label: string }

/** Keep the stored wikilink, alias and subpath intact; only its reading presentation hides the syntax. */
export function propertyLinks(value: string): PropertyLink[] {
	return [...value.matchAll(/\[\[([^[\]\n|]+)(?:\|([^[\]\n]*))?\]\]/gu)].flatMap(match => {
		const target = match[1]!.trim();
		return target ? [{ start: match.index, end: match.index + match[0].length, target,
			label: match[2]?.trim() || target.split('/').pop()! }] : [];
	});
}

export function propertyLinkQuery(value: string, caret: number): { start: number; end: number; query: string; suffix: string } | null {
	const start = value.lastIndexOf('[[', caret);
	if (start < 0 || caret < start + 2) return null;
	const before = value.slice(start + 2, caret);
	if (/[[\]\n]/u.test(before)) return null;
	const close = value.indexOf(']]', caret), tail = close < 0 ? '' : value.slice(caret, close);
	if (/[[\]\n]/u.test(tail)) return null;
	const body = before + tail, suffix = body.search(/[#|]/u);
	return { start, end: close < 0 ? caret : close + 2, query: before.split(/[#|]/u)[0]!, suffix: suffix < 0 ? '' : body.slice(suffix) };
}

/**
 * Rewrites the note path of each wikilink, keeping its heading/block subpath, alias and all other text.
 * `rewrite` returns the replacement path, or null to keep the link exactly as written.
 */
export function rewritePropertyLinkPaths(value: string, rewrite: (linkpath: string) => string | null): string {
	return value.replace(/\[\[([^[\]\n|]+)((?:\|[^[\]\n]*)?)\]\]/gu, (whole, target: string, alias: string) => {
		const hash = target.indexOf('#'), linkpath = (hash < 0 ? target : target.slice(0, hash)).trim();
		const next = linkpath ? rewrite(linkpath) : null;
		return next === null || next === linkpath ? whole : `[[${next}${hash < 0 ? '' : target.slice(hash)}${alias}]]`;
	});
}

export interface DraftLinkContext {
	/** Path the draft's links were shown as resolving from, and the (provisional) final note path. */
	previousSource: string;
	source: string;
	/** Final note title: an unqualified link to another note of this name would resolve ambiguously once it exists. */
	title: string;
	/** Links inserted from suggestions, by inserted link text; updated as they are retargeted. */
	chosen: Map<string, TFile>;
	resolve(linkpath: string, sourcePath: string): TFile | null;
	linktext(file: TFile, sourcePath: string): string;
}

/**
 * Keeps each draft link pointing at the note it resolved to (or was chosen for) when its source path
 * changes. A link that already resolves to that note from the new location is left as written;
 * otherwise only its path changes to the unambiguous form for the new location. Unresolved links stay.
 */
export function retargetDraftLinks(value: string, context: DraftLinkContext): string {
	const title = context.title.trim().toLocaleLowerCase();
	const captured = (linkpath: string) => !linkpath.includes('/') && linkpath.replace(/\.md$/iu, '').toLocaleLowerCase() === title;
	return rewritePropertyLinkPaths(value, linkpath => {
		const file = context.chosen.get(linkpath) ?? context.resolve(linkpath, context.previousSource);
		if (!file || (context.resolve(linkpath, context.source) === file && !captured(linkpath))) return null;
		let next = context.linktext(file, context.source);
		if (captured(next)) next = file.path.replace(/\.md$/iu, '');
		context.chosen.set(next, file);
		return next;
	});
}

/** Where property links resolve from, for a note that may not exist yet (Add lore's provisional path). */
export interface PropertyLinkSource {
	sourcePath(): string;
	/** Opens a resolved or unresolved link; returning 'edit' shows the field editor instead. */
	open?(linkpath: string, target: string, event: MouseEvent): 'edit' | void;
	/** A suggestion inserted `linktext` for `file`. */
	chosen?(linktext: string, file: TFile): void;
}

/** Local DOM only: no vault subscription, retained file cache, document listener or editor instance. */
export function bindLorePropertyLinks(app: App, source: TFile | PropertyLinkSource, input: HTMLInputElement | HTMLTextAreaElement,
	current: () => boolean, notice: (error: unknown) => void): void {
	const linkSource: PropertyLinkSource = 'sourcePath' in source ? source : { sourcePath: () => source.path };
	const parent = input.parentElement!;
	const host = parent.createDiv('saga-lore-property-link-control'); input.replaceWith(host); host.append(input);
	const preview = host.createDiv({ cls: 'saga-plot-control saga-lore-property-link-preview',
		attr: { tabindex: '0', 'aria-label': input.getAttribute('aria-label') ?? 'Property' } });
	const showEditor = () => { if (!current()) return; preview.hidden = true; input.hidden = false; input.focus(); };
	const render = () => {
		const links = propertyLinks(input.value); preview.empty();
		let end = 0;
		for (const link of links) {
			if (link.start > end) preview.createSpan({ text: input.value.slice(end, link.start) });
			const anchor = preview.createEl('a', { cls: 'internal-link', text: link.label,
				attr: { href: link.target, 'data-href': link.target, title: link.target } });
			anchor.dataset.property = input.dataset.property;
			const open = (event: MouseEvent) => {
				if (event.button !== 0 && event.button !== 1) return;
				event.preventDefault(); event.stopPropagation();
				if (!current()) return;
				if (linkSource.open) { if (linkSource.open(link.target.split('#')[0]!, link.target, event) === 'edit') showEditor(); return; }
				void app.workspace.openLinkText(link.target, linkSource.sourcePath(), event.button === 1 ? 'tab' : Keymap.isModEvent(event)).catch(notice);
			};
			anchor.addEventListener('click', open); anchor.addEventListener('auxclick', open);
			anchor.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
			const path = link.target.split('#')[0]!;
			anchor.toggleClass('is-unresolved', !!path && !app.metadataCache.getFirstLinkpathDest(path, linkSource.sourcePath()));
			end = link.end;
		}
		if (end < input.value.length) preview.createSpan({ text: input.value.slice(end) });
		input.hidden = links.length > 0; preview.hidden = !input.hidden;
	};
	preview.addEventListener('click', event => { if (event.target === preview || (event.target as HTMLElement).tagName === 'SPAN') showEditor(); });
	preview.addEventListener('keydown', event => {
		if (event.target === preview && !event.isComposing && (event.key === 'Enter' || event.key === 'F2')) { event.preventDefault(); showEditor(); }
	});
	input.addEventListener('blur', render);
	const query = () => propertyLinkQuery(input.value, input.selectionStart ?? input.value.length);
	const suggestions = bindSearchDropdown(host, input, `property-${input.dataset.property}`, () => app.vault.getMarkdownFiles().map(note => ({ title: note.basename, path: note.path, file: note })), candidate => {
		const context = query(); if (!context || !current()) return;
		const target = app.metadataCache.fileToLinktext(candidate.file, linkSource.sourcePath(), true);
		linkSource.chosen?.(target, candidate.file);
		input.value = input.value.slice(0, context.start) + `[[${target}${context.suffix}]]` + input.value.slice(context.end);
		const caret = context.start + target.length + context.suffix.length + 4;
		input.setSelectionRange(caret, caret);
		const EventClass = input.ownerDocument.defaultView?.Event ?? Event;
		input.dispatchEvent(new EventClass('input', { bubbles: true }));
		// A typed native field emits change on blur; a purely programmatic choice might not. Commit exactly once,
		// especially for list items whose old property token must not be submitted again after the successful write.
		let changed = false;
		const change = () => { changed = true; };
		input.addEventListener('change', change);
		try { input.blur(); } finally { input.removeEventListener('change', change); }
		if (!changed) input.dispatchEvent(new EventClass('change', { bubbles: true }));
		if (!input.hidden) render();
		preview.querySelector<HTMLElement>('a')?.focus();
	}, undefined, false, true, () => query()?.query ?? null);
	// Clicking within an existing link also updates its completion context.
	input.addEventListener('click', () => { if (query()) suggestions(); else suggestions.close(); });
	render();
}
