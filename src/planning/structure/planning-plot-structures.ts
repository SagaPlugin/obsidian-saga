import { BUILT_IN_STRUCTURES } from './built-in-story-structures';

/**
 * Story structures whose beats Add plot points creates as canonical Plot-point cards. A project selects one
 * (`SagaProject.storyStructure`); each canonical card names its structure and beat in its own Canvas metadata
 * (`plotPointStructure` + `plotPointSubtype`), so cards are recognized without reading project settings.
 */
export type CustomStructureId = `custom-${string}`;
export type StoryStructureId = CustomStructureId | BuiltInStructureId;
export type BuiltInStructureId = 'three-act' | 'eight-point' | 'save-the-cat' | 'heros-journey' | 'seven-point' | 'story-circle';

export interface BeatDefinition {
	readonly subtype: string;
	readonly label: string;
	readonly kind: 'Moment' | 'Phase';
	readonly purpose: string;
	readonly development: readonly string[];
	readonly review: readonly string[];
	readonly section?: string;
	readonly placement?: { readonly start: number; readonly end: number; readonly source?: 'Framework' | 'Saga' };
	readonly placementNote?: string;
	readonly related?: readonly { readonly subtype: string; readonly reason: string }[];
}

export interface PlotPointBeat extends BeatDefinition {
	readonly structure: StoryStructureId;
	readonly structureName?: string;
	/** An identifiable native custom card outside the resolved project definition. */
	readonly storedOnly?: true;
	/** Position in its structure (canonical order and color). */
	readonly index: number;
	/** Number of beats in its structure. */
	readonly count: number;
}

/** How a structure's beats are drawn: in order along a line, or clockwise around a wheel. */
export type StructureLayout = 'linear' | 'circle';

export interface StoryStructureDefinition {
	readonly id: StoryStructureId;
	readonly name: string;
	readonly description: string;
	/** Circular frameworks only; absent means linear. Presentation only: no Canvas geometry or order rule follows from it. */
	readonly layout?: 'circle';
	/** Optional labels of a circular framework's upper and lower halves, shown in the wheel's hub. */
	readonly halves?: readonly [string, string];
	readonly points: readonly PlotPointBeat[];
}

/** Cards created before structures existed carry no `plotPointStructure`; they are Eight-point plot beats. */
export const LEGACY_PLOT_POINT_STRUCTURE: StoryStructureId = 'eight-point';

export const STORY_STRUCTURES: readonly StoryStructureDefinition[] = BUILT_IN_STRUCTURES.map(({ id, name, description, layout, halves, beats }) => ({
	id, name, description, ...(layout && { layout }), ...(halves && { halves }), points: beats.map((beat, index) => ({ ...beat, structure: id, index, count: beats.length })),
}));

export type StoryCatalogueResolver = (id: string) => StoryStructureDefinition | undefined;
const definitions = new Map<string, StoryStructureDefinition>(STORY_STRUCTURES.map(definition => [definition.id, definition]));
export const builtInStoryCatalogue: StoryCatalogueResolver = id => definitions.get(id);

/** Recognized built-in identity. Custom identities additionally require a validated project adoption. */
export function isStoryStructureId(value: unknown): value is BuiltInStructureId {
	return typeof value === 'string' && definitions.has(value);
}

export function storyStructureDefinition(id: StoryStructureId, resolve: StoryCatalogueResolver = builtInStoryCatalogue): StoryStructureDefinition {
	const definition = resolve(id);
	if (!definition) throw new Error('The selected story structure definition is unavailable.');
	return definition;
}

/** The card's own identity always resolves independently of which framework is active. */
export function plotPointBeat(structure: string | undefined, subtype: string | undefined,
	resolve: StoryCatalogueResolver = builtInStoryCatalogue): PlotPointBeat | undefined {
	return subtype ? resolve(structure || LEGACY_PLOT_POINT_STRUCTURE)?.points.find(point => point.subtype === subtype) : undefined;
}
