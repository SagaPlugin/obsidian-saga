import { getFrontMatterInfo, parseYaml, TFile } from 'obsidian';
import { isMap, isScalar, parseDocument } from 'yaml';
import { configuredPathContains, type EffectiveLoreScope } from '../../core/projects';
import { LoreApplicabilityPreparation, type SafeLoreEdit } from '../lore-preparation';
import { assertOnlyPropertyChanged, frontmatterPropertyEnd } from '../../shared/frontmatter-property';
import { associatedPropertyText, associatedValueReading, type LoreAssociatedProperty } from './lore-associated-properties';
import { inspectTypeIdentities, migrateTypeIdentities, type LoreTypeCatalog } from './lore-type-identity';

export const SAGA_LORE_TYPE_PROPERTY = 'saga-type';

export function loreTypeValue(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ') : null;
}

export function loreTypeFromFrontmatter(frontmatter: unknown): string | null {
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return null;
	const record = frontmatter as Record<string, unknown>;
	const key = Object.keys(record).find(name => name.toLocaleLowerCase() === SAGA_LORE_TYPE_PROPERTY);
	return key ? loreTypeValue(record[key]) : null;
}

interface ScalarReading { value: string | null; supported: boolean; }

function loreTypeReading(value: unknown): ScalarReading { return { value: loreTypeValue(value), supported: value === null || value === undefined || typeof value === 'string' }; }

function parsedFrontmatter(content: string, property = SAGA_LORE_TYPE_PROPERTY,
	read: (value: unknown) => ScalarReading = loreTypeReading): { info: ReturnType<typeof getFrontMatterInfo>; value: string | null; present: boolean; supported: boolean } {
	const info = getFrontMatterInfo(content);
	if (!info.exists && /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content)) {
		throw new Error('Frontmatter opening has no valid closing delimiter.');
	}
	if (!info.exists) return { info, value: null, present: false, supported: true };
	const ast = parseDocument(info.frontmatter, { uniqueKeys: true });
	if (ast.errors.length || ast.contents && !isMap(ast.contents)) throw new Error('Frontmatter needs repair in Properties/YAML.');
	const pairs = isMap(ast.contents) ? ast.contents.items.filter(pair => isScalar(pair.key) && typeof pair.key.value === 'string'
		&& pair.key.value.toLocaleLowerCase() === property.toLocaleLowerCase()) : [];
	if (pairs.length > 1) throw new Error(`Multiple ${property} keys must be corrected in Properties first.`);
	if (pairs.some(pair => !isScalar(pair.value) || pair.value.anchor || pair.value.tag)) throw new Error(`${property} holds YAML Saga cannot edit; change it in Properties first.`);
	let parsed: unknown;
	try { parsed = parseYaml(info.frontmatter) ?? {}; }
	catch (error) {
		throw new Error(`Frontmatter cannot be parsed: ${error instanceof Error ? error.message : 'invalid YAML'}.`);
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('Frontmatter must be a YAML mapping.');
	}
	const record = parsed as Record<string, unknown>;
	const key = Object.keys(record).find(name => name.toLocaleLowerCase() === property);
	const reading = key === undefined ? { value: null, supported: true } : read(record[key]);
	return { info, value: reading.value, present: key !== undefined, supported: reading.supported };
}

export function loreTypeContentMatches(content: string, choice: string | null): boolean {
	try {
		const inspected = parsedFrontmatter(content);
		const expected = loreTypeValue(choice);
		return expected === null ? !inspected.present : inspected.value === expected;
	} catch { return false; }
}

function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'); }

interface ScalarEditOptions {
	/** Reads the current value; unsupported shapes are refused rather than overwritten. */
	read?: (value: unknown) => ScalarReading;
	/** Normalizes the requested value (null → invalid). */
	normalize?: (value: string) => string | null;
	/** Name used in messages. */
	label?: string;
}

/** Preserves unrelated YAML/body text and changes only the canonical Saga lore-type scalar. */
export function buildLoreTypeEdit(content: string, choice: string | null,
	expected?: { value: string | null }): SafeLoreEdit | null {
	return buildLoreScalarPropertyEdit(content, SAGA_LORE_TYPE_PROPERTY, choice, expected, { label: 'Lore type' });
}

/**
 * Preserves unrelated YAML/body text and changes only one top-level Saga scalar property: sets it to `choice`,
 * or removes it when `choice` is null. `expected` guards against an editor change since the control rendered.
 */
export function buildLoreScalarPropertyEdit(content: string, property: string, choice: string | null,
	expected?: { value: string | null }, options: ScalarEditOptions = {}): SafeLoreEdit | null {
	const label = options.label ?? property;
	const value = choice === null ? null : (options.normalize ?? loreTypeValue)(choice);
	if (choice !== null && value === null) throw new Error(`Choose a non-empty ${label.toLocaleLowerCase()}.`);
	const { info, value: current, supported } = parsedFrontmatter(content, property, options.read);
	if (!supported) throw new Error(`${property} holds a value Saga cannot edit; change it in Properties first.`);
	if (expected && current !== expected.value) {
		throw new Error(`${label} changed in the editor; review the current value and try again.`);
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const replacement = value ? `${property}: ${JSON.stringify(value)}${eol}` : '';
	if (!info.exists) {
		if (!replacement) return null;
		const edit = { from: 0, to: 0, text: `---${eol}${replacement}---${eol}` };
		return { edit, content: edit.text + content };
	}
	const raw = content.slice(info.from, info.to);
	const lines = raw.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
	const verify = (updated: string) => assertOnlyPropertyChanged(content, updated, replacement,
		name => name.toLocaleLowerCase() === property.toLocaleLowerCase(), property);
	const keyLine = new RegExp(`^${escapeRegExp(property)}\\s*:`, 'iu');
	let offset = 0;
	const starts: number[] = [];
	for (let index = 0; index < lines.length; index++) {
		if (keyLine.test(lines[index] ?? '')) starts.push(index);
	}
	if (starts.length > 1) throw new Error(`Multiple ${property} keys must be corrected in Properties first.`);
	if (current !== null && !starts.length) {
		throw new Error(`This ${property} key uses unsupported YAML syntax; edit it in Properties first.`);
	}
	if (starts.length) {
		const start = starts[0] ?? 0;
		for (let index = 0; index < start; index++) offset += lines[index]?.length ?? 0;
		const edit = { from: info.from + offset, to: info.from + frontmatterPropertyEnd(raw, offset, property), text: replacement };
		const updated = content.slice(0, edit.from) + edit.text + content.slice(edit.to);
		verify(updated);
		return updated === content ? null : { edit, content: updated };
	}
	if (!replacement) return null;
	const leading = raw && !raw.endsWith('\n') ? eol : '';
	const edit = { from: info.to, to: info.to, text: leading + replacement };
	const updated = content.slice(0, edit.from) + edit.text + content.slice(edit.to);
	verify(updated);
	return { edit, content: updated };
}

export class LoreTypeAssignment {
	constructor(private preparation: LoreApplicabilityPreparation, private catalog?: () => LoreTypeCatalog | null) {}
	private catalogGuard(): () => boolean {
		if (!this.catalog) return () => true;
		const current = this.catalog(); if (!current) throw new Error('No effective Lore catalog.');
		inspectTypeIdentities({ ...current, loreTypeIdentities: migrateTypeIdentities(current) });
		const snapshot = JSON.stringify(current); return () => JSON.stringify(this.catalog?.()) === snapshot;
	}

	async assign(file: TFile, choice: string | null, scope: EffectiveLoreScope,
		canProceed: () => boolean = () => true, expected?: { value: string | null }): Promise<boolean> {
		const catalogCurrent = this.catalogGuard();
		if (scope.status !== 'ready' || !scope.root || !configuredPathContains(scope.root, file.path)
			|| file.extension.toLocaleLowerCase() !== 'md') {
			throw new Error('This note is outside the active lore root.');
		}
		return this.preparation.editFile(file, source => buildLoreTypeEdit(source, choice, expected),
			() => canProceed() && catalogCurrent());
	}

	/** Sets or removes one associated property (`lore-associated-properties.ts`) through the same safe route. */
	async assignAssociated(file: TFile, property: LoreAssociatedProperty, choice: string | null, scope: EffectiveLoreScope,
		canProceed: () => boolean = () => true, expected?: { value: string | null }): Promise<boolean> {
		const catalogCurrent = this.catalogGuard();
		if (scope.status !== 'ready' || !scope.root || !configuredPathContains(scope.root, file.path)
			|| file.extension.toLocaleLowerCase() !== 'md') {
			throw new Error('This note is outside the active lore root.');
		}
		return this.preparation.editFile(file, source => buildLoreScalarPropertyEdit(source, property.key, choice, expected,
			{ read: associatedValueReading, normalize: associatedPropertyText, label: property.label }), () => canProceed() && catalogCurrent());
	}
}
