import type { MapDocument } from '../maps-model';
import { areasCurrent } from '../landscape/maps-v2-areas';
import { continuityOf, groundAgrees, takesPlaces, type ContinuityStatus } from '../landscape/maps-continuity';
import { updatableLayers } from './maps-regeneration';

/** One step of **Update both maps**: an action either map already offers on its own, run on the pair in the right order. */
export type UpdateStepKind = 'stale' | 'refit' | 'border' | 'take' | 'sync' | 'places';
export interface UpdateStep { kind: UpdateStepKind; /** The map the step changes; a link's record on the other one is saved with it. */ side: 'parent' | 'child' }
/** A step that makes a whole map again. It runs only when the author was told of it. */
export const makesWhole = (step: UpdateStep): boolean => step.kind === 'take' || step.kind === 'sync';
export const stepKey = (step: UpdateStep): string => `${step.kind}:${step.side}`;
const GROUND = new Set(['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain']), DRAWN = new Set(['elevation', 'water', 'rivers', 'climate']);

/** Whether the parent still draws the ground this link was accepted with, so that only the area's own border can differ. */
function sameGround(parent: MapDocument, objectId: string): boolean {
	const refs = continuityOf(parent, objectId)?.inheritedFeatureRefs ?? [];
	return refs.every(ref => { const layer = parent.layers.find(item => item.id === ref.source.layerId); return !layer || !DRAWN.has(layer.kind) || layer.revision === ref.source.revision; });
}
/** Whether routes are what is left, and the pair can settle them without either map's ground. */
export const takesRoads = (parent: MapDocument, child: MapDocument, status: ContinuityStatus): boolean => groundAgrees(status) && status.reasons.some(item => item.scope === 'routes') && (!!status.allRoads || parent.scale === 'country' && child.scale === 'region');

/** What brings one linked pair up to date, in order: the layers and areas each map holds back, then the border, then the one
 * whole map that has to follow the other, then the places and roads it hands down. A step that a later one makes needless
 * is left out. Empty when the link agrees, is ended, or cannot be read. Pure, and asked again after every step, because
 * each one can settle or uncover others. */
export function updateSteps(parent: MapDocument, child: MapDocument, objectId: string, read: { status: ContinuityStatus; around: boolean }): UpdateStep[] {
	const { status, around } = read; if (status.state !== 'review' || status.reasons.some(item => item.reason === 'child-missing' || item.reason === 'child-not-v2')) return [];
	const has = (reason: string) => status.reasons.some(item => item.reason === reason), ground = !groundAgrees(status), waiting = { parent: updatableLayers(parent), child: updatableLayers(child) }, unfit = { parent: !areasCurrent(parent), child: !areasCurrent(child) };
	const stands = (side: 'parent' | 'child') => waiting[side].some(kind => GROUND.has(kind));
	// The area decides a child's border, whichever map existed first. Where the parent's ground is what it was, that is all there is to take.
	const border = !status.anchored && has('footprint-changed') && !stands('parent') && (around || sameGround(parent, objectId));
	const whole: UpdateStep | null = border ? null : around ? ground || stands('child') ? { kind: 'take', side: 'parent' } : null : ground || stands('parent') || unfit.parent ? { kind: 'sync', side: 'child' } : null;
	const steps: UpdateStep[] = [];
	for (const side of around ? ['child', 'parent'] as const : ['parent', 'child'] as const) {
		if (whole?.side === side) continue;
		// Places are generated from the areas: fitted first, they are made once. Areas are fitted to the ground, so that comes before both.
		const own: UpdateStep[] = [...(waiting[side].length ? [{ kind: 'stale' as const, side }] : []), ...(unfit[side] ? [{ kind: 'refit' as const, side }] : [])];
		steps.push(...(stands(side) ? own : own.reverse()));
	}
	if (border) steps.push({ kind: 'border', side: 'child' });
	if (whole) steps.push(whole);
	if (whole?.kind === 'take' || !whole && !border && (takesPlaces(status) || takesRoads(parent, child, status) || waiting.parent.some(kind => kind === 'settlements' || kind === 'routes'))) steps.push({ kind: 'places', side: 'child' });
	return steps;
}
/** The steps worth one action: several, or one that the map being looked at cannot take itself. */
export const worthUpdating = (steps: readonly UpdateStep[], side: 'parent' | 'child'): boolean => steps.length > 1 || steps.length === 1 && steps[0]!.side !== side;
/** The next step of a running update. A whole map the author was not told of, and a step that already ran twice without settling anything, end it. */
export function nextStep(steps: readonly UpdateStep[], agreed: ReadonlySet<string>, ran: readonly string[]): { step: UpdateStep } | { stop: string } | null {
	const step = steps[0]; if (!step) return null;
	if (makesWhole(step) && !agreed.has(stepKey(step))) return { stop: 'A whole map would have to be made again, which this update did not list. Start it again to review that.' };
	return ran.filter(key => key === stepKey(step)).length > 1 ? { stop: 'The two maps still differ after that. Review their link in Linked geography.' } : { step };
}
