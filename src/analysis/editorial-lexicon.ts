// Curated, author-reviewable English word lists for Editorial reports (contract D5). They ship as source,
// are not user-editable in this upgrade and are matched against lower-case visible words with typographic
// apostrophes folded to `'`. A word may belong to more than one sensory category; nothing here is a
// judgment about whether a passage succeeds in evoking a sense, or a model of who speaks.

/** Sensory-language candidates by category. Inflected forms are listed explicitly; there is no stemming. */
export const SENSORY_LEXICON = {
	sight: `see sees saw seen seeing look looks looked looking watch watches watched watching glance glanced glances
		stare stared stares staring gaze gazed gazing glimpse glimpsed peer peered gleam gleamed gleaming glint glinted
		glinting glitter glittered glittering glow glowed glowing shimmer shimmered shimmering sparkle sparkled sparkling
		flash flashed flashing flicker flickered flickering shine shone shining bright brighter brightest dim dimmed
		dark darker darkness shadow shadows shadowed light lit pale vivid colour color colours colors red blue green
		yellow golden gold silver grey gray black white crimson scarlet purple violet amber blurred blurry hazy
		visible invisible gleamed`,
	sound: `hear hears heard hearing listen listens listened listening sound sounds sounded noise noises noisy loud
		louder quiet quieter silence silent hush hushed whisper whispered whispering murmur murmured murmuring hum hummed
		humming buzz buzzed buzzing ring rang ringing rung echo echoed echoing crash crashed crashing bang banged
		thud thudded clatter clattered rattle rattled rustle rustled rustling creak creaked creaking crack cracked
		snap snapped roar roared roaring rumble rumbled rumbling howl howled howling shriek shrieked scream screamed
		screaming wail wailed sigh sighed groan groaned hiss hissed thunder thundered chime chimed click clicked
		knock knocked tap tapped song sang sing singing melody`,
	touch: `touch touched touches touching feel feels felt feeling grip gripped grasp grasped stroke stroked brush
		brushed rub rubbed press pressed squeeze squeezed pinch pinched rough smooth soft softer hard harder sharp
		blunt cold colder warm warmer hot hotter cool chill chilled chilly icy freezing burning burn burned burnt
		damp wet dry sticky slick slippery silky velvet coarse prickly itch itched itchy sting stung tingle tingled
		tingling throb throbbed ache ached aching numb heavy weight tender texture`,
	smell: `smell smells smelled smelt smelling scent scents scented odour odor odours odors aroma aromas fragrance
		fragrant perfume perfumed stench stink stank stinking reek reeked reeking whiff sniff sniffed musty musky
		smoky acrid rancid putrid rotten sour fresh-cut incense`,
	taste: `taste tastes tasted tasting flavour flavor flavours flavors savour savor savoured savored sweet sweeter
		sweetness bitter bitterness salty salt sour tangy tart spicy savoury savory bland sugary honeyed metallic
		delicious tasteless lick licked sip sipped swallow swallowed tongue palate`,
} as const;

export type SensoryCategory = keyof typeof SENSORY_LEXICON;
export const SENSORY_CATEGORIES = Object.keys(SENSORY_LEXICON) as SensoryCategory[];
export const SENSORY_LABELS: Readonly<Record<SensoryCategory, string>> = {
	sight: 'Sight', sound: 'Sound', touch: 'Touch', smell: 'Smell', taste: 'Taste',
};

const sensorySets = new Map<SensoryCategory, ReadonlySet<string>>(SENSORY_CATEGORIES.map(category =>
	[category, new Set(SENSORY_LEXICON[category].split(/\s+/).filter(Boolean))]));

/** The categories a normalized word is a candidate for; overlap is intentional. */
export function sensoryCategories(word: string): SensoryCategory[] {
	const result: SensoryCategory[] = [];
	for (const [category, words] of sensorySets) if (words.has(word)) result.push(category);
	return result;
}

/**
 * Speech verbs that can attribute dialogue, as base forms. Inflections (-s, past) are generated below; irregular
 * and doubled pasts are listed explicitly. Action verbs used as beats (nodded, smiled, shrugged, grinned) are
 * deliberately absent: a beat is not a dialogue tag. A verb counts only in a tag position next to a quotation.
 */
const SPEECH_VERB_BASES = `say ask reply answer respond tell add continue begin repeat explain insist agree admit
	announce declare demand inquire enquire query question wonder remark comment observe note mention state suggest
	propose offer promise warn threaten order command instruct beg plead implore entreat urge protest object argue
	counter retort rejoin reason concede confess acknowledge confirm deny correct interrupt interject speak call cry
	shout yell scream shriek screech bellow roar howl holler bark snap snarl growl hiss spit sneer scoff jeer taunt
	mock tease joke jest quip laugh chuckle giggle snicker snigger snort guffaw cackle whisper murmur mutter mumble
	breathe sigh groan moan whine whimper sob wail weep gasp pant croak rasp stammer stutter splutter sputter blurt
	exclaim gush babble ramble prattle chatter drawl purr coo croon sing chirp trill squeak squeal yelp grunt grumble
	complain lament console reassure soothe encourage prompt coax wheedle cajole advise caution remind recall
	recount relate report inform assure swear vow guess muse reflect speculate conclude finish volunteer venture
	greet thank apologize apologise accuse challenge scold chide admonish reprimand rebuke berate lecture boast brag
	gloat marvel exult cheer pray intone recite declaim proclaim pronounce stress emphasize emphasise persist nag
	pester prod probe press rebut whistle mouth rumble thunder bluster huff puff sniff sniffle hum clarify elaborate
	specify point trail chime pipe butt carry go cut break sum`;

/** Bases that are a tag only with their particle: "went on", "cut in", "trailed off". */
const PARTICLE_VERBS: Readonly<Record<string, string>> = {
	go: 'on', carry: 'on', press: 'on', cut: 'in', break: 'in', chime: 'in', butt: 'in', pipe: 'up', trail: 'off', point: 'out', sum: 'up',
};

/** Pasts the regular rules do not form. */
const IRREGULAR_PASTS: Readonly<Record<string, readonly string[]>> = {
	say: ['said'], tell: ['told'], speak: ['spoke'], sing: ['sang'], begin: ['began'], break: ['broke'], cut: ['cut'], go: ['went'],
	weep: ['wept'], swear: ['swore'], spit: ['spat'], plead: ['pleaded', 'pled'], breathe: ['breathed'], hum: ['hummed'],
	snap: ['snapped'], beg: ['begged'], sob: ['sobbed'], quip: ['quipped'], nag: ['nagged'], prod: ['prodded'], admit: ['admitted'],
	rebut: ['rebutted'], butt: ['butted'],
};

const thirdPerson = (base: string): string => /(?:s|sh|ch|x|z)$/.test(base) ? `${base}es`
	: /[^aeiou]y$/.test(base) ? `${base.slice(0, -1)}ies` : base === 'go' ? 'goes' : `${base}s`;
const regularPast = (base: string): string => base.endsWith('e') ? `${base}d`
	: /[^aeiou]y$/.test(base) ? `${base.slice(0, -1)}ied` : `${base}ed`;

export interface SpeechVerbForm { base: string; particle?: string; form: 'base' | 'present' | 'past'; }

/** Every recognized speech-verb form, lower-case with straight apostrophes. */
export const SPEECH_VERB_FORMS: ReadonlyMap<string, SpeechVerbForm> = (() => {
	const forms = new Map<string, SpeechVerbForm>();
	for (const base of SPEECH_VERB_BASES.split(/\s+/).filter(Boolean)) {
		const particle = PARTICLE_VERBS[base];
		const add = (word: string, form: SpeechVerbForm['form']) => { if (!forms.has(word)) forms.set(word, { base, form, ...(particle ? { particle } : {}) }); };
		for (const past of IRREGULAR_PASTS[base] ?? [regularPast(base)]) add(past, 'past');
		add(thirdPerson(base), 'present');
		add(base, 'base');
	}
	return forms;
})();

/**
 * Contracted `'s` forms that are never possessive. Other `'s` words (Mara's, the king's) are left uncounted:
 * possessive and contracted readings cannot be told apart without parsing.
 */
export const CONTRACTED_S_FORMS: ReadonlySet<string> = new Set([
	"it's", "that's", "there's", "here's", "what's", "who's", "where's", "when's", "why's", "how's",
	"he's", "she's", "let's", "everything's", "nothing's", "something's", "everybody's", "nobody's", "somebody's",
]);

const CONTRACTION_SUFFIX = /(?:n't|'re|'ve|'ll|'d|'m)$/;

/** Whether a normalized visible word is a recognized contraction (D3). */
export function isContraction(word: string): boolean {
	return CONTRACTION_SUFFIX.test(word) || CONTRACTED_S_FORMS.has(word);
}
