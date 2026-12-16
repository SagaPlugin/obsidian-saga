import { configuredPathContains, configuredPathKey } from '../core/projects';
import { emphasisToHtml, highlightsToHtml } from '../shared/markdown-highlight';

/** The vault root, which always exists, as stored in `htmlExportFolder`. */
export const EXPORT_VAULT_ROOT = '/';

/** Normalize a stored export folder; anything unusable becomes the vault root. */
export function normalizeExportFolder(value: unknown): string {
	return typeof value === 'string' ? configuredPathKey(value) || EXPORT_VAULT_ROOT : EXPORT_VAULT_ROOT;
}

/**
 * The folder the export dialog should start in. A saved folder that no longer exists is reported,
 * not forgotten: the dialog falls back to the vault root, and the saved choice returns if the folder does.
 */
export function resolveExportFolder(saved: string, isFolder: (path: string) => boolean): { path: string; unavailable: string | null } {
	return saved === EXPORT_VAULT_ROOT || isFolder(saved) ? { path: saved, unavailable: null } : { path: EXPORT_VAULT_ROOT, unavailable: saved };
}

/** Follow a folder rename that contains the saved export folder; otherwise return it unchanged. */
export function renamedExportFolder(saved: string, oldPath: string, newPath: string): string {
	if (saved === EXPORT_VAULT_ROOT || !configuredPathKey(oldPath) || !configuredPathContains(oldPath, saved)) return saved;
	return `${configuredPathKey(newPath)}${saved.slice(configuredPathKey(oldPath).length)}` || EXPORT_VAULT_ROOT;
}

/** Remove Obsidian internal-link markup while preserving its visible label. */
export function stripInternalLinks(text: string): string {
	return text.replace(/!?\[\[([^\]]+)\]\]/g, (_link, target: string) => {
		const aliasSeparator = target.indexOf('|');
		return aliasSeparator < 0 ? target : target.slice(aliasSeparator + 1);
	});
}

/**
 * The quick HTML document, unchanged in format: one `ps1` paragraph per non-empty line, a numbered anchor per scene,
 * the deliberate fixed specimen markup and timestamp, and scene text written without escaping. Its scene texts come
 * from the shared export reader, so they are the current text, including unsaved stack and native edits.
 */
export function quickHtmlDocument(title: string, sceneTexts: readonly string[]): string {
	let compiledBodyContentHtml = '';
	let sceneCounter = 1;

	for (const sceneText of sceneTexts) {
		let rawText = sceneText;

		// Cleanly strip YAML frontmatter syntax bounds
		if (rawText.startsWith('---')) {
			const endOffset = rawText.indexOf('---', 3);
			if (endOffset !== -1) {
				rawText = rawText.substring(endOffset + 3);
			}
		}

		const cleanedBody = rawText.replace(/\r\n/g, '\n').trim();
		if (!cleanedBody) continue;

		// Add your required unique document section identifier link tag
		compiledBodyContentHtml += `  <p class="ps1"><a id="doc${sceneCounter}"></a></p>\n`;
		sceneCounter++;

		// Split on ANY newline instance (one or more consecutive line breaks):
		// every line break terminates the current paragraph and begins a new one.
		const paragraphs = cleanedBody.split(/\n+/);

		for (const para of paragraphs) {
			let textLine = para.trim();
			if (!textLine) continue;

			// Preserve the visible text of Obsidian links without exporting wiki-link markup.
			textLine = stripInternalLinks(textLine);
			// Highlights first, while the Markdown around their delimiters is still intact.
			textLine = highlightsToHtml(textLine);
			// Nested emphasis needs the parser. The replacements below then catch what it leaves, such as ** spaced **.
			textLine = emphasisToHtml(textLine);

			// 1. Triple asterisks/underscores: Bold Italic -> <strong> + <em>
			textLine = textLine.replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>');
			textLine = textLine.replace(/___(.*?)___/g, '<strong><em>$1</em></strong>');

			// 2. Double asterisks/underscores: Bold -> <strong>
			textLine = textLine.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
			textLine = textLine.replace(/__(.*?)__/g, '<strong>$1</strong>');

			// 3. Single asterisk/underscore: Italic -> <em>
			textLine = textLine.replace(/\*(.*?)\*/g, '<em>$1</em>');
			textLine = textLine.replace(/_(.*?)_/g, '<em>$1</em>');

			// 4. Obsidian Strikethrough: ~~text~~ -> <del>
			textLine = textLine.replace(/~~(.*?)~~/g, '<del>$1</del>');

			// Wrap each independent text track element directly in its own paragraph container
			compiledBodyContentHtml += `  <p class="ps1">${textLine}</p>\n`;
		}
	}

	// The fixed timestamp matches the specimen requirement.
	const timestampStr = '2026-04-28T23:06:19Z';

	const O = '\x3C';
	const C = '\x3E';

	const styleRules = [
		`    body {font-family: 'Verdana'; font-size: 12pt; font-style: normal; font-weight: 400}`,
		`    div.div1 {margin: 0 auto; width: 600px}`,
		`    em {font-style: italic}`,
		`    strong {font-weight: bold}`,
		`    strong em, em strong {font-style: italic; font-weight: bold}`,
		`    del {text-decoration: line-through}`,
		`    mark {background-color: #ffff00; color: inherit}`
	].join('\n');

	const lines = [
		`${O}?xml version="1.0" encoding="utf-8"?${C}`,
		`${O}!DOCTYPE html${C}`,
		`${O}html xml:lang="en" lang="en" xmlns="http://w3.org"${C}`,
		`${O}head${C}`,
		`  ${O}meta charset="utf-8" /${C}`,
		`  ${O}title${C}${title}${O}/title${C}`,
		`  ${O}meta name="CreationTime" content="${timestampStr}" /${C}`,
		`  ${O}meta name="ModificationTime" content="${timestampStr}" /${C}`,
		`  ${O}meta name="Generator" content="Obsidian custom export" /${C}`,
		`  ${O}style type="text/css"${C}`,
		styleRules,
		`  ${O}/style${C}`,
		`${O}/head${C}`,
		`${O}body${C}`,
		`${O}div class="div1"${C}`,
		compiledBodyContentHtml,
		`${O}/div${C}`,
		`${O}/body${C}`,
		`${O}/html${C}`
	];

	return lines.join('\n');
}
