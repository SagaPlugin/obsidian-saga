import { posix } from 'node:path';
import { parseLinktext, resolveSubpath, TFile, type App, type CachedMetadata, type Reference } from 'obsidian';
import { restoredLinkText, wordingEdits } from '../../lore/linking/lore-link-rename';
import { applyLinkEdits, type LinkEdit } from '../../lore/linking/lore-link-matcher';
import { quoteLinkedYamlValues, validateLinkedFrontmatter } from '../../lore/linking/lore-link-yaml';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import type { TransferredText } from './text-anchors';
import type { ManuscriptTopology } from './topology';

export interface ReferenceProjection {
	topology: ManuscriptTopology;
	transfers: ReadonlyMap<string, readonly TransferredText[]>;
	/** Additional names which may now shadow an unqualified reference. */
	changedNames: ReadonlySet<string>;
}
const basename = (path: string) => posix.basename(path).replace(/\.md$/iu, '').toLowerCase();
const byName = (path: string, c: ReferenceProjection) => c.changedNames.has(basename(path));

/** Work from Obsidian's backlink index. Do not read unrelated notes on disk. */
export function manuscriptReferenceSources(app: App, context: ReferenceProjection) {
	const paths = new Set(context.transfers.keys());
	for (const [source, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
		if (context.topology.physicalPath(source) !== source || Object.keys(targets).some(target =>
			context.topology.activePath(target) !== target || context.transfers.has(target) || byName(target, context))) paths.add(source);
	}
	for (const [source, targets] of Object.entries(app.metadataCache.unresolvedLinks)) {
		const unresolved = Object.keys(targets).find(target => byName(target, context));
		if (unresolved) throw new Error('Review the unresolved link to ' + unresolved + ' in ' + source + ' before using that name.');
	}
	return paths;
}

function referenceText(ref: Reference, destination: string, finalSource: string, fragment: string) {
	const wiki = /^(!?\[\[)([^|\]]*?)(\\?\|[^\]]*)?\]\]$/u.exec(ref.original);
	if (wiki) {
		if (/[#|[\]\r\n]/u.test(destination)) throw new Error('Cannot preserve a wikilink to ' + destination);
		const file = /\.md(?:#|$)/iu.test(wiki[2]!) ? destination : destination.replace(/\.md$/iu, '');
		const generated = wiki[1] + (destination === finalSource && fragment ? '' : file) + fragment + (wiki[3] ?? '') + ']]';
		return restoredLinkText(ref.original, generated, destination, false) ?? generated;
	}
	const markdown = /^(!?\[(?:[^\n]|\\.)*\]\(\s*)(<[^>\n]*>|(?:\\.|[^\s])+?)(\s+(?:"[^"\n]*"|'[^'\n]*'))?(\s*\))$/u.exec(ref.original);
	if (!markdown) throw new Error('Cannot preserve this reference syntax in ' + finalSource + ': ' + ref.original);
	const relative = posix.relative(posix.dirname(finalSource), destination).split('/').map(s => encodeURIComponent(s).replace(/[()']/gu, c => '%' + c.charCodeAt(0).toString(16))).join('/');
	const written = markdown[2]!.replace(/^<|>$/gu, '');
	const subpath = written.includes('#') ? written.slice(written.indexOf('#')) : fragment;
	const to = (destination === finalSource && subpath ? '' : relative) + subpath;
	return markdown[1] + (markdown[2]!.startsWith('<') ? '<' + to + '>' : to) + (markdown[3] ?? '') + markdown[4];
}

function destinationOfSubpath(target: TFile, subpath: string, metadata: CachedMetadata | null, raw: string, context: ReferenceProjection) {
	const parts = context.transfers.get(target.path);
	if (!subpath || !parts?.length) return context.topology.activePath(target.path);
	const anchor = metadata && resolveSubpath(metadata, subpath);
	if (!anchor) throw new Error('Resolve ' + target.path + subpath + ' before restructuring.');
	const item = anchor.type === 'heading' ? anchor.current : anchor.type === 'block' ? anchor.block : anchor.footnote;
	const start = item.position.start.offset, end = item.position.end.offset;
	if (start < 0 || end < start || end > raw.length) throw new Error('The subpath cache is stale for ' + target.path + subpath);
	const head = splitFrontmatter(raw).frontmatter.length;
	const part = parts.find(p => start - head >= p.from && end - head <= p.to);
	if (!part) throw new Error('The split crosses ' + target.path + subpath);
	return part.path;
}

/** Using original source coordinates before text transfer also covers a relative embed
 * in a suffix whose old and new parent folders differ. Stored offsets must match exact bytes.
 */
export function restructureReferences(app: App, file: TFile, raw: string, rawSources: ReadonlyMap<string, string>, context: ReferenceProjection,
	skipProperty: (key: string) => boolean = () => false) {
	const cache = app.metadataCache.getFileCache(file);
	if (!cache) throw new Error('Wait for Obsidian to index ' + file.path);
	const header = splitFrontmatter(raw).frontmatter.length;
	const body: { from: number; to: number; original: string; text: string }[] = [];
	const properties: { original: string; text: string }[] = [];
	const transform = (ref: Reference, finalSource: string): string | null => {
		const { path, subpath } = parseLinktext(ref.link);
		const target = path ? app.metadataCache.getFirstLinkpathDest(path, file.path) : file;
		if (!target) {
			if (finalSource !== file.path || byName(path, context)) throw new Error('Resolve ' + ref.original + ' in ' + file.path + ' before moving it.');
			return null;
		}
		const next = destinationOfSubpath(target, subpath, app.metadataCache.getFileCache(target), rawSources.get(target.path) ?? '', context);
		if (next === target.path && file.path === finalSource && !byName(path, context)) return null;
		const text = referenceText(ref, next, finalSource, subpath);
		return text === ref.original ? null : text;
	};
	const segments = context.transfers.get(file.path);
	for (const ref of [...cache.links ?? [], ...cache.embeds ?? []]) {
		const from = ref.position.start.offset, to = ref.position.end.offset;
		if (raw.slice(from, to) !== ref.original) throw new Error('The link index changed for ' + file.path);
		const part = segments?.find(s => from - header >= s.from && to - header <= s.to);
		if (segments && !part) throw new Error('A link crosses the proposed boundary in ' + file.path);
		const text = transform(ref, part?.path ?? context.topology.physicalPath(file.path));
		if (text !== null) body.push({ from, to, original: ref.original, text });
	}
	for (const ref of cache.frontmatterLinks ?? []) {
		if (skipProperty(ref.key)) continue;
		const text = transform(ref, context.topology.activePath(file.path));
		if (text !== null) properties.push({ original: ref.original, text });
	}
	for (const ref of cache.referenceLinks ?? []) {
		const { path } = parseLinktext(ref.link);
		const target = app.metadataCache.getFirstLinkpathDest(path, file.path);
		if (segments || context.topology.physicalPath(file.path) !== file.path || target && (context.topology.activePath(target.path) !== target.path || byName(target.path, context)))
			throw new Error('Resolve the reference definition ' + ref.id + ' in ' + file.path + ' before restructuring.');
	}
	const mapped = wordingEdits(raw, raw, { status: 'ready', body, properties });
	if (!mapped) throw new Error('Cannot locate all reviewed links exactly in ' + file.path);
	const edits: readonly LinkEdit[] = quoteLinkedYamlValues(raw, mapped);
	const content = applyLinkEdits(raw, edits);
	validateLinkedFrontmatter(raw, content);
	return { content, edits };
}
