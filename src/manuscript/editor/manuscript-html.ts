import { Facet, RangeSet, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { Component, MarkdownRenderer, type App } from 'obsidian';
import { htmlTag, isVoidElement, scanHtml } from '../../shared/html-source';
import { manuscriptLinkDecorations } from './manuscript-links';

/**
 * Raw HTML in a manuscript scene renders in place through Obsidian's own Markdown renderer (and therefore its
 * sanitizer and conventions) while the selection is away, and shows its editable source when the selection
 * touches it. Decorations only: the scene text, history, saving and every text consumer are unaffected.
 */
interface HtmlRenderContext { app: App; sourcePath: () => string; }
interface HtmlRegion { from: number; to: number; block: boolean; }
type Tree = ReturnType<typeof syntaxTree>;
interface HtmlRendering {
	tree: Tree;
	/** False while the scene has never contained `<`; skips tree walks for ordinary prose. */
	possible: boolean;
	/** The initial caret is not a reading position; only a selection set afterwards reveals source. */
	engaged: boolean;
	regions: readonly HtmlRegion[];
	/** Markup that never displays as text (tags, comments, script/style contents): hidden from Find and Harper. */
	markup: RangeSet<Decoration>;
	revealed: string;
	decorations: DecorationSet;
}

const htmlRenderContext = Facet.define<HtmlRenderContext, HtmlRenderContext | null>({ combine: values => values[0] ?? null });
const markupMark = Decoration.mark({});
const components = new WeakMap<HTMLElement, Component>();

class HtmlWidget extends WidgetType {
	constructor(readonly source: string, readonly block: boolean, private readonly context: HtmlRenderContext) { super(); }

	eq(other: HtmlWidget): boolean {
		return other.source === this.source && other.block === this.block && other.context === this.context;
	}

	toDOM(view: EditorView): HTMLElement {
		const dom = createEl(this.block ? 'div' : 'span');
		dom.className = this.block ? 'saga-manuscript-html saga-manuscript-html-block markdown-rendered' : 'saga-manuscript-html saga-manuscript-html-inline';
		const component = new Component();
		component.load();
		components.set(dom, component);
		// Rendering is asynchronous and images load later: keep CodeMirror's height map in step,
		// or caret placement and hit-testing below the widget drift from what is drawn.
		const observer = new ResizeObserver(() => { if (view.dom.isConnected) view.requestMeasure(); });
		observer.observe(dom);
		component.register(() => observer.disconnect());
		// Inline HTML renders as a paragraph; its contents are moved into the inline host.
		const host = this.block ? dom : createDiv();
		void MarkdownRenderer.render(this.context.app, this.source, host, this.context.sourcePath(), component).then(() => {
			if (!this.block) {
				const paragraph = host.childElementCount === 1 && host.firstElementChild?.tagName === 'P' ? host.firstElementChild : host;
				dom.append(...Array.from(paragraph.childNodes));
			}
			if (view.dom.isConnected) view.requestMeasure();
		}, () => { dom.textContent = this.source; });
		return dom;
	}

	destroy(dom: HTMLElement): void {
		components.get(dom)?.unload();
		components.delete(dom);
	}

	/** Let the editor place the caret on pointer input, which reveals the source. */
	ignoreEvent(): boolean { return false; }
}

function scan(state: EditorState, tree: Tree): Pick<HtmlRendering, 'regions' | 'markup'> {
	const regions: HtmlRegion[] = [], markup: Range<Decoration>[] = [];
	const doc = state.doc;
	let parent = '', open: { name: string; from: number }[] = [];
	tree.iterate({ enter(node) {
		const name = node.name;
		if (name === 'HTMLBlock') {
			for (const token of scanHtml(doc.sliceString(node.from, node.to), node.from))
				if (token.kind !== 'entity') markup.push(markupMark.range(token.from, token.to));
			// Top-level blocks render as whole lines; nested ones (quotes, lists) keep their source.
			if (node.node.parent?.name === 'Document')
				regions.push({ from: doc.lineAt(node.from).from, to: doc.lineAt(node.to).to, block: true });
			return false;
		}
		if (name === 'Comment' || name === 'CommentBlock' || name === 'ProcessingInstructionBlock') {
			markup.push(markupMark.range(node.from, node.to));
			return false;
		}
		if (name === 'HTMLTag') {
			markup.push(markupMark.range(node.from, node.to));
			// Pair inline tags within one inline container; only outermost complete elements render.
			const container = `${node.node.parent?.name}@${node.node.parent?.from}`;
			if (container !== parent) { parent = container; open = []; }
			const tag = htmlTag(doc.sliceString(node.from, node.to));
			if (!tag) return false;
			if (tag.closing) {
				let index = open.length - 1;
				while (index >= 0 && open[index]!.name !== tag.name) index--;
				if (index < 0) return false;
				const start = open[index]!.from;
				open.length = index;
				if (index === 0) regions.push({ from: start, to: node.to, block: false });
			} else if (tag.selfClosing || isVoidElement(tag.name)) {
				if (!open.length) regions.push({ from: node.from, to: node.to, block: false });
			} else open.push({ name: tag.name, from: node.from });
			return false;
		}
		return !/^(?:FencedCode|CodeBlock|InlineCode)$/u.test(name);
	} });
	// An inline element only partly covering a link's atomic presentation stays source.
	const links = state.field(manuscriptLinkDecorations, false);
	const safe = links ? regions.filter(region => {
		if (region.block) return true;
		let crossing = false;
		links.between(region.from, region.to, (from, to) => {
			if (from < region.from || to > region.to) { crossing = true; return false; }
			return undefined;
		});
		return !crossing;
	}) : regions;
	return { regions: safe, markup: RangeSet.of(markup, true) };
}

/** Inline HTML reveals within one character, as formatting markers do; blocks when the selection enters them. */
function revealedKey(state: EditorState, regions: readonly HtmlRegion[], engaged: boolean): string {
	if (!engaged || !regions.length) return '';
	const revealed: number[] = [];
	const ranges = state.selection.ranges;
	regions.forEach((region, index) => {
		const slack = region.block ? 0 : 1;
		if (ranges.some(range => range.from <= region.to + slack && range.to >= region.from - slack)) revealed.push(index);
	});
	return revealed.join(',');
}

function decorate(state: EditorState, regions: readonly HtmlRegion[], revealed: string): DecorationSet {
	const context = state.facet(htmlRenderContext);
	if (!context || !regions.length) return Decoration.none;
	const open = new Set(revealed ? revealed.split(',').map(Number) : []);
	const ranges: Range<Decoration>[] = [];
	regions.forEach((region, index) => {
		if (open.has(index)) return;
		const widget = new HtmlWidget(state.sliceDoc(region.from, region.to), region.block, context);
		ranges.push(Decoration.replace({ widget, block: region.block }).range(region.from, region.to));
	});
	return Decoration.set(ranges, true);
}

function compute(state: EditorState, possible: boolean, engaged: boolean): HtmlRendering {
	const tree = syntaxTree(state);
	const found = possible ? scan(state, tree) : { regions: [], markup: Decoration.none };
	const revealed = revealedKey(state, found.regions, engaged);
	return { tree, possible, engaged, ...found, revealed, decorations: decorate(state, found.regions, revealed) };
}

export const manuscriptHtmlRendering = StateField.define<HtmlRendering>({
	create: state => compute(state, state.doc.toString().includes('<'), false),
	update(value, transaction) {
		const state = transaction.state, tree = syntaxTree(state);
		const engaged = value.engaged || transaction.selection !== undefined;
		let possible = value.possible;
		if (!possible && transaction.docChanged)
			transaction.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => { if (inserted.toString().includes('<')) possible = true; });
		// Document and parser progress rescan; selection alone only re-evaluates proximity.
		if (transaction.docChanged || tree !== value.tree || possible !== value.possible) return compute(state, possible, engaged);
		const revealed = revealedKey(state, value.regions, engaged);
		if (revealed === value.revealed && engaged === value.engaged) return value;
		return { ...value, engaged, revealed, decorations: revealed === value.revealed ? value.decorations : decorate(state, value.regions, revealed) };
	},
	provide: field => EditorView.decorations.from(field, value => value.decorations),
});

/** Source ranges of HTML markup in this editor, never displayed text. */
export function htmlMarkupRanges(state: EditorState): RangeSet<Decoration> {
	return state.field(manuscriptHtmlRendering, false)?.markup ?? Decoration.none;
}

export function manuscriptHtmlExtension(app: App, sourcePath: () => string): Extension {
	return [htmlRenderContext.of({ app, sourcePath }), manuscriptHtmlRendering];
}
