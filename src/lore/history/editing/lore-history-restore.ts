import { getFrontMatterInfo } from 'obsidian';
import { isMap, isScalar, parseDocument } from 'yaml';
import { buildLoreDetailPropertyEdit, loreDetailProperties } from '../../details/lore-details-properties';
import { historyActiveState, historyFieldKey, requireHistory, type HistoryDocument, type HistoryState } from '../lore-history-model';
import { parseHistorySections, validateHistoricalSectionProse } from '../lore-history-sections';

/** Revert only currently Historical fields which were Historical in the target.
 * Persistent content, headings and identities keep their current native bytes. */
export function restoreHistoryState(source: string, document: HistoryDocument, state: HistoryState): string {
	let content = source;
	const sections = parseHistorySections(source, document.items);
	const replacements: { from: number; to: number; text: string }[] = [];
	for (const item of document.items.filter(item => item.enabled && !state.persistentItems?.includes(item.id))) {
		const cell = document.values.find(cell => cell.id === state.values[item.id]);
		requireHistory(cell, 'Saved value is unavailable; restore refused.');
		if (item.kind === 'section') {
			const section = sections.sections.find(section => section.markerId === item.markerId);
			requireHistory(section && !sections.issues.some(issue => !issue.markerId || issue.markerId === item.markerId), 'Repair tracked section identities before reverting the current state.');
			let text = cell.value.presence === 'present' ? String(cell.value.value) : '';
			validateHistoricalSectionProse(text);
			// The following marker/heading must remain on its own line.
			if (section.to < source.length && text && !text.endsWith('\n')) text += source.includes('\r\n') ? '\r\n' : '\n';
			if (text && source[section.proseFrom - 1] !== '\n') text = (source.includes('\r\n') ? '\r\n' : '\n') + text;
			replacements.push({ from: section.proseFrom, to: section.to, text });
		} else {
			const reading = loreDetailProperties(content, new Map([[item.canonicalKey, item.valueType]])).find(property => historyFieldKey(property.key) === item.canonicalKey);
			requireHistory(!reading || reading.editable, 'Repair unsupported Historical YAML before reverting the current state.');
			if (cell.value.presence === 'absent') {
				if (reading) {
					const info = getFrontMatterInfo(content), yaml = parseDocument(content.slice(info.from, info.to), { uniqueKeys: true });
					const pair = isMap(yaml.contents) ? yaml.contents.items.find(pair => isScalar(pair.key) && pair.key.value === reading.key) : null;
					requireHistory(pair && isScalar(pair.key) && pair.key.range && pair.value?.range, 'Historical property range is unavailable; restore refused.');
					content = content.slice(0, info.from + pair.key.range[0]) + content.slice(info.from + pair.value.range[2]);
				}
			} else if (reading) content = buildLoreDetailPropertyEdit(content, reading.key, cell.value.value, reading.token, item.valueType)?.content ?? content;
			else {
				const info = getFrontMatterInfo(content), eol = content.includes('\r\n') ? '\r\n' : '\n';
				requireHistory(info.exists, 'History association frontmatter is unavailable.');
				const entry = `${content.slice(0, info.to).endsWith('\n') ? '' : eol}${JSON.stringify(item.storedKey)}: ${JSON.stringify(cell.value.value)}${eol}`;
				content = content.slice(0, info.to) + entry + content.slice(info.to);
			}
		}
	}
	// All property edits precede every section, shifting their offsets equally.
	const delta = content.length - source.length;
	for (const edit of replacements.sort((a, b) => b.from - a.from)) content = content.slice(0, edit.from + delta) + edit.text + content.slice(edit.to + delta);
	return content;
}

/** Capture order chooses the fallback; chronology never promotes another state. */
export function historyStateAfterDeletion(document: HistoryDocument, stateId: string): HistoryState {
	return [...document.states].reverse().find(state => state.id !== stateId && state.kind !== 'baseline')
		?? document.states.find(state => state.kind === 'baseline')!;
}

export function deleteHistoryState(document: HistoryDocument, stateId: string): void {
	const wasCurrent = historyActiveState(document)?.id === stateId;
	document.states = document.states.filter(state => state.id !== stateId);
	if (wasCurrent) {
		const next = historyStateAfterDeletion(document, stateId);
		document.livePhase = { stateId: next.kind === 'transition' ? next.id : document.states.find(state => state.kind === 'baseline')!.id, predecessorStateId: null };
	} else if (document.livePhase.predecessorStateId === stateId) document.livePhase.predecessorStateId = null;
}
