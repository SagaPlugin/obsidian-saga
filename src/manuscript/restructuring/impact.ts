import { binderCoreTitle } from '../../binder/binder-items';

/** A choice: a short label, an optional muted second line and, for a manuscript item, its full path as tooltip. */
export interface ManuscriptImpactOption { value: string; label: string; detail?: string; path?: string }
export interface ManuscriptImpact {
	key: string;
	group: string;
	subject: string;
	consequence: string;
	options?: readonly ManuscriptImpactOption[];
	defaultValue?: string;
}

/** The Binder title of a manuscript path (scene, Chapter or other note), without numeric prefix or extension. */
export function manuscriptTitle(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1), extension = /\.([^./]+)$/u.exec(name)?.[1];
	const folder = !extension;
	return binderCoreTitle(name, folder, extension) || name.replace(/\.md$/iu, '');
}

/** A Binder item as a choice: its title, its parent folder's title as the second line, its path as tooltip. */
export function manuscriptOption(path: string, value = path): ManuscriptImpactOption {
	const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
	return { value, label: manuscriptTitle(path), path, ...(parent ? { detail: manuscriptTitle(parent) } : {}) };
}

/** Repeated planning with the same captured inputs resolves choices by stable entity/field keys. */
export class ManuscriptImpacts {
	readonly items: ManuscriptImpact[] = [];
	constructor(private answers: ReadonlyMap<string, string> = new Map()) {}

	add(impact: ManuscriptImpact): void {
		if (this.items.some(item => item.key === impact.key)) throw new Error('Duplicate restructuring review item ' + impact.key);
		this.items.push(impact);
	}

	choose(impact: ManuscriptImpact & { options: NonNullable<ManuscriptImpact['options']> }): string {
		this.add(impact);
		const answer = this.answers.get(impact.key) ?? impact.defaultValue;
		if (answer !== undefined && !impact.options.some(option => option.value === answer)) throw new Error('The reviewed choice changed for ' + impact.subject);
		if (!impact.options.length) throw new Error('No supported choice for ' + impact.subject);
		// The first option is only a provisional calculation until review supplies every required answer.
		return answer ?? impact.options[0]!.value;
	}

	assertResolved(): void {
		for (const item of this.items) {
			if (item.options && !item.options.some(o => o.value === (this.answers.get(item.key) ?? item.defaultValue)))
				throw new Error('Choose a resolution for ' + item.subject);
		}
		for (const key of this.answers.keys()) if (!this.items.some(item => item.key === key && item.options))
			throw new Error('The reviewed restructuring choices are stale.');
	}
}
