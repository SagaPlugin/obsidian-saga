import { villageSpecialtyBuilding } from './maps-village-lab';
import type { MapDocument, MapPoint } from '../maps-model';
import type { PhysicalPath } from '../rendering/maps-render-model';
import { villageFabricSteps, villagePhysicalDrawing } from './maps-village-lab';
import { villageLayer, type VillageArea } from './maps-village';
import { villageGroundSteps } from './maps-village-ground';

/** A Village map's derived drawing: its land use, holdings, ways, buildings and trees as compound paths
 * of layer `village`, drawn by the leaf's settlement tiles like any other path and inked by the stylesheet
 * (`saga-map-village saga-map-<kind>`). Ordinary fabric is the engine's own `deriveFabric`; plotless buildings use the
 * stored protected footprints exactly. Drawing never allocates occupancy or private plots. Fine detail carries a
 * pixel `range`, so a whole-map view is not covered in strips, beds and ridges. Paths are in the map's normalized plane;
 * stroke widths are in map heights. */
/** The kinds that are the village's land: drawn beneath rivers and lakes, as the ground they lie on. */
export const VILLAGE_LAND: ReadonlySet<string> = new Set(['open', 'common', 'meadow', 'green', 'pasture', 'coppice', 'market', 'field', 'field-2', 'fallow', 'strip', 'field-furrow', 'field-edge', 'field-tone-0', 'field-tone-1', 'field-tone-2', 'wood-ground', 'illustration-land-wash-0', 'illustration-land-wash-1', 'illustration-land-wash-2', 'illustration-land-grass', 'illustration-land-bloom', 'illustration-land-scrub', 'illustration-common-path', 'illustration-crop-marks', 'heath', 'illustration-heath-0', 'illustration-heath-1', 'illustration-coupe-0', 'illustration-coupe-1', 'illustration-wood-grass', 'illustration-bank-growth', 'illustration-bank-reed', 'ground-clearing', 'ground-art', 'ground-sheet-dry', 'ground-sheet-sand', 'ground-sheet-cold', 'ground-sheet-sward-dark', 'ground-sheet-sward-light', 'ground-sheet-sward-deep', 'ground-sheet-pale', 'ground-sheet-snow-shade', 'ground-sheet-snow', 'ground-sheet-snow-hollow']);
/** `art`: the view draws the ground cartography (`maps-village-ground.ts`), which then stands for the loose trees, washes and
 * tufts of the woods, commons, meadows, pastures and open ground. Without it every path is as it was before it existed. */
export function villagePaths(doc: MapDocument, art = false): PhysicalPath[] {
	const steps = villagePathSteps(doc, art); let item; do { item = steps.next(); } while (!item.done); return item.value;
}
export function* villagePathSteps(doc: MapDocument, art = false): Generator<void, PhysicalPath[]> {
	const layer = villageLayer(doc); if (!layer) return [];
	const ground = art ? yield* villageGroundSteps(doc) : null;
	const [W, H] = layer.frame, S = layer.structure, fabric = yield* villageFabricSteps(S, layer.seed, layer.fabric, !ground);
	const at = (p: Readonly<MapPoint>) => `${Math.round(p[0] / W * 1e6) / 1e6},${Math.round(p[1] / H * 1e6) / 1e6}`;
	const ring = (r: readonly MapPoint[]) => r.length >= 3 ? `M${r.map(at).join('L')}Z` : '', line = (r: readonly MapPoint[]) => r.length >= 2 ? `M${r.map(at).join('L')}` : '';
	const hardRing = (r: readonly MapPoint[]) => ring(r);
	const softRing = (r: readonly MapPoint[]) => {
		const mid = (a: MapPoint, b: MapPoint): MapPoint => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
		return r.length < 3 ? '' : `M${at(mid(r[r.length - 1]!, r[0]!))}${r.map((p, i) => `Q${at(p)} ${at(mid(p, r[(i + 1) % r.length]!))}`).join('')}Z`;
	};
	const area = (a: VillageArea) => ring(a.outer) + a.holes.map(ring).join('');
	const metres = (m: number) => m / H, from = (pxPerMetre: number): [number, number] => [pxPerMetre * H, Infinity];
	const out: PhysicalPath[] = [], addParts = (kind: string, parts: string[], extra: Partial<PhysicalPath> = {}) => {
		// An area and ALL its holes form one fill operation. Split between complete
		// areas or independent polygons/lines, never at a hole's M command. One large
		// area may exceed the nominal chunk size; its stored point bound still applies.
		let chunk = ''; for (const part of parts) { if (chunk.length + part.length > 24000 && chunk) { out.push({ layer: 'village', kind, path: chunk, ...extra }); chunk = ''; } chunk += part; }
		if (chunk) out.push({ layer: 'village', kind, path: chunk, ...extra });
	};
	const add = (kind: string, path: string, extra: Partial<PhysicalPath> = {}) => addParts(kind, path.split(/(?=M)/u), extra);
	const addAreas = (kind: string, areas: VillageArea[], extra: Partial<PhysicalPath> = {}) => addParts(kind, areas.map(area), extra);
	function* shapes(kind: string, geometries: readonly MapPoint[][], draw: (points: readonly MapPoint[]) => string, extra: Partial<PhysicalPath> = {}): Generator<void> {
		let chunk = '', count = 0;
		for (const geometry of geometries) {
			const part = draw === ring && kind.startsWith('illustration-') && kind !== 'illustration-garden-soil' ? softRing(geometry) : draw(geometry);
			if (chunk && chunk.length + part.length > 24000) { out.push({ layer: 'village', kind, path: chunk, ...extra }); chunk = ''; }
			chunk += part;
			if (++count % 64 === 0) yield;
		}
		if (chunk) out.push({ layer: 'village', kind, path: chunk, ...extra });
	}
	// Land: the clearing, then commons, meadow and green, then the open fields by great field and course of the rotation.
	// With the ground cartography a wood's ground is grass: its dark floor lies only beneath the trees that stand there.
	if (ground) out.push(...ground.filter(p => p.kind === 'ground-clearing'));
	addAreas('open', S.landUse.filter(u => u.use === 'open').flatMap(u => u.areas));
	addAreas(ground ? 'illustration-wood-grass' : 'wood-ground', S.landUse.filter(u => u.use === 'wood').flatMap(u => u.areas));
	// The ground's broad tones lie over the grass and beneath the village's own green and market, its heath and its fields.
	for (const use of ground ? ['common', 'meadow', 'pasture', 'coppice', 'sheets', 'green', 'market'] as const : ['common', 'meadow', 'green', 'pasture', 'coppice', 'market'] as const) if (use === 'sheets') out.push(...ground!.filter(p => p.kind.startsWith('ground-sheet-'))); else addAreas(use, S.landUse.filter(u => u.use === use).flatMap(u => u.areas), use === 'market' ? { label: 'Market place' } : {});
	addAreas('heath', S.landUse.filter(u => u.use === 'heath').flatMap(u => u.areas), { label: 'Heath' });
	for (let tone = 0; tone < 2; tone++) { yield* shapes(`illustration-heath-${tone}`, fabric.heathWash?.[tone] ?? [], ring, { range: from(.12) }); yield* shapes(`illustration-coupe-${tone}`, fabric.coupes?.[tone] ?? [], ring, { range: from(.1) }); }
	const fields = (keep: (field: string, fallow: boolean) => boolean) => S.landUse.filter(u => u.use === 'arable' && keep(u.field!, !!u.fallow)).flatMap(u => u.areas);
	addAreas('field', fields((f, fallow) => !fallow && f !== 'B'), { label: 'Open field' }); addAreas('field-2', fields((f, fallow) => !fallow && f === 'B'), { label: 'Open field' }); addAreas('fallow', fields((_, fallow) => fallow), { label: 'Fallow field' });
	add('strip', fabric.strips.map(line).join(''), { width: metres(.45), range: from(.35) });
	yield* shapes('field-furrow', fabric.fieldFurrows, line, { width: metres(.35), range: from(.45) });
	add('field-edge', fabric.fieldEdges.map(line).join(''), { width: metres(.7), range: from(.3) });
	// Muted crop/soil tones follow each accepted furlong; no new field allocation.
	for (let tone = 0; tone < 3; tone++) addAreas(`field-tone-${tone}`, S.landUse.filter((u, i) => u.use === 'arable' && i % 3 === tone).flatMap(u => u.areas));
	for (let tone = 0; tone < 3; tone++) yield* shapes(`illustration-land-wash-${tone}`, fabric.landWash[tone]!, ring, { range: from(.25) });
	yield* shapes('illustration-land-grass', fabric.landGrass, line, { width: metres(.15), range: from(1) });
	yield* shapes('illustration-land-bloom', fabric.landBloom, line, { width: metres(.28), range: from(1.5) });
	yield* shapes('illustration-land-scrub', fabric.landScrub, ring, { range: from(.65) });
	yield* shapes('illustration-crop-marks', fabric.cropMarks, line, { width: metres(.15), range: from(1.3) });
	yield* shapes('illustration-common-path', fabric.commonPath, line, { width: metres(.9), range: from(.5) });
	const physical = yield* villagePhysicalDrawing(doc, S, layer.seed);
	// With the ground cartography the growth of natural banks lies on the land, beneath the trees that stand over it.
	if (ground) {
		yield* shapes('illustration-bank-growth', physical.pondGrowth, ring, { range: from(.5) });
		yield* shapes('illustration-bank-reed', physical.pondReed, line, { width: metres(.17), range: from(1) });
		out.push(...ground.filter(p => p.ground));
	}
	yield;
	// Holdings: tofts and churchyard, crofts behind, yards and gardens, then their hedges and walls.
	// Work places (a landing, a mine) are open working ground; a religious precinct is walled ground like a churchyard.
	const works = new Set(['landing', 'mine']), enclosed = new Set(['church', 'precinct', 'chapel']);
	add('toft', S.holdings.filter(h => !works.has(h.kind) && !enclosed.has(h.kind)).map(h => ring(h.ring)).join(''));
	add('churchyard', S.holdings.filter(h => h.kind === 'church').map(h => ring(h.ring)).join(''), { label: 'Churchyard' });
	add('churchyard', S.holdings.filter(h => h.kind === 'precinct').map(h => ring(h.ring)).join(''), { label: 'Precinct' });
	add('churchyard', S.holdings.filter(h => h.kind === 'chapel').map(h => ring(h.ring)).join(''), { label: 'Chapel yard' });
	add('works', S.holdings.filter(h => works.has(h.kind)).map(h => ring(h.ring)).join(''));
	add('croft', fabric.crofts.map(ring).join('')); yield; add('orchard', fabric.orchards.map(ring).join('')); add('rough', fabric.rough.map(ring).join(''));
	add('yard', fabric.yards.map(ring).join('')); yield* shapes('paving', fabric.paving ?? [], ring); add('garden', fabric.gardens.map(ring).join(''));
	yield* shapes('garden-walk', fabric.gardenWalks ?? [], ring, { width: metres(.45) }); yield* shapes('parterre', fabric.parterres ?? [], ring, { width: metres(.4) });
	yield* shapes('illustration-yard-green', fabric.yardGreen, ring, { range: from(.45) });
	yield* shapes('illustration-yard-wear', fabric.yardWear, ring, { range: from(.65) });
	yield* shapes('illustration-yard-grass', fabric.yardGrass, line, { width: metres(.14), range: from(1.4) });
	yield* shapes('illustration-yard-shrub', fabric.yardShrub, ring, { range: from(.65) });
	yield* shapes('illustration-yard-stone', fabric.yardStone, ring, { range: from(2) });
	yield* shapes('illustration-yard-path', fabric.yardPath, line, { width: metres(.85), range: from(.65) });
	yield* shapes('illustration-garden-soil', fabric.gardenSoil, ring, { range: from(1.2) });
	yield* shapes('illustration-garden-leaf', fabric.gardenLeaf, ring, { range: from(1.5) });
	yield* shapes('illustration-flower', fabric.flowers ?? [], line, { width: metres(.42), range: from(1.5) });
	yield* shapes('illustration-work-detail', fabric.workDetail, ring, { range: from(1.5) });
	yield* shapes('illustration-work-light', fabric.workLight, line, { width: metres(.18), range: from(2) });
	add('pond', fabric.ponds.map(ring).join('')); add('spoil', fabric.spoil.map(ring).join('')); add('stack', fabric.stacks.map(ring).join(''), { range: from(.6) }); add('boat', fabric.boats.map(ring).join(''), { range: from(.6) });
	yield* shapes('tram', fabric.trams ?? [], line, { width: metres(.6), range: from(.6) }); yield* shapes('pit', fabric.pits ?? [], ring, { width: metres(.3) }); yield* shapes('well', fabric.wells ?? [], ring, { width: metres(.45), range: from(.6) });
	yield* shapes('fence', fabric.fences ?? [], line, { width: metres(.5), range: from(.45) });
	add('rack', fabric.racks.map(line).join(''), { width: metres(.35), range: from(1.2) });
	add('bed', fabric.beds.map(line).join(''), { width: metres(.3), range: from(1.4) });
	add('hedge', fabric.hedges.map(line).join(''), { width: metres(1.3), range: from(.45) }); add('wall', fabric.walls.map(line).join(''), { width: metres(.9) });
	add('gate', fabric.gates.map(line).join(''), { width: metres(.7), range: from(1.5) });
	yield* shapes('illustration-hedge-shadow', fabric.hedgeShadow, line, { width: metres(2.5), range: from(.35) });
	yield* shapes('illustration-hedge-bough', fabric.hedgeBoughs, line, { width: metres(.8), range: from(.35) });
	for (let tone = 0; tone < 3; tone++) yield* shapes(`illustration-hedge-crown-${tone}`, fabric.hedgeCrowns[tone]!, ring, { range: from(.35) });
	yield* shapes('illustration-hedge-light', fabric.hedgeLight, ring, { range: from(1.1) });
	yield* shapes('illustration-hedge-grain', fabric.hedgeGrain, line, { width: metres(.12), range: from(1.5) });
	yield* shapes('illustration-verge', fabric.verge, ring, { range: from(.5) });
	yield* shapes('illustration-verge-grass', fabric.vergeGrass, line, { width: metres(.14), range: from(1.2) });
	yield* shapes('illustration-pond-growth', ground ? fabric.pondGrowth : [...fabric.pondGrowth, ...physical.pondGrowth], ring, { range: from(.5) });
	yield* shapes('illustration-pond-reed', ground ? fabric.pondReed : [...fabric.pondReed, ...physical.pondReed], line, { width: metres(.17), range: from(1) });
	if (!ground) yield* shapes('illustration-rock-mark', physical.rockMark, line, { width: metres(.17), range: from(1.2) });
	yield;
	// Ways: field tracks, then lanes and streets, then through roads, each cased.
	const ways = (cls: string) => S.routes.filter(r => r.class === cls).map(r => line(r.points)).join(''), width = { track: 2.4, lane: 3.5, street: 5, road: 5.5 } as const;
	add('track', ways('track'), { width: metres(width.track), label: 'Field track' });
	// Illustrated paints every casing below every road surface. A later class's
	// round border must not cap across the already filled road it joins. The
	// accepted centrelines and widths are unchanged; other styles keep their paths.
	for (const cls of ['drove', 'lane', 'street', 'road'] as const) add(`illustration-${cls}-case`, ways(cls), { width: metres(cls === 'drove' ? 7.4 : width[cls] + 1.6) });
	for (const cls of ['drove', 'lane', 'street', 'road'] as const) add(`illustration-${cls}`, ways(cls), { width: metres(cls === 'drove' ? 5.6 : width[cls]), label: cls === 'road' ? 'Road' : cls === 'street' ? 'Village street' : cls === 'drove' ? 'Drove' : 'Lane' });
	add('drove-case', ways('drove'), { width: metres(7.4) }); add('drove', ways('drove'), { width: metres(5.6), label: 'Drove' });
	for (const cls of ['lane', 'street', 'road'] as const) { const path = ways(cls); add(`${cls}-case`, path, { width: metres(width[cls] + 1.6) }); add(cls, path, { width: metres(width[cls]), label: cls === 'road' ? 'Road' : cls === 'street' ? 'Village street' : 'Lane' }); }
	add('track', S.sites.flatMap(s => s.access).map(line).join(''), { width: metres(1.1), label: 'Shared access' });
	for (const mark of physical.crossings) {
		add(mark.kind === 'inherited' ? 'bridge-deck' : 'ford', line(mark.deck), { width: metres(mark.width), label: mark.kind === 'inherited' ? 'Inherited crossing' : 'Ford' });
		if (mark.kind === 'inherited') add('bridge-rail', line(mark.left) + line(mark.right), { width: metres(.6), range: from(.4) });
	}
	if (fabric.palisadeBank) {
		// One structure, painted in the order it stands: ditch, bank, walk, wall, then the gatehouses over all.
		yield* shapes('palisade-ditch', fabric.palisadeDitch ?? [], hardRing); yield* shapes('illustration-palisade-deep', fabric.palisadeDeep ?? [], hardRing);
		yield* shapes('palisade-bank', fabric.palisadeBank, hardRing); yield* shapes('illustration-palisade-slope', fabric.palisadeSlope ?? [], hardRing);
		yield* shapes('illustration-palisade-hatch', fabric.palisadeHatch ?? [], line, { width: metres(.16), range: from(1.2) }); yield* shapes('illustration-palisade-shade', fabric.palisadeShade ?? [], line, { width: metres(1.5) });
		yield* shapes('illustration-palisade-walk', fabric.palisadeWalk ?? [], hardRing, { width: metres(.2), range: from(.9) });
		yield* shapes('palisade-wall', fabric.palisade, line, { width: metres(1.1), label: 'Timber palisade' });
		for (let tone = 0; tone < 2; tone++) yield* shapes(`illustration-palisade-stake-${tone}`, fabric.palisadeStakes?.[tone] ?? [], hardRing, { width: metres(.11), range: from(1.4) });
		yield* shapes('illustration-palisade-tip', fabric.palisadeTips ?? [], hardRing, { range: from(1.4) }); yield* shapes('illustration-palisade-rail', fabric.palisadeRail ?? [], line, { width: metres(.2), range: from(1.2) });
		yield* shapes('illustration-palisade-gate-shadow', fabric.gateShadow ?? [], hardRing);
		yield* shapes('palisade-gate-post', fabric.gatePosts ?? [], hardRing, { width: metres(.14), label: 'Palisade gate' }); yield* shapes('palisade-gatehouse', fabric.gateRoof ?? [], hardRing, { width: metres(.24), label: 'Palisade gate' });
		yield* shapes('illustration-palisade-gate-dark', fabric.gateRoofDark ?? [], hardRing); yield* shapes('illustration-palisade-plank', fabric.palisadePlank ?? [], line, { width: metres(.13), range: from(1) });
		yield* shapes('palisade-gate-line', fabric.gateLines ?? [], line, { width: metres(.3), range: from(.8) });
	} else {
		add('palisade-shadow', fabric.palisade.map(line).join(''), { width: metres(3.5) });
		add('palisade', fabric.palisade.map(line).join(''), { width: metres(1.6), label: 'Timber palisade' });
		add('palisade-post', fabric.palisadePosts.map(line).join(''), { width: metres(.4), range: from(1) });
		add('palisade-gate', fabric.palisadeGates.map(ring).join(''), { label: 'Palisade gate' });
	}
	// Buildings by roof material, their ridges, and trees.
	yield* shapes('building-shadow', fabric.buildingShadow, ring);
	for (const [kind, geometries] of [
		['shadow', fabric.propShadow], ['dark-fill', fabric.propDarkFill], ['timber', fabric.propTimber], ['light', fabric.propLight], ['metal', fabric.propMetal],
		['sack', fabric.propSack], ['straw', fabric.propStraw], ['clay', fabric.propClay], ['stone', fabric.propStone], ['roof', fabric.propRoof], ['roof-shade', fabric.propRoofShade],
	] as const) yield* shapes(`illustration-prop-${kind}`, geometries, hardRing, { range: from(.85) });
	for (const [kind, geometries, width] of [['dark', fabric.propDark, .12], ['fine', fabric.propFine, .07], ['light-line', fabric.propLightLine, .1]] as const) {
		yield* shapes(`illustration-prop-${kind}`, geometries, line, { width: metres(width), range: from(1.2) });
	}
	for (const roof of ['thatch', 'shingle', 'tile', 'stone'] as const) { add(`roof-${roof}`, fabric.buildings.filter(b => b.roof === roof).map(b => ring(b.ring)).join('')); yield; }
	// The two flat styles draw every roof in one ink. A current layer also states its tile, slate and shingle roofs to them.
	if (layer.fabric.revision) for (const roof of ['shingle', 'tile', 'stone'] as const) { add(`roof-plan-${roof}`, fabric.buildings.filter(b => b.roof === roof).map(b => ring(b.ring)).join('')); yield; }
	add('roof-shade', fabric.roofShade.map(ring).join(''), { range: from(.4) });
	add('roof-light', fabric.roofLight.map(ring).join(''), { range: from(.4) });
	yield* shapes('roof-course', fabric.roofCourses, line, { width: metres(.16), range: from(1.3) });
	add('roof-detail', fabric.roofLines.map(line).join(''), { width: metres(.22), range: from(2) });
	add('chimney', fabric.chimneys.map(ring).join(''), { range: from(2.5) });
	// Batched role architecture shares the Lab's pure geometry; all styles retain its outline.
	const specialty: ReturnType<typeof villageSpecialtyBuilding>[] = [];
	for (let i = 0; i < fabric.buildings.length; i++) {
		const detail = villageSpecialtyBuilding(fabric.buildings[i]!);
		if (detail.lines.length) specialty.push(detail);
		if (i % 32 === 0) yield;
	}
	yield* shapes('specialty-roof', specialty.flatMap(d => d.solid), ring, { range: from(.65) });
	yield* shapes('specialty-line', specialty.flatMap(d => d.lines), line, { width: metres(.3), range: from(.65) });
	add('ridge', fabric.buildings.flatMap(b => b.ridge ? [line(b.ridge)] : []).join(''), { width: metres(.35), range: from(1.6) });
	yield;
	const tree = ([x, y, r]: readonly number[]) => { const rx = Math.round(r! / W * 1e7) / 1e7, ry = Math.round(r! / H * 1e7) / 1e7; return `M${at([x! - r!, y!])}a${rx},${ry} 0 1,0 ${2 * rx},0a${rx},${ry} 0 1,0 ${-2 * rx},0`; };
	add('tree', fabric.trees.map(tree).join(''), { range: from(.5) });
	yield* shapes('tree-shadow', fabric.treeShadow, ring, { range: from(.25) });
	for (let tone = 0; tone < 3; tone++) yield* shapes(`tree-crown-${tone}`, fabric.treeCrowns[tone]!, ring, { range: from(.25) });
	yield* shapes('tree-light', fabric.treeLight, ring, { range: from(.65) });
	return out;
}
