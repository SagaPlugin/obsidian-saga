// Character style sheets (D16): an informed, disclosed guess at who speaks a dialogue passage, from the dialogue tags
// Editorial already recognizes. A tag whose subject is `I` belongs to the scene's POV character; a tag whose subject is
// a character's name or alias (optionally after an honorific or title) belongs to that character. Pronouns, descriptions,
// possessives, ambiguous names and tags without a subject attribute nothing, and nothing crosses a paragraph: an untagged
// passage takes the speaker of its paragraph's tags only when they all name one character. Action beats and turn-taking
// are never read. Pure and derived per scene: nothing is stored or written to notes.
import { dialogueTagSubjects, fold, type SceneParts } from './editorial-analysis';
import { TITLE_WORDS } from './consistency-lexicon';
import { formKey } from './style-sheet';

export interface SpeakerNameInput { path: string; title: string; aliases: readonly string[] }

let nextNamesId = 1;

/** Character names (titles and aliases) a tag subject can resolve to; a name shared by several characters resolves to none. */
export class SpeakerNames {
	private readonly byName = new Map<string, Set<string>>();
	private readonly titles = new Map<string, string>();
	/** Every name, for comparing two sets of names. */
	readonly revision: string;
	/** A compact identity for cache keys (callers keep one instance while the names are unchanged). */
	readonly id = nextNamesId++;

	constructor(inputs: readonly SpeakerNameInput[]) {
		const revision: string[] = [];
		for (const input of inputs) {
			if (this.titles.has(input.path)) continue;
			this.titles.set(input.path, input.title);
			const forms = [input.title, ...input.aliases].map(form => form.normalize('NFKC').replace(/\s+/gu, ' ').trim()).filter(Boolean);
			for (const form of forms) {
				const key = formKey(form, false), paths = this.byName.get(key) ?? new Set<string>();
				paths.add(input.path);
				this.byName.set(key, paths);
			}
			revision.push(`${input.path}\u0000${forms.join('\u0001')}`);
		}
		this.revision = revision.sort().join('\u0002');
	}

	/** The one character named exactly `name` (case-insensitive), or null. */
	resolve(name: string): string | null {
		const paths = this.byName.get(formKey(name, false));
		return paths?.size === 1 ? [...paths][0]! : null;
	}

	/** Display name of a character path: its title, else the file name. */
	title(path: string): string { return this.titles.get(path) ?? path.split('/').pop()?.replace(/\.md$/iu, '') ?? path; }
}

/** What Consistency needs to know voices: character names, and each scene's resolved POV note (or null). */
export interface VoiceSource { names: SpeakerNames; pov(path: string): string | null }

/** A passage's attributed speaker and the tag it rests on (`via: 'paragraph'` when taken from a tag in its paragraph). */
export interface PassageVoice { path: string; tag: string; via: 'tag' | 'paragraph' }
/** One scene's voices: the narration's (the POV character, or none) and each passage's, aligned with `parts.dialogue`. */
export interface SceneVoices { pov: string | null; passages: readonly (PassageVoice | null)[] }
/** The voice at one position: narration of the POV character, or a passage's attributed speaker. */
export interface VoiceAt { path: string; source: 'narration' | 'dialogue'; tag?: string; via?: 'tag' | 'paragraph' }

const PRONOUNS = new Set(['he', 'she', 'they', 'we', 'you', 'it']);
const DETERMINERS = new Set(['the', 'a', 'an', 'his', 'her', 'my', 'their', 'our', 'your', 'its', 'this', 'that']);
const HONORIFIC = /^(?:mr|mrs|ms|miss|dr|st|prof|sr|jr|capt|lt|sgt|col|gen|rev|sir|dame|lady|lord|master|mistress|madam|madame)\.?\s+/iu;

/** The speaker a tag subject names: the POV character for `I`, or one character by name; otherwise null. */
function subjectSpeaker(parts: SceneParts, subject: readonly [number, number], pov: string | null, names: SpeakerNames): string | null {
	const [first, last] = subject;
	const words = parts.lower.slice(first, last + 1).map(fold);
	if (words.length === 1 && words[0] === 'i') return pov;
	if (words.some(word => word === 'i' || PRONOUNS.has(word) || DETERMINERS.has(word) || /'s$/u.test(word))) return null;
	const text = parts.text.slice(parts.from[first], parts.to[last]).replace(/\s+/gu, ' ').trim();
	const exact = names.resolve(text);
	if (exact) return exact;
	const honorific = HONORIFIC.exec(text);
	if (honorific) return names.resolve(text.slice(honorific[0].length));
	const space = text.indexOf(' ');
	if (space > 0 && TITLE_WORDS.has(fold(text.slice(0, space).toLowerCase()))) return names.resolve(text.slice(space + 1));
	return null;
}

/** Attribute every passage of a scene. Untagged passages and tags that name no one stay unattributed. */
export function sceneVoices(parts: SceneParts, pov: string | null, names: SpeakerNames): SceneVoices {
	const found: { speakers: (string | null)[]; tag: string }[] = parts.dialogue.map(() => ({ speakers: [], tag: '' }));
	for (const tag of dialogueTagSubjects(parts)) {
		const speaker = tag.subject ? subjectSpeaker(parts, tag.subject, pov, names) : null;
		const text = parts.text.slice(parts.from[tag.first], parts.to[tag.last]).replace(/\s+/gu, ' ');
		for (const index of tag.passages) {
			const entry = found[index];
			if (!entry) continue;
			entry.speakers.push(speaker);
			if (!entry.tag) entry.tag = text;
		}
	}
	const passages: (PassageVoice | null)[] = found.map(entry => {
		const speaker = entry.speakers[0] ?? null;
		return speaker && entry.speakers.every(other => other === speaker) ? { path: speaker, tag: entry.tag, via: 'tag' } : null;
	});
	// The same paragraph: an untagged passage takes the one speaker every tagged passage of its paragraph names.
	let passage = 0;
	for (const paragraph of parts.paragraphs) {
		const inside: number[] = [];
		while (passage < parts.dialogue.length && parts.dialogue[passage]!.first < paragraph.end) {
			if (parts.dialogue[passage]!.first >= paragraph.first) inside.push(passage);
			passage++;
		}
		const tagged = inside.filter(index => found[index]!.speakers.length);
		if (!tagged.length || tagged.length === inside.length) continue;
		const speaker = passages[tagged[0]!]?.path;
		if (!speaker || !tagged.every(index => passages[index]?.path === speaker)) continue;
		for (const index of inside) if (!found[index]!.speakers.length) passages[index] = { path: speaker, tag: passages[tagged[0]!]!.tag, via: 'paragraph' };
	}
	return { pov, passages };
}

/** The voice at visible offset `offset`: inside a passage, its attributed speaker (or none); otherwise the POV character. */
export function voiceAt(parts: SceneParts, voices: SceneVoices, offset: number): VoiceAt | null {
	const list = parts.dialogue;
	let low = 0, high = list.length;
	while (low < high) { const mid = (low + high) >>> 1; if (list[mid]!.to <= offset) low = mid + 1; else high = mid; }
	const passage = list[low];
	if (passage && passage.from <= offset && offset < passage.to) {
		const voice = voices.passages[low];
		return voice ? { path: voice.path, source: 'dialogue', tag: voice.tag, via: voice.via } : null;
	}
	return voices.pov ? { path: voices.pov, source: 'narration' } : null;
}
