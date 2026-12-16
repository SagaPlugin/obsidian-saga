import { getFrontMatterInfo, TFile, type App } from 'obsidian';
import { isMap, isScalar, parseDocument } from 'yaml';
import { configuredPathContains, type EffectiveLoreScope } from '../../core/projects';
import { loreTypeFromFrontmatter } from '../../lore/types/lore-type';
import { resolveLoreType, type LoreTypeCatalog } from '../../lore/types/lore-type-identity';
import { LoreApplicabilityPreparation, type SafeLoreEdit } from '../../lore/lore-preparation';
import { assertOnlyPropertyChanged } from '../../shared/frontmatter-property';

export const LOCATION_KINDS = ['World', 'Continent', 'Country', 'Region', 'City', 'Village', 'Natural feature', 'Site'] as const;
export type GeographyField = 'kind' | 'parent' | 'population';
export const GEOGRAPHY_KEYS = { kind: 'saga-location-kind', parent: 'saga-location-parent', population: 'saga-location-population' } as const;
export interface GeographyReading { state: 'unset' | 'valid' | 'invalid'; value: string | number | null; token: string; editable: boolean; message?: string; }
export type GeographyReadings = Readonly<Record<GeographyField, Readonly<GeographyReading>>>;

function frontmatter(content: string) {
	const info = getFrontMatterInfo(content);
	if (!info.exists && /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content)) throw new Error('Frontmatter has no closing delimiter.');
	const doc = parseDocument(info.exists ? content.slice(info.from, info.to) : '', { uniqueKeys: true });
	if (doc.errors.length) throw new Error(`Frontmatter needs repair: ${doc.errors[0]?.message ?? 'invalid YAML'}`);
	if (doc.contents && !isMap(doc.contents)) throw new Error('Frontmatter must be a mapping.');
	return { info, doc };
}

export function geographyValueValid(field: GeographyField, value: unknown): value is string | number {
	if (field === 'population') return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
	if (field === 'kind') return typeof value === 'string' && (LOCATION_KINDS as readonly string[]).includes(value);
	return typeof value === 'string' && /^\[\[[^\]|#\r\n[]+\]\]$/u.test(value) && !!value.slice(2, -2).trim();
}

export function readGeographyField(content: string, field: GeographyField): GeographyReading {
	return readField(content, field, frontmatter(content));
}
/** All field/token/refusal semantics are shared with single-field reads, using one YAML AST. */
export function readGeographyFields(content: string): GeographyReadings {
	const parsed = frontmatter(content);
	return Object.freeze({ kind: Object.freeze(readField(content, 'kind', parsed)), parent: Object.freeze(readField(content, 'parent', parsed)), population: Object.freeze(readField(content, 'population', parsed)) });
}
function readField(content: string, field: GeographyField, { doc, info }: ReturnType<typeof frontmatter>): GeographyReading {
	const key = GEOGRAPHY_KEYS[field];
	const pairs = isMap(doc.contents) ? doc.contents.items.filter(pair => isScalar(pair.key) && typeof pair.key.value === 'string'
		&& pair.key.value.toLocaleLowerCase() === key) : [];
	if (!pairs.length) return { state: 'unset', value: null, token: '', editable: true };
	const pair = pairs[0]!;
	const canonical = pairs.length === 1 && isScalar(pair.key) && pair.key.value === key;
	const scalar = isScalar(pair.value), value: unknown = isScalar(pair.value) ? pair.value.value : null;
	const token = JSON.stringify(pairs.map(item => isScalar(item.key) && item.key.range && item.value?.range
		? content.slice(info.from + item.key.range[0], info.from + item.value.range[2]) : String(item)));
	const valid = canonical && scalar && geographyValueValid(field, value);
	return { state: valid ? 'valid' : 'invalid', value: typeof value === 'string' || typeof value === 'number' ? value : null,
		token, editable: canonical && scalar, ...(!valid ? { message: `${key} needs correction${canonical && scalar ? '' : ' in native Properties/YAML'}.` } : {}) };
}

/** Field-specific AST validation, with one textual replacement and no round-trip of other YAML. */
export function buildGeographyEdit(content: string, field: GeographyField, value: string | number | null, expectedToken?: string): SafeLoreEdit | null {
	const reading = readGeographyField(content, field), { info, doc } = frontmatter(content), key = GEOGRAPHY_KEYS[field];
	if (!reading.editable) throw new Error(reading.message);
	if (expectedToken !== undefined && expectedToken !== reading.token) throw new Error('Geography changed since this control rendered. Review and retry.');
	if (value !== null && !geographyValueValid(field, value)) throw new Error(`Invalid ${field}.`);
	if ((reading.state === 'unset' && value === null) || (reading.state === 'valid' && reading.value === value)) return null;
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const replacement = value === null ? '' : `${key}: ${JSON.stringify(value)}${eol}`;
	let from = info.to, to = info.to, text = replacement, added = info.exists;
	if (!info.exists) { from = 0; to = 0; text = replacement ? `---${eol}${replacement}---${eol}` : ''; }
	else if (isMap(doc.contents)) {
		const pair = doc.contents.items.find(item => isScalar(item.key) && item.key.value === key);
		if (pair) {
			added = false;
			if (!isScalar(pair.key) || !pair.key.range || !isScalar(pair.value) || !pair.value.range) throw new Error('Edit this YAML syntax in Properties first.');
			from = info.from + pair.key.range[0]; to = info.from + pair.value.range[2];
			if (content[from - 1] !== '\n' || !content.slice(info.from + pair.key.range[1], info.from + pair.value.range[0]).trimStart().startsWith(':')) throw new Error('Edit this YAML key syntax in Properties first.');
			if (content[to - 1] !== '\n') text = replacement.trimEnd();
		}
	}
	const updated = content.slice(0, from) + text + content.slice(to);
	// A property added at the margin is invalid YAML below a flow or indented mapping.
	if (added) assertOnlyPropertyChanged(content, updated, text, name => name === key, key);
	return updated === content ? null : { content: updated, edit: { from, to, text } };
}

export function geographyType(content: string): string | null { return loreTypeFromFrontmatter(frontmatter(content).doc.toJS()); }

export class GeographyService {
	constructor(private app: App, private preparation: LoreApplicabilityPreparation,
		private current: () => { scope: EffectiveLoreScope; catalog: LoreTypeCatalog | null }) {}

	async eligible(file: TFile): Promise<void> {
		const { scope, catalog } = this.current();
		if (scope.status !== 'ready' || !scope.root || !configuredPathContains(scope.root, file.path)) throw new Error('This note is outside the ready effective Lore root.');
		const result = resolveLoreType(catalog, geographyType(await this.preparation.readAuthoritative(file)));
		if (result.status !== 'eligible') throw new Error(result.message ?? 'This note is not Location Lore.');
	}

	async validateParent(file: TFile, link: string, guards?: (() => boolean)[]): Promise<TFile> {
		if (!geographyValueValid('parent', link)) throw new Error('Choose one full Location wikilink.');
		const seen = new Set([file.path]);
		let source = file, targetLink: string | null = link, parent: TFile | null = null;
		while (targetLink) {
			const target = this.app.metadataCache.getFirstLinkpathDest(targetLink.slice(2, -2), source.path);
			if (!(target instanceof TFile) || target.extension !== 'md') throw new Error('The parent chain is unresolved. Repair its links first.');
			if (seen.has(target.path)) throw new Error('A Location cannot parent itself or create a parent cycle.');
			seen.add(target.path); await this.eligible(target);
			parent ??= target;
			const content = await this.preparation.readAuthoritative(target);
			guards?.push(this.preparation.guardAuthoritative(target, content));
			const reading = readGeographyField(content, 'parent');
			if (reading.state === 'invalid') throw new Error('The parent chain needs repair.');
			targetLink = reading.value as string | null; source = target;
		}
		return parent!;
	}

	parentLink(parent: TFile, source: TFile): string { return `[[${this.app.metadataCache.fileToLinktext(parent, source.path, true)}]]`; }

	async assign(file: TFile, field: GeographyField, value: string | number | null, token: string, canProceed: () => boolean = () => true): Promise<boolean> {
		const before = this.current(); await this.eligible(file);
		const guards: (() => boolean)[] = [];
		if (field === 'parent' && value !== null) await this.validateParent(file, String(value), guards);
		const current = () => {
			const now = this.current();
			return canProceed() && now.scope.status === 'ready' && now.scope.root === before.scope.root && now.scope.projectId === before.scope.projectId
				&& JSON.stringify(now.catalog) === JSON.stringify(before.catalog) && this.app.vault.getAbstractFileByPath(file.path) === file && guards.every(guard => guard());
		};
		return this.preparation.editFile(file, content => {
			if (resolveLoreType(this.current().catalog, geographyType(content)).status !== 'eligible') throw new Error('The Lore type changed.');
			return buildGeographyEdit(content, field, value, token);
		}, current);
	}
}
