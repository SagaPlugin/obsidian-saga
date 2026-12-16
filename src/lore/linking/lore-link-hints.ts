import { loreMatchKey } from '../lore-model';

/** Fixed-size, conservative per-file dependency hints, never retained manuscript text. */
export class LoreLinkHints {
	private bits = new Uint8Array(512);
	private static hash(word: string): number {
		let hash = 2166136261;
		for (let index = 0; index < word.length; index++) hash = Math.imul(hash ^ word.charCodeAt(index), 16777619);
		return hash >>> 0;
	}
	*collect(source: string): Generator<void> {
		const words = /[\p{L}\p{N}\p{M}_]+/gu;
		let match: RegExpExecArray | null, count = 0;
		while ((match = words.exec(source))) {
			const hash = LoreLinkHints.hash(loreMatchKey(match[0])) % 4096;
			this.bits[hash >>> 3]! |= 1 << (hash & 7);
			if (++count % 512 === 0) yield;
		}
	}
	mayContain(phrase: string): boolean {
		const word = /[\p{L}\p{N}\p{M}_]+/u.exec(loreMatchKey(phrase))?.[0];
		if (!word) return true;
		// A first-word plural can be a match as well. False positives cost a file rescan only.
		return [word, word + 's', word + 'es', word.replace(/y$/u, 'ies')].some(value => {
			const hash = LoreLinkHints.hash(value) % 4096;
			return !!(this.bits[hash >>> 3]! & (1 << (hash & 7)));
		});
	}
}
