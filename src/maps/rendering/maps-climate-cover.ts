import type { MapDocument, MapPoint } from '../maps-model';
import { fbm, smoothstep, type Field } from '../landscape/maps-v2-fields';

/** How the climate of accepted ground shows in a Region's or Country's drawing. The ground, the forest canopy and the
 * mountain illustration all read these rules, so that snow and dry colour lie in the same places on each. They colour a
 * drawing only: no cover is classified again and nothing is stored. */

/** How much of the ground lies under snow, 0 to 1. It begins with the last cold forests, a little below where a City or Village map has its first drifts. */
export const snowShare = (temperature: number): number => 1 - smoothstep(.04, .3, temperature);
/** How dry the land looks, 0 to 1. Cold ground is never sandy, however little falls on it. */
export const dryShare = (moisture: number, temperature: number): number => (1 - smoothstep(.2, .46, moisture)) * smoothstep(.26, .42, temperature);
/** How far growth climbs in hot, wet country, 0 to 1. */
export const lushShare = (moisture: number, temperature: number): number => smoothstep(.55, .75, moisture) * smoothstep(.55, .7, temperature);

/** Where snow gathers first: one field in map space, the same for everything drawn on a map. Drawn out along the wind, so it lies in drifts and not in pools. */
export function snowField(doc: MapDocument): (p: MapPoint) => number {
	const { widthKm, heightKm } = doc.generator.v2!.recipe.extent, aspect = widthKm / heightKm, along = Math.cos(WIND), across = Math.sin(WIND);
	const broad: Field = fbm(`${doc.generator.seed}:snow-lie`, 2, 6), ragged: Field = fbm(`${doc.generator.seed}:snow-edge`, 3, 22, .62);
	return p => { const x = p[0] * aspect, y = p[1], u = (x * along + y * across) * .42, v = y * along - x * across; return broad(x, y) * .5 + ragged(u, v) * .95; };
}
const WIND = -.45;
/** Snow lies where this is above 0: a few patches where the cold begins, most of the ground in the deepest cold, never a whole sheet. */
export const snowDepth = (share: number, lie: number): number => lie + share * 1.02 - .74;
