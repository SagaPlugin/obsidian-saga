/** Region V2 semantic taxonomy: persisted feature kinds are leaves of families, and families of
 * realms. Every leaf is derived from simulated fields, never drawn as decoration. */
export type TerrainFamily = 'ice' | 'mountain' | 'upland' | 'coast' | 'wetland' | 'dryland' | 'lowland' | 'forest';
export type TerrainRealm = 'highland' | 'water-edge' | 'open' | 'wooded';
export const TERRAIN_REALMS: Readonly<Record<TerrainFamily, TerrainRealm>> = {
	ice: 'highland', mountain: 'highland', upland: 'highland', coast: 'water-edge', wetland: 'water-edge', dryland: 'open', lowland: 'open', forest: 'wooded',
};
/** `absorbs` false marks a kind bound to its physical context (a shore, standing water): cleanup
 * never assigns it to another cell and never removes it, whatever its size. */
interface TerrainKind { family: TerrainFamily; label: string; /** Minimum connected share of the mesh. */ share: number; absorbs: boolean; }
const kind = (family: TerrainFamily, label: string, share = .008, absorbs = true): TerrainKind => ({ family, label, share, absorbs });
const bound = (family: TerrainFamily, label: string) => kind(family, label, 0, false);
export const REGION_V2_TERRAIN: Readonly<Record<string, TerrainKind>> = {
	'glacier': kind('ice', 'Glacier', .003), 'ice-field': kind('ice', 'Ice field', .003),
	'alpine': kind('mountain', 'Alpine heights', .003), 'mountain': kind('mountain', 'Mountains', .003),
	'alpine-meadow': kind('upland', 'Alpine meadow'), 'highland': kind('upland', 'Highland'), 'hills': kind('upland', 'Hills'), 'badlands': kind('upland', 'Badlands'),
	'sea-cliff': bound('coast', 'Sea cliffs'), 'beach': bound('coast', 'Beach'),
	'delta': bound('wetland', 'River delta'), 'salt-marsh': bound('wetland', 'Salt marsh'), 'marsh': bound('wetland', 'Marsh'), 'swamp': bound('wetland', 'Swamp'), 'bog': bound('wetland', 'Bog'),
	'salt-flat': bound('dryland', 'Salt flat'), 'desert': kind('dryland', 'Desert'), 'scrubland': kind('dryland', 'Scrubland'), 'steppe': kind('dryland', 'Steppe'),
	'savanna': kind('lowland', 'Savanna'), 'grassland': kind('lowland', 'Grassland'), 'tundra': kind('lowland', 'Tundra'),
	'woodland': kind('forest', 'Open woodland'), 'broadleaf-forest': kind('forest', 'Broadleaf forest'),
	'conifer-forest': kind('forest', 'Conifer forest'), 'taiga': kind('forest', 'Taiga'), 'tropical-forest': kind('forest', 'Tropical forest'), 'tropical-seasonal-forest': kind('forest', 'Tropical seasonal forest'),
	'temperate-rainforest': kind('forest', 'Temperate rainforest'), 'tropical-rainforest': kind('forest', 'Tropical rainforest'),
};
const OTHER_LABELS: Readonly<Record<string, string>> = {
	'land': 'Land', 'sea': 'Sea', 'ocean-deep': 'Deep ocean', 'ocean': 'Open sea', 'ocean-shallow': 'Coastal shallows', 'lake': 'Lake', 'salt-lake': 'Salt lake', 'ridge': 'Mountain ridge',
	'river-major': 'Major river', 'river': 'River', 'stream': 'Headwater stream',
	'elevation-0': 'Lowland', 'elevation-1': 'Low rise', 'elevation-2': 'Upland', 'elevation-3': 'High ground', 'elevation-4': 'Peaks',
	'frigid': 'Frigid climate', 'cold': 'Cold climate', 'temperate': 'Temperate climate', 'warm': 'Warm climate', 'hot': 'Hot climate',
};
export function regionV2Label(value: string): string { return REGION_V2_TERRAIN[value]?.label ?? OTHER_LABELS[value] ?? ''; }
export const ELEVATION_BANDS = [.1, .22, .38, .58] as const;
export const CLIMATE_BANDS = ['frigid', 'cold', 'temperate', 'warm', 'hot'] as const;
export function elevationBand(height: number): string { return `elevation-${ELEVATION_BANDS.filter(limit => height >= limit).length}`; }
export function climateBand(temperature: number): string { return CLIMATE_BANDS[[.08, .3, .58, .76].filter(limit => temperature >= limit).length]!; }
/** A river's class follows its hierarchy and its share of all runoff, never its drawing order. */
export function riverClass(share: number, order: number): string { return share >= .15 || order >= 3 ? 'river-major' : share >= .04 || order >= 2 ? 'river' : 'stream'; }

/** Physical inputs of one land cell. `slope` is the height gradient per map height; `wetness` is
 * ground saturation from climate moisture, drained runoff, basins and standing water; `basin` is
 * the depth below the cell's drainage spill level; `flux` is its share of all accumulated runoff. */
export interface TerrainCell {
	/** Derived local maximum minus minimum height; absent in callers using the earlier altitude-only contract. */ relativeRelief?: number;
	height: number; slope: number; temperature: number; moisture: number; /** Moisture adjusted by forest preference and regional variation. */ vegetation: number;
	wetness: number; coast: boolean; basin: number; flux: number;
}
export const TERRAIN_SLOPE = { gentle: .55, hilly: 1.1, steep: 2.4, sheer: 4.5 } as const;
export const TERRAIN_WET = .55;
/** High ground, or sheer upland, that also stands out of the country around it: what every map calls mountain, whatever its climate. */
export const mountainous = (height: number, slope: number, relief: number | undefined): boolean => (relief === undefined || relief >= .05) && (height >= .6 || height >= .5 && slope >= TERRAIN_SLOPE.sheer);
/** The temperature below which ground is permanent ice; from here up to about .08 it lies under snow and can be lived on. Cover accepted before `biome-cover-2` was ice from .06 down. */
export const ICE_LINE = .01;
const EARLIER_ICE_LINE = .06;
/** The vegetation a forest needs in the cold: more the colder it is, so that dry or open ground stays tundra. No tree stands below TREE_LINE. */
const TREE_LINE = .035, boreal = (temperature: number): number => .53 + Math.max(0, .22 - temperature) * 1.2;
/** Ordered physical rules: ice, relief, saturated ground, coast, then climate cover. */
export function classifyLegacyTerrain(cell: TerrainCell, ice = EARLIER_ICE_LINE): string {
	const { height: h, temperature: t, moisture: m, slope, vegetation: v } = cell;
	if (t < ice) return h >= .5 ? 'glacier' : 'ice-field';
	if (mountainous(h, slope, cell.relativeRelief)) return t < .2 ? 'alpine' : 'mountain';
	if (slope < TERRAIN_SLOPE.gentle && h < .4) {
		if (cell.wetness >= TERRAIN_WET) return t < .26 ? 'bog' : cell.coast ? cell.flux >= .08 ? 'delta' : 'salt-marsh' : t >= .62 && v >= .62 ? 'swamp' : 'marsh';
		if (cell.basin > .004 && m < .24 && t >= .4) return 'salt-flat';
	}
	if (cell.coast && slope >= TERRAIN_SLOPE.steep) return 'sea-cliff';
	if (cell.coast && slope < TERRAIN_SLOPE.gentle / 2 && h < .06) return 'beach';
	if (t < .16) return 'tundra';
	// Above the treeline: cold high ground that is not yet bare rock.
	if (h >= .46 && t < .32 && m >= .27) return 'alpine-meadow';
	const hot = t >= .66, hilly = h >= .28 && slope >= TERRAIN_SLOPE.hilly, high = h >= .42;
	if (m < (hot ? .2 : .15)) return hilly ? 'badlands' : 'desert';
	if (m < (hot ? .34 : .27)) return hilly ? 'badlands' : high ? 'highland' : hot ? 'scrubland' : 'steppe';
	if (v < .52) return hilly ? 'hills' : high ? 'highland' : hot ? 'savanna' : 'grassland';
	if (v < .62) return 'woodland';
	return hot ? 'tropical-forest' : t < .24 ? 'taiga' : t < .36 ? 'conifer-forest' : 'broadleaf-forest';
}
/** Compact climate cover. Structural rock, ice and physically bound wet/shore ground
 * retain precedence; open and wooded cover otherwise follows temperature and water supply.
 * `cold` false reads the rules of `biome-cover-1`, under which no forest grew below .22. */
export function classifyTerrain(cell: TerrainCell, cold = true): string {
	const { height: h, temperature: t, moisture: m, vegetation: v } = cell;
	const structural = classifyLegacyTerrain(cell, cold ? ICE_LINE : EARLIER_ICE_LINE);
	if (['ice', 'mountain', 'wetland', 'coast'].includes(REGION_V2_TERRAIN[structural]!.family) || structural === 'salt-flat') return structural;
	if (t < .22) return cold && t >= TREE_LINE && h < .46 && m >= .46 && v >= boreal(t) ? 'taiga' : 'tundra';
	if (h >= .46 && t < .32 && m >= .27) return 'alpine-meadow';
	const hot = t >= .66;
	if (m < .19 && t >= .38) return 'desert';
	if (m < .3) return hot ? 'scrubland' : 'steppe';
	if (m < .4 && hot) return 'scrubland';
	if (v < .53 || m < .4) return hot ? 'savanna' : 'grassland';
	if (t < .36) return m >= .46 ? 'taiga' : 'grassland';
	if (v < .61) return 'woodland';
	if (hot) return m >= .74 ? 'tropical-rainforest' : 'tropical-seasonal-forest';
	return m >= .76 ? 'temperate-rainforest' : 'broadleaf-forest';
}
/** Overlapping eligibility envelopes allow soft cleanup at thresholds while prohibiting
 * ecological contradictions. A small physically justified exception may remain small. */
export function terrainSupported(label: string, cell: TerrainCell, cold = true): boolean {
	const { temperature: t, moisture: m, vegetation: v } = cell, family = REGION_V2_TERRAIN[label]?.family;
	if (family === 'mountain') return (cell.relativeRelief ?? 0) >= .05 && cell.height >= .5 && (label !== 'alpine' || t < .23);
	if (family === 'ice') return t < (cold ? ICE_LINE + .015 : .085);
	if (label === 'tundra') return t < .25 && (!cold || t >= ICE_LINE);
	if (label === 'alpine-meadow') return t < .35 && (!cold || t >= .2) && cell.height >= .42 && m >= .24;
	if (label === 'desert') return m < .24 && t >= .35;
	if (label === 'steppe') return m < .36 && t >= .2 && t < .7;
	if (label === 'scrubland') return m < .44 && t >= .6;
	if (label === 'savanna') return t >= .6 && m >= .29 && m < .64;
	if (cold && label === 'taiga' && t < .22) return t >= TREE_LINE - .01 && cell.height < .48 && m >= .4 && v >= boreal(t) - .05;
	if (label === 'taiga' || label === 'conifer-forest') return t >= .19 && t < .4 && m >= .4;
	if (label === 'tropical-rainforest') return t >= .62 && m >= .69 && v >= .61;
	if (label === 'tropical-forest' || label === 'tropical-seasonal-forest') return t >= .62 && m >= .48 && m < .8 && v >= .55;
	if (label === 'temperate-rainforest') return t >= .32 && t < .7 && m >= .7 && v >= .61;
	if (label === 'broadleaf-forest') return t >= .32 && t < .7 && m >= .48 && m < .82 && v >= .55;
	if (label === 'woodland') return t >= .32 && m >= .44 && m < .73 && v >= .47;
	if (label === 'grassland') return t >= .19 && t < .7 && m >= .26 && v < .66;
	return classifyTerrain(cell, cold) === label;
}
/** Wetlands and salt flats are kept at any size; shores, summits and ice from two cells; other cover needs a real mass. */
export function terrainMinimum(value: string, cells: number): number {
	const entry = REGION_V2_TERRAIN[value]; if (entry && !entry.absorbs) return entry.family === 'coast' ? 2 : 1;
	return Math.max(entry?.family === 'ice' || entry?.family === 'mountain' ? 2 : 3, Math.round(cells * (entry?.share ?? .008)));
}
/** Same family first, then the same realm; kinds bound to a coast or standing water never absorb. */
export function terrainAffinity(from: string, to: string): number {
	const target = REGION_V2_TERRAIN[to], source = REGION_V2_TERRAIN[from]; if (!target?.absorbs) return 0;
	return target.family === source?.family ? 3 : source && TERRAIN_REALMS[target.family] === TERRAIN_REALMS[source.family] ? 2 : 1;
}
