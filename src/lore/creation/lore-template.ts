import { parseYaml } from 'obsidian';
import { onlyYamlPropertiesChanged, type PropertyChange } from '../../shared/frontmatter-property';
import { SAGA_LORE_TYPE_PROPERTY, loreTypeValue } from '../types/lore-type';

/** Pure Stage 11 template parsing and assembly. No editor or manuscript writes. */
export type TemplatePropertyType = 'text' | 'date' | 'datetime' | 'list' | 'number' | 'checkbox' | 'tags' | 'unsupported';
export type TemplateFieldValue = string | number | boolean | string[];

export interface TemplateField {
	key: string;
	label: string;
	kind: 'heading' | 'frontmatter';
	propertyType: TemplatePropertyType;
	initialValue: TemplateFieldValue;
	editable: boolean;
	typeSource?: 'value' | 'name' | 'empty' | 'registry';
	unsupportedDescription?: string;
}

export interface ParsedLoreTemplate {
	content: string;
	preamble: string;
	fields: TemplateField[];
	warnings: string[];
	frontmatter: string | null;
	body: string;
}

export type TemplateFieldValues = Record<string, TemplateFieldValue>;

/** A Saga-owned Lore-type property chosen in Add lore; `null` removes the key. Written only when chosen. */
export interface LoreTypePropertyValue { key: string; value: string | number | null; }

const headingPattern = /^(#{1,6})\s+(.+?)\s*#*\s*$/u;
const templateControlLine = /^<!-- saga-history-template-section: template-section-[0-9a-f-]+ -->$/u;
const sagaOwnedProperties = new Set(['alias', 'aliases', 'saga-books', SAGA_LORE_TYPE_PROPERTY, 'saga-lore-history-template', 'saga-lore-history-id', 'saga-timeline-event-id', 'saga-scene-id']);
export const fieldKey = (value: string): string => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();

function cloneValue(value: TemplateFieldValue): TemplateFieldValue {
	return Array.isArray(value) ? [...value] : value;
}

export function retainMatchingTemplateFields(next: ParsedLoreTemplate | null, previous: Readonly<TemplateFieldValues>,
	previousTemplate?: ParsedLoreTemplate | null): TemplateFieldValues {
	const previousTypes = new Map((previousTemplate?.fields ?? []).map(field => [field.key, field.propertyType]));
	return Object.fromEntries((next?.fields ?? []).filter(field => field.editable).map(field => {
		const compatible = Object.prototype.hasOwnProperty.call(previous, field.key)
			&& (!previousTemplate || previousTypes.get(field.key) === field.propertyType);
		return [field.key, cloneValue(compatible ? previous[field.key]! : field.initialValue)];
	}));
}

export function chooseAssignedTemplate(paths: readonly string[], preferred: string | null): string | null {
	if (paths.length === 1) return paths[0] ?? null;
	return preferred && paths.includes(preferred) ? preferred : null;
}

function validDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
	const [year, month, day] = value.split('-').map(Number);
	const date = new Date(Date.UTC(year!, month! - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day;
}

function validDateTime(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/u.test(value)) return false;
	return !Number.isNaN(Date.parse(value));
}

function dateValue(value: Date): string {
	return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
}

export function inferTemplatePropertyType(name: string, value: unknown): TemplatePropertyType {
	if (fieldKey(name) === 'tags' && (value === null || Array.isArray(value))) return 'tags';
	if (value instanceof Date) return value.toISOString().slice(11) === '00:00:00.000Z' ? 'date' : 'datetime';
	if (typeof value === 'string') return validDateTime(value) ? 'datetime' : validDate(value) ? 'date' : 'text';
	if (typeof value === 'number' && Number.isFinite(value)) return 'number';
	if (typeof value === 'boolean') return 'checkbox';
	if (Array.isArray(value) && value.every(item => typeof item === 'string')) return 'list';
	if (value === null || value === undefined) return 'text';
	return 'unsupported';
}

function propertyField(name: string, value: unknown): TemplateField {
	const common = { key: `frontmatter:${fieldKey(name)}`, label: name, kind: 'frontmatter' as const };
	const propertyType = inferTemplatePropertyType(name, value);
	const typeSource = value === null || value === undefined ? (propertyType === 'tags' ? 'name' : 'empty') : 'value';
	if (value instanceof Date) return { ...common, propertyType, initialValue: propertyType === 'date' ? dateValue(value) : value.toISOString(), editable: true, typeSource };
	if (typeof value === 'string') {
		return { ...common, propertyType, initialValue: value, editable: true, typeSource };
	}
	if (typeof value === 'number' && Number.isFinite(value)) {
		return { ...common, propertyType, initialValue: value, editable: true, typeSource };
	}
	if (typeof value === 'boolean') {
		return { ...common, propertyType, initialValue: value, editable: true, typeSource };
	}
	if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
		return { ...common, propertyType, initialValue: [...value], editable: true, typeSource };
	}
	if (value === null || value === undefined) {
		return { ...common, propertyType, initialValue: propertyType === 'tags' ? [] : '', editable: true, typeSource };
	}
	const description = Array.isArray(value) ? 'list containing non-text values' : typeof value;
	return { ...common, propertyType: 'unsupported', initialValue: '', editable: false, unsupportedDescription: description };
}

export function templateFieldWithType(field: TemplateField, propertyType: TemplatePropertyType): TemplateField {
	if (field.kind !== 'frontmatter' || !field.editable || propertyType === 'unsupported') return field;
	let initialValue: TemplateFieldValue = field.initialValue;
	if (propertyType === 'list' || propertyType === 'tags') {
		initialValue = Array.isArray(initialValue) ? [...initialValue]
			: String(initialValue).trim() ? [String(initialValue)] : [];
	} else if (propertyType === 'number') {
		const number = typeof initialValue === 'number' ? initialValue
			: String(initialValue).trim() ? Number(initialValue) : Number.NaN;
		initialValue = Number.isFinite(number) ? number : Number.NaN;
	} else if (propertyType === 'checkbox') {
		initialValue = typeof initialValue === 'boolean' ? initialValue : String(initialValue).toLocaleLowerCase() === 'true';
	} else if (typeof initialValue !== 'string') {
		initialValue = Array.isArray(initialValue) ? initialValue.join(', ') : String(initialValue);
	}
	return { ...field, propertyType, initialValue };
}

export function parseLoreTemplate(content: string): ParsedLoreTemplate {
	const opening = /^---\r?\n/u.exec(content);
	const close = opening ? /^---\s*$/gmu : null;
	if (close && opening) close.lastIndex = opening[0].length;
	const match = close?.exec(content);
	const frontmatter = match ? content.slice(opening![0].length, match.index).replace(/\r?\n$/u, '') : null;
	const body = match ? content.slice(match.index + match[0].length).replace(/^\r?\n/u, '') : content;
	const fields: TemplateField[] = [];
	const warnings: string[] = [];
	const seen = new Set<string>();
	if (frontmatter !== null) {
		const yaml: unknown = parseYaml(frontmatter);
		if (yaml !== null && (typeof yaml !== 'object' || Array.isArray(yaml))) {
			throw new Error('Template frontmatter must be a YAML mapping.');
		}
		for (const [name, value] of Object.entries((yaml ?? {}) as Record<string, unknown>)) {
			if (sagaOwnedProperties.has(fieldKey(name))) continue;
			const field = propertyField(name, value);
			if (seen.has(field.key)) continue;
			fields.push(field);
			seen.add(field.key);
		}
	}
	const lines = body.split(/\r?\n/u);
	let fence = false;
	let first = lines.length;
	for (let i = 0; i < lines.length; i++) {
		if (/^\s*(```|~~~)/u.test(lines[i]!)) { fence = !fence; continue; }
		const heading = fence ? null : headingPattern.exec(lines[i]!);
		if (!heading) continue;
		first = Math.min(first, i);
		const key = `heading:${fieldKey(heading[2]!)}`;
		if (seen.has(key)) { warnings.push(`Repeated heading “${heading[2]}”: only its first occurrence receives entered text.`); continue; }
		fields.push({ key, label: heading[2]!, kind: 'heading', propertyType: 'text', initialValue: '', editable: true, typeSource: 'value' });
		seen.add(key);
	}
	const preambleEnd = first > 0 && templateControlLine.test(lines[first - 1]!) ? first - 1 : first;
	return { content, frontmatter, body, preamble: lines.slice(0, preambleEnd).join('\n'), fields, warnings };
}

function yamlList(name: string, values: readonly string[]): string[] {
	return values.length ? [`${name}:`, ...values.map(value => `  - ${JSON.stringify(value)}`)] : [`${name}: []`];
}

function propertyName(line: string): string | null {
	if (/^\s|^#/u.test(line)) return null;
	const match = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^:]+?):(?:\s|$)/u.exec(line);
	if (!match) return null;
	const raw = match[1]!.trim();
	try {
		if (raw.startsWith('"')) return JSON.parse(raw) as string;
	} catch { return null; }
	if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/gu, "'");
	return raw;
}

/**
 * The line just past the value of the property on `lines[index]`: indented lines, `- item` lines at the margin
 * below a bare key, and blank lines followed by more of either. Any other layout (a comment at the margin between
 * items, a bracket closed at the margin) stops here and fails the check in `verifiedTemplate`.
 */
function propertyEnd(lines: readonly string[], index: number): number {
	const key = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^:]+?):(?:\s|$)/u.exec(lines[index]!);
	const bare = !!key && /^\s*(?:#.*)?$/u.test(lines[index]!.slice(key[0].length));
	const continues = (line: string): boolean => /^\s+\S/u.test(line) || bare && /^-(?:\s|$)/u.test(line);
	let end = index + 1;
	while (end < lines.length) {
		if (continues(lines[end]!)) { end++; continue; }
		if (!lines[end]!.trim()) {
			let next = end + 1;
			while (next < lines.length && !lines[next]!.trim()) next++;
			if (next < lines.length && continues(lines[next]!)) { end++; continue; }
		}
		break;
	}
	return end;
}

/** One property the assembler filled in, and the template's YAML lines after it. */
interface TemplateChange extends PropertyChange { name: string; lines: readonly string[]; }

/**
 * The filled-in YAML must parse as the template's with only these changes, in order; anything else is refused
 * before a note exists, naming the first change whose result is already wrong. Both sides keep the last line
 * ending, as the template and the new note hold it before `---`: a final block scalar's value includes it.
 */
function verifiedTemplate(original: readonly string[], changes: readonly TemplateChange[]): void {
	const yaml = (lines: readonly string[]): string => `${lines.join('\n')}\n`, before = yaml(original);
	const last = changes[changes.length - 1];
	if (!last || onlyYamlPropertiesChanged(before, yaml(last.lines), changes)) return;
	const failed = changes.find((change, index) => !onlyYamlPropertiesChanged(before, yaml(change.lines), changes.slice(0, index + 1))) ?? last;
	throw new Error(`The template's ${failed.name} property uses YAML that can't be filled in safely. Edit it in the template; no note was created.`);
}

function replaceProperty(lines: readonly string[], name: string, replacement: readonly string[]): string[] {
	const index = lines.findIndex(line => propertyName(line) === name);
	if (index < 0) return [...lines, ...replacement];
	return [...lines.slice(0, index), ...replacement, ...lines.slice(propertyEnd(lines, index))];
}

function replaceSagaOwnedProperty(lines: readonly string[], name: string, replacement: readonly string[]): string[] {
	const wanted = fieldKey(name);
	const blocks: Array<{ start: number; end: number }> = [];
	for (let index = 0; index < lines.length; index++) {
		const property = propertyName(lines[index]!);
		if (property === null || fieldKey(property) !== wanted) continue;
		const end = propertyEnd(lines, index);
		blocks.push({ start: index, end });
		index = end - 1;
	}
	if (!blocks.length) return [...lines, ...replacement];
	const first = blocks[0]!.start;
	const starts = new Map(blocks.map(block => [block.start, block.end]));
	const result: string[] = [];
	for (let index = 0; index < lines.length;) {
		if (index === first) result.push(...replacement);
		const end = starts.get(index);
		if (end !== undefined) index = end;
		else result.push(lines[index++]!);
	}
	return result;
}

function equalValue(left: TemplateFieldValue, right: TemplateFieldValue): boolean {
	return Array.isArray(left) && Array.isArray(right)
		? left.length === right.length && left.every((value, index) => value === right[index])
		: left === right;
}

function yamlProperty(field: TemplateField, value: TemplateFieldValue, propertyType: TemplatePropertyType): string[] {
	if (propertyType === 'list' || propertyType === 'tags') return yamlList(field.label, value as string[]);
	if ((propertyType === 'number' && typeof value === 'number' && Number.isNaN(value))
		|| ((propertyType === 'date' || propertyType === 'datetime') && typeof value === 'string' && !value.trim())) {
		return [`${field.label}:`];
	}
	if (propertyType === 'number' || propertyType === 'checkbox' || propertyType === 'date' || propertyType === 'datetime') {
		return [`${field.label}: ${String(value)}`];
	}
	return [`${field.label}: ${JSON.stringify(value)}`];
}

export function validateTemplateFieldValues(parsed: ParsedLoreTemplate | null,
	entered: Readonly<TemplateFieldValues>): string[] {
	const errors: string[] = [];
	for (const field of parsed?.fields ?? []) {
		if (!field.editable || field.kind !== 'frontmatter') continue;
		const value = entered[field.key] ?? field.initialValue;
		const propertyType = field.propertyType;
		if (propertyType === 'date' && (typeof value !== 'string' || (!!value.trim() && !validDate(value)))) {
			errors.push(`${field.label} must be a valid date.`);
		} else if (propertyType === 'datetime' && (typeof value !== 'string' || (!!value.trim() && !validDateTime(value)))) {
			errors.push(`${field.label} must be a valid date and time.`);
		} else if (propertyType === 'number' && (typeof value !== 'number' || (!Number.isFinite(value) && !Number.isNaN(value)))) {
			errors.push(`${field.label} must be a valid number.`);
		} else if ((propertyType === 'list' || propertyType === 'tags') && (!Array.isArray(value) || value.some(item => typeof item !== 'string'))) {
			errors.push(`${field.label} must contain text list entries.`);
		} else if (propertyType === 'checkbox' && typeof value !== 'boolean') {
			errors.push(`${field.label} must be checked or unchecked.`);
		} else if (propertyType === 'text' && typeof value !== 'string') {
			errors.push(`${field.label} must be text.`);
		}
	}
	return errors;
}

export function assembleLoreNote(parsed: ParsedLoreTemplate | null, entered: Readonly<TemplateFieldValues>,
	aliases: readonly string[], bookValues: readonly string[], loreType: string | null = null,
	typeProperties: readonly LoreTypePropertyValue[] = []): string {
	const errors = validateTemplateFieldValues(parsed, entered);
	if (errors.length) throw new Error(errors[0]);
	const original = parsed?.frontmatter?.split(/\r?\n/u) ?? [];
	let yaml = original;
	const changes: TemplateChange[] = [];
	// A Saga-owned property replaces every spelling of its key; any other replaces its exact key.
	const fill = (name: string, replacement: string[], sagaOwned = false): void => {
		yaml = (sagaOwned ? replaceSagaOwnedProperty : replaceProperty)(yaml, name, replacement);
		const wanted = fieldKey(name);
		changes.push({ name, lines: yaml, replacement: replacement.join('\n'),
			isProperty: sagaOwned ? key => fieldKey(key) === wanted : key => key === name });
	};
	for (const field of parsed?.fields ?? []) {
		if (field.kind !== 'frontmatter' || !field.editable || !Object.prototype.hasOwnProperty.call(entered, field.key)) continue;
		const value = entered[field.key]!;
		const propertyType = field.propertyType;
		if (field.typeSource === 'registry' || !equalValue(value, field.initialValue)) {
			fill(field.label, yamlProperty(field, value, propertyType));
		}
	}
	fill('saga-books', yamlList('saga-books', bookValues));
	const normalizedLoreType = loreTypeValue(loreType);
	fill(SAGA_LORE_TYPE_PROPERTY, normalizedLoreType ? [`${SAGA_LORE_TYPE_PROPERTY}: ${JSON.stringify(normalizedLoreType)}`] : [], true);
	// Chosen type properties replace any template value for the same key (case-insensitively, without duplicates).
	for (const property of typeProperties)
		fill(property.key, property.value === null ? [] : [`${property.key}: ${JSON.stringify(property.value)}`], true);
	if (aliases.length) fill('aliases', yamlList('aliases', aliases));
	verifiedTemplate(original, changes);
	const frontmatter = `---\n${yaml.join('\n')}\n---\n`;
	if (!parsed) return frontmatter;
	const lines = parsed.body.split(/\r?\n/u);
	const firstHeadings = new Map<string, number>();
	let fence = false;
	for (let i = 0; i < lines.length; i++) {
		if (/^\s*(```|~~~)/u.test(lines[i]!)) { fence = !fence; continue; }
		const heading = fence ? null : headingPattern.exec(lines[i]!);
		if (heading) { const key = `heading:${fieldKey(heading[2]!)}`; if (!firstHeadings.has(key)) firstHeadings.set(key, i); }
	}
	const additions = [...firstHeadings].flatMap(([key, index]) => {
		const value = entered[key];
		return typeof value === 'string' && value.trim() ? [{ index, value: value.trim() }] : [];
	});
	for (const { index, value } of additions.sort((a, b) => b.index - a.index)) {
		let end = index + 1;
		while (end < lines.length && !headingPattern.test(lines[end]!)) end++;
		// A template control belongs to its following heading, never the preceding
		// field's prose. Preserve the legacy insertion rule for unmarked templates.
		if (end > index + 1 && templateControlLine.test(lines[end - 1]!)) end--;
		let insert = index + 1;
		for (let line = index + 1; line < end; line++) if (lines[line]!.trim()) insert = line + 1;
		lines.splice(insert, 0, value);
	}
	return frontmatter + lines.join('\n');
}
