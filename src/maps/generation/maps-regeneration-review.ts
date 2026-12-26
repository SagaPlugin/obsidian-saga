import type { MapDocument } from '../maps-model';
import { makesWhole, type UpdateStep } from './maps-linked-update';
import { continuityCauses, type ChildSync } from '../landscape/maps-v2-inheritance';
import { routeReviewOnly, seaReviewOnly, takesPlaces } from '../landscape/maps-continuity';
import type { LinkReview } from '../landscape/maps-v2-sync';
import { conflictSummary, type RegenerationPlan } from './maps-regeneration';

/** What the regeneration dialogs say. Each names what changes and what stays, then only the consequences that apply; the
 * rest waits under Details. Pure text from accepted plans: nothing here decides, plans or saves. */
export interface ReviewText {
	lead?: string; /** The steps of the guided update, in order. */ steps?: string[];
	changes?: string; stays: string; warnings: string[]; /** Why this choice cannot be made; the action is unavailable while one applies. */ blocked?: string[];
	details?: string[]; after?: string;
}
/** A choice inside the dialog. The text follows it, so its consequences are read before anything is accepted. */
export interface ReviewCheck { key: string; label: string; on?: boolean }
export interface MapsReview { title: string; accept: string; checks?: readonly ReviewCheck[]; describe: (on: Readonly<Record<string, boolean>>) => ReviewText }

export function listed(items: readonly string[], most = Infinity): string {
	const shown = items.length > most ? [...items.slice(0, most), `${items.length - most} more`] : [...items];
	return shown.length < 2 ? shown[0] ?? '' : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]!}`;
}
const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const frameKm = (size: readonly number[]): string => `${size[0]!.toLocaleString()} × ${size[1]!.toLocaleString()} km`;
const replaced = (plan: RegenerationPlan) => plan.movableGenerated.length ? ` ${count(plan.movableGenerated.length, 'generated place or area is', 'generated places and areas are')} replaced.` : '';
const ownRoutes = (doc: MapDocument) => !!doc.layers.some(layer => layer.routes?.edges.some(edge => edge.placementState === 'pinned' || edge.origin === 'authored'));
/** The author's own placements that a reset would clear: what other maps share with this one is never cleared. */
export const clearable = (kept: RegenerationPlan, cleared: RegenerationPlan): number => { const gone = new Set(cleared.resetPlacements); return kept.preservedPinned.filter(id => gone.has(id)).length; };
export const clearLabel = (n: number): string => `Also clear my placements. ${n ? `${count(n, 'place or area becomes', 'places and areas become')} Unplaced, and all` : 'All'} routes are removed, including your own. Notes and child maps stay linked.`;
const groundOf = (doc: MapDocument) => doc.generator.v2?.village ? 'New ground and Village layout.' : doc.scale === 'city' ? doc.generator.v2?.settlement ? 'New ground, streets and districts.' : 'New ground.' : 'New landscape.';

export interface WholeReviewInput {
	kind: 'regenerate' | 'sync' | 'take'; doc: MapDocument; plan: RegenerationPlan; /** The plan in force clears the author's placements. */ cleared?: number; title: string;
	/** The map this one is linked under. */ parent?: string; /** The child maps it is generated around, which keep their ground. */ around: readonly string[];
	sync: ChildSync | null; /** The frame follows an accepted settlement profile. */ reframed: boolean; /** A standalone settlement's old and new frame, which no link carries. */ frame?: { from: readonly number[]; to: readonly number[] }; /** Places that hold the straight border of an earlier link. */ straight: readonly string[];
	/** Child maps that will show other ground than this map afterwards. */ behind: readonly string[]; /** This map's parent was generated around it, and is behind afterwards. */ parentBehind: boolean;
	shared: boolean; /** Influence drawings and the like. */ notes: readonly string[]; draft: boolean;
}
/** One link in the Linked geography dialog: how the two maps stand, in one short sentence. Its buttons say what can be done. */
export function linkLine(link: Pick<LinkReview, 'status' | 'around'>, parent: string, child: string): string {
	const { status } = link, has = (reason: string) => status.reasons.some(item => item.reason === reason);
	if (status.state === 'current') return 'Up to date.';
	if (status.state === 'detached') return 'Detached. Both maps keep their own geography.';
	if (status.state === 'none') return 'Not linked.';
	const why = has('child-missing') ? 'the child map is missing' : status.anchored ? continuityCauses(status).join('; ') : takesPlaces(status) ? `the places or natural areas of ${parent} changed` : routeReviewOnly(status) ? status.allRoads ? `the roads of ${parent} changed` : 'shared roads changed'
		: seaReviewOnly(status) ? `${parent} shows shallow and deep sea in other places` : status.reasons.every(item => item.reason === 'projection-changed') ? `${child} changed since ${parent} was made around it`
		: has('footprint-changed') ? `the border of ${child} changed on ${parent}` : status.reasons.every(item => item.reason.startsWith('feature-')) ? `the geography of ${parent} changed` : continuityCauses(status).join('; ');
	return `Needs review: ${why}.`;
}
export const willNeedSync = (maps: readonly string[], whole = true): string[] => maps.length ? [`${listed(maps, 3)} ${whole ? 'will' : 'may'} need Sync from parent.`] : [];
export const lostLine = (n: number): string => `${count(n, 'place falls', 'places fall')} outside the new frame and ${n === 1 ? 'becomes' : 'become'} Unplaced.`;
export function lostPlaces(doc: MapDocument, sync: ChildSync | null): number {
	const next = new Map(sync?.input.objects.map(object => [object.id, object]) ?? []); const bound = new Set(doc.childMaps.map(binding => binding.objectId));
	// A generated place nobody kept is made again anyway.
	return sync ? doc.objects.filter(object => object.geometry && (object.placementState === 'pinned' || object.origin === 'authored' || !!object.lorePath || bound.has(object.id)) && next.has(object.id) && !next.get(object.id)!.geometry).length : 0;
}
export function wholeReview(input: WholeReviewInput): ReviewText {
	const { doc, plan, sync, title } = input, clear = input.cleared !== undefined, parent = input.parent ?? 'its parent map', around = listed(input.around, 3), pinned = plan.preservedPinned.length, own = ownRoutes(doc);
	const frame = input.frame ?? (sync ? { from: sync.previous.childKm, to: sync.transform.childKm } : null), resized = frame && JSON.stringify(frame.from) !== JSON.stringify(frame.to), size = resized ? ` ${frameKm(frame.from)} becomes ${frameKm(frame.to)}.` : '';
	const area = doc.scale === 'city' ? `from the ground around it on ${parent}` : `from its area on ${parent}`, taken = sync && !sync.renewal && !sync.widened && !input.reframed;
	const what = input.kind === 'take' ? `${title} is made again around ${around} as ${input.around.length === 1 ? 'it is' : 'they are'} now.` : input.kind === 'sync' ? `${title} is made again ${area}.` : `${groundOf(doc)}${taken ? ` ${title} takes ${doc.scale === 'city' ? `the ground of ${parent}` : `its area on ${parent}`} as it is now.` : ''}`;
	const generated = clear ? ' All places, areas and routes are cleared or replaced.' : replaced(plan);
	const kept = clear ? [] : input.kind === 'regenerate' ? [...(pinned ? [count(pinned, 'pinned or linked place or area', 'pinned or linked places and areas')] : []), ...(own ? ['your own routes'] : [])] : [own ? 'your pinned places and routes' : 'your pinned places'];
	const stays = listed([...(input.kind === 'take' ? [around] : []), ...kept, clear || input.kind !== 'sync' ? 'all notes and child maps' : 'notes and child maps']);
	const lost = lostPlaces(doc, sync), conflicts = clear ? [] : conflictSummary(input.around.length ? plan.conflicts.filter(line => !line.includes('Re-fit areas')) : plan.conflicts);
	const warnings = [
		...willNeedSync(input.behind), ...(input.parentBehind ? [`${parent} will need Take child’s changes.`] : []),
		...(input.cleared ? [`${count(input.cleared, 'place or area becomes', 'places and areas become')} Unplaced.`] : []),
		...(lost ? [lostLine(lost)] : []), ...conflicts,
		...(input.around.length && !clear && pinned && plan.regenerated.includes('subdivisions') ? ['Pinned areas are fitted to the land that is left. One with no land left becomes Unplaced.'] : []),
		...(!sync?.renewal && !sync?.widened && !input.reframed && input.straight.length ? [`${title} keeps its straight border, because ${listed(input.straight, 3)} would lie outside a natural one. Move ${input.straight.length === 1 ? 'that place' : 'those places'} further inside, then regenerate again.`] : []),
		...input.notes,
	];
	const details = [
		...(input.around.length && input.kind !== 'take' ? [`Made around ${around}, which ${input.around.length === 1 ? 'keeps its' : 'keep their'} place and size.`] : []),
		...(input.reframed && resized ? doc.generator.v2?.village ? ['The frame follows the accepted Village parameters.'] : [`The frame follows the accepted City profile${sync ? ', around the City’s point' : ''}.`, 'A built-up area you have not fixed follows the new frame.'] : []),
		...(input.frame ? [`The ${doc.generator.v2?.village ? 'Village' : 'City'} is founded again where the new ground is dry.`] : []),
		...(sync?.renewal ? [`The link to ${parent} was made by an earlier version of Saga and is renewed, on the same frame.${doc.scale === 'city' ? '' : sync.input.generator.v2?.inherited?.first ? ' This map keeps its own border and the places where its rivers leave it.' : ' The border and coast become natural lines, and ground beyond a land border is land, not sea.'}`] : []),
		...(sync?.widened ? [`The link to ${parent} was made by an earlier version of Saga. The border becomes a natural line, which needs a slightly larger frame.`] : []),
		...(sync ? ['Kept places stay at the same physical place.', `Only the link is saved on ${parent}; its landscape does not change.`] : []),
		...(input.draft ? ['Your changed settings are applied.'] : []),
		...(!doc.generator.v2 ? [] : input.kind !== 'regenerate' ? ['The map keeps its current seed, so the result stays as close to today’s map as the generator allows.']
			: doc.generator.v2.lockSeed ? ['The seed is locked and stays.'] : ['A new seed is picked. Lock the seed to keep the current one.']),
	];
	return { changes: `${what}${size}${generated}`, stays: `${stays.charAt(0).toUpperCase()}${stays.slice(1)}.${clear && input.shared ? ' Places shared with other maps stay where they are.' : ''}${input.kind === 'sync' ? ` ${parent}’s landscape.` : ''}`, warnings, blocked: plan.blocked, details };
}
/** A sync that takes no ground: only places and natural areas, or only roads. */
export function lightReview(title: string, what: 'places' | 'roads' | 'crossings', child: string, parent: string): MapsReview {
	const text: ReviewText = what === 'places' ? { changes: `${child} takes ${parent}’s current places, forests and ranges. Those ${parent} removed go here too.`, stays: `${child}’s landscape, and what you pinned, named or linked.`, warnings: [] }
		: { changes: `${child} takes ${parent}’s current roads${what === 'crossings' ? ', with the places and crossings they lead to' : ''}. Roads ${parent} removed go here too.`, stays: `${child}’s landscape, and what you pinned or drew.`, warnings: what === 'crossings' ? ['Pinned and drawn roads stay and may need review.'] : [] };
	return { title, accept: title, describe: () => text };
}
export function resizeReview(sync: ChildSync): ReviewText {
	return { changes: `${frameKm(sync.previous.childKm)} becomes ${frameKm(sync.transform.childKm)}. Ground, streets and districts are made again.`, stays: 'The City’s profile, notes and position. Every place stays where it is.', warnings: [],
		details: [...(sync.transform.anchorKm ? ['The City lies off-centre, toward the ground it can use.'] : []), 'Statistics are calculated again for the new size.', 'A built-up area you have not fixed follows the new frame.', 'The Region map’s landscape does not change.'] };
}
/** What one step of a guided update replaces. A map made again as a whole gets another landscape around, or from, the `other`. */
export function replacedBy(map: string, other: string | null, kind: UpdateStep['kind'], plan: RegenerationPlan): string[] {
	const gone = replaced(plan); return other ? [`${map} gets a new landscape ${kind === 'take' ? 'around' : 'from'} ${other}.${gone}`] : gone ? [`${map}:${gone}`] : [];
}
/** The one dialog of **Update both maps**: the steps in order, then the consequences of all of them together. */
export function pairDialog(names: Record<'parent' | 'child', string>, steps: readonly UpdateStep[], with_: { stale: Record<'parent' | 'child', readonly string[]>; settlement: boolean; warnings: string[]; blocked: string[] }): MapsReview {
	const line = (step: UpdateStep) => `${names[step.side]}: ${({ stale: `update stale ${listed(with_.stale[step.side]) || 'layers'}`, refit: 'fit its areas to the map again', border: `take the new border of its area on ${names.parent}`, take: `make it again around ${names.child}`,
		sync: `make it again from ${with_.settlement ? 'the ground around it' : 'its area'} on ${names.parent}`, places: `take ${names.parent}’s places and roads, where they changed` })[step.kind]}.`;
	const text: ReviewText = { lead: 'These maps no longer agree. Saga will:', steps: steps.map(line), stays: 'Pinned places, notes and child maps.', warnings: [...new Set(with_.warnings)], blocked: [...new Set(with_.blocked)],
		details: [...(steps.some(makesWhole) ? ['Both maps keep their current seed, so the result stays as close to today’s maps as the generator allows.'] : []), 'If a step cannot be done, Saga stops there and says why.'],
		after: 'Each step is saved on its own. If you cancel, finished steps stay.' };
	return { title: `Update ${names.child} and ${names.parent}`, accept: 'Update both maps', describe: () => text };
}
export interface LayerReviewInput {
	/** The layer asked for, by its label; null for every stale one. */ layer: string | null; /** A changed profile's streets are made for it, not varied. */ applied?: boolean; plan: RegenerationPlan;
	/** Labels of what the plan makes besides it, and of what it would leave stale. */ also: readonly string[]; stale: readonly string[]; routes: boolean; /** Shared places move too. */ moved: number; shared: boolean;
	behind: readonly string[]; cleared?: number; notes: readonly string[];
}
export function layerReview(input: LayerReviewInput): ReviewText {
	const { plan, also } = input, clear = input.cleared !== undefined, generated = clear ? ' All places, areas and routes are cleared or replaced.' : replaced(plan);
	const what = input.layer === null ? `${listed(also)} ${also.length === 1 ? 'is' : 'are'} made again, with the settings they have.` : input.routes ? 'A new version of the generated routes.'
		: `${input.applied ? `${input.layer}, made for the accepted profile` : `A new version of ${input.layer}`}${also.length ? `, with ${listed(also)} made again to match` : ''}.`;
	return { changes: `${what}${generated}${input.moved ? ` ${count(input.moved, 'shared place moves', 'shared places move')}.` : ''}`,
		stays: input.routes ? 'Your own, Required and Blocked routes, every place and the landscape.' : clear ? 'All notes and child maps, and all other layers.' : `Pinned places${input.shared && !input.moved ? ', shared places' : ''} and all other layers.`,
		warnings: [...willNeedSync(input.behind, false), ...(input.stale.length ? [`${listed(input.stale)} ${input.stale.length === 1 ? 'becomes' : 'become'} stale.`] : []), ...(input.moved ? ['The other maps that show them are saved as well.'] : []),
			...(input.cleared ? [`${count(input.cleared, 'place or area becomes', 'places and areas become')} Unplaced.`] : []), ...(clear ? [] : conflictSummary(plan.conflicts)), ...input.notes], blocked: plan.blocked,
		details: input.routes ? ['Generated routes may join kept routes at new junctions.'] : [] };
}
