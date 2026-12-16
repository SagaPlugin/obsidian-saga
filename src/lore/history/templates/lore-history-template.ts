import { getFrontMatterInfo } from 'obsidian';
import { isMap, isScalar, parseDocument } from 'yaml';
import { historyFieldKey, historyId, historyKeys, newHistoryId, requireHistory } from '../lore-history-model';
import { historyConfigurationOverview, type HistoryConfigurationRow } from '../editing/lore-history-configuration';
import { parseHistorySections } from '../lore-history-sections';
import type { LoreTypeCatalog } from '../../types/lore-type-identity';
import type { LorePropertyTypeRegistry } from '../../types/lore-property-types';

export const HISTORY_TEMPLATE_PROPERTY = 'saga-lore-history-template';
type Mode = 'historical' | 'persistent';
export interface HistoryTemplateDefaults { version: 1; sections: Record<string, Mode>; properties: Record<string, Mode>; }
interface TemplateMarker { id: string; from: number; to: number; headingFrom: number; }

/** Parse the original AST before conversion: aliases, duplicate/normalized keys,
 * tags and unexpected shapes must never be flattened into valid instructions. */
function templateYaml(source: string) {
	const info = getFrontMatterInfo(source);
	requireHistory(info.exists || !/^(?:\uFEFF)?---\r?\n/u.test(source), 'Unclosed template frontmatter.');
	const ast = parseDocument(info.exists ? source.slice(info.from, info.to) : '', { uniqueKeys: true });
	requireHistory(!ast.errors.length && (!ast.contents || isMap(ast.contents)), 'Repair malformed template YAML.');
	const keys = new Set<string>();
	if (isMap(ast.contents)) for (const pair of ast.contents.items) {
		requireHistory(isScalar(pair.key) && typeof pair.key.value === 'string', 'Unsupported template property key.');
		const key = historyFieldKey(pair.key.value);
		requireHistory(!keys.has(key), 'Conflicting template property keys.'); keys.add(key);
		requireHistory(!['saga-lore-history-id', 'saga-timeline-event-id', 'saga-scene-id'].includes(key), 'Repair live-instance IDs in the template before creating Lore.');
		if (key === HISTORY_TEMPLATE_PROPERTY) requireHistory(pair.key.value === key, 'Use the exact template control key.');
	}
	const pair = isMap(ast.contents) ? ast.contents.items.find(pair => isScalar(pair.key) && pair.key.value === HISTORY_TEMPLATE_PROPERTY) : undefined;
	const strict = (node: unknown): void => {
		if (isMap(node)) {
			requireHistory(!node.anchor && !node.tag, 'Template defaults cannot use anchors or tags.');
			for (const pair of node.items) { requireHistory(isScalar(pair.key) && typeof pair.key.value === 'string' && !pair.key.anchor && !pair.key.tag, 'Invalid template default key.'); strict(pair.value); }
		} else requireHistory(isScalar(node) && !node.anchor && !node.tag, 'Template defaults require plain mappings and scalar values.');
	};
	if (pair) strict(pair.value);
	return { info, ast, pair };
}

export function historyTemplateMarkers(source: string): TemplateMarker[] {
	const sections = parseHistorySections(source);
	requireHistory(!sections.issues.length && !sections.sections.some(section => section.markerId), 'Repair live section IDs in the template.');
	const template = parseHistorySections(source, [], false, 'template-section');
	requireHistory(!template.issues.length, 'Template section markers are malformed, duplicated or detached; repair explicitly.');
	return template.sections.flatMap(section => section.markerId && section.markerFrom !== null ? [{ id: section.markerId, from: section.markerFrom, to: section.headingFrom, headingFrom: section.headingFrom }] : []);
}

export function readHistoryTemplate(source: string, catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry) {
	const { pair } = templateYaml(source), markers = historyTemplateMarkers(source);
	const raw: unknown = pair ? (isMap(pair.value) ? pair.value.toJSON() : null) : { version: 1, sections: {}, properties: {} };
	historyKeys(raw, ['version', 'sections', 'properties']);
	requireHistory(raw.version === 1, 'Unsupported template history defaults version.');
	for (const name of ['sections', 'properties'] as const) {
		const map = raw[name]; requireHistory(!!map && typeof map === 'object' && !Array.isArray(map), 'Invalid template defaults mapping.');
		for (const [key, mode] of Object.entries(map)) requireHistory((mode === 'historical' || mode === 'persistent')
			&& (name === 'sections' ? historyId(key, 'template-section') : key === historyFieldKey(key)), 'Invalid template default identity or mode.');
	}
	const defaults = raw as unknown as HistoryTemplateDefaults;
	const rows = historyConfigurationOverview('template', source, null, catalog, registry).rows;
	for (const marker of markers) requireHistory(Object.prototype.hasOwnProperty.call(defaults.sections, marker.id), 'Unreferenced template marker; repair defaults.');
	for (const id of Object.keys(defaults.sections)) requireHistory(markers.some(marker => marker.id === id), 'A configured template section is missing.');
	for (const key of Object.keys(defaults.properties)) requireHistory(rows.some(row => row.key === `property:${key}` && !row.locked && row.item), 'A configured template property is missing or ineligible.');
	for (const row of rows) {
		const marker = row.section && markers.find(marker => marker.headingFrom === row.section!.headingFrom);
		row.historical = (marker ? defaults.sections[marker.id] : row.group === 'Properties' ? defaults.properties[row.key.slice(9)] : undefined) === 'historical';
	}
	return { defaults, markers, rows };
}

/** Patch only control rows. The surrounding YAML is never serialized. */
export function buildHistoryTemplateDefaults(source: string, rows: readonly HistoryConfigurationRow[], choices: ReadonlyMap<string, boolean>, catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry): string {
	const original = readHistoryTemplate(source, catalog, registry), defaults = structuredClone(original.defaults);
	let output = source;
	for (const row of [...rows].reverse()) {
		const selected = choices.get(row.key) ?? row.historical;
		if (row.locked || !row.item) { requireHistory(!selected, 'An ineligible field cannot be Historical.'); continue; }
		if (row.section) {
			let marker = original.markers.find(marker => marker.headingFrom === row.section!.headingFrom);
			if (!marker && choices.has(row.key)) {
				const id = newHistoryId('template-section'), text = `<!-- saga-history-template-section: ${id} -->${source.includes('\r\n') ? '\r\n' : '\n'}`;
				output = output.slice(0, row.section.headingFrom) + text + output.slice(row.section.headingFrom);
				marker = { id, from: row.section.headingFrom, to: row.section.headingFrom, headingFrom: row.section.headingFrom };
			}
			if (marker) defaults.sections[marker.id] = selected ? 'historical' : 'persistent';
		} else if (choices.has(row.key) || Object.prototype.hasOwnProperty.call(defaults.properties, row.key.slice(9))) defaults.properties[row.key.slice(9)] = selected ? 'historical' : 'persistent';
	}
	const { info, pair } = templateYaml(output), eol = source.includes('\r\n') ? '\r\n' : '\n';
	const text = `${HISTORY_TEMPLATE_PROPERTY}: ${JSON.stringify(defaults)}${eol}`;
	if (pair) {
		const from = info.from + pair.key.range[0], to = info.from + pair.value!.range[2];
		output = output.slice(0, from) + text + output.slice(to);
	} else if (info.exists) output = output.slice(0, info.to) + text + output.slice(info.to);
	else output = `---${eol}${text}---${eol}` + output;
	readHistoryTemplate(output, catalog, registry); return output;
}

/** Explicit repair discards template instructions only, never a live archive or
 * ordinary property/prose. Ambiguous multiline controls require external repair. */
export function clearHistoryTemplateDefaults(source: string): string {
	const { info, pair } = templateYaml(source), live = parseHistorySections(source), parsed = parseHistorySections(source, [], false, 'template-section');
	requireHistory(!live.issues.length && !live.sections.some(section => section.markerId), 'Repair live-instance markers separately.');
	const starts = new Set([...parsed.sections.flatMap(section => section.markerFrom === null ? [] : [section.markerFrom]), ...parsed.issues.filter(issue => issue.from >= 0).map(issue => issue.from)]);
	const removals = [...starts].map(from => {
		const end = source.indexOf('\n', from), to = end < 0 ? source.length : end + 1;
		requireHistory(/^<!-- saga-history-template-section:[^\r\n]* -->\r?\n?$/u.test(source.slice(from, to)), 'Repair ambiguous template controls externally before clearing defaults.');
		return { from, to };
	});
	if (pair) removals.push({ from: info.from + pair.key.range[0], to: info.from + pair.value!.range[2] });
	let content = source; for (const range of removals.sort((a, b) => b.from - a.from)) content = content.slice(0, range.from) + content.slice(range.to);
	return content;
}

/** Exact marker translation survives assembly/transforms. There is no title match. */
export function instantiateHistoryTemplate(source: string, template: string, catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry, withoutDefaults = false) {
	if (withoutDefaults) {
		// Explicit one-note opt-out can discard unusable defaults/property choices.
		// It still refuses malformed ordinary YAML, live IDs and ambiguous controls.
		templateYaml(template); historyTemplateMarkers(template);
		const markers = historyTemplateMarkers(source), { info, pair } = templateYaml(source);
		const removals = markers.map(marker => ({ from: marker.from, to: marker.to }));
		if (pair) removals.push({ from: info.from + pair.key.range[0], to: info.from + pair.value!.range[2] });
		let content = source; for (const range of removals.sort((a, b) => b.from - a.from)) content = content.slice(0, range.from) + content.slice(range.to);
		return { content, rows: [], choices: new Map<string, boolean>() };
	}
	const original = readHistoryTemplate(template, catalog, registry), final = readHistoryTemplate(source, catalog, registry);
	requireHistory(JSON.stringify(final.defaults) === JSON.stringify(original.defaults) && final.markers.length === original.markers.length
		&& original.markers.every(marker => final.markers.some(next => next.id === marker.id)), 'Template controls changed during assembly; review the template.');
	const removals = final.markers.map(marker => ({ from: marker.from, to: marker.to }));
	const { info, pair } = templateYaml(source);
	if (pair) removals.push({ from: info.from + pair.key.range[0], to: info.from + pair.value!.range[2] });
	let content = source;
	for (const range of removals.sort((a, b) => b.from - a.from)) content = content.slice(0, range.from) + content.slice(range.to);
	// Translate offsets through known removals only, then create fresh live IDs via
	// the common inventory/operation. All template identities leave the output.
	const cleanRows = historyConfigurationOverview('note', content, null, catalog, registry).rows;
	const selected = new Map<string, boolean>();
	for (const row of final.rows.filter(row => row.historical)) {
		if (row.section) {
			const offset = row.section.headingFrom - removals.filter(range => range.to <= row.section!.headingFrom).reduce((sum, range) => sum + range.to - range.from, 0);
			const clean = cleanRows.find(row => row.section?.headingFrom === offset);
			requireHistory(clean?.section && clean.section.heading === row.section.heading, 'Template heading structure changed.'); selected.set(clean.key, true);
		} else { requireHistory(cleanRows.some(clean => clean.key === row.key && !clean.locked), 'Historical property changed during creation.'); selected.set(row.key, true); }
	}
	return { content, rows: cleanRows, choices: selected };
}
