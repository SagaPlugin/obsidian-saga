import { CITY_CARTOGRAPHY, type CityCartography, type MapView } from '../../maps-model';

/** How the shared engine draws a City's building fabric in one style (`L.FABRIC.STYLE` in the Lab's `fabric.js`): switches
 * between drawings of the same derived parts, never a change to them. */
export interface FabricStyle {
	shadows: boolean; treeShadows: boolean; roofs: 'shaded' | 'flat' | 'plan'; edges: 'lines' | 'facets' | 'none'; ridges: boolean;
	plots: 'lines' | 'facets' | 'none'; beds: boolean; courses: boolean; weather: boolean; hatch: boolean; stalls: boolean;
	/** Close-up detail: lobed, lit crowns; chimneys; hedges round garden plots; striped stall awnings. */
	crowns: boolean; chimneys: boolean; hedges: boolean; awnings: boolean;
	/** Close-up detail: goods, doorsteps, yard gates, stones and tufts; a landmark's own detail; quay faces, posts and cranes; boat
	 * variety; a survey's plot-corner ticks; an atlas's shaded footprint edges (`L.FABRIC.STYLE`). */
	props: boolean; ornaments: 'none' | 'illustrated' | 'atlas' | 'survey'; waterfront: 'none' | 'illustrated' | 'atlas' | 'survey'; boats: 'plain' | 'varied'; ticks: boolean; shade: boolean;
	/** What encloses a yard, and kitchen gardens in beds; and what tells one roof from the next close up (parapets, dormers, galleries,
	 * patches, a trade's own marks, a taller neighbour's shadow). */
	yards: boolean; roofDetail: boolean;
	/** Above zero, a distant reading draws each tile pixel's share of roof and crown, multiplied by this. */
	coverage: number;
}
/** One cartographic style of a City map. Its inks are stylesheet rules under `[data-city-cartography="<id>"]` on the City
 * surface (`styles.css`), resolved once per renderer like every other City ink; its drawing switches are `fabric`.
 * Adding a style is an id in `CITY_CARTOGRAPHY`, an entry here and its block of inks. */
export interface CityCartographyStyle { id: CityCartography; label: string; description: string; icon: string; fabric: FabricStyle }
export const CITY_CARTOGRAPHY_STYLES: Record<CityCartography, CityCartographyStyle> = {
	illustrated: { id: 'illustrated', label: 'Illustrated', icon: 'brush',
		description: 'A rich premodern map: varied roof materials, courses and shading, streets by surface, gardens, woods and fields.',
		fabric: { shadows: true, treeShadows: true, roofs: 'shaded', edges: 'lines', ridges: true, plots: 'lines', beds: true, courses: true, weather: true, hatch: false, stalls: true, coverage: 1.35, crowns: true, chimneys: true, hedges: true, awnings: true, props: true, ornaments: 'illustrated', waterfront: 'illustrated', boats: 'varied', ticks: false, shade: false, yards: true, roofDetail: true } },
	atlas: { id: 'atlas', label: 'Classic atlas', icon: 'book-open',
		description: 'Restrained traditional cartography: clear geography, a cased street hierarchy and clean architectural forms.',
		fabric: { shadows: false, treeShadows: false, roofs: 'flat', edges: 'lines', ridges: false, plots: 'none', beds: false, courses: false, weather: false, hatch: false, stalls: false, coverage: 1.2, crowns: false, chimneys: false, hedges: false, awnings: false, props: false, ornaments: 'atlas', waterfront: 'atlas', boats: 'plain', ticks: false, shade: true, yards: false, roofDetail: false } },
	survey: { id: 'survey', label: 'Architectural survey', icon: 'ruler',
		description: 'A precise plan: building footprints, parcels, courtyards, streets and structure, with landmarks hatched.',
		fabric: { shadows: false, treeShadows: false, roofs: 'plan', edges: 'facets', ridges: false, plots: 'facets', beds: false, courses: false, weather: false, hatch: true, stalls: false, coverage: 1.1, crowns: false, chimneys: false, hedges: false, awnings: false, props: false, ornaments: 'survey', waterfront: 'survey', boats: 'plain', ticks: true, shade: false, yards: false, roofDetail: false } },
};
export const DEFAULT_CITY_CARTOGRAPHY: CityCartography = 'illustrated';
/** The style a view draws a City in; a view that names none, or an unknown one, is Illustrated. */
export function viewCartography(view: Pick<MapView, 'cartography'> | undefined): CityCartography {
	const id = view?.cartography; return id && (CITY_CARTOGRAPHY as readonly string[]).includes(id) ? id : DEFAULT_CITY_CARTOGRAPHY;
}
export function cityCartographyStyle(id: string | null | undefined): CityCartographyStyle {
	return CITY_CARTOGRAPHY_STYLES[(CITY_CARTOGRAPHY as readonly string[]).includes(id ?? '') ? id as CityCartography : DEFAULT_CITY_CARTOGRAPHY];
}
