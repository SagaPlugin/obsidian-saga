/// <reference lib="es2022.intl" />
/** Standalone CSV name lists and bounded generation; no host or filesystem dependencies. */
export interface IndividualList {
    id: string;
    fileName: string;
    type: 'first' | 'last';
    gender?: 'male' | 'female' | 'unisex' | 'unlabelled';
    warning?: string;
    names: string[];
}
export type ConstraintType = 'exact' | 'starts' | 'ends' | 'contains';
export interface NameGeneratorOptions {
    gender: 'male' | 'female' | 'either';
    count: number;
    forenameConstraintType: ConstraintType;
    forenameConstraintValue: string;
    surnameConstraintType: ConstraintType;
    surnameConstraintValue: string;
    attemptAlliteration: boolean;
    doubleBarreledSurnames: boolean;
    forenameInitialsOnly: boolean;
    forenameCount: number;
}
export const DEFAULT_NAME_OPTIONS: NameGeneratorOptions = {
    gender: 'either', count: 5,
    forenameConstraintType: 'exact', forenameConstraintValue: '',
    surnameConstraintType: 'exact', surnameConstraintValue: '',
    attemptAlliteration: false, doubleBarreledSurnames: false,
    forenameInitialsOnly: false, forenameCount: 1,
};

/** CSV records, including escaped quotes. Reserved name headers select a column. */
export function parseCsvLines(input: string): string[] {
    const text = input.replace(/^\uFEFF/, '');
    if (text.includes('\0') || text.includes('\uFFFD')) throw new Error('Invalid text encoding. Save the CSV as UTF-8.');
    const rows: string[][] = [];
    let row: string[] = [], field = '', quoted = false, closedQuote = false;
    const endField = () => { row.push(field.trim()); field = ''; closedQuote = false; };
    const endRow = () => { endField(); if (row.some(Boolean)) rows.push(row); row = []; };
    for (let index = 0; index < text.length; index++) {
        const char = text[index]!;
        if (quoted) {
            if (char === '"') {
                if (text[index + 1] === '"') { field += '"'; index++; }
                else { quoted = false; closedQuote = true; }
            } else field += char;
        } else if (char === ',') endField();
        else if (char === '\r' || char === '\n') {
            endRow();
            if (char === '\r' && text[index + 1] === '\n') index++;
        } else if (char === '"') {
            if (field.trim() || closedQuote) throw new Error('Malformed CSV: unexpected quote.');
            field = ''; quoted = true;
        } else {
            if (closedQuote && char.trim()) throw new Error('Malformed CSV: text after a closing quote.');
            field += char;
        }
    }
    if (quoted) throw new Error('Malformed CSV: unclosed quoted field.');
    endRow();
    const headers = new Set(['name', 'names', 'forename', 'forenames', 'surname', 'surnames',
        'first name', 'last name', 'given name', 'family name']);
    const header = rows[0] ?? [];
    const columns = header.flatMap((value, index) => headers.has(value.toLowerCase().replace(/[_-]+/g, ' ')) ? [index] : []);
    if (columns.length > 1) throw new Error('CSV must have exactly one name column; split forenames and surnames into separate files.');
    const column = columns[0];
    const records = column === undefined ? rows : rows.slice(1);
    if (column !== undefined && records.some(record => record.length !== header.length)) {
        throw new Error('Malformed CSV: row width does not match the header.');
    }
    const names = column === undefined ? records.flat() : records.map(record => record[column] ?? '');
    const hasControl = (name: string) => {
        for (let index = 0; index < name.length; index++) {
            const code = name.charCodeAt(index);
            if (code < 32 && code !== 9 || code === 127) return true;
        }
        return false;
    };
    if (names.some(hasControl)) {
        throw new Error('Each name must be a single line without control characters.');
    }
    return names.filter(Boolean);
}

function fileClassification(fileName: string): Pick<IndividualList, 'type' | 'gender' | 'warning'> {
    const words = fileName.replace(/\.csv$/i, '').toLowerCase().split(/[^\p{L}]+/u);
    const label = words.join(' ');
    const last = words.some(word => ['surname', 'surnames', 'lastname', 'lastnames', 'familyname', 'familynames'].includes(word))
        || /\b(last|family) names?\b/u.test(label);
    const first = words.some(word => ['forename', 'forenames', 'firstname', 'firstnames', 'givenname', 'givennames'].includes(word))
        || /\b(first|given) names?\b/u.test(label);
    if (last && first) throw new Error('Filename identifies both forenames and surnames; use separate files.');
    const male = words.includes('male'), female = words.includes('female');
    const gender = words.some(word => ['unisex', 'neutral', 'either'].includes(word)) || male && female ? 'unisex'
        : male ? 'male' : female ? 'female' : 'unlabelled';
    return { type: last ? 'last' : 'first', gender,
        warning: !last && !first ? 'Unrecognised list type; treated as forenames. Include Forenames or Surnames in the filename.' : undefined };
}

export function classifyNameList(fileName: string, text: string): IndividualList | null {
    const names = parseCsvLines(text);
    return names.length ? { id: fileName, fileName, ...fileClassification(fileName), names } : null;
}

// Keep a code-point fallback for hosts without grapheme segmentation.
let segmenter: Intl.Segmenter | null | undefined;
export function nameInitial(name: string): string {
    if (/^[A-Za-z](?:[A-Za-z]|$)/u.test(name)) return name[0]!;
    if (segmenter === undefined) segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    return segmenter ? segmenter.segment(name)[Symbol.iterator]().next().value?.segment ?? '' : Array.from(name)[0] ?? '';
}
const initialKey = (name: string) => nameInitial(name).normalize('NFC').toUpperCase().toLowerCase();
const displayInitial = (name: string) => nameInitial(name).toUpperCase() + '.';
const displayName = (name: string) => name.replace(/\s+/g, ' ').trim();

export function manualName(options: NameGeneratorOptions, side: 'first' | 'last'): string {
    const type = side === 'first' ? options.forenameConstraintType : options.surnameConstraintType;
    return type === 'exact' ? (side === 'first' ? options.forenameConstraintValue : options.surnameConstraintValue).trim() : '';
}
export function canGenerateWithoutLists(options: NameGeneratorOptions): boolean {
    return Boolean(manualName(options, 'first') && manualName(options, 'last')
        && options.forenameCount === 1 && !options.doubleBarreledSurnames);
}
function constrainPool(pool: string[], type: ConstraintType, text: string): string[] {
    const value = text.normalize('NFC').toLowerCase().trim();
    if (!value || type === 'exact') return pool;
    return pool.filter(name => {
        const normalized = name.normalize('NFC').toLowerCase();
        return type === 'starts' ? normalized.startsWith(value) : type === 'ends' ? normalized.endsWith(value) : normalized.includes(value);
    });
}
function groupInitials(pool: string[]): Map<string, string[]> {
    const groups = new Map<string, string[]>();
    for (const name of pool) {
        const key = initialKey(name), group = groups.get(key);
        if (group) group.push(name); else groups.set(key, [name]);
    }
    return groups;
}
function* combinations(pools: string[][], index = 0, chosen: string[] = []): Generator<string[]> {
    if (index === pools.length) { yield [...chosen]; return; }
    for (const value of pools[index] ?? []) {
        chosen.push(value); yield* combinations(pools, index + 1, chosen); chosen.pop();
    }
}
export interface NameGenerationBatch {
    names: string[];
    requestedCount: number;
    status: 'complete' | 'exhausted' | 'limited' | 'empty';
    message: string;
    options: NameGeneratorOptions;
    sourceRevision?: number;
    selectedListIds?: string[];
}

/** Uniform entry sampling, with compatible-initial preflight and bounded lazy completion. */
export function generateNameBatch(lists: IndividualList[], selected: ReadonlySet<string>, options: NameGeneratorOptions,
    random: () => number = Math.random): NameGenerationBatch {
    const names: string[] = [], unique = new Set<string>();
    const finish = (status: NameGenerationBatch['status'], message = ''): NameGenerationBatch => ({
        names, requestedCount: options.count, status, message, options: { ...options },
    });
    const fixedFirst = manualName(options, 'first'), fixedLast = manualName(options, 'last');
    const firstCount = options.forenameCount - (fixedFirst ? 1 : 0);
    const lastCount = (options.doubleBarreledSurnames ? 2 : 1) - (fixedLast ? 1 : 0);
    const firstLists = firstCount ? lists.filter(list => list.type === 'first' && selected.has(list.id)) : [];
    const lastLists = lastCount ? lists.filter(list => list.type === 'last' && selected.has(list.id)) : [];
    if (!fixedFirst && !fixedLast && !firstLists.length && !lastLists.length) {
        return finish('empty', lists.length ? 'Select at least one name list.' : 'No name lists are available. Choose a folder containing nonempty CSV name lists.');
    }
    const genderOf = (list: IndividualList) => list.gender ?? fileClassification(list.fileName).gender;
    let genderLists = options.gender === 'either' ? firstLists : firstLists.filter(list => genderOf(list) === options.gender);
    if (!genderLists.length && options.gender !== 'either') {
        genderLists = firstLists.filter(list => ['unisex', 'unlabelled'].includes(genderOf(list) ?? 'unlabelled'));
    }
    if (firstLists.length && !genderLists.length) return finish('empty', 'No forename lists match the selected gender. Select matching, unisex or unlabelled lists.');
    const firstBasePool = genderLists.flatMap(list => list.names);
    const firstPool = constrainPool(firstBasePool, options.forenameConstraintType, options.forenameConstraintValue);
    const lastPool = constrainPool(lastLists.flatMap(list => list.names), options.surnameConstraintType, options.surnameConstraintValue);
    if ((!fixedFirst && options.forenameConstraintValue.trim() || firstLists.length) && !firstPool.length) {
        return finish('empty', 'No forenames match the current filters and gender pool. Try changing the filters or selected lists.');
    }
    if ((!fixedLast && options.surnameConstraintValue.trim() || lastLists.length) && !lastPool.length) {
        return finish('empty', 'No surnames match the current filters. Try changing the filters or selected lists.');
    }
    const firstSlots = fixedFirst ? [[fixedFirst]] : [];
    if (firstPool.length) for (let index = 0; index < firstCount; index++) {
        firstSlots.push(!fixedFirst && index === 0 ? firstPool : firstBasePool);
    }
    const lastSlots = fixedLast ? [[fixedLast]] : [];
    if (lastPool.length) for (let index = 0; index < lastCount; index++) lastSlots.push(lastPool);
    const partial = firstSlots.length < options.forenameCount || lastSlots.length < (options.doubleBarreledSurnames ? 2 : 1);
    const partialMessage = partial ? 'Some automatic name parts have no selected lists. Showing the available parts; select additional lists for full names.' : '';
    const slots = [...firstSlots, ...lastSlots];
    const isLiteral = (index: number) => Boolean(fixedFirst && index === 0 || fixedLast && index === firstSlots.length);
    const automatic = slots.filter((_, index) => !isLiteral(index));
    const groups: string[][][] = [];
    if (options.attemptAlliteration && automatic.length) {
        const lookup = new Map<string[], Map<string, string[]>>();
        for (const pool of automatic) if (!lookup.has(pool)) lookup.set(pool, groupInitials(pool));
        const literal = fixedFirst || fixedLast;
        const initials = literal ? [initialKey(literal)] : lookup.get(automatic[0]!)!.keys();
        for (const initial of initials) {
            const pools = slots.map((pool, index) => isLiteral(index) ? pool : lookup.get(pool)?.get(initial) ?? []);
            if (pools.every(pool => pool.length)) groups.push(pools);
        }
        if (!groups.length) return finish('empty', 'No matching initials were found in the selected name pools. Try different lists or constraints.');
    } else groups.push(slots);
    const append = (parts: string[]) => {
        const first = parts.slice(0, firstSlots.length).map((name, index) => options.forenameInitialsOnly && !isLiteral(index) ? displayInitial(name) : name);
        const name = displayName([...first, parts.slice(firstSlots.length).join('-')].join(' '));
        if (name && !unique.has(name)) { unique.add(name); names.push(name); }
    };
    const weights = groups.map(pools => pools.reduce((weight, pool) => weight * pool.length, 1));
    const space = weights.reduce((sum, weight) => sum + weight, 0);
    const budget = options.count * 200;
    for (let attempt = 0; attempt < Math.min(budget, space * 8) && names.length < options.count && names.length < space; attempt++) {
        let groupIndex = 0;
        if (groups.length > 1) {
            let position = random() * space;
            while (groupIndex < groups.length - 1 && position >= weights[groupIndex]!) position -= weights[groupIndex++]!;
        }
        append(groups[groupIndex]!.map((pool, index) => pool[isLiteral(index) ? 0 : Math.floor(random() * pool.length)]!));
    }
    if (names.length >= options.count) return finish('complete', partialMessage);
    const cache = new Map<string[], string[]>();
    let visited = 0;
    for (const pools of groups) {
        const completion = pools.map((pool, index) => {
            if (isLiteral(index)) return pool;
            const initials = index < firstSlots.length && options.forenameInitialsOnly;
            let values = cache.get(pool);
            if (!values) {
                const seen = new Set<string>();
                values = pool.filter(name => {
                    const key = initials ? displayInitial(name) : displayName(name);
                    if (seen.has(key)) return false;
                    seen.add(key); return true;
                });
                cache.set(pool, values);
            }
            return values;
        });
        for (const parts of combinations(completion)) {
            if (visited++ >= budget) return finish('limited', 'The bounded search stopped before every combination could be checked. Try narrower list selections or filters.');
            append(parts);
            if (names.length >= options.count) return finish('complete', partialMessage);
        }
    }
    return finish(names.length ? 'exhausted' : 'empty', partialMessage || 'All available combinations were checked.');
}

/** Convenience API retained for callers that only need result strings. */
export function generateNamesList(lists: IndividualList[], selected: ReadonlySet<string>, options: NameGeneratorOptions,
    random: () => number = Math.random): string[] {
    return generateNameBatch(lists, selected, options, random).names;
}
