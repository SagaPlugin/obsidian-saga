// Editorial style sheets: durable author conventions, terminology rules and exceptions, stored as owner records in
// settings (`editorialStyleSheets`) like Narrative lens presets: `owner: { kind: 'project' | 'series', id }`. A
// standalone project owns one record; a Series record is inherited live by its member books, which may override a
// Series rule (replace / disable / explicit allow) without changing other books (D10). Records are validated strictly
// and never repaired: a malformed or duplicated record is ignored and reported, and cannot be edited until it is fixed.
// Pure: no Obsidian access. Analysis reads the resolved `EffectiveStyle`; nothing here changes prose.
import type { DialogueQuotes } from './analysis-rules';

export type StyleOwnerKind = 'project' | 'series';
export interface StyleOwner { kind: StyleOwnerKind; id: string }
export interface StyleScope { projectId: string; seriesId: string | null }

export type ConventionKey = 'spelling' | 'titles' | 'numbers' | 'quotes' | 'quoteForm' | 'apostrophes' | 'ellipsis' | 'dash' | 'oxfordComma';
export type ConventionValue = string | number;
/** A set value, or (member projects only) an explicit local allowance that switches an inherited convention off. */
export type ConventionEntry = { value: ConventionValue } | { allow: true };

export interface StyleTermBody { preferred: string; variants: string[]; matchCase: boolean; note?: string }
export interface StyleTerm extends StyleTermBody { id: string }
/**
 * Permitted forms, optionally limited to sentences containing `context`. With `distinctFrom`, the forms are a different
 * name from that one (two Lore names such as Billy and Milly): only that near-miss pairing stops being reported.
 */
export interface StyleExceptionBody { forms: string[]; matchCase: boolean; context?: string; distinctFrom?: string; note?: string }
export interface StyleException extends StyleExceptionBody { id: string }
/** A member project's override of one Series term or exception, by its stable ID. */
export type StyleOverride = { ruleId: string; action: 'disable' } | { ruleId: string; action: 'replace'; term: StyleTermBody };

export interface StyleSheetRecord {
	id: string;
	owner: StyleOwner;
	conventions: Partial<Record<ConventionKey, ConventionEntry>>;
	terms: StyleTerm[];
	exceptions: StyleException[];
	overrides: StyleOverride[];
	/** Character style sheets of this owner (optional; absent on older data). */
	characters?: CharacterStyleSheet[];
}

// ---------------------------------------------------------------------------------------------------------
// Character style sheets: one character's voice rules, inside its owner's record. A rule applies to the character's
// voice (narration of scenes whose POV is the character, and dialogue attributed to them), or only to one of the two.

/** Where a character rule applies; absent means the whole voice. */
export type VoiceScope = 'narration' | 'dialogue';
/** The conventions a character sheet may set (CS-03); punctuation stays project and Series house style. */
export type VoiceConventionKey = 'spelling' | 'titles' | 'numbers';
export const VOICE_CONVENTIONS: readonly VoiceConventionKey[] = ['spelling', 'titles', 'numbers'];
/** A value or `allow` (no check in this voice), optionally limited to narration or dialogue. */
export type VoiceConventionEntry = ConventionEntry & { scope?: VoiceScope };
export interface CharacterTermBody extends StyleTermBody { scope?: VoiceScope }
export interface CharacterTerm extends CharacterTermBody { id: string }
export interface CharacterExceptionBody extends StyleExceptionBody { scope?: VoiceScope }
export interface CharacterException extends CharacterExceptionBody { id: string }
/** Forms the character never uses (CS-04): reported in their voice, with no preferred form and no replacement. */
export interface StyleAvoidBody { forms: string[]; matchCase: boolean; scope?: VoiceScope; note?: string }
export interface StyleAvoid extends StyleAvoidBody { id: string }
/** A member project's override of one rule of the Series sheet for the same character, by its stable ID. */
export type CharacterOverride =
	| { ruleId: string; action: 'disable' }
	| { ruleId: string; action: 'replace'; term: CharacterTermBody }
	| { ruleId: string; action: 'replace'; avoid: StyleAvoidBody };

export interface CharacterStyleSheet {
	id: string;
	/** Vault path of the character's note; renames and moves keep it current. */
	character: string;
	conventions: Partial<Record<VoiceConventionKey, VoiceConventionEntry>>;
	terms: CharacterTerm[];
	avoid: StyleAvoid[];
	exceptions: CharacterException[];
	overrides: CharacterOverride[];
	/** Reference only. */
	note?: string;
}

export interface ConventionDefinition {
	key: ConventionKey;
	section: 'general' | 'punctuation';
	label: string;
	/** Checked automatically, or recorded for reference only (D10). */
	checked: boolean;
	options?: readonly { id: string; label: string }[];
	/** A whole-number convention (numbers below N). */
	range?: { min: number; max: number };
	help: string;
}

export const CONVENTIONS: readonly ConventionDefinition[] = [
	{ key: 'spelling', section: 'general', label: 'Spelling', checked: true,
		options: [{ id: 'british', label: 'British' }, { id: 'american', label: 'American' }],
		help: 'Checks the built-in British/American pairs (colour/color, centre/center, travelled/traveled…). With British, -ize forms are accepted (Oxford spelling) but -ise and -ize mixed in one manuscript are still reported.' },
	{ key: 'titles', section: 'general', label: 'Titles without a name', checked: true,
		options: [{ id: 'capitalized', label: 'Capitalized (the King)' }, { id: 'lowercase', label: 'Lower case (the king)' }],
		help: 'Built-in titles (king, queen, captain, lord…) used on their own in a sentence. A title before a name (King Arthur), a sentence opening and all-caps text are never checked.' },
	{ key: 'numbers', section: 'general', label: 'Spell out numbers below', checked: true, range: { min: 2, max: 101 },
		help: 'Whole numbers below this value are spelled out (seven), others are digits (12). Only plain numbers are checked: times, decimals, ordinals, ranges and numbers beside letters or symbols are left alone, and number words are recognized up to ninety-nine.' },
	{ key: 'quotes', section: 'punctuation', label: 'Dialogue quotation marks', checked: true,
		options: [{ id: 'double', label: 'Double (“…”)' }, { id: 'single', label: 'Single (‘…’)' }],
		help: 'Single quotes make every dialogue measure, highlight, report, Echo filter and Find region use single-quoted dialogue. Passages in the other style that are not quoted inside dialogue are reported.' },
	{ key: 'quoteForm', section: 'punctuation', label: 'Quotation mark form', checked: true,
		options: [{ id: 'curly', label: 'Curly (“ ”)' }, { id: 'straight', label: 'Straight (" ")' }],
		help: 'Checks double quotation marks and the marks around recognized single-quoted dialogue.' },
	{ key: 'apostrophes', section: 'punctuation', label: 'Apostrophes', checked: true,
		options: [{ id: 'curly', label: 'Curly (don’t)' }, { id: 'straight', label: "Straight (don't)" }],
		help: 'Checks apostrophes between two letters. Leading or trailing apostrophes (’tis, the boys’) are ambiguous with quotation marks and are not checked.' },
	{ key: 'ellipsis', section: 'punctuation', label: 'Ellipsis', checked: true,
		options: [{ id: 'character', label: 'Character (…)' }, { id: 'periods', label: 'Three periods (...)' }, { id: 'spaced', label: 'Spaced periods (. . .)' }],
		help: 'Typing ... still produces … in the manuscript; Consistency reports the forms that differ from this convention.' },
	{ key: 'dash', section: 'punctuation', label: 'Dashes', checked: true,
		options: [{ id: 'em-closed', label: 'Closed em dash (word—word)' }, { id: 'em-spaced', label: 'Spaced em dash (word — word)' }, { id: 'en-spaced', label: 'Spaced en dash (word – word)' }],
		help: 'Checks dashes between two words or numbers, and double hyphens (--). Dashes at a line edge or beside quotation marks, and closed en dashes in ranges (1990–1995), are not checked.' },
	{ key: 'oxfordComma', section: 'punctuation', label: 'Serial (Oxford) comma', checked: false,
		options: [{ id: 'use', label: 'Use' }, { id: 'omit', label: 'Omit' }],
		help: 'Recorded for reference only: a list’s structure cannot be recognized reliably from punctuation, so it is not checked.' },
];
const CONVENTION_KEYS = new Set<string>(CONVENTIONS.map(definition => definition.key));
export const conventionDefinition = (key: ConventionKey): ConventionDefinition => CONVENTIONS.find(definition => definition.key === key)!;

// ---------------------------------------------------------------------------------------------------------
// Validation (strict; never repairs)

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value === value.trim() && !/[\r\n]/u.test(value);
const isOptionalText = (value: unknown): boolean => value === undefined || typeof value === 'string';

/** The comparison key of a form: exact with Match case, otherwise case- and apostrophe-insensitive. */
export function formKey(form: string, matchCase: boolean): string {
	const normal = form.normalize('NFKC').replace(/’/gu, "'").replace(/\s+/gu, ' ').trim();
	return matchCase ? normal : normal.toLocaleLowerCase();
}

function conventionValueValid(key: ConventionKey, value: unknown): value is ConventionValue {
	const definition = conventionDefinition(key);
	if (definition.range) return typeof value === 'number' && Number.isInteger(value) && value >= definition.range.min && value <= definition.range.max;
	return typeof value === 'string' && !!definition.options?.some(option => option.id === value);
}

function termBodyValid(value: unknown): value is StyleTermBody {
	return isRecord(value) && isText(value.preferred) && Array.isArray(value.variants) && value.variants.every(isText)
		&& typeof value.matchCase === 'boolean' && isOptionalText(value.note);
}

function exceptionValid(value: unknown): value is StyleException {
	return isRecord(value) && isText(value.id) && Array.isArray(value.forms) && value.forms.length > 0 && value.forms.every(isText)
		&& typeof value.matchCase === 'boolean' && isOptionalText(value.context) && isOptionalText(value.note)
		&& (value.distinctFrom === undefined || isText(value.distinctFrom));
}

/** Why a record is malformed, or null. Contradictory stored rules count as malformed (they are refused when edited). */
export function recordProblem(value: unknown): string | null {
	if (!isRecord(value) || !isText(value.id) || !isRecord(value.owner)) return 'it is not a style sheet record';
	const owner = value.owner;
	if ((owner.kind !== 'project' && owner.kind !== 'series') || !isText(owner.id)) return 'its owner is invalid';
	if (!isRecord(value.conventions)) return 'its conventions are invalid';
	for (const [key, entry] of Object.entries(value.conventions)) {
		if (!CONVENTION_KEYS.has(key) || !isRecord(entry)) return `the convention “${key}” is invalid`;
		const allowed = entry.allow === true && Object.keys(entry).length === 1 && owner.kind === 'project';
		if (!allowed && !conventionValueValid(key as ConventionKey, entry.value)) return `the convention “${key}” has an invalid value`;
	}
	if (!Array.isArray(value.terms) || !value.terms.every(term => isRecord(term) && isText(term.id) && termBodyValid(term))) return 'a terminology rule is invalid';
	if (!Array.isArray(value.exceptions) || !value.exceptions.every(exceptionValid)) return 'an exception is invalid';
	if (!Array.isArray(value.overrides) || !value.overrides.every(override => isRecord(override) && isText(override.ruleId)
		&& (override.action === 'disable' || (override.action === 'replace' && termBodyValid(override.term))))) return 'an override is invalid';
	if (owner.kind === 'series' && value.overrides.length) return 'a Series style sheet cannot override rules';
	const characters = value.characters;
	if (characters !== undefined && !Array.isArray(characters)) return 'its character style sheets are invalid';
	for (const sheet of characters ?? []) {
		const problem = characterSheetProblem(sheet, owner.kind);
		if (problem) return problem;
	}
	const sheets = (characters ?? []) as CharacterStyleSheet[];
	if (new Set(sheets.map(sheet => sheet.character)).size !== sheets.length) return 'one character has two style sheets';
	const ids = [...(value.terms as { id: string }[]), ...(value.exceptions as { id: string }[]),
		...sheets.flatMap(sheet => [sheet, ...sheet.terms, ...sheet.avoid, ...sheet.exceptions])].map(rule => rule.id);
	if (new Set(ids).size !== ids.length) return 'two rules share an ID';
	const overridden = value.overrides.map(override => (override as StyleOverride).ruleId);
	if (new Set(overridden).size !== overridden.length) return 'a Series rule is overridden twice';
	const general = contradiction(value.terms as StyleTermBody[]);
	if (general) return general;
	for (const sheet of sheets) {
		const problem = characterContradiction(sheet);
		if (problem) return problem;
	}
	return null;
}

const isVoiceScope = (value: unknown): boolean => value === undefined || value === 'narration' || value === 'dialogue';
const VOICE_KEYS = new Set<string>(VOICE_CONVENTIONS);

function avoidBodyValid(value: unknown): value is StyleAvoidBody {
	return isRecord(value) && Array.isArray(value.forms) && value.forms.length > 0 && value.forms.every(isText)
		&& typeof value.matchCase === 'boolean' && isVoiceScope(value.scope) && isOptionalText(value.note);
}

/** Why one character sheet is malformed, or null (the record holding it is then malformed). */
function characterSheetProblem(value: unknown, ownerKind: StyleOwnerKind): string | null {
	if (!isRecord(value) || !isText(value.id) || !isText(value.character)) return 'a character style sheet is invalid';
	const label = `the character style sheet for “${value.character}”`;
	if (!isRecord(value.conventions)) return `${label} has invalid conventions`;
	for (const [key, entry] of Object.entries(value.conventions)) {
		if (!VOICE_KEYS.has(key) || !isRecord(entry) || !isVoiceScope(entry.scope)) return `${label} has an invalid convention “${key}”`;
		// Exactly a value or Any, and optionally a scope: an entry holding both would be ambiguous.
		const extra = Object.keys(entry).filter(name => name !== 'scope');
		const allowed = entry.allow === true && extra.length === 1;
		const valued = extra.length === 1 && extra[0] === 'value' && conventionValueValid(key as ConventionKey, entry.value);
		if (!allowed && !valued) return `${label} has an invalid value for “${key}”`;
	}
	if (!Array.isArray(value.terms) || !value.terms.every(term => isRecord(term) && isText(term.id) && termBodyValid(term) && isVoiceScope(term.scope))) return `${label} has an invalid terminology rule`;
	if (!Array.isArray(value.avoid) || !value.avoid.every(rule => isRecord(rule) && isText(rule.id) && avoidBodyValid(rule))) return `${label} has an invalid Avoid rule`;
	if (!Array.isArray(value.exceptions) || !value.exceptions.every(exception => exceptionValid(exception) && isVoiceScope((exception as { scope?: unknown }).scope))) return `${label} has an invalid exception`;
	if (!Array.isArray(value.overrides) || !value.overrides.every(override => isRecord(override) && isText(override.ruleId)
		&& (override.action === 'disable' || (override.action === 'replace'
			&& ((override.term !== undefined && override.avoid === undefined && termBodyValid(override.term) && isVoiceScope((override.term as { scope?: unknown }).scope))
				|| (override.avoid !== undefined && override.term === undefined && avoidBodyValid(override.avoid))))))) return `${label} has an invalid override`;
	if (ownerKind === 'series' && value.overrides.length) return 'a Series style sheet cannot override rules';
	const overridden = value.overrides.map(override => (override as CharacterOverride).ruleId);
	if (new Set(overridden).size !== overridden.length) return `${label} overrides a Series rule twice`;
	if (!isOptionalText(value.note)) return `${label} has an invalid note`;
	return null;
}

/** The first contradiction within one character sheet: its terms, its avoided forms, and avoided forms it also prefers or permits. */
export function characterContradiction(sheet: Pick<CharacterStyleSheet, 'terms' | 'avoid' | 'exceptions'>): string | null {
	const terms = contradiction(sheet.terms);
	if (terms) return terms;
	const avoided = new Map<string, string>();
	for (const rule of sheet.avoid) for (const form of rule.forms) {
		const key = formKey(form, false);
		if (avoided.has(key)) return `“${form}” is avoided twice.`;
		avoided.set(key, form);
	}
	for (const term of sheet.terms) {
		const form = avoided.get(formKey(term.preferred, false));
		if (form !== undefined) return `“${form}” is avoided and also the preferred form of a rule.`;
	}
	for (const exception of sheet.exceptions) {
		if (exception.distinctFrom) continue;
		for (const permitted of exception.forms) {
			const form = avoided.get(formKey(permitted, false));
			if (form !== undefined) return `“${form}” is avoided and also permitted by an exception.`;
		}
	}
	return null;
}

/** The first contradiction among one owner's terms, or null (D10: contradictory rules within one owner are refused). */
export function contradiction(terms: readonly StyleTermBody[], ignore?: StyleTermBody): string | null {
	const seen = new Map<string, string>();
	for (const term of terms) {
		if (term === ignore) continue;
		const preferred = formKey(term.preferred, term.matchCase);
		const own = new Set<string>();
		for (const variant of term.variants) {
			const key = formKey(variant, term.matchCase);
			if (key === preferred) return `“${variant}” is the preferred form of “${term.preferred}” itself.`;
			if (own.has(key)) return `“${variant}” is listed twice in “${term.preferred}”.`;
			own.add(key);
		}
		for (const form of [term.preferred, ...term.variants]) {
			const key = formKey(form, false);
			const other = seen.get(key);
			if (other !== undefined && other !== term.preferred) return `“${form}” already belongs to the rule for “${other}”.`;
			if (other === term.preferred && form === term.preferred) return `There are two rules for “${term.preferred}”.`;
		}
		for (const form of [term.preferred, ...term.variants]) seen.set(formKey(form, false), term.preferred);
	}
	return null;
}

export interface StoredStyleSheets {
	project: StyleSheetRecord | null;
	series: StyleSheetRecord | null;
	/** Malformed or duplicated records of these owners: ignored, never repaired. */
	problems: { owner: StyleOwnerKind; message: string }[];
}

/** The active project's and Series' records, validated. Records of other owners are left alone. */
export function readStyleSheets(stored: unknown, scope: StyleScope): StoredStyleSheets {
	const result: StoredStyleSheets = { project: null, series: null, problems: [] };
	if (stored === undefined) return result;
	if (!Array.isArray(stored)) { result.problems.push({ owner: 'project', message: 'The saved style sheets are not a list; they are ignored.' }); return result; }
	for (const kind of ['project', 'series'] as const) {
		const id = kind === 'project' ? scope.projectId : scope.seriesId;
		if (!id) continue;
		const owned = stored.filter(value => isRecord(value) && isRecord(value.owner) && value.owner.kind === kind && value.owner.id === id);
		const label = kind === 'project' ? 'This project’s' : 'This Series’';
		if (owned.length > 1) { result.problems.push({ owner: kind, message: `${label} style sheet is saved twice, so neither copy is used. Remove one copy from the plugin data.` }); continue; }
		if (!owned.length) continue;
		const problem = recordProblem(owned[0]);
		if (problem) { result.problems.push({ owner: kind, message: `${label} style sheet is ignored because ${problem}. It is not changed.` }); continue; }
		result[kind] = owned[0] as StyleSheetRecord;
	}
	return result;
}

// ---------------------------------------------------------------------------------------------------------
// Resolution (D10: project override, then Series rule, then unset; an exception always outranks a rule)

export type ConventionStatus = 'unset' | 'local' | 'inherited' | 'override' | 'allowed';
export interface EffectiveConvention {
	key: ConventionKey;
	/** The checked value, or null (unset, allowed, or reference-only with nothing recorded). */
	value: ConventionValue | null;
	status: ConventionStatus;
	/** The Series value a member project inherits or overrides. */
	seriesValue: ConventionValue | null;
	reference: boolean;
}

export type TermStatus = 'local' | 'inherited' | 'override';
export interface EffectiveTerm {
	id: string;
	preferred: string; variants: string[]; matchCase: boolean; note?: string;
	owner: StyleOwnerKind;
	status: TermStatus;
	/** The Series term this project rule replaces (an override by ID, or a conflicting local rule after joining). */
	replaces?: StyleTerm;
}
export interface ShadowedRule { kind: 'term' | 'exception'; rule: StyleTerm | StyleException; reason: 'disabled' | 'replaced' | 'conflict'; by?: string }
export interface EffectiveException extends StyleException { owner: StyleOwnerKind }

export interface EffectiveStyle {
	scope: StyleScope | null;
	stored: StoredStyleSheets;
	conventions: Record<ConventionKey, EffectiveConvention>;
	terms: EffectiveTerm[];
	exceptions: EffectiveException[];
	/** Series rules a member project disabled, replaced or overrode with a conflicting local rule. */
	shadowed: ShadowedRule[];
	/** Project overrides of Series rules that do not apply now (the project left the Series, or the rule is gone). */
	dormantOverrides: number;
	quotes: DialogueQuotes;
	/** Effective character style sheets (Series sheets with this book's overrides, and this book's own). */
	characters: EffectiveCharacterSheet[];
	/** Identity of everything analysis reads, for caches. */
	key: string;
}

export interface EffectiveVoiceConvention {
	key: VoiceConventionKey;
	/** The checked value in this voice, or null (unset: the general convention applies; or allowed: not checked). */
	value: ConventionValue | null;
	/** Any form is accepted in this voice (Allow any). */
	allowed: boolean;
	status: ConventionStatus;
	/** The value of the Series sheet for this character, which this book inherits or overrides. */
	seriesValue: ConventionValue | null;
	scope?: VoiceScope;
}
export interface EffectiveCharacterTerm extends EffectiveTerm { scope?: VoiceScope }
export interface EffectiveAvoid extends StyleAvoid { owner: StyleOwnerKind; status: TermStatus; replaces?: StyleAvoid }
export interface EffectiveCharacterException extends EffectiveException { scope?: VoiceScope }
/** A Series sheet rule this book disabled, replaced or overrode; `by` names the book's rule (*rule “Mum”*, *Avoid “okay”*). */
export interface CharacterShadowedRule { kind: 'term' | 'avoid' | 'exception'; rule: CharacterTerm | StyleAvoid | CharacterException; reason: 'disabled' | 'replaced' | 'conflict'; by?: string }

export interface EffectiveCharacterSheet {
	character: string;
	/** The owners holding a sheet for this character: the Series, this project, or both. */
	owners: StyleOwnerKind[];
	conventions: Record<VoiceConventionKey, EffectiveVoiceConvention>;
	terms: EffectiveCharacterTerm[];
	avoid: EffectiveAvoid[];
	exceptions: EffectiveCharacterException[];
	/** Series sheet rules this book disabled, replaced or overrode with a conflicting rule of its own sheet. */
	shadowed: CharacterShadowedRule[];
	/** This book's overrides that do not apply now (it left the Series, or the Series rule is gone). */
	dormantOverrides: number;
	notes: { owner: StyleOwnerKind; text: string }[];
	/**
	 * General terms that do not apply in this voice (CS-09): those sharing a form with one of the sheet's terms, and those
	 * whose preferred form the character avoids. `by` names the sheet's rule; its scope limits where the general term yields.
	 */
	shadowsGeneral: { term: EffectiveTerm; by: { label: string; scope?: VoiceScope } }[];
	key: string;
}

const termForms = (term: StyleTermBody): string[] => [term.preferred, ...term.variants].map(form => formKey(form, false));
const avoidForms = (rule: StyleAvoidBody): string[] => rule.forms.map(form => formKey(form, false));

/** One character's effective sheet under D10: this book's sheet over the Series sheet for the same character. */
function resolveCharacter(character: string, project: CharacterStyleSheet | null, series: CharacterStyleSheet | null,
	generalTerms: readonly EffectiveTerm[]): EffectiveCharacterSheet {
	const conventions = {} as Record<VoiceConventionKey, EffectiveVoiceConvention>;
	for (const key of VOICE_CONVENTIONS) {
		const local = project?.conventions[key], inherited = series?.conventions[key];
		const seriesValue = inherited && 'value' in inherited ? inherited.value : null;
		const base = { key, seriesValue: series ? seriesValue : null };
		if (local) conventions[key] = { ...base, value: 'value' in local ? local.value : null, allowed: 'allow' in local,
			status: 'allow' in local ? 'allowed' : inherited ? 'override' : 'local', ...(local.scope ? { scope: local.scope } : {}) };
		else if (inherited) conventions[key] = { ...base, value: seriesValue, allowed: 'allow' in inherited, status: 'inherited', ...(inherited.scope ? { scope: inherited.scope } : {}) };
		else conventions[key] = { ...base, value: null, allowed: false, status: 'unset' };
	}

	const shadowed: CharacterShadowedRule[] = [];
	const overrides = new Map((project?.overrides ?? []).map(override => [override.ruleId, override]));
	let dormant = series ? 0 : overrides.size;
	const quoted = (forms: readonly string[]) => forms.map(form => `“${form}”`).join(', ');
	// The book's own rules (its sheet and its replacements of Series rules) win over conflicting Series sheet rules, as D10
	// lets a book's rule win over a Series rule sharing its forms: a form the book avoids, prefers or permits is the book's.
	const replacements = [...overrides.values()];
	const bookAvoided = new Set([...(project?.avoid ?? []), ...replacements.flatMap(override => 'avoid' in override ? [override.avoid] : [])].flatMap(avoidForms));
	const bookPreferred = new Set([...(project?.terms ?? []), ...replacements.flatMap(override => 'term' in override ? [override.term] : [])].map(term => formKey(term.preferred, false)));
	const bookPermitted = new Set((project?.exceptions ?? []).filter(exception => !exception.distinctFrom).flatMap(exception => exception.forms.map(form => formKey(form, false))));
	const localTerms = (project?.terms ?? []).map((term): EffectiveCharacterTerm => ({ ...term, owner: 'project', status: 'local' }));
	const localForms = new Map<string, EffectiveCharacterTerm>();
	for (const term of localTerms) for (const form of termForms(term)) localForms.set(form, term);
	const terms: EffectiveCharacterTerm[] = [];
	for (const term of series?.terms ?? []) {
		const override = overrides.get(term.id);
		if (override?.action === 'disable') { shadowed.push({ kind: 'term', rule: term, reason: 'disabled' }); continue; }
		if (override?.action === 'replace' && 'term' in override) {
			shadowed.push({ kind: 'term', rule: term, reason: 'replaced', by: `rule ${quoted([override.term.preferred])}` });
			terms.push({ ...override.term, id: term.id, owner: 'project', status: 'override', replaces: term });
			continue;
		}
		const conflict = termForms(term).map(form => localForms.get(form)).find(Boolean);
		if (conflict) {
			shadowed.push({ kind: 'term', rule: term, reason: 'conflict', by: `rule ${quoted([conflict.preferred])}` });
			conflict.status = 'override';
			conflict.replaces ??= term;
			continue;
		}
		// A Series rule leading to a form this book's sheet avoids would contradict it.
		if (bookAvoided.has(formKey(term.preferred, false))) { shadowed.push({ kind: 'term', rule: term, reason: 'conflict', by: `Avoid ${quoted([term.preferred])}` }); continue; }
		terms.push({ ...term, owner: 'series', status: 'inherited' });
	}
	terms.push(...localTerms);

	const localAvoid = (project?.avoid ?? []).map((rule): EffectiveAvoid => ({ ...rule, owner: 'project', status: 'local' }));
	const localAvoided = new Map<string, EffectiveAvoid>();
	for (const rule of localAvoid) for (const form of avoidForms(rule)) localAvoided.set(form, rule);
	const avoid: EffectiveAvoid[] = [];
	for (const rule of series?.avoid ?? []) {
		const override = overrides.get(rule.id);
		if (override?.action === 'disable') { shadowed.push({ kind: 'avoid', rule, reason: 'disabled' }); continue; }
		if (override?.action === 'replace' && 'avoid' in override) {
			shadowed.push({ kind: 'avoid', rule, reason: 'replaced', by: `Avoid ${quoted(override.avoid.forms)}` });
			avoid.push({ ...override.avoid, id: rule.id, owner: 'project', status: 'override', replaces: rule });
			continue;
		}
		const conflict = avoidForms(rule).map(form => localAvoided.get(form)).find(Boolean);
		if (conflict) {
			shadowed.push({ kind: 'avoid', rule, reason: 'conflict', by: `Avoid ${quoted(conflict.forms)}` });
			conflict.status = 'override';
			conflict.replaces ??= rule;
			continue;
		}
		// A Series Avoid rule for a form this book's sheet prefers or permits would contradict it.
		const kept = rule.forms.find(form => bookPreferred.has(formKey(form, false)) || bookPermitted.has(formKey(form, false)));
		if (kept !== undefined) {
			shadowed.push({ kind: 'avoid', rule, reason: 'conflict', by: `${bookPreferred.has(formKey(kept, false)) ? 'rule' : 'exception'} ${quoted([kept])}` });
			continue;
		}
		avoid.push({ ...rule, owner: 'series', status: 'inherited' });
	}
	avoid.push(...localAvoid);

	const exceptions: EffectiveCharacterException[] = [];
	for (const exception of series?.exceptions ?? []) {
		if (overrides.get(exception.id)?.action === 'disable') { shadowed.push({ kind: 'exception', rule: exception, reason: 'disabled' }); continue; }
		// A Series exception permitting a form this book's sheet avoids would silently defeat the book's rule.
		const avoided = exception.distinctFrom ? undefined : exception.forms.find(form => bookAvoided.has(formKey(form, false)));
		if (avoided !== undefined) { shadowed.push({ kind: 'exception', rule: exception, reason: 'conflict', by: `Avoid ${quoted([avoided])}` }); continue; }
		exceptions.push({ ...exception, owner: 'series' });
	}
	for (const exception of project?.exceptions ?? []) exceptions.push({ ...exception, owner: 'project' });
	if (series) for (const ruleId of overrides.keys()) {
		if (![...series.terms, ...series.avoid, ...series.exceptions].some(rule => rule.id === ruleId)) dormant++;
	}

	const voiceForms = new Map<string, EffectiveCharacterTerm>();
	for (const term of terms) for (const form of termForms(term)) voiceForms.set(form, term);
	const voiceAvoided = new Map<string, EffectiveAvoid>();
	for (const rule of avoid) for (const form of avoidForms(rule)) voiceAvoided.set(form, rule);
	const shadowsGeneral: EffectiveCharacterSheet['shadowsGeneral'] = [];
	for (const general of generalTerms) {
		const by = termForms(general).map(form => voiceForms.get(form)).find(Boolean);
		if (by) { shadowsGeneral.push({ term: general, by: { label: quoted([by.preferred]), ...(by.scope ? { scope: by.scope } : {}) } }); continue; }
		// A general rule leading to a form this character avoids would push them toward it.
		const avoided = voiceAvoided.get(formKey(general.preferred, false));
		if (avoided) shadowsGeneral.push({ term: general, by: { label: `avoiding ${quoted([general.preferred])}`, ...(avoided.scope ? { scope: avoided.scope } : {}) } });
	}
	const notes = [...(series?.note ? [{ owner: 'series' as const, text: series.note }] : []), ...(project?.note ? [{ owner: 'project' as const, text: project.note }] : [])];
	const owners: StyleOwnerKind[] = [...(series ? ['series' as const] : []), ...(project ? ['project' as const] : [])];
	const key = JSON.stringify([character, VOICE_CONVENTIONS.map(name => [conventions[name].value, conventions[name].allowed, conventions[name].scope ?? '']),
		terms.map(term => [term.id, term.preferred, term.variants, term.matchCase, term.scope ?? '']), avoid.map(rule => [rule.id, rule.forms, rule.matchCase, rule.scope ?? '']),
		exceptions.map(exception => [exception.forms, exception.matchCase, exception.context ?? '', exception.distinctFrom ?? '', exception.scope ?? '']),
		shadowsGeneral.map(entry => entry.term.id)]);
	return { character, owners, conventions, terms, avoid, exceptions, shadowed, dormantOverrides: dormant, notes, shadowsGeneral, key };
}

/** The effective character sheets: every Series sheet (while the book is a member) and every sheet of this book. */
function resolveCharacters(project: StyleSheetRecord | null, series: StyleSheetRecord | null, generalTerms: readonly EffectiveTerm[]): EffectiveCharacterSheet[] {
	const projectSheets = new Map((project?.characters ?? []).map(sheet => [sheet.character, sheet]));
	const seriesSheets = new Map((series?.characters ?? []).map(sheet => [sheet.character, sheet]));
	const characters = [...new Set([...seriesSheets.keys(), ...projectSheets.keys()])];
	return characters.map(character => resolveCharacter(character, projectSheets.get(character) ?? null, seriesSheets.get(character) ?? null, generalTerms));
}

export function resolveStyle(stored: unknown, scope: StyleScope | null): EffectiveStyle {
	const sheets = scope ? readStyleSheets(stored, scope) : { project: null, series: null, problems: [] };
	const project = sheets.project, series = scope?.seriesId ? sheets.series : null;
	const conventions = {} as Record<ConventionKey, EffectiveConvention>;
	for (const definition of CONVENTIONS) {
		const local = project?.conventions[definition.key], inherited = series?.conventions[definition.key];
		const seriesValue = inherited && 'value' in inherited ? inherited.value : null;
		let value: ConventionValue | null = null, status: ConventionStatus = 'unset';
		if (local && 'value' in local) { value = local.value; status = series && seriesValue !== null ? 'override' : 'local'; }
		else if (local && 'allow' in local && series) { status = 'allowed'; }
		else if (seriesValue !== null) { value = seriesValue; status = 'inherited'; }
		conventions[definition.key] = { key: definition.key, value, status, seriesValue: series ? seriesValue : null, reference: !definition.checked };
	}

	const shadowed: ShadowedRule[] = [];
	const overrides = new Map((project?.overrides ?? []).map(override => [override.ruleId, override]));
	let dormant = series ? 0 : overrides.size;
	const terms: EffectiveTerm[] = [];
	const localTerms = (project?.terms ?? []).map((term): EffectiveTerm => ({ ...term, owner: 'project', status: 'local' }));
	const localForms = new Map<string, EffectiveTerm>();
	for (const term of localTerms) for (const form of termForms(term)) localForms.set(form, term);
	for (const term of series?.terms ?? []) {
		const override = overrides.get(term.id);
		if (override?.action === 'disable') { shadowed.push({ kind: 'term', rule: term, reason: 'disabled' }); continue; }
		if (override?.action === 'replace') {
			shadowed.push({ kind: 'term', rule: term, reason: 'replaced', by: override.term.preferred });
			terms.push({ ...override.term, id: term.id, owner: 'project', status: 'override', replaces: term });
			continue;
		}
		// Joining a Series keeps project rules; a conflicting project rule becomes a visible override.
		const conflict = termForms(term).map(form => localForms.get(form)).find(Boolean);
		if (conflict) {
			shadowed.push({ kind: 'term', rule: term, reason: 'conflict', by: conflict.preferred });
			conflict.status = 'override';
			conflict.replaces ??= term;
			continue;
		}
		terms.push({ ...term, owner: 'series', status: 'inherited' });
	}
	if (series) for (const ruleId of overrides.keys()) {
		if (!series.terms.some(term => term.id === ruleId) && !series.exceptions.some(exception => exception.id === ruleId)) dormant++;
	}
	terms.push(...localTerms);

	const exceptions: EffectiveException[] = [];
	for (const exception of series?.exceptions ?? []) {
		if (overrides.get(exception.id)?.action === 'disable') { shadowed.push({ kind: 'exception', rule: exception, reason: 'disabled' }); continue; }
		exceptions.push({ ...exception, owner: 'series' });
	}
	for (const exception of project?.exceptions ?? []) exceptions.push({ ...exception, owner: 'project' });

	const quotes: DialogueQuotes = conventions.quotes.value === 'single' ? 'single' : 'double';
	const characters = resolveCharacters(project, series, terms);
	const general = [Object.values(conventions).map(convention => convention.value),
		terms.map(term => [term.preferred, term.variants, term.matchCase]), exceptions.map(exception => [exception.forms, exception.matchCase, exception.context ?? '', exception.distinctFrom ?? ''])];
	// Without character sheets the key is exactly the general one.
	const key = JSON.stringify(characters.length ? [...general, characters.map(sheet => sheet.key)] : general);
	return { scope, stored: sheets, conventions, terms, exceptions, shadowed, dormantOverrides: dormant, quotes, characters, key };
}

// ---------------------------------------------------------------------------------------------------------
// Edits (guarded by the caller's project-transition queue; each validates the owner record it produces)

export type StyleChange =
	| { kind: 'convention'; owner: StyleOwnerKind; key: ConventionKey; entry: ConventionEntry | null }
	| { kind: 'term'; owner: StyleOwnerKind; previous: StyleTerm | null; term: StyleTermBody }
	| { kind: 'remove-term'; owner: StyleOwnerKind; previous: StyleTerm }
	| { kind: 'exception'; owner: StyleOwnerKind; previous: StyleException | null; exception: StyleExceptionBody }
	| { kind: 'remove-exception'; owner: StyleOwnerKind; previous: StyleException }
	/** A member project's override of a Series rule; null clears it, restoring the inherited rule. */
	| { kind: 'override'; ruleId: string; override: StyleOverride | null }
	| CharacterChange;

/**
 * Edits of one owner's sheet for one character (by its note path). Adding a rule, convention, note or override creates
 * the sheet when the owner has none (CS-07); removing the sheet, or reassigning it to another note, is explicit.
 */
export type CharacterChange =
	| { kind: 'character-add'; owner: StyleOwnerKind; character: string }
	| { kind: 'character-remove'; owner: StyleOwnerKind; character: string }
	| { kind: 'character-reassign'; owner: StyleOwnerKind; character: string; to: string }
	| { kind: 'character-note'; owner: StyleOwnerKind; character: string; note: string }
	| { kind: 'character-convention'; owner: StyleOwnerKind; character: string; key: VoiceConventionKey; entry: VoiceConventionEntry | null }
	| { kind: 'character-term'; owner: StyleOwnerKind; character: string; previous: CharacterTerm | null; term: CharacterTermBody }
	| { kind: 'character-remove-term'; owner: StyleOwnerKind; character: string; previous: CharacterTerm }
	| { kind: 'character-avoid'; owner: StyleOwnerKind; character: string; previous: StyleAvoid | null; avoid: StyleAvoidBody }
	| { kind: 'character-remove-avoid'; owner: StyleOwnerKind; character: string; previous: StyleAvoid }
	| { kind: 'character-exception'; owner: StyleOwnerKind; character: string; previous: CharacterException | null; exception: CharacterExceptionBody }
	| { kind: 'character-remove-exception'; owner: StyleOwnerKind; character: string; previous: CharacterException }
	/** A member project's override of a rule of the Series sheet for this character; null clears it. */
	| { kind: 'character-override'; character: string; ruleId: string; override: CharacterOverride | null };

const isCharacterChange = (change: StyleChange): change is CharacterChange => change.kind.startsWith('character-');

const clean = (text: string): string => text.normalize('NFC').replace(/\s+/gu, ' ').trim();
const cleanList = (list: readonly string[]): string[] => list.map(clean).filter(Boolean);

function cleanTerm(term: StyleTermBody): StyleTermBody {
	const body: StyleTermBody = { preferred: clean(term.preferred), variants: cleanList(term.variants), matchCase: term.matchCase };
	if (term.note?.trim()) body.note = term.note.trim();
	if (!body.preferred) throw new Error('Enter the preferred form.');
	if (!body.variants.length && !body.matchCase) throw new Error('Add at least one variant to flag, or turn on Match case to check its capitalization.');
	return body;
}

function cleanException(exception: StyleExceptionBody): StyleExceptionBody {
	const body: StyleExceptionBody = { forms: [...new Set(cleanList(exception.forms))], matchCase: exception.matchCase };
	if (exception.context?.trim()) body.context = clean(exception.context);
	if (exception.distinctFrom?.trim()) body.distinctFrom = clean(exception.distinctFrom);
	if (exception.note?.trim()) body.note = exception.note.trim();
	if (!body.forms.length) throw new Error('Enter at least one permitted form.');
	return body;
}

const withScope = <T extends object>(body: T, scope: VoiceScope | undefined): T & { scope?: VoiceScope } => {
	if (scope !== undefined && scope !== 'narration' && scope !== 'dialogue') throw new Error('That scope is not valid.');
	return scope ? { ...body, scope } : body;
};

function cleanAvoid(rule: StyleAvoidBody): StyleAvoidBody {
	const body: StyleAvoidBody = { forms: [...new Set(cleanList(rule.forms))], matchCase: rule.matchCase };
	if (rule.note?.trim()) body.note = rule.note.trim();
	if (!body.forms.length) throw new Error('Enter at least one form to avoid.');
	return withScope(body, rule.scope);
}

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);
const ownerLabel = (kind: StyleOwnerKind) => kind === 'project' ? 'this project' : 'this Series';

/**
 * Apply one change to the stored records and return the new list. Throws (changing nothing) when the owner's record
 * is malformed, the edited rule changed meanwhile, or the result would contradict another rule of the same owner.
 * A project-scoped change never touches the Series record, and the reverse.
 */
export function applyStyleChange(stored: unknown, scope: StyleScope, change: StyleChange): StyleSheetRecord[] {
	if (stored !== undefined && !Array.isArray(stored)) throw new Error('The saved style sheets are not a list; they cannot be edited.');
	const list: unknown[] = stored === undefined ? [] : [...(stored as unknown[])];
	const ownerKind: StyleOwnerKind = change.kind === 'override' || change.kind === 'character-override' ? 'project' : change.owner;
	const ownerId = ownerKind === 'series' ? scope.seriesId : scope.projectId;
	if (!ownerId) throw new Error('The active project does not belong to a Series.');
	if ((change.kind === 'override' || change.kind === 'character-override') && !scope.seriesId) throw new Error('Only a book in a Series can override Series rules.');
	const sheets = readStyleSheets(list, scope);
	const problem = sheets.problems.find(entry => entry.owner === ownerKind);
	if (problem) throw new Error(problem.message);
	const existing = sheets[ownerKind];
	const record: StyleSheetRecord = existing
		? { ...existing, conventions: { ...existing.conventions }, terms: [...existing.terms], exceptions: [...existing.exceptions], overrides: [...existing.overrides] }
		: { id: crypto.randomUUID(), owner: { kind: ownerKind, id: ownerId }, conventions: {}, terms: [], exceptions: [], overrides: [] };
	const changed = (rule: { id: string }, current: readonly { id: string }[]) => {
		const now = current.find(entry => entry.id === rule.id);
		if (!now || !same(now, rule)) throw new Error('This rule changed. Open the style sheet again.');
	};

	if (isCharacterChange(change)) applyCharacterChange(record, sheets.series, change, ownerKind, changed);
	else switch (change.kind) {
		case 'convention': {
			if (change.entry && 'allow' in change.entry && (ownerKind !== 'project' || !scope.seriesId)) throw new Error('Only a book in a Series can allow an inherited convention.');
			if (change.entry && 'value' in change.entry && !conventionValueValid(change.key, change.entry.value)) throw new Error('That value is not valid for this convention.');
			if (change.entry) record.conventions[change.key] = { ...change.entry }; else delete record.conventions[change.key];
			break;
		}
		case 'term': {
			const term = cleanTerm(change.term);
			if (change.previous) changed(change.previous, record.terms);
			const next = change.previous ? record.terms.map(entry => entry.id === change.previous!.id ? { ...term, id: entry.id } : entry)
				: [...record.terms, { ...term, id: crypto.randomUUID() }];
			const problem = contradiction(next);
			if (problem) throw new Error(`Not saved in ${ownerLabel(ownerKind)}: ${problem}`);
			record.terms = next;
			break;
		}
		case 'remove-term': changed(change.previous, record.terms); record.terms = record.terms.filter(entry => entry.id !== change.previous.id); break;
		case 'exception': {
			const exception = cleanException(change.exception);
			if (change.previous) changed(change.previous, record.exceptions);
			record.exceptions = change.previous ? record.exceptions.map(entry => entry.id === change.previous!.id ? { ...exception, id: entry.id } : entry)
				: [...record.exceptions, { ...exception, id: crypto.randomUUID() }];
			break;
		}
		case 'remove-exception': changed(change.previous, record.exceptions); record.exceptions = record.exceptions.filter(entry => entry.id !== change.previous.id); break;
		case 'override': {
			const series = sheets.series;
			if (!series?.terms.some(term => term.id === change.ruleId) && !series?.exceptions.some(exception => exception.id === change.ruleId))
				throw new Error('That Series rule no longer exists.');
			record.overrides = record.overrides.filter(override => override.ruleId !== change.ruleId);
			if (change.override) {
				if (change.override.action === 'replace') {
					if (!series.terms.some(term => term.id === change.ruleId)) throw new Error('Only a terminology rule can be replaced.');
					const term = cleanTerm(change.override.term);
					const problem = contradiction([...record.terms, term]);
					if (problem) throw new Error(`Not saved in this project: ${problem}`);
					record.overrides.push({ ruleId: change.ruleId, action: 'replace', term });
				} else record.overrides.push({ ruleId: change.ruleId, action: 'disable' });
			}
			break;
		}
	}
	const problemAfter = recordProblem(record);
	if (problemAfter) throw new Error(`Not saved: ${problemAfter}.`);
	const index = existing ? list.indexOf(existing) : -1;
	if (index >= 0) list[index] = record; else list.push(record);
	return list as StyleSheetRecord[];
}

/** Apply one character change to the (copied) owner record; the caller validates the whole record afterwards. */
function applyCharacterChange(record: StyleSheetRecord, series: StyleSheetRecord | null, change: CharacterChange, ownerKind: StyleOwnerKind,
	changed: (rule: { id: string }, current: readonly { id: string }[]) => void): void {
	const sheets = [...(record.characters ?? [])];
	const index = sheets.findIndex(sheet => sheet.character === change.character);
	const label = ownerLabel(ownerKind);
	if (change.kind === 'character-add') {
		if (!change.character.trim()) throw new Error('Choose a character.');
		if (index >= 0) throw new Error(`This character already has a style sheet in ${label}.`);
		sheets.push(emptyCharacterSheet(change.character));
		record.characters = sheets;
		return;
	}
	if (change.kind === 'character-remove' || change.kind === 'character-reassign') {
		if (index < 0) throw new Error('This character style sheet no longer exists. Open the style sheet again.');
		if (change.kind === 'character-remove') sheets.splice(index, 1);
		else {
			if (!change.to.trim()) throw new Error('Choose a character.');
			if (sheets.some(sheet => sheet.character === change.to)) throw new Error(`That character already has a style sheet in ${label}.`);
			sheets[index] = { ...sheets[index]!, character: change.to };
		}
		record.characters = sheets;
		return;
	}
	const current = index >= 0 ? sheets[index]! : emptyCharacterSheet(change.character);
	const sheet: CharacterStyleSheet = { ...current, conventions: { ...current.conventions }, terms: [...current.terms], avoid: [...current.avoid],
		exceptions: [...current.exceptions], overrides: [...current.overrides] };
	switch (change.kind) {
		case 'character-note': {
			const note = change.note.trim();
			if (note) sheet.note = note; else delete sheet.note;
			break;
		}
		case 'character-convention': {
			if (!VOICE_CONVENTIONS.includes(change.key)) throw new Error('A character style sheet sets only Spelling, Titles and Numbers.');
			if (change.entry && 'value' in change.entry && !conventionValueValid(change.key, change.entry.value)) throw new Error('That value is not valid for this convention.');
			if (change.entry) sheet.conventions[change.key] = withScope('allow' in change.entry ? { allow: true as const } : { value: change.entry.value }, change.entry.scope);
			else delete sheet.conventions[change.key];
			break;
		}
		case 'character-term': {
			const term = withScope(cleanTerm(change.term), change.term.scope);
			if (change.previous) changed(change.previous, sheet.terms);
			sheet.terms = change.previous ? sheet.terms.map(entry => entry.id === change.previous!.id ? { ...term, id: entry.id } : entry) : [...sheet.terms, { ...term, id: crypto.randomUUID() }];
			break;
		}
		case 'character-remove-term': changed(change.previous, sheet.terms); sheet.terms = sheet.terms.filter(entry => entry.id !== change.previous.id); break;
		case 'character-avoid': {
			const rule = cleanAvoid(change.avoid);
			if (change.previous) changed(change.previous, sheet.avoid);
			sheet.avoid = change.previous ? sheet.avoid.map(entry => entry.id === change.previous!.id ? { ...rule, id: entry.id } : entry) : [...sheet.avoid, { ...rule, id: crypto.randomUUID() }];
			break;
		}
		case 'character-remove-avoid': changed(change.previous, sheet.avoid); sheet.avoid = sheet.avoid.filter(entry => entry.id !== change.previous.id); break;
		case 'character-exception': {
			const exception = withScope(cleanException(change.exception), change.exception.scope);
			if (change.previous) changed(change.previous, sheet.exceptions);
			sheet.exceptions = change.previous ? sheet.exceptions.map(entry => entry.id === change.previous!.id ? { ...exception, id: entry.id } : entry)
				: [...sheet.exceptions, { ...exception, id: crypto.randomUUID() }];
			break;
		}
		case 'character-remove-exception': changed(change.previous, sheet.exceptions); sheet.exceptions = sheet.exceptions.filter(entry => entry.id !== change.previous.id); break;
		case 'character-override': {
			const inherited = series?.characters?.find(entry => entry.character === change.character);
			const exists = (rules: readonly { id: string }[] | undefined) => !!rules?.some(rule => rule.id === change.ruleId);
			if (!inherited || (!exists(inherited.terms) && !exists(inherited.avoid) && !exists(inherited.exceptions))) throw new Error('That Series rule no longer exists.');
			sheet.overrides = sheet.overrides.filter(override => override.ruleId !== change.ruleId);
			const override = change.override;
			if (override?.action === 'replace') {
				if ('term' in override) {
					if (!exists(inherited.terms)) throw new Error('Only a terminology rule can be replaced by one.');
					sheet.overrides.push({ ruleId: change.ruleId, action: 'replace', term: withScope(cleanTerm(override.term), override.term.scope) });
				} else {
					if (!exists(inherited.avoid)) throw new Error('Only an Avoid rule can be replaced by one.');
					sheet.overrides.push({ ruleId: change.ruleId, action: 'replace', avoid: cleanAvoid(override.avoid) });
				}
			} else if (override) sheet.overrides.push({ ruleId: change.ruleId, action: 'disable' });
			break;
		}
	}
	const problem = characterContradiction(sheet);
	if (problem) throw new Error(`Not saved in ${label}: ${problem}`);
	if (index >= 0) sheets[index] = sheet; else sheets.push(sheet);
	record.characters = sheets;
}

const emptyCharacterSheet = (character: string): CharacterStyleSheet =>
	({ id: crypto.randomUUID(), character, conventions: {}, terms: [], avoid: [], exceptions: [], overrides: [] });

/** Whether `path` is `from` or inside the folder `from`. */
const underPath = (path: string, from: string): boolean => path === from || path.startsWith(`${from}/`);

/**
 * Character paths after a rename or move of `from` to `to` (a note, or a folder and everything in it), in every
 * well-formed record of any owner. Malformed records are left exactly as stored. A sheet whose new path another sheet
 * of the same record already holds keeps its old path rather than making the record malformed. Null when nothing changes.
 */
export function renameCharacterPaths(stored: unknown, from: string, to: string): StyleSheetRecord[] | null {
	if (!Array.isArray(stored) || !from || from === to) return null;
	let any = false;
	const next = stored.map((value: unknown) => {
		if (!isRecord(value) || !Array.isArray(value.characters) || !value.characters.some(sheet => isRecord(sheet) && typeof sheet.character === 'string' && underPath(sheet.character, from))) return value;
		if (recordProblem(value)) return value;
		const record = value as unknown as StyleSheetRecord, sheets = record.characters!;
		const taken = new Set(sheets.filter(sheet => !underPath(sheet.character, from)).map(sheet => sheet.character));
		let changedHere = false;
		const characters = sheets.map(sheet => {
			if (!underPath(sheet.character, from)) return sheet;
			const path = `${to}${sheet.character.slice(from.length)}`;
			if (taken.has(path)) return sheet;
			taken.add(path);
			changedHere = true;
			return { ...sheet, character: path };
		});
		if (!changedHere) return value;
		any = true;
		return { ...record, characters };
	});
	return any ? next as StyleSheetRecord[] : null;
}

/** Whether an owner's record holds nothing (used to show an empty style sheet). */
export function isEmptyStyle(style: EffectiveStyle): boolean {
	return !style.terms.length && !style.exceptions.length && !style.shadowed.length && !style.characters.length
		&& Object.values(style.conventions).every(convention => convention.status === 'unset');
}
