import { EditorState, StateField, Transaction, type Extension } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { parseHistorySections } from '../lore-history-sections';
import { getFrontMatterInfo } from 'obsidian';
import { isMap, isScalar, parseDocument } from 'yaml';

interface ProtectedMarkers { ranges: { from: number; to: number }[]; decorations: DecorationSet; }
function markers(source: string): ProtectedMarkers {
	const parsed = source.includes('<!-- saga-history-section:') ? parseHistorySections(source) : null;
	const starts = new Set([...(parsed?.sections.flatMap(section => section.markerFrom === null ? [] : [section.markerFrom]) ?? []), ...(parsed?.issues.filter(issue => issue.from >= 0 && issue.markerId).map(issue => issue.from) ?? [])]);
	if (source.includes('<!-- saga-history-template-section:')) {
		const template = parseHistorySections(source, [], false, 'template-section');
		for (const section of template.sections) if (section.markerFrom !== null) starts.add(section.markerFrom);
		for (const issue of template.issues) if (issue.from >= 0 && issue.markerId) starts.add(issue.from);
	}
	if (source.includes('saga-lore-history-template')) {
		const info = getFrontMatterInfo(source), ast = info.exists ? parseDocument(source.slice(info.from, info.to)) : null;
		if (ast && !ast.errors.length && isMap(ast.contents)) for (const pair of ast.contents.items) if (isScalar(pair.key) && pair.key.value === 'saga-lore-history-template' && pair.key.range && pair.value?.range) {
			const from = info.from + pair.key.range[0], to = info.from + pair.value.range[2];
			for (let line = from; line < to;) { starts.add(line); const end = source.indexOf('\n', line); if (end < 0) break; line = end + 1; }
		}
	}
	const ranges = [...starts].sort((a, b) => a - b).map(from => { const end = source.indexOf('\n', from); return { from, to: end < 0 ? source.length : end + 1 }; });
	return { ranges, decorations: Decoration.set(ranges.flatMap(range => {
		const end = range.to - (source[range.to - 1] === '\n' ? source[range.to - 2] === '\r' ? 2 : 1 : 0);
		return [Decoration.line({ class: 'saga-history-marker-line' }).range(range.from), Decoration.replace({}).range(range.from, end)];
	}), true) };
}
const stripMarkers = (text: string) => { let result = text; for (const range of markers(text).ranges.reverse()) result = result.slice(0, range.from) + result.slice(range.to); return result; };

/** Document-local, with no vault reads or per-keystroke reparsing. Native file
 * loads/metadata setters and manuscript external synchronization remain trusted.
 * User typing, paste, commands and undo cannot modify hidden identity bytes. */
export function historyMarkerEditorExtension(external: (transaction: Transaction) => boolean = () => false): Extension {
	const trusted = (tr: Transaction) => tr.annotation(Transaction.userEvent) === 'set' || external(tr);
	const field = StateField.define<ProtectedMarkers>({
		create: state => markers(state.doc.toString()),
		update(value, tr) {
			if (!tr.docChanged) return value;
			if (trusted(tr)) return markers(tr.newDoc.toString());
			return { ranges: value.ranges.map(range => ({ from: tr.changes.mapPos(range.from, 1), to: tr.changes.mapPos(range.to, -1) })), decorations: value.decorations.map(tr.changes) };
		},
		provide: field => [EditorView.decorations.from(field, value => value.decorations), EditorView.atomicRanges.of(view => view.state.field(field).decorations)],
	});
	return [field, EditorState.transactionFilter.of(tr => {
		if (!tr.docChanged || trusted(tr)) return tr;
		let blocked = false;
		tr.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
			if (/<!-- saga-history-(?:template-)?section:|saga-lore-history-template\s*:/u.test(inserted.toString())) blocked = true;
			for (const range of tr.startState.field(field).ranges) if (from < range.to && to > range.from || from > range.from && from < range.to || from === range.from && inserted.length && !inserted.toString().endsWith('\n')) blocked = true;
		});
		return blocked ? [] : tr;
	}), EditorView.clipboardOutputFilter.of(stripMarkers), EditorView.clipboardInputFilter.of(stripMarkers)];
}
