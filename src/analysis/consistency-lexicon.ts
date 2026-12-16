// Curated, reviewable data for Editorial → Consistency (D5): British/American spelling pairs, compound exclusions,
// title words and number words. Author-written for Saga, with no external data. Lists are deliberately conservative:
// a pair whose spellings also differ in meaning in one variety (licence/license, practise/practice, meter/metre,
// cheque/check, tyre/tire, kerb/curb, draught/draft, storey/story, programme/program, dialogue/dialog) is left out,
// because a spelling convention cannot tell those uses apart. Not user-editable in this upgrade.

export type SpellingVariety = 'british' | 'american';
export interface SpellingForm {
	/** The pair, named by its British form. */
	pair: string;
	variety: SpellingVariety;
	/** The other variety's form. */
	counterpart: string;
	/** An -ise/-ize pair: British (Oxford) spelling also accepts -ize, so British only flags mixing. */
	ize: boolean;
}

/** British and American stems with the suffixes both share. */
const FAMILIES: readonly [british: string, american: string, suffixes: string, ize?: true][] = [
	// -our / -or
	['colour', 'color', ' s ed ing ful less ist ists ation'], ['favour', 'favor', ' s ed ing able ably ite ites itism'],
	['honour', 'honor', ' s ed ing able ably'], ['labour', 'labor', ' s ed ing er ers'], ['harbour', 'harbor', ' s ed ing'],
	['rumour', 'rumor', ' s ed'], ['flavour', 'flavor', ' s ed ing ful less'], ['savour', 'savor', ' s ed ing y'],
	['vapour', 'vapor', ' s'], ['endeavour', 'endeavor', ' s ed ing'], ['armour', 'armor', ' s ed y er'], ['parlour', 'parlor', ' s'],
	['odour', 'odor', ' s less'], ['valour', 'valor', ''], ['rigour', 'rigor', ' s'], ['splendour', 'splendor', ' s'],
	['vigour', 'vigor', ''], ['clamour', 'clamor', ' s ed ing'], ['tumour', 'tumor', ' s'], ['behaviour', 'behavior', ' s al ally'],
	['neighbour', 'neighbor', ' s ing ly hood hoods'], ['humour', 'humor', ' s ed ing less'], ['saviour', 'savior', ' s'],
	['candour', 'candor', ''], ['ardour', 'ardor', ''], ['fervour', 'fervor', ''], ['demeanour', 'demeanor', ''], ['mould', 'mold', ' s ed ing y er ers'],
	['smoulder', 'smolder', ' s ed ing'], ['moult', 'molt', ' s ed ing'],
	// -re / -er
	['centre', 'center', ' s'], ['centred', 'centered', ''], ['centring', 'centering', ''], ['theatre', 'theater', ' s'],
	['litre', 'liter', ' s'], ['fibre', 'fiber', ' s'], ['sombre', 'somber', ' ly'], ['spectre', 'specter', ' s'], ['lustre', 'luster', ''],
	['sabre', 'saber', ' s'], ['calibre', 'caliber', ''], ['sceptre', 'scepter', ' s'], ['meagre', 'meager', ''], ['mitre', 'miter', ' s'],
	['ochre', 'ocher', ''], ['sepulchre', 'sepulcher', ' s'], ['manoeuvre', 'maneuver', ' s'], ['manoeuvred', 'maneuvered', ''],
	['manoeuvring', 'maneuvering', ''],
	// -ce / -se
	['defence', 'defense', ' s less'], ['offence', 'offense', ' s'], ['pretence', 'pretense', ' s'],
	// -yse / -yze
	// (not -yses: analyses and paralyses are also the plural nouns of both varieties)
	['analys', 'analyz', 'e ed ing'], ['paralys', 'paralyz', 'e ed ing'], ['catalys', 'catalyz', 'e ed ing'],
	// doubled / single l
	['travelled', 'traveled', ''], ['travelling', 'traveling', ''], ['traveller', 'traveler', ' s'], ['cancelled', 'canceled', ''],
	['cancelling', 'canceling', ''], ['labelled', 'labeled', ''], ['labelling', 'labeling', ''], ['modelled', 'modeled', ''],
	['modelling', 'modeling', ''], ['fuelled', 'fueled', ''], ['fuelling', 'fueling', ''], ['levelled', 'leveled', ''],
	['levelling', 'leveling', ''], ['marvelled', 'marveled', ''], ['marvelling', 'marveling', ''], ['marvellous', 'marvelous', ' ly'],
	['quarrelled', 'quarreled', ''], ['quarrelling', 'quarreling', ''], ['signalled', 'signaled', ''], ['signalling', 'signaling', ''],
	['tunnelled', 'tunneled', ''], ['tunnelling', 'tunneling', ''], ['jewellery', 'jewelry', ''], ['jeweller', 'jeweler', ' s'],
	['woollen', 'woolen', ' s'], ['counsellor', 'counselor', ' s'], ['dialled', 'dialed', ''], ['dialling', 'dialing', ''],
	['duelled', 'dueled', ''], ['grovelled', 'groveled', ''], ['grovelling', 'groveling', ''], ['shovelled', 'shoveled', ''],
	['swivelled', 'swiveled', ''], ['rivalled', 'rivaled', ''], ['totalled', 'totaled', ''], ['equalled', 'equaled', ''],
	['channelled', 'channeled', ''], ['funnelled', 'funneled', ''], ['pencilled', 'penciled', ''], ['chiselled', 'chiseled', ''],
	['panelled', 'paneled', ''], ['gruelling', 'grueling', ''], ['revelled', 'reveled', ''], ['revelling', 'reveling', ''],
	['unravelled', 'unraveled', ''], ['unravelling', 'unraveling', ''], ['snivelling', 'sniveling', ''], ['travelogue', 'travelog', ' s'],
	['fulfil', 'fulfill', ' s'], ['fulfilment', 'fulfillment', ''], ['enrol', 'enroll', ' s'], ['enrolment', 'enrollment', ' s'],
	['skilful', 'skillful', ' ly'], ['wilful', 'willful', ' ly'], ['instalment', 'installment', ' s'], ['distil', 'distill', ' s'], ['instil', 'instill', ' s'],
	// -ogue / -og
	['catalogue', 'catalog', ' s'], ['catalogued', 'cataloged', ''], ['cataloguing', 'cataloging', ''], ['analogue', 'analog', ' s'],
	// other
	['grey', 'gray', ' s ed ing er est ish ness'], ['plough', 'plow', ' s ed ing'], ['sceptic', 'skeptic', ' s al ally ism'],
	['aluminium', 'aluminum', ''], ['pyjama', 'pajama', ' s'], ['aeroplane', 'airplane', ' s'], ['moustache', 'mustache', ' s d'],
	['sulphur', 'sulfur', ' ous'], ['foetus', 'fetus', ' es'], ['oestrogen', 'estrogen', ''], ['haemorrhage', 'hemorrhage', ' s d'],
	['anaemia', 'anemia', ''], ['anaemic', 'anemic', ''], ['anaesthetic', 'anesthetic', ' s'], ['paediatric', 'pediatric', ''],
	['encyclopaedia', 'encyclopedia', ' s'], ['omelette', 'omelet', ' s'], ['cosy', 'cozy', ''], ['cosier', 'cozier', ''], ['cosiest', 'coziest', ''],
	// -ise / -ize (British also accepts -ize)
	['realis', 'realiz', 'e es ed ing ation ations', true], ['recognis', 'recogniz', 'e es ed ing able', true],
	['organis', 'organiz', 'e es ed ing er ers ation ations ational', true], ['apologis', 'apologiz', 'e es ed ing', true],
	['criticis', 'criticiz', 'e es ed ing', true], ['emphasis', 'emphasiz', 'e es ed ing', true], ['memoris', 'memoriz', 'e es ed ing', true],
	['summaris', 'summariz', 'e es ed ing', true], ['sympathis', 'sympathiz', 'e es ed ing er ers', true], ['theoris', 'theoriz', 'e es ed ing', true],
	['authoris', 'authoriz', 'e es ed ing ation', true], ['characteris', 'characteriz', 'e es ed ing ation ations', true],
	['civilis', 'civiliz', 'e es ed ing ation ations', true], ['colonis', 'coloniz', 'e es ed ing ation er ers', true],
	['finalis', 'finaliz', 'e es ed ing', true], ['harmonis', 'harmoniz', 'e es ed ing', true], ['idolis', 'idoliz', 'e es ed ing', true],
	['legalis', 'legaliz', 'e es ed ing', true], ['minimis', 'minimiz', 'e es ed ing', true], ['mobilis', 'mobiliz', 'e es ed ing ation', true],
	['modernis', 'moderniz', 'e es ed ing ation', true], ['neutralis', 'neutraliz', 'e es ed ing', true], ['normalis', 'normaliz', 'e es ed ing', true],
	['patronis', 'patroniz', 'e es ed ing', true], ['prioritis', 'prioritiz', 'e es ed ing', true], ['rationalis', 'rationaliz', 'e es ed ing ation', true],
	['specialis', 'specializ', 'e es ed ing ation', true], ['stabilis', 'stabiliz', 'e es ed ing er ers', true], ['standardis', 'standardiz', 'e es ed ing', true],
	['symbolis', 'symboliz', 'e es ed ing', true], ['utilis', 'utiliz', 'e es ed ing ation', true], ['visualis', 'visualiz', 'e es ed ing ation', true],
	['agonis', 'agoniz', 'e es ed ing', true], ['scrutinis', 'scrutiniz', 'e es ed ing', true], ['terroris', 'terroriz', 'e es ed ing', true],
	['vaporis', 'vaporiz', 'e es ed ing', true], ['jeopardis', 'jeopardiz', 'e es ed ing', true], ['fantasis', 'fantasiz', 'e es ed ing', true],
	['hypnotis', 'hypnotiz', 'e es ed ing', true], ['mesmeris', 'mesmeriz', 'e es ed ing', true], ['ostracis', 'ostraciz', 'e es ed ing', true],
	['pulveris', 'pulveriz', 'e es ed ing', true], ['scandalis', 'scandaliz', 'e es ed ing', true], ['tantalis', 'tantaliz', 'e es ed ing', true],
	['vandalis', 'vandaliz', 'e es ed ing', true], ['galvanis', 'galvaniz', 'e es ed ing', true], ['popularis', 'populariz', 'e es ed ing', true],
	['publicis', 'publiciz', 'e es ed ing', true], ['familiaris', 'familiariz', 'e es ed ing', true], ['sterilis', 'steriliz', 'e es ed ing', true],
];

/** Every lower-case form of a pair, with its variety and counterpart. */
export const SPELLING_FORMS: ReadonlyMap<string, SpellingForm> = (() => {
	const forms = new Map<string, SpellingForm>();
	for (const [british, american, suffixes, ize] of FAMILIES) {
		for (const suffix of suffixes.split(' ')) {
			const b = british + suffix, a = american + suffix;
			if (forms.has(b) || forms.has(a)) continue;
			forms.set(b, { pair: b, variety: 'british', counterpart: a, ize: !!ize });
			forms.set(a, { pair: b, variety: 'american', counterpart: b, ize: !!ize });
		}
	}
	return forms;
})();

/**
 * Open, closed and hyphenated forms that differ in meaning, so they are never grouped as variants (D5): fixed
 * expressions with a function word, phrasal verbs beside their nouns, and prefixed words whose hyphen changes the word.
 * Listed by the closed spelling.
 */
export const COMPOUND_EXCLUSIONS: ReadonlySet<string> = new Set(`
	everyday maybe awhile anyone everyone someone sometime sometimes anyway anymore already altogether always into onto
	nobody everybody somebody anybody anything everything something nothing anyplace someplace inasmuch insofar
	setup login logout backup workout breakdown turnover makeup checkout takeoff signup runaway lookout handout blackout
	giveaway cutoff lineup pickup holdup standby hangover layout walkout showdown dropout breakup breakthrough rundown
	getaway pushover standoff lockdown startup tipoff mixup closeup wakeup writeup kickoff knockout sellout payback
	darkroom greenhouse blackbird highlight hothouse whitewash bluebird redhead
	recover resign recreation repress reform resort recount release retreat recollect coop reprint redress
	`.split(/\s+/u).filter(Boolean));

/** Titles checked on their own in a sentence ("the King" against "the king"); never before a name. */
export const TITLE_WORDS: ReadonlySet<string> = new Set(`
	king queen prince princess emperor empress tsar tsarina czar khan shah sultan pharaoh regent monarch
	lord lady duke duchess baron baroness earl countess marquess viscount knight dame
	captain commander colonel lieutenant sergeant admiral chancellor senator president governor mayor sheriff minister
	pope bishop archbishop cardinal abbot abbess archdeacon professor doctor majesty highness lordship ladyship
	`.split(/\s+/u).filter(Boolean));

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
	'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** The English cardinal word for 0–99 (hyphenated compounds), or null. */
export function numberWord(value: number): string | null {
	if (!Number.isInteger(value) || value < 0 || value > 99) return null;
	if (value < 20) return ONES[value]!;
	const ten = TENS[Math.floor(value / 10)]!, one = value % 10;
	return one ? `${ten}-${ONES[one]}` : ten;
}

/** Cardinal number words 0–99 and their values. */
export const NUMBER_WORDS: ReadonlyMap<string, number> = new Map(Array.from({ length: 100 }, (_unused, value) => [numberWord(value)!, value]));
