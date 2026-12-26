import type { MapPoint } from '../maps-model';
import { contractOf, placedTransform, toChild, toParent, type ContinuityTransform, type InheritedAnchor, type ProtectedGeography } from './maps-continuity';
import { hash } from '../maps-primitives';
import { inside, meshRadius, meshSpacing, type FixedSites, type SimulationMesh } from './maps-v2-mesh';
import { DETAIL_SITES, PROTECTED_SHARE, frameExtent, recipeSize, type Landform, type V2Recipe } from './maps-v2-recipe';
import { WORLD_CLIMATE_LATITUDE, WORLD_PLACEMENT_LATITUDE, WORLD_POLAR_LIMIT, frameLatitude, polarIssue, worldFrameKm, worldLinkKm, worldLatitude } from './maps-world-projection';
import { clamp, sampler, smoothstep } from './maps-v2-fields';

/** Where child maps that existed first lie in a Country or a Continent generated around them (below: the Country), and what
 * the Country's mesh is given for them. A patch is the child's whole frame, placed in kilometres: its ground is tiled by cells of the Country's mesh that
 * follow the frame exactly, so the Country's area for it never reaches beyond the child map and its transform is the
 * ordinary continuity transform. Pure layout: recipe and protected blocks in, plain data out; no generation, no storage.
 *
 * A World holds Continent maps the same way, on its atlas (`maps-world-projection.ts`). There a place (`offsetKm`) is the
 * top-left corner of the Continent's frame in atlas kilometres, the equator's east to west and the meridian's north to
 * south, and the frame is as high as the Continent's map and wider by the stretch of its middle parallel (`patchRect`). The
 * Continent's own kilometres are untouched: its transform measures the World along that parallel (`patchTransform`). */
export type Placed = Omit<ProtectedGeography, 'projectionHash'>;
/** What a child calls its inland seas in its projection: their outlines, so that a parent neither joins them to its own sea nor fills them. */
export const INLAND_SEA = 'inland-sea';
const km = (v: number) => (Math.round(v * 10) / 10).toLocaleString();

/** The frame of a Country that holds patches. Their place must be known in kilometres before the Country is shaped, so the
 * frame is the Country's size at a fixed share, and the Country is then shaped to span that share. A recipe written before
 * `size` existed keeps its extent as the frame. */
export function protectedFrame(recipe: V2Recipe): { widthKm: number; heightKm: number } {
	const size = recipeSize(recipe); return size ? frameExtent(size, PROTECTED_SHARE) : { ...recipe.extent };
}
/** Cells there are at least between the seas of two children that are different kinds of water: what a bank and the first cells beyond both maps take. */
const SEAS_APART = 6, WATER: Readonly<Record<'open' | 'inland' | 'lake', string>> = { open: 'open sea', inland: 'inland sea', lake: 'large lake' };
/** The ground a placement is measured in: the Country's own width and height, centred in its frame. */
export function ownGround(recipe: V2Recipe): [number, number] { const ground = recipeSize(recipe) ?? recipe.extent; return [ground.widthKm, ground.heightKm]; }
/** The continuity transform a placed child has in a Country of this recipe. */
export function patchTransform(recipe: V2Recipe, patch: Pick<ProtectedGeography, 'offsetKm' | 'childKm'>): ContinuityTransform {
	const frame = protectedFrame(recipe);
	if (recipe.scale === 'world') {
		// Along the frame's middle parallel the World is `parentKm[0]` wide, and the frame's west edge lies the same share of the way across.
		const parentKm = worldLinkKm([frame.widthKm, frame.heightKm], patch.offsetKm[1], patch.childKm[1]);
		return { originKm: [patch.offsetKm[0] / frame.widthKm * parentKm[0], patch.offsetKm[1]], parentKm, childKm: [patch.childKm[0], patch.childKm[1]] };
	}
	return placedTransform([frame.widthKm, frame.heightKm], ownGround(recipe), patch.offsetKm, patch.childKm);
}
/** The place a transform gives a child's frame on a World of this recipe, or null when the transform was not made for that World. */
export function worldOffset(recipe: V2Recipe, t: ContinuityTransform): [number, number] | null {
	const frame = protectedFrame(recipe), measured = worldLinkKm([frame.widthKm, frame.heightKm], t.originKm[1], t.childKm[1]);
	if (recipe.scale !== 'world' || measured[0] !== t.parentKm[0] || measured[1] !== t.parentKm[1]) return null;
	return [Math.max(0, Math.round(t.originKm[0] / t.parentKm[0] * frame.widthKm * 1e6) / 1e6), Math.max(0, Math.round(t.originKm[1] * 1e6) / 1e6)];
}
/** A patch's frame in the ground its place is measured in: west edge, north edge, width and height, in kilometres of that ground. */
export function patchRect(recipe: V2Recipe, patch: Pick<ProtectedGeography, 'offsetKm' | 'childKm'>): [number, number, number, number] {
	if (recipe.scale !== 'world') return [patch.offsetKm[0], patch.offsetKm[1], patch.childKm[0], patch.childKm[1]];
	const frame = protectedFrame(recipe); return [patch.offsetKm[0], patch.offsetKm[1], ...worldFrameKm([frame.widthKm, frame.heightKm], patch.childKm, patch.offsetKm[1])];
}
/** Mean distance between two cells of a Country of this recipe, in kilometres. */
export function cellKm(recipe: V2Recipe): number { const frame = protectedFrame(recipe); return meshSpacing(DETAIL_SITES[recipe.detail], frame.widthKm / frame.heightKm) * frame.heightKm; }
/** Ground of its own a Country needs between two patches, so that each keeps its own cells along its frame. */
export function patchGapKm(recipe: V2Recipe): number { return Math.ceil(cellKm(recipe) * 2); }
const field = (patch: Pick<ProtectedGeography, 'anchors'>, type: string) => { const g = patch.anchors.find(anchor => anchor.ref.type === type)?.geometry; return g?.shape === 'field' ? g.samples : []; };
/** Equivalent sea-level warmth on the existing coarse projection, derived only. */
export function patchClimate(patch: Pick<ProtectedGeography, 'anchors' | 'childKm'>): { samples: { point: MapPoint; warmth: number }[]; warmth: number; moisture: number } | null {
	const temperature = field(patch, 'temperature'), elevation = field(patch, 'elevation'), moisture = field(patch, 'moisture');
	if (!temperature.length) return null;
	const heights = elevation.length ? sampler(elevation, patch.childKm[0] / patch.childKm[1]) : null;
	const samples = temperature.map(s => ({ point: s.point, warmth: clamp(s.value + (heights?.blend(s.point) ?? 0) * .38) }));
	return { samples, warmth: samples.reduce((sum, s) => sum + s.warmth, 0) / samples.length,
		moisture: moisture.reduce((sum, s) => sum + s.value, 0) / (moisture.length || 1) };
}
/** Placement must support accepted broad climate before any parent fields are generated. */
function climatePlacementIssue(recipe: V2Recipe, patch: Placed): boolean {
	const climate = patchClimate(patch); if (!climate) return false;
	const transform = patchTransform(recipe, patch), offset = (recipe.preferences.temperature - .55) * .5;
	return climate.samples.some(s => Math.abs(s.warmth - clamp(1 - Math.abs(worldLatitude(toParent(transform, s.point)[1])) / WORLD_CLIMATE_LATITUDE + offset)) > .28);
}
/** Whether the child shows ground inside its frame that is neither its land nor its sea: a neighbour's land, or land beyond a border cut there. */
export const patchHasForeign = (patch: Pick<ProtectedGeography, 'anchors'>) => field(patch, 'land').some(sample => sample.value === -1);
/** Whether the child shows open sea inside its frame. */
export const patchHasSea = (patch: Pick<ProtectedGeography, 'anchors'>) => openSamples(patch).length > 0;
/** The squares of a child's land field that show sea, and whether it is a sea that is enclosed there already: one that such a sea reaches into. Kept beside the projection, which is never changed: a placement asks for it at every step. */
const seaSquares = new WeakMap<object, { sample: { point: MapPoint; value: number }; shut: boolean }[]>();
function seas(patch: Pick<ProtectedGeography, 'anchors'>): { sample: { point: MapPoint; value: number }; shut: boolean }[] {
	const known = seaSquares.get(patch.anchors); if (known) return known;
	const land = field(patch, 'land'), areas = patch.anchors.flatMap(({ ref, geometry }) => ref.type === INLAND_SEA && geometry.shape === 'area' ? geometry.polygons : []), reach = .75 / Math.sqrt(land.length || 1), around = [0, reach, -reach], at = (p: MapPoint) => areas.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole)));
	const squares = land.filter(sample => sample.value === 0).map(sample => ({ sample, shut: areas.length > 0 && around.some(dx => around.some(dy => at([sample.point[0] + dx, sample.point[1] + dy]))) })); seaSquares.set(patch.anchors, squares); return squares;
}
/** Reads whether sea at a place of the child's map is a sea that is enclosed there already; null where it has none. The place is judged by the nearest square that shows sea: a rim read as open sea would be given an arm of the ocean. */
export function enclosedReader(patch: Pick<ProtectedGeography, 'anchors' | 'childKm'>): ((p: MapPoint) => boolean) | null {
	const squares = seas(patch), shape = patch.childKm[0] / patch.childKm[1]; if (!squares.some(square => square.shut)) return null;
	return ([x, y]) => { let least = Infinity, shut = false; for (const square of squares) { const far = Math.hypot((square.sample.point[0] - x) * shape, square.sample.point[1] - y); if (far < least) { least = far; shut = square.shut; } } return shut; };
}
/** Where the child shows open sea. */
function openSamples(patch: Pick<ProtectedGeography, 'anchors'>): readonly { point: MapPoint; value: number }[] { return seas(patch).flatMap(({ sample, shut }) => shut ? [] : [sample]); }
/** What a child's sea can be on its parent: joined to the open sea, an inland sea or a large lake. */
export type SeaKind = 'open' | 'inland' | 'lake';
/** What the author chooses between for a child's sea, the one it is without a choice first. A landlocked Country has no open sea. Nothing where only one of them can be: a World's Continents lie in its ocean, and an archipelago has no body of land for enclosed water to lie in. A linked map's sea and land are its parent's. */
export const seaChoices = (recipe: V2Recipe, linked = false): readonly SeaKind[] => linked || recipe.scale === 'world' || recipe.constraints.landform === 'archipelago' ? [] : recipe.scale === 'country' && recipe.constraints.landform === 'landlocked' ? ['inland', 'lake'] : ['open', 'inland', 'lake'];
/** What a placed child's sea is on this parent; null for a child without one. */
export function seaKind(recipe: V2Recipe, patch: Pick<ProtectedGeography, 'anchors' | 'sea'>): SeaKind | null {
	if (!patchHasSea(patch)) return null; const choices = seaChoices(recipe); return patch.sea && choices.includes(patch.sea) ? patch.sea : choices[0] ?? 'open';
}
/** Whether it closes beyond the child's border, as an inland sea or as a large lake. */
export const seaCloses = (recipe: V2Recipe, patch: Pick<ProtectedGeography, 'anchors' | 'sea'>): boolean => { const kind = seaKind(recipe, patch); return kind === 'inland' || kind === 'lake'; };
/** Whether the water a child shows as its sea is a large lake on its own map already: one that was made again beneath a parent that holds it as that. The mark is no part of the projection's hash. */
export const patchOnLake = (patch: Pick<ProtectedGeography, 'anchors'>): boolean => !!patch.anchors.find(anchor => anchor.ref.type === 'land')?.attributes?.large;
/** How near, in kilometres, the sea two children show at the edges of their maps comes to each other; infinite where one has none there. */
function seasApart(a: Placed, b: Placed): number {
	const edge = (patch: Placed) => openSamples(patch).flatMap(({ point: [x, y] }): MapPoint[] => Math.min(x, 1 - x, y, 1 - y) < .05 ? [[patch.offsetKm[0] + x * patch.childKm[0], patch.offsetKm[1] + y * patch.childKm[1]]] : []), there = edge(b);
	return edge(a).reduce((least, p) => there.reduce((most, q) => Math.min(most, Math.hypot(p[0] - q[0], p[1] - q[1])), least), Infinity);
}
/** Distance between two frames in kilometres; negative when they overlap. */
function apart(a: readonly number[], b: readonly number[]): number {
	const dx = Math.max(a[0]! - b[0]! - b[2]!, b[0]! - a[0]! - a[2]!), dy = Math.max(a[1]! - b[1]! - b[3]!, b[1]! - a[1]! - a[3]!);
	return dx <= 0 && dy <= 0 ? -1 : Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
}
const kinds = (recipe: V2Recipe) => recipe.scale === 'world' ? { self: 'World', one: 'Continent', many: 'Continents' } : recipe.scale === 'continent' ? { self: 'Continent', one: 'child map', many: 'child maps' } : { self: 'Country', one: 'Region', many: 'Regions' };
/** Why a child whose frame spans `box` kilometres there is too large for this ground; null when it is not. */
function sizeIssue(recipe: V2Recipe, patch: Pick<ProtectedGeography, 'childKm'>, title: string, box: readonly [number, number]): string | null {
	const ground = ownGround(recipe), size = `${km(patch.childKm[0])} × ${km(patch.childKm[1])} km`, { self, one } = kinds(recipe); if (box[0] <= ground[0] && box[1] <= ground[1]) return null;
	return recipe.scale === 'world' ? `${title} is ${size} and cannot lie on a World of ${km(ground[0])} km round the equator. Raise the Circumference. The Continent is never scaled to fit.` : `${title} is ${size} and cannot lie inside a ${self} of ${km(ground[0])} × ${km(ground[1])} km. A ${self} must be at least as large as the ${one} it holds: raise its Width and Height. The ${one} is never scaled to fit.`;
}
/** Ground a child's map shows as land, its neighbours' included, in square kilometres: all of it has to be land of the parent. */
const landKm2 = (patch: Pick<ProtectedGeography, 'anchors' | 'childKm'>): number => { const samples = field(patch, 'land'); return patch.childKm[0] * patch.childKm[1] * (samples.length ? samples.filter(sample => sample.value !== 0).length / samples.length : 1); };
/** How much of a Country's ground its Regions may take: one of them on an island that is not to hold half the land, and all of them on a peninsula. */
const ARCHIPELAGO_ROOM = .1, PENINSULA_ROOM = .35;
/** Why a Country of this size cannot be a peninsula or an archipelago around these children; null when it can, and for any other landform. */
function roomIssue(form: string, ground: readonly [number, number], children: readonly { km2: number; title: string }[]): string | null {
	const whole = ground[0] * ground[1], named = (list: readonly { title: string }[]) => list.length > 1 ? `${list.slice(0, -1).map(child => child.title).join(', ')} and ${list.at(-1)!.title}` : list[0]!.title;
	if (form === 'archipelago') { const large = children.filter(child => child.km2 > whole * ARCHIPELAGO_ROOM); return large.length ? `Archipelago is unavailable: ${named(large)} ${large.length > 1 ? 'are' : 'is'} too large for one island among several. Raise the Country’s Width and Height to have one.` : null; }
	if (form === 'peninsula') return children.reduce((sum, child) => sum + child.km2, 0) > whole * PENINSULA_ROOM ? `Peninsula is unavailable: ${named(children)} ${children.length > 1 ? 'take' : 'takes'} up too much of the Country to leave sea on three sides. Raise its Width and Height to have one.` : null;
	return null;
}
/** Why this recipe can hold a child nowhere, whatever place it is given: what the parameter step says before any place is chosen.
 * Everything `placementIssues` refuses beyond this depends on the place. */
export function unplaceable(recipe: V2Recipe, patch: Omit<Placed, 'offsetKm'>, title: string): string[] {
	const ground = ownGround(recipe), world = recipe.scale === 'world', at = (offsetYKm: number): Placed => ({ ...patch, offsetKm: [0, Math.max(0, offsetYKm)] });
	// On a World a frame is narrowest at the equator.
	const [, , width, height] = patchRect(recipe, at((ground[1] - patch.childKm[1]) / 2)), size = sizeIssue(recipe, patch, title, [width, height]), room = recipe.scale === 'country' && !size ? roomIssue(recipe.constraints.landform, ground, [{ km2: landKm2(patch), title }]) : null, issues = [size, room].filter((issue): issue is string => !!issue);
	if (world && !size && Array.from({ length: 2 * WORLD_PLACEMENT_LATITUDE + 1 }, (_, k) => k - WORLD_PLACEMENT_LATITUDE).every(latitude => climatePlacementIssue(recipe, at((90 - latitude) / 180 * ground[1] - patch.childKm[1] / 2))))
		issues.push(`${title} has an accepted climate that no latitude of this World has. Change the World’s Temperature; the Continent’s climate is never rewritten to fit.`);
	return issues;
}
/** What the child maps under a parent leave its parameters: landforms none of them allows, with the reason, and the smallest size that holds each of them. */
export interface PlacementLimits { landforms: Readonly<Partial<Record<Landform, string>>>; /** Why a Country of this size has no room for a landform around them. */ room?: (form: Landform, ground: readonly [number, number]) => string | null; minimum: { widthKm: number; heightKm: number; /** Why it is no narrower. */ width: string; /** Why it is no lower. */ height: string }; }
/** Why a recipe cannot have a landform around its child maps, at the size it asks for now; null when it can. */
export function landformLimit(limits: PlacementLimits | null | undefined, form: Landform, recipe: V2Recipe): string | null { return limits ? limits.landforms[form] || limits.room?.(form, ownGround(recipe)) || null : null; }
/** Null when they leave every parameter free. The rules are those of `placementIssues`, read before any place is chosen. */
export function placementLimits(recipe: V2Recipe, children: readonly { patch: Pick<ProtectedGeography, 'childKm' | 'anchors'>; title: string }[]): PlacementLimits | null {
	if (!children.length) return null;
	const { self } = kinds(recipe);
	const widest = (axis: 0 | 1) => children.reduce((a, b) => b.patch.childKm[axis] > a.patch.childKm[axis] ? b : a), wide = widest(0), high = widest(1), why = (km0: number, side: string, title: string) => `At least ${km(km0)} km: the ${self} holds ${title}, whose map is that ${side}.`;
	let widthKm = wide.patch.childKm[0], heightKm = high.patch.childKm[1], width = why(widthKm, 'wide', wide.title);
	if (recipe.scale === 'world') {
		// A World has one size, its circumference; a frame is narrowest at the equator.
		const holds = (round: number) => children.every(({ patch }) => { const world: V2Recipe = { ...recipe, extent: { widthKm: round, heightKm: round / 2 } }, [, , w, h] = patchRect(world, { childKm: patch.childKm, offsetKm: [0, Math.max(0, (round / 2 - patch.childKm[1]) / 2)] }); return w <= round && h <= round / 2; });
		widthKm = Math.ceil(Math.max(widthKm, heightKm * 2) / 500) * 500; for (let step = 0; step < 400 && !holds(widthKm); step++) widthKm += 500;
		heightKm = widthKm / 2; width = `At least ${km(widthKm)} km, so that the World can hold ${wide === high ? wide.title : `${wide.title} and ${high.title}`}.`;
	}
	const shown = children.map(({ patch, title }) => ({ km2: landKm2(patch), title }));
	return { landforms: {}, ...(recipe.scale === 'country' ? { room: (form: Landform, ground: readonly [number, number]) => roomIssue(form, ground, shown) } : {}), minimum: { widthKm, heightKm, width, height: why(heightKm, 'high', high.title) } };
}
/** Where a child already placed lies in ground of another size: at the same relative place, inside it. */
export function carriedOffset(patch: Pick<ProtectedGeography, 'offsetKm' | 'childKm'>, before: readonly [number, number], ground: readonly [number, number]): [number, number] {
	if (ground[0] === before[0] && ground[1] === before[1]) return patch.offsetKm;
	return [0, 1].map(axis => Math.max(0, Math.min(Math.max(0, ground[axis]! - patch.childKm[axis]!), Math.round((patch.offsetKm[axis]! + patch.childKm[axis]! / 2) / before[axis]! * ground[axis]! - patch.childKm[axis]! / 2)))) as [number, number];
}
/** Why these placements cannot be generated around; empty when they can. A child is never scaled, moved or reshaped to
 * fit: a Country too small for it, a place outside the Country, an overlap with another child and a physical constraint
 * the Country's landform cannot hold are each refused. `name` gives a child's title for the message. */
export function placementIssues(recipe: V2Recipe, patches: readonly Placed[], name: (patch: Placed) => string = patch => patch.objectId): string[] {
	if (!patches.length) return [];
	if (recipe.scale === 'region') return ['Existing child maps can be placed in a Country, Continent or World V2 map only.'];
	// A Country holds Regions; a Continent holds Countries and direct Regions, which the messages call its child maps; a World holds Continents.
	const world = recipe.scale === 'world', { self, many } = kinds(recipe);
	const ground = ownGround(recipe), frame = protectedFrame(recipe), gap = patchGapKm(recipe), aspect = frame.widthKm / frame.heightKm, issues: string[] = [];
	/** Why this one place cannot be had, whatever the others are; null when it can. */
	const unfit = (patch: Placed): string | null => {
		const title = name(patch), size = `${km(patch.childKm[0])} × ${km(patch.childKm[1])} km`;
		if (![...patch.offsetKm, ...patch.childKm].every(Number.isFinite) || patch.childKm.some(v => v <= 0)) return `${title} has no usable place or extent.`;
		if (world) {
			// The poles of the atlas are lines, not places: a Continent is centred no nearer one than its own plane can show, and its land stays where a World has land.
			let north = 1, south = 0; for (const area of patch.footprint) for (const [, y] of area.outer) { if (y < north) north = y; if (y > south) south = y; }
			// Retained foreign ground and the mirrored boundary ring are land too.
			for (const sample of field(patch, 'land')) if (sample.value !== 0) { north = Math.min(north, sample.point[1]); south = Math.max(south, sample.point[1]); }
			const polar = patch.offsetKm[1] >= 0 && patch.offsetKm[1] + patch.childKm[1] <= ground[1] ? polarIssue(ground, patch.offsetKm[1], patch.childKm[1], [north, south]) : null;
			if (polar) return `${title} lies too near a pole at that place: ${polar === 'centre' ? `the middle of its map would be at ${Math.round(Math.abs(frameLatitude(ground, patch.offsetKm[1], patch.childKm[1])))}°, and a Continent is placed no farther from the equator than ${WORLD_PLACEMENT_LATITUDE}°` : `its land would reach beyond ${WORLD_POLAR_LIMIT}°, where a World map has no land`}. Move it towards the equator; it is never stretched or cut to fit.`;
		}
		const box = patchRect(recipe, patch);
		const large = sizeIssue(recipe, patch, title, [box[2], box[3]]); if (large) return large;
		// The atlas does not wrap: a frame that would cross its east or west edge is a place this map cannot hold.
		if ([0, 1].some(axis => box[axis]! < -1e-9 || box[axis]! + box[axis + 2]! > ground[axis]! + 1e-9)) return world ? `${title} (${size}) would cross the edge of the World’s atlas at that place, and the atlas does not wrap. Move it inside; it is never cut or drawn twice.` : `${title} (${size}) lies partly outside this ${self}’s ground at that place. Move it inside; it is never cut or reshaped.`;
		return null;
	};
	// On a World a frame's width follows from its latitude, so the mesh is laid out only for places that can be had.
	const early = patches.map(unfit), layout = world && early.some(Boolean) ? null : patchLayouts(recipe, patches);
	patches.forEach((patch, k) => {
		const title = name(patch); if (early[k]) { issues.push(early[k]); return; }
		const box = patchRect(recipe, patch), [x0, y0, x1, y1] = layout?.fixed.keepOut[k] ?? [0, 0, 0, 0];
		if (x0 < 0 || y0 < 0 || x1 > aspect || y1 > 1) issues.push(`${title} lies too close to the edge of this ${self}’s map frame. Move it inwards or give the ${self} a larger extent.`);
		if (world && layout && (Math.abs(worldLatitude(y0)) > WORLD_POLAR_LIMIT || Math.abs(worldLatitude(y1)) > WORLD_POLAR_LIMIT)) {
			// Check only edge sites and their mirrored partners, as generation retains
			// them. Sea frame margins need no arbitrary extra polar exclusion band.
			const patchLayout = layout.layouts[k]!, read = patchReader(patchLayout), coastal = !patchHasForeign(patch);
			const point = (i: number): MapPoint => [layout.fixed.sites[i]![0] / aspect, layout.fixed.sites[i]![1]];
			if (patchLayout.ring.some(({ cell, partner }) => { const ground = read.ground(point(partner)); return ground === 1 && Math.abs(worldLatitude(point(cell)[1])) > WORLD_POLAR_LIMIT || (ground === 1 || ground === -1 && !coastal) && Math.abs(worldLatitude(point(partner)[1])) > WORLD_POLAR_LIMIT; })) issues.push(`${title}'s retained ground reaches beyond ${WORLD_POLAR_LIMIT} degrees at this mesh detail. Move it towards the equator or use finer detail; it is never cut to fit.`);
		}
		for (const [j, other] of patches.slice(0, k).entries()) {
			if (other.objectId === patch.objectId || other.childMapId === patch.childMapId) { issues.push(`${title} is placed twice.`); continue; }
			if (world && early[j]) continue;
			const distance = apart(box, patchRect(recipe, other));
			if (distance < 0) issues.push(`${title} and ${name(other)} overlap. Two ${many} cannot hold the same ground, and neither is moved or reshaped: place them apart.`);
			else if (distance < gap) issues.push(`${title} and ${name(other)} lie ${km(distance)} km apart. At this detail a ${self} needs at least ${km(gap)} km of its own ground between two existing ${many}.`);
			// Enclosed water needs land between it and water of another kind.
			else { const own = seaKind(recipe, patch), its = seaKind(recipe, other); if (own && its && own !== its && seasApart(patch, other) < cellKm(recipe) * SEAS_APART) { const first = its === 'open' || own === 'inland' && its === 'lake', [inner, outer, a, b] = first ? [title, name(other), own, its] : [name(other), title, its, own]; issues.push(`The ${WATER[a]} of ${inner} has no room to close beside the ${WATER[b]} of ${outer}. Place them farther apart, or choose the same water for both.`); } }
		}
	});
	const crowded = recipe.scale === 'country' && !issues.length ? roomIssue(recipe.constraints.landform, ground, patches.map(patch => ({ km2: landKm2(patch), title: name(patch) }))) : null; if (crowded) issues.push(crowded);
	if (world && !issues.length) for (const patch of patches) if (climatePlacementIssue(recipe, patch)) issues.push(`${name(patch)} has accepted climate incompatible with this World latitude. Move it to a compatible latitude or change the World recipe. Its climate is never rewritten to fit.`);
	return issues;
}
/** A deterministic place for each new child among those already placed: the middle of the Country, or the nearest free
 * place to it. A child with a sea is proposed towards the side its sea lies on, because the Country's coast will run
 * through it and the Country's land lies behind it. A proposal only; the author accepts or moves it before anything is generated. */
export function proposeOffsets(recipe: V2Recipe, placed: readonly Placed[], fresh: readonly (Omit<Placed, 'offsetKm'> & { /** A World only: the latitude the child's own climate was made for. */ latitude?: number })[]): [number, number][] {
	const ground = ownGround(recipe), choices = fresh.map(item => {
		if (recipe.scale === 'world') {
			// On a World a Continent is proposed at the latitude its own climate was made for, north of the equator first and then south, and at any longitude that is free.
			const signature = patchClimate(item), offset = (recipe.preferences.temperature - .55) * .5;
			const aim = Math.min(WORLD_PLACEMENT_LATITUDE - 2, signature ? Math.max(0, (1 + offset - signature.warmth) * WORLD_CLIMATE_LATITUDE) : Math.abs(item.latitude ?? 35));
			const rows = [...new Set([aim, -aim, ...Array.from({ length: 35 }, (_, k) => -68 + k * 4)])].sort((a, b) => Math.abs(Math.abs(a) - aim) - Math.abs(Math.abs(b) - aim) || b - a);
			return rows.flatMap(latitude => { const y = Math.max(0, Math.min(ground[1] - item.childKm[1], Math.round(((90 - latitude) / 180 * ground[1] - item.childKm[1] / 2) * 1000) / 1000)), width = worldFrameKm(ground, item.childKm, y)[0], room = Math.max(0, ground[0] - width);
				return [.5, .25, .75, .12, .88, .37, .63].map((u): [number, number] => [Math.round(room * u * 1000) / 1000, y]); });
		}
		const room: [number, number] = [Math.max(0, ground[0] - item.childKm[0]), Math.max(0, ground[1] - item.childKm[1])], steps = [.5, .25, .75, 0, 1];
		const samples = field(item, 'land'), centre = (value: number): MapPoint | null => { const list = value ? samples.filter(sample => sample.value === value) : openSamples(item); return list.length ? [list.reduce((sum, s) => sum + s.point[0], 0) / list.length, list.reduce((sum, s) => sum + s.point[1], 0) / list.length] : null; };
		const sea = centre(0), own = centre(1), side = recipe.preferences.coastDirection / 180 * Math.PI;
		// An island or an archipelago has sea on every side, so it says nothing of where the Country's sea lies: the recipe does.
		const alone = recipe.scale === 'country' && recipe.constraints.landform !== 'island' && recipe.constraints.landform !== 'archipelago' && !!sea && !centre(-1), towards: MapPoint = alone ? [-Math.cos(side), -Math.sin(side)] : sea && own ? [(sea[0] - own[0]) * item.childKm[0], (sea[1] - own[1]) * item.childKm[1]] : [0, 0], reach = (Math.hypot(towards[0], towards[1]) || 1) * (seaCloses(recipe, item) ? -2 : 1);
		// A sea that closes goes on beyond the child, so the child leaves it room on that side.
		const aim: MapPoint = [room[0] * (.5 + .4 * towards[0] / reach), room[1] * (.5 + .4 * towards[1] / reach)];
		const places = steps.flatMap(u => steps.map((v): [number, number] => [Math.round(room[0] * u * 1000) / 1000, Math.round(room[1] * v * 1000) / 1000]))
			.sort((a, b) => Math.hypot(a[0] - aim[0], a[1] - aim[1]) - Math.hypot(b[0] - aim[0], b[1] - aim[1]));
		return places;
	});
	// Each takes its best free place; when a later one finds none, an earlier one gives way to its next. Large Regions in a small Country need that.
	let tries = 0;
	const settle = (k: number, settled: Placed[]): [number, number][] | null => {
		if (k === fresh.length) return [];
		for (const place of choices[k]!) {
			if (++tries > 6000) return null;
			const candidate = { ...fresh[k]!, offsetKm: place }; if (recipe.scale === 'world' && climatePlacementIssue(recipe, candidate)) continue;
			const next = [...settled, candidate]; if (placementIssues(recipe, next).length) continue;
			const rest = settle(k + 1, next); if (rest) return [place, ...rest];
		}
		return null;
	};
	return settle(0, [...placed]) ?? choices.map(places => places[0]!);
}

/** One patch in its Country's mesh. Its `columns × rows` cells tile the child's frame and come first in the mesh, row by row
 * from `first`; each `ring` cell lies just beyond the frame and is the mirror image of the cell beside it, which is what
 * puts their common edge on the frame. */
export interface PatchLayout { patch: Placed; transform: ContinuityTransform; columns: number; rows: number; first: number; ring: { cell: number; partner: number }[]; }
/** How far inside the frame every second frame edge lies, in map heights (a fifth of a millimetre on a thousand
 * kilometres). Four cells that meet at one corner would let an outline touch itself there; mirrored pairs that alternate
 * between the frame and this hair inside it meet three at a time instead, and no cell reaches beyond the frame. */
const NOTCH = 2e-7;
/** Closest two cells inside a frame come, in cells: what the sampling of the rest of the mesh keeps (`meshRadius`). */
const APART = .78;
const scatters = new Map<string, MapPoint[]>();
/** The cells of a frame, row by row, in units of one cell: as irregular as the mesh around it, so that nothing drawn there shows a grid. The outermost
 * row stays as far from the frame as a grid has it, because its mirror image makes the frame; the others are thrown about and pushed apart. `along` is how
 * far that row is scattered along the frame: on a World as little as ever, because its places are refused by where those very cells lie. A place is proposed
 * by trying many, so the last few are kept. */
function scattered(id: string, columns: number, rows: number, along: number): MapPoint[] {
	const key = `${id}:${columns}:${rows}:${along}`, known = scatters.get(key); if (known) return known;
	const chance = (i: number, j: number, axis: number) => hash(`${id}:${i}:${j}:${axis}`) / 4294967296 - .5, rim = (i: number, j: number) => i === 0 || j === 0 || i === columns - 1 || j === rows - 1;
	const points = Array.from({ length: columns * rows }, (_, k): MapPoint => { const i = k % columns, j = Math.floor(k / columns), side = i === 0 || i === columns - 1, end = j === 0 || j === rows - 1; return [i + .5 + chance(i, j, 0) * (side ? .36 : end ? along : .8), j + .5 + chance(i, j, 1) * (end ? .36 : side ? along : .8)]; });
	for (let pass = 0; pass < 30; pass++) for (let j = 1; j < rows - 1; j++) for (let i = 1; i < columns - 1; i++) {
		const p = points[j * columns + i]!; let dx = 0, dy = 0;
		for (let y = Math.max(0, j - 3); y <= Math.min(rows - 1, j + 3); y++) for (let x = Math.max(0, i - 3); x <= Math.min(columns - 1, i + 3); x++) {
			const q = points[y * columns + x]!; if (q === p) continue; const ax = p[0] - q[0], ay = p[1] - q[1], gap = Math.hypot(ax, ay); if (gap >= APART) continue;
			const push = (APART - gap) * (rim(x, y) ? 1 : .55) / (gap || 1); dx += (gap ? ax : 1) * push; dy += ay * push;
		}
		p[0] = clamp(p[0] + clamp(dx, -.3, .3), .95, columns - .95); p[1] = clamp(p[1] + clamp(dy, -.3, .3), .95, rows - .95);
	}
	if (scatters.size >= 8) scatters.delete(scatters.keys().next().value!); scatters.set(key, points); return points;
}
/** The layout of every patch and the sites the Country's mesh is given for them, in physical-aspect space. The sites are
 * a function of the recipe's frame and detail and of each patch's place and identity alone: no seed enters, so every
 * generation of the Country has the same cells under a patch. Cells inside are a jittered grid; the cells along the
 * frame are mirrored across it, which makes the frame a chain of cell edges, and sampling keeps clear of both. A stored mesh is compared with this
 * layout (`meshHolds`), so each block's own contract decides how its cells lie: under contract 2 they are `scattered`. */
export function patchLayouts(recipe: V2Recipe, patches: readonly Placed[], /** Areas whose cells stay on the grid under contract 2 as well (`gridAreas`). */ grid: ReadonlySet<string> = new Set()): { layouts: PatchLayout[]; fixed: FixedSites } {
	const frame = protectedFrame(recipe), aspect = frame.widthKm / frame.heightKm, target = DETAIL_SITES[recipe.detail], spacing = meshSpacing(target, aspect), radius = meshRadius(target, aspect);
	const sites: MapPoint[] = [], keepOut: [number, number, number, number][] = [], layouts: PatchLayout[] = [];
	for (const patch of patches) {
		// On a World's atlas the frame is where its place says, as wide as its middle parallel makes it; everywhere else kilometres are the frame's own.
		const transform = patchTransform(recipe, patch), box = recipe.scale === 'world' ? patchRect(recipe, patch) : null, x0 = box ? box[0] / frame.heightKm : transform.originKm[0] / frame.heightKm, y0 = transform.originKm[1] / frame.heightKm, width = box ? box[2] / frame.heightKm : patch.childKm[0] / frame.heightKm, height = patch.childKm[1] / frame.heightKm;
		const columns = Math.max(1, Math.round(width / spacing)), rows = Math.max(1, Math.round(height / spacing)), sx = width / columns, sy = height / rows, first = sites.length, ring: PatchLayout['ring'] = [];
		const jitter = (i: number, j: number, axis: number) => (hash(`${patch.childMapId}:${i}:${j}:${axis}`) / 4294967296 - .5) * .36;
		// A child of a few cells may have no scattered cell on its land where the grid has one. It keeps the grid: its place was never refused for that.
		const spread = contractOf(patch) >= 2 && !grid.has(patch.objectId) ? scattered(patch.childMapId, columns, rows, recipe.scale === 'world' ? .36 : .62) : null, onLand = (points: readonly MapPoint[]) => points.some(([u, v]) => patch.footprint.some(area => inside([u / columns, v / rows], area.outer) && !area.holes.some(hole => inside([u / columns, v / rows], hole))));
		const scatter = spread && (columns * rows > 64 || onLand(spread)) ? spread : null;
		for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) sites.push(scatter ? [x0 + scatter[j * columns + i]![0] * sx, y0 + scatter[j * columns + i]![1] * sy] : [x0 + (i + .5 + jitter(i, j, 0)) * sx, y0 + (j + .5 + jitter(i, j, 1)) * sy]);
		/** The mirror image of a cell across one side of the frame; every second one a hair nearer, which puts that edge a hair inside. */
		const mirror = (i: number, j: number, k: number, across: (p: MapPoint, near: number) => MapPoint) => { ring.push({ cell: sites.length, partner: first + j * columns + i }); sites.push(across(sites[first + j * columns + i]!, k % 2 ? 2 * NOTCH : 0)); };
		for (let i = 0; i < columns; i++) { mirror(i, 0, i, ([x, y], near) => [x, 2 * y0 - y + near]); mirror(i, rows - 1, i, ([x, y], near) => [x, 2 * (y0 + height) - y - near]); }
		for (let j = 0; j < rows; j++) { mirror(0, j, j, ([x, y], near) => [2 * x0 - x + near, y]); mirror(columns - 1, j, j, ([x, y], near) => [2 * (x0 + width) - x - near, y]); }
		const margin = Math.max(sx, sy) * .68 + radius; keepOut.push([x0 - margin, y0 - margin, x0 + width + margin, y0 + height + margin]);
		layouts.push({ patch, transform, columns, rows, first, ring });
	}
	return { layouts, fixed: { sites, keepOut } };
}
/** Whether a mesh holds the sites these patches give it: a mesh made before a patch was placed, or for another frame, does not. */
export function meshHolds(mesh: SimulationMesh, aspect: number, fixed: FixedSites): boolean {
	return fixed.sites.length <= mesh.sites.length && fixed.sites.every(([x, y], i) => Math.abs(mesh.sites[i]![0] * aspect - x) < 1e-9 && Math.abs(mesh.sites[i]![1] - y) < 1e-9);
}
/** The areas whose cells lie on the grid in a mesh that was made, although their block has contract 2. The mesh says it, so nothing else is stored. */
export function gridAreas(recipe: V2Recipe, patches: readonly Placed[], mesh: SimulationMesh, aspect: number): Set<string> {
	const fresh = patches.filter(patch => contractOf(patch) >= 2), out = new Set<string>(); if (!fresh.length) return out;
	const { layouts, fixed } = patchLayouts(recipe, patches, new Set(fresh.map(patch => patch.objectId)));
	for (const layout of layouts) if (contractOf(layout.patch) >= 2 && patchCells(layout).every(i => i < mesh.sites.length && Math.abs(mesh.sites[i]![0] * aspect - fixed.sites[i]![0]) < 1e-9 && Math.abs(mesh.sites[i]![1] - fixed.sites[i]![1]) < 1e-9)) out.add(layout.patch.objectId);
	return out;
}
/** The cells of a patch, in mesh order. */
export function patchCells(layout: PatchLayout): number[] { return Array.from({ length: layout.columns * layout.rows }, (_, k) => layout.first + k); }

/** How far around a cell its height is read under contract 2, as the square of its distance in cells: a map's own relief is evened out as much. */
const EVEN = 2.8;
/** What the child shows at a place of its parent's map: its own land (1), its sea (0) or ground it does not own (-1), and
 * how high its land stands there. Land is the child's exact footprint; sea and height come from its projected fields. */
export function patchReader(layout: PatchLayout): { ground(site: MapPoint): 1 | 0 | -1; height(site: MapPoint): number; /** How high the child's map has the land abroad beside a place, read at the nearest point of its frame (contract 2); undefined beside its sea or where it shows none. */ abroad(site: MapPoint): number | undefined; /** How far a place lies on the child's mountain ground, 0 to 1 (contract 2). */ mountain(site: MapPoint): number; /** Another projected field at that place (a Continent's climate on a World), or undefined when the child projected none. */ sample(type: string, site: MapPoint): number | undefined; toParent(p: MapPoint): MapPoint; toChild(p: MapPoint): MapPoint } {
	const patch = layout.patch, t = layout.transform, shape = t.childKm[0] / t.childKm[1], land = field(patch, 'land'), relief = field(patch, 'elevation');
	const within = (p: MapPoint) => patch.footprint.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole))), fields = new Map<string, readonly { point: MapPoint; value: number }[]>();
	/** The `count` nearest samples, nearest first, in the child's physical-aspect space. */
	const near = (samples: readonly { point: MapPoint; value: number }[], p: MapPoint, count: number) => {
		const best: { i: number; d: number }[] = [];
		samples.forEach((sample, i) => { const d = Math.hypot((sample.point[0] - p[0]) * shape, sample.point[1] - p[1]); let at = best.length; while (at > 0 && best[at - 1]!.d > d) at--; if (at < count) { best.splice(at, 0, { i, d }); if (best.length > count) best.pop(); } });
		return best;
	};
	/** The samples a place is read from under contract 2, with their weights: all of the ground its cell covers, so that a cell far larger than the samples
	 * shows their mean and not the few that happen to lie nearest its middle. Where a cell holds too few, the nearest four. */
	const fresh = contractOf(patch) >= 2, ground = (samples: readonly { point: MapPoint; value: number }[], p: MapPoint, reach = .8): { i: number; w: number }[] => {
		const under = samples.flatMap((sample, i) => { const r = ((sample.point[0] - p[0]) * layout.columns) ** 2 + ((sample.point[1] - p[1]) * layout.rows) ** 2; return r < reach ? [{ i, w: (1 - r / reach) ** 2 }] : []; });
		return under.length >= 4 ? under : near(samples, p, 4).map(({ i, d }) => ({ i, w: 1 / Math.max(d * d, 1e-12) }));
	};
	const mean = (samples: readonly { point: MapPoint; value: number }[], p: MapPoint, reach?: number) => { let sum = 0, weight = 0; for (const { i, w } of ground(samples, p, reach)) { sum += samples[i]!.value * w; weight += w; } return sum / weight; };
	const peaks = fresh ? field(patch, 'mountain') : [];
	/** The mountain ground around a place: how much of it there is and how high it stands. */
	const range = (p: MapPoint, reach?: number) => { let sum = 0, stands = 0, weight = 0; for (const { i, w } of peaks.length ? ground(peaks, p, reach) : []) { const v = peaks[i]!.value; weight += w; if (v > 0) { sum += w; stands += v * w; } } return { share: weight ? sum / weight : 0, stands: sum ? stands / sum : 0 }; };
	const held = land.length > 0 && land.some(sample => sample.value === -1), beyond = fresh ? land.filter(sample => sample.value !== 1) : [];
	return {
		abroad: site => { if (!held) return undefined; const q = toChild(t, site), p: MapPoint = [clamp(q[0]), clamp(q[1])]; return land[near(land, p, 1)[0]!.i]!.value === 0 ? undefined : mean(relief, p); },
		mountain: site => range(toChild(t, site), EVEN).share,
		toParent: p => toParent(t, p), toChild: p => toChild(t, p),
		ground: site => { const p = toChild(t, site); if (within(p)) return 1; const sample = land.length ? land[near(land, p, 1)[0]!.i]! : undefined;
			// The outline says that this is not the child's land. Close to its shore the nearest sample can be that land all the same: what lies there is then what the child shows beyond it, sea or a neighbour's ground.
			// Taken for a neighbour's, such cells were slivers of other areas along every coast (contract 2).
			const shown = sample?.value === 1 && beyond.length ? beyond[near(beyond, p, 1)[0]!.i]! : sample; return shown?.value === 0 ? 0 : -1; },
		height: site => {
			const p = toChild(t, site), list = near(relief, p, 4); if (!list.length) return 0;
			if (fresh) { const h = mean(relief, p, EVEN), { share, stands } = range(p, EVEN); return h + Math.max(0, stands - h) * smoothstep(.12, .72, share); }
			if (list[0]!.d < 1e-9) return relief[list[0]!.i]!.value;
			let sum = 0, weight = 0; for (const { i, d } of list) { sum += relief[i]!.value / (d * d); weight += 1 / (d * d); } return sum / weight;
		},
		sample: (type, site) => {
			const samples = fields.get(type) ?? field(patch, type); fields.set(type, samples);
			const p = toChild(t, site); if (fresh) return samples.length ? mean(samples, p, EVEN) : undefined;
			const list = near(samples, p, 4); if (!list.length) return undefined; if (list[0]!.d < 1e-9) return samples[list[0]!.i]!.value;
			let sum = 0, weight = 0; for (const { i, d } of list) { sum += samples[i]!.value / (d * d); weight += 1 / (d * d); } return sum / weight;
		},
	};
}
/** The projected features of one type, with their geometry in the parent's coordinates. */
export function patchAnchors(layout: PatchLayout, type: string): { id: string; anchor: InheritedAnchor; points: MapPoint[] }[] {
	const patch = layout.patch, clamp = (p: MapPoint): MapPoint => [Math.max(0, Math.min(1, p[0])), Math.max(0, Math.min(1, p[1]))];
	return patch.anchors.filter(anchor => anchor.ref.type === type).map(anchor => ({ id: `${patch.objectId}--${anchor.ref.id}`, anchor, points: anchor.geometry.shape === 'line' ? anchor.geometry.points.map(p => clamp(toParent(layout.transform, p))) : [] }));
}
