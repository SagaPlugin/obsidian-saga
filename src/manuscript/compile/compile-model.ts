/**
 * The per-export representation every format writer serializes: ordered sections of supported scene content.
 * Built once per export from captured strings; writers never read the vault, the parser tree or source paths.
 */

/** Character formatting. `u` is Saga's `<u>`, `mark` Obsidian's `==highlight==`. */
export type InlineMark = 'em' | 'strong' | 'u' | 'del' | 'mark' | 'sup' | 'sub';

/** A resolved local raster image, already PNG or JPEG. */
export interface ImageAsset {
	readonly id: string;
	readonly type: 'png' | 'jpeg';
	readonly data: Uint8Array;
	readonly width: number;
	readonly height: number;
}

export type Inline =
	| { readonly t: 'text'; readonly text: string }
	| { readonly t: 'mark'; readonly mark: InlineMark; readonly children: readonly Inline[] }
	/** `href` only for a safe external destination (http, https, mailto); otherwise the label stays as text. */
	| { readonly t: 'link'; readonly href: string; readonly children: readonly Inline[] }
	| { readonly t: 'code'; readonly text: string }
	/** A line break inside one block (list items, headings); prose lines are separate paragraphs instead. */
	| { readonly t: 'break' }
	/** A resolved image; an unresolved one is already its textual alternative. */
	| { readonly t: 'image'; readonly asset: ImageAsset; readonly alt: string };

export interface ListItem { readonly checked: boolean | null; readonly blocks: readonly Block[] }

export type Block =
	| { readonly t: 'p'; readonly inlines: readonly Inline[] }
	/** A heading inside scene prose, already shifted below the book's own heading levels. */
	| { readonly t: 'h'; readonly level: number; readonly inlines: readonly Inline[] }
	| { readonly t: 'quote'; readonly blocks: readonly Block[] }
	| { readonly t: 'list'; readonly ordered: boolean; readonly start: number; readonly items: readonly ListItem[] }
	| { readonly t: 'code'; readonly text: string }
	/** A thematic break written inside a scene. */
	| { readonly t: 'hr' };

/** A non-blocking approximation or omission, reported by scene or asset. */
export interface CompileWarning { readonly source: string; readonly message: string }

export type BodyItem =
	/** An ancestor folder holding Chapters and no scenes of its own, by its Binder title. */
	| { readonly kind: 'part'; readonly id: string; readonly title: string; readonly depth: number }
	/**
	 * A chapter unit. `label` ("Chapter 7") and `title` are each empty when the heading mode omits them; a hidden
	 * heading (`visible` false) is only a navigation target. `pageBreak` starts a page in paged formats (DOCX, PDF).
	 */
	| { readonly kind: 'chapter'; readonly id: string; readonly label: string; readonly title: string; readonly continuation: boolean;
		readonly pageBreak: boolean; readonly visible: boolean; readonly navLabel: string }
	| { readonly kind: 'scene-title'; readonly id: string; readonly title: string }
	| { readonly kind: 'separator' }
	| { readonly kind: 'content'; readonly blocks: readonly Block[] };

export interface MatterSection { readonly id: string; readonly title: string; readonly blocks: readonly Block[] }

export interface NavEntry { readonly id: string; readonly label: string; readonly depth: number }

export interface CompiledBook {
	readonly title: string;
	readonly author: string;
	readonly contact: readonly string[];
	readonly language: string;
	/** Rounded body word count for a Standard manuscript title page; null when not shown. */
	readonly wordCount: string | null;
	readonly titlePage: boolean;
	readonly cover: ImageAsset | null;
	readonly front: readonly MatterSection[];
	readonly back: readonly MatterSection[];
	readonly body: readonly BodyItem[];
	/** Reading navigation over the included parts and chapters (continuations excluded). */
	readonly nav: readonly NavEntry[];
	/** Visible separator text for scene breaks and thematic breaks; '' means spacing or no marker. */
	readonly separatorText: string;
	/** Whether a visible blank-space scene break was chosen (as opposed to no marker). */
	readonly separatorSpace: boolean;
	readonly sceneCount: number;
	readonly warnings: readonly CompileWarning[];
}

/** Visible text of inlines, for headings, navigation labels and plain-text output. */
export function inlineText(inlines: readonly Inline[]): string {
	let text = '';
	for (const inline of inlines) {
		if (inline.t === 'text' || inline.t === 'code') text += inline.text;
		else if (inline.t === 'break') text += '\n';
		else if (inline.t === 'image') text += inline.alt;
		else text += inlineText(inline.children);
	}
	return text;
}
