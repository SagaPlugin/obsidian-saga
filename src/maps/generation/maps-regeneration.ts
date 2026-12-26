import { validateMap, validateMapSettings, areaKind, subdivisionCount, type MapDocument, type MapLayerKind, type MapSettings } from '../maps-model';
import { MAP_SCALE_CONTRACTS, mapLayerKinds, mapDependencies } from '../maps-contracts';
import { frameExtent, IMPORTED_REFUSAL, normalizeRecipe, PROTECTED_SHARE, recipeSize, routeDensity, v2CurrentKey, v2LayerKey, type GenerationV2, type V2Layer, type V2Recipe } from '../landscape/maps-v2-recipe';
import { regionSize } from '../landscape/maps-v2-domain';
import { areasLayer, generatedFeature } from '../landscape/maps-v2-areas';
import { placementIssues } from '../landscape/maps-v2-patches';
import { routeConnectionIssueReader, routeIssueReader, routesLayer } from '../routes/maps-routes';
import { purgeRoutes } from '../routes/maps-route-updates';
import { connectedLocationIds, contractOf, isRouteAnchor } from '../landscape/maps-continuity';

/** Actual Region v1 consumers: boundary is a fixed square, physical layers use height samples;
 * settlements exclude water and seed their shuffle with water/rivers/terrain feature bytes. */
export { REGION_DEPENDENCIES, COUNTRY_DEPENDENCIES, CONTINENT_DEPENDENCIES, WORLD_DEPENDENCIES } from '../maps-contracts';
export interface RegenerationRequest {
	requested: readonly MapLayerKind[]; includeAffected?: boolean; seed?: string; settings?: MapSettings; placements?: 'preserve' | 'reset';
	recipe?: V2Recipe; lockSeed?: boolean; reroll?: V2Layer | 'routes' | 'urban';
	crossScaleLocations?: 'keep' | 'randomize';
}
export interface RegenerationPlan {
	requested: MapLayerKind[]; affected: MapLayerKind[]; regenerated: MapLayerKind[]; staleReview: MapLayerKind[];
	movableGenerated: string[]; preservedPinned: string[]; resetPlacements: string[]; conflicts: string[]; blocked: string[];
	destructive: boolean; seed: string; settings: MapSettings; placements: 'preserve' | 'reset';
	v2?: GenerationV2;
	crossScaleLocations?: 'keep' | 'randomize';
}
/** Staleness is a revision/input comparison, including transitive stale inputs; never persisted as a flag. */
export function staleLayers(doc: MapDocument): MapLayerKind[] {
	const DEPENDENCIES = mapDependencies(doc);
	const stale = new Set<MapLayerKind>();
	const routeReview = routesLayer(doc)?.routes ? routeIssueReader(doc) : () => [];
	const connectionReview = routesLayer(doc)?.routes ? routeConnectionIssueReader(doc, routeReview) : () => [];
	// A V2 Routes layer is stale when a kept edge needs review or, once it holds a generated network, when that network's key or inputs changed.
	// Hand-drawn routes alone have no generation key: their layer never goes stale by recipe or seed.
	for (const layer of doc.layers) if (layer.kind === 'routes' && doc.generator.v2 ? layer.routes?.edges.some(edge => routeReview(edge).length) || layer.routes?.connections.some(c => connectionReview(c).length) || !!layer.generatedWith?.key && (layer.generatedWith.key !== v2LayerKey(doc.generator.seed, doc.generator.v2, 'routes')
		|| layer.dependsOn.some(reference => doc.layers.find(item => item.id === reference.layerId)?.revision !== reference.revision)) : layer.dependsOn.some(reference => doc.layers.find(item => item.id === reference.layerId)?.revision !== reference.revision)
		|| (DEPENDENCIES[layer.kind as MapLayerKind] ?? []).some(kind => !layer.dependsOn.some(reference => doc.layers.find(item => item.id === reference.layerId)?.kind === kind))
		|| (doc.generator.v2 ? layer.generatedWith?.key !== v2CurrentKey(doc.generator.seed, doc.generator.v2, layer)
			: layer.generatedWith && (layer.generatedWith.seed !== doc.generator.seed || JSON.stringify(layer.generatedWith.settings) !== JSON.stringify(doc.generator.settings)))) stale.add(layer.kind as MapLayerKind);
	// An imported map's places are authored: nothing generated them from its areas, so editing an area leaves them current and offers no regeneration.
	if (doc.generator.v2?.imported) stale.delete('settlements');
	let changed = true;
	while (changed) { changed = false; for (const layer of doc.layers) if (!stale.has(layer.kind as MapLayerKind)
		&& layer.dependsOn.some(reference => stale.has(doc.layers.find(item => item.id === reference.layerId)?.kind as MapLayerKind))) { stale.add(layer.kind as MapLayerKind); changed = true; } }
	return [...new Set([...mapLayerKinds(doc), ...(doc.generator.v2 && routesLayer(doc) ? ['routes' as const] : [])])].filter(kind => stale.has(kind));
}
const WATER_CONFLICT = 'preserved placement needs review against regenerated water.';
/** The stale layers that making them again brings up to date. Routes that only wait for the author's review are not among them. */
export function updatableLayers(doc: MapDocument): MapLayerKind[] {
	const v2 = doc.generator.v2; if (!v2 || v2.imported) return [];
	return staleLayers(doc).filter(kind => { if (kind !== 'routes') return true; const layer = routesLayer(doc); return !!layer?.generatedWith?.key && (layer.generatedWith.key !== v2LayerKey(doc.generator.seed, v2, 'routes') || layer.dependsOn.some(reference => doc.layers.find(item => item.id === reference.layerId)?.revision !== reference.revision)); });
}
/** A plan's conflicts as a person reads them: one line per kind, with how many objects share it. Object IDs mean nothing in a dialog. */
export function conflictSummary(conflicts: readonly string[]): string[] {
	const counts = new Map<string, number>(), lines: string[] = [];
	for (const conflict of conflicts) { const held = /^[a-zA-Z0-9_-]+: (.+)$/u.exec(conflict); if (held) counts.set(held[1]!, (counts.get(held[1]!) ?? 0) + 1); else lines.push(conflict); }
	for (const [message, count] of counts) lines.push(message === WATER_CONFLICT ? `${count} pinned place${count === 1 ? '' : 's'} may end up in water. Check ${count === 1 ? 'it' : 'them'} afterwards.` : `${count} placement${count === 1 ? '' : 's'}: ${message.charAt(0).toLowerCase()}${message.slice(1)}`);
	return lines;
}
export function planRegeneration(doc: MapDocument, request: RegenerationRequest): RegenerationPlan {
	validateMap(doc); const settings = { ...(request.settings ?? doc.generator.settings) }; validateMapSettings(doc.scale, settings);
	const SUPPORTED = mapLayerKinds(doc), DEPENDENCIES = mapDependencies(doc);
	if (!request.requested.length || request.requested.some(kind => !SUPPORTED.includes(kind))) throw new Error('Choose supported layers for this map scale.');
	const v2 = doc.generator.v2 ? structuredClone(doc.generator.v2) : undefined;
	if (!v2 && (request.recipe || request.reroll || request.lockSeed !== undefined)) throw new Error('V2 controls require explicit Region V2 upgrade.');
	if (v2) {
		v2.recipe = normalizeRecipe(request.recipe ?? v2.recipe); if (v2.recipe.scale !== doc.scale) throw new Error('This recipe belongs to another map scale.'); v2.lockSeed = request.lockSeed ?? v2.lockSeed;
		// A Region's Width and Height are its own land's. Its frame follows from them before anything is generated, and is the same on every seed, so what is kept on the map stays where it is
		// in kilometres. A map made before that is regenerated at the size its land has. Pinned and Authored roads keep the frame they were drawn in, and the Region its size inside it;
		// so does a drawing on such an earlier map, whose frame has other proportions than its land and would stretch it.
		const own = regionSize(doc), asked = own && v2.recipe.scale === 'region' && (request.requested.includes('boundary') || v2LayerKey(doc.generator.seed, v2, 'boundary') !== v2LayerKey(doc.generator.seed, doc.generator.v2!, 'boundary')) ? v2.recipe.size ?? own : null;
		if (own && asked) {
			const frame = doc.generator.v2!.recipe.extent, stays = asked.widthKm === own.widthKm && asked.heightKm === own.heightKm && (request.placements !== 'reset' && !!routesLayer(doc)?.routes?.edges.some(edge => edge.placementState === 'pinned' || edge.origin === 'authored')
				|| doc.generator.v2!.influence?.state === 'active' && !!doc.layers.length && Math.abs(frame.widthKm / frame.heightKm * asked.heightKm / asked.widthKm - 1) > 1e-6);
			v2.recipe = normalizeRecipe({ ...v2.recipe, size: { ...asked }, extent: stays ? frame : frameExtent(asked, PROTECTED_SHARE) });
		}
		if (request.reroll) { if (!request.requested.includes(request.reroll)) throw new Error('Reroll must name a requested layer.'); v2.salts[request.reroll] = (v2.salts[request.reroll] ?? 0) + 1; }
	}
	// The automatic network is a layer of this plan only where the map has one or its recipe asks for one: a map without
	// routes plans exactly as it did before they existed.
	const network = routesLayer(doc), routed = !!v2 && (routeDensity(v2.recipe) !== 'none' || !!network?.generatedWith?.key || network?.routes?.connections.some(c => c.policy === 'required')
		|| v2.inherited?.anchors.some(a => a.ref.type === 'route-crossing' || a.attributes?.handed || contractOf(v2.inherited) >= 2 && isRouteAnchor(a.ref.type)) || v2.protected?.some(p => p.anchors.some(a => a.ref.type === 'route-crossing'))), KINDS = v2 && !routed ? SUPPORTED.filter(kind => kind !== 'routes') : SUPPORTED;
	if (!request.requested.some(kind => KINDS.includes(kind))) throw new Error('This map generates no routes: choose a route density under Configure → Counts & routes first.');
	const placements = request.placements ?? 'preserve';
	const fixed = v2?.inherited?.transform.childKm ?? v2?.authoredBoundary?.extent, resized = !!v2 && (JSON.stringify(v2.recipe.extent) !== JSON.stringify(doc.generator.v2!.recipe.extent) || v2.recipe.scale !== 'region' && JSON.stringify(recipeSize(v2.recipe)) !== JSON.stringify(recipeSize(doc.generator.v2!.recipe)));
	// Generated routes are made again on the new frame; Pinned and Authored ones would have to be transported.
	// Keep the refusal in the plan so the view can offer the reset choice before enforcing preservation.
	const fixedRoutes = resized && placements !== 'reset' && network?.routes?.edges.some(edge => edge.placementState === 'pinned' || edge.origin === 'authored');
	if (fixed && v2 && (v2.recipe.extent.widthKm !== fixed[0] || v2.recipe.extent.heightKm !== fixed[1])) throw new Error(v2.authoredBoundary ? `The authored boundary fixes this map's extent at ${fixed[0]} × ${fixed[1]} km. Create an independent map to use a different size.` : `Linked geography fixes this map’s extent at ${fixed[0]} × ${fixed[1]} km, the ground its parent area covers. Detach geography before changing the extent.`);
	const requested = KINDS.filter(kind => request.requested.includes(kind) || v2 && v2LayerKey(doc.generator.seed, v2, kind) !== v2LayerKey(doc.generator.seed, doc.generator.v2!, kind)), affected = new Set<MapLayerKind>();
	// A request that names every other layer is the whole map: its route network is made again on the new ground.
	const full = KINDS.every(kind => v2 && kind === 'routes' || request.requested.includes(kind));
	if (full && v2 && KINDS.includes('routes') && !requested.includes('routes')) requested.push('routes');
	const seed = request.seed ?? (v2 && full && !v2.lockSeed ? crypto.randomUUID() : doc.generator.seed);
	const parametersChanged = seed !== doc.generator.seed || JSON.stringify(settings) !== JSON.stringify(doc.generator.settings);
	let changed = true;
	while (changed) { changed = false; for (const kind of KINDS) if (!requested.includes(kind) && !affected.has(kind)
		&& (DEPENDENCIES[kind] ?? []).some(upstream => requested.includes(upstream) || affected.has(upstream))) { affected.add(kind); changed = true; } }
	const regenerated = new Set<MapLayerKind>(request.includeAffected ? [...requested, ...affected] : requested);
	const stale = staleLayers(doc), blocked: string[] = [];
	if (doc.generator.v2?.imported) blocked.push(IMPORTED_REFUSAL);
	if (fixedRoutes) blocked.push('This map has Pinned or Authored routes. Changing its physical extent requires route transport, which is not supported yet. Keep the current extent or choose Reset map placements to purge routes.');
	// The ground of a child map that existed first is laid on the mesh again whenever the mesh is made: its area is never left behind on an old one.
	if (v2?.protected?.length && regenerated.has('boundary')) regenerated.add('subdivisions');
	if (resized && network?.routes?.edges.length && KINDS.includes('routes')) regenerated.add('routes');
	// A place such a child cannot have is refused here, before anything is generated; it is never moved, scaled or reshaped to fit.
	if (v2?.protected?.length) blocked.push(...placementIssues(v2.recipe, v2.protected));
	const scaleName = MAP_SCALE_CONTRACTS[doc.scale].locationKind, childName = MAP_SCALE_CONTRACTS[doc.scale].childKind;
	if (parametersChanged && regenerated.size !== KINDS.length) blocked.push(`Changed seed/settings require whole-${scaleName} regeneration; review preserve/reset choices.`);
	const requireUpstream = (kind: MapLayerKind) => { for (const upstream of (DEPENDENCIES[kind] ?? [])) {
		if (!regenerated.has(upstream) && (!doc.layers.some(layer => layer.kind === upstream) || stale.includes(upstream))) {
			if (request.includeAffected) { regenerated.add(upstream); requireUpstream(upstream); }
			else blocked.push(`${kind} requires current ${upstream}. Include affected/required layers or regenerate that input first.`);
		}
	} };
	for (const kind of regenerated) requireUpstream(kind);
	// Required stale inputs can themselves affect other generated layers.
	if (request.includeAffected) {
		changed = true; while (changed) { changed = false; for (const kind of KINDS) if (!regenerated.has(kind)
			&& (DEPENDENCIES[kind] ?? []).some(upstream => regenerated.has(upstream))) { regenerated.add(kind); changed = true; } }
	}
	const destructive = parametersChanged || regenerated.size === KINDS.length || requested.includes('boundary');
	if (placements === 'reset' && !destructive) blocked.push('Placement reset requires destructive base-geography confirmation.');
	if (doc.scale !== 'region' && !v2 && placements === 'reset' && regenerated.size !== KINDS.length) blocked.push(`${scaleName} placement reset requires whole-${scaleName} regeneration so subdivision/settlement/route output is cleared coherently.`);
	// The V1 partition's rule; a V2 Country's Regions are areas on the mesh and follow the V2 area rules below.
	const areaPins = v2 ? [] : doc.objects.filter(object => object.kind === areaKind(doc.scale) && object.geometry && (object.placementState === 'pinned' || object.origin === 'authored'));
	const topologyConflicts = placements === 'preserve' && regenerated.has('subdivisions') && areaPins.length
		? [`Pinned ${childName} boundaries constrain the complete partition; incompatible boundary/grid/count changes require review or explicit reset.`] : [];
	if (topologyConflicts.length && (settings.cells !== doc.generator.settings.cells || subdivisionCount(settings) !== doc.layers.find(layer => layer.kind === 'subdivisions')?.partition?.areas.length))
		blocked.push(`Pinned ${childName} constraints need review: the requested grid/count cannot preserve the accepted partition. Use whole-${scaleName} reset only if you intend to clear placements.`);
	// A V2 area object is produced by the areas layer, whatever its kind; elsewhere the scale's area kind decides.
	const held = areasLayer(doc)?.areas, areaIds = new Set(held ? [...held.administrative, ...held.semantic.map(area => area.objectId)] : []);
	// A generated terrain mass nobody kept is the locations layer's, like a generated point.
	const loose = (object: MapDocument['objects'][number]) => areaIds.has(object.id) && generatedFeature(doc, object.id);
	const producer = (object: MapDocument['objects'][number]): MapLayerKind => !loose(object) && (areaIds.has(object.id) || object.kind === areaKind(doc.scale)) ? 'subdivisions' : 'settlements';
	// An area whose geography a child map is linked to is kept like a pinned one (`regenerateAreas`), whatever its state.
	const linked = new Set(doc.childMaps.filter(binding => binding.continuity?.mode === 'linked').map(binding => binding.objectId));
	const connected = connectedLocationIds(doc), keepConnected = request.crossScaleLocations !== 'randomize';
	const keptAreas = doc.objects.filter(object => areaIds.has(object.id) && (object.placementState === 'pinned' || object.origin === 'authored' || linked.has(object.id) || held!.semantic.some(area => area.objectId === object.id) && !loose(object)));
	const meshConflicts = placements === 'preserve' && regenerated.has('boundary') && keptAreas.length
		? [`${keptAreas.length} pinned or linked area${keptAreas.length === 1 ? '' : 's'} may need Re-fit areas.`] : [];
	// Planning reads geometry but never clones or mutates it; only small revision/reference records are projected.
	const source = placements === 'reset' ? purgeRoutes(doc) : doc;
	const preview: MapDocument = { ...source, generator: { ...doc.generator, seed, settings, ...(v2 ? { v2 } : {}) }, layers: source.layers.map(layer => ({ ...layer, dependsOn: [...layer.dependsOn] })) };
	for (const layer of preview.layers) if (regenerated.has(layer.kind as MapLayerKind)) { layer.revision++; layer.generatedWith = { seed, settings, ...(v2 ? { key: v2LayerKey(seed, v2, layer.kind as MapLayerKind) } : {}) }; }
	for (const layer of preview.layers) if (regenerated.has(layer.kind as MapLayerKind)) layer.dependsOn = (DEPENDENCIES[layer.kind as MapLayerKind] ?? []).flatMap(kind => {
		const upstream = preview.layers.find(item => item.kind === kind); return upstream ? [{ layerId: upstream.id, revision: upstream.revision }] : [];
	});
	return { requested, crossScaleLocations: request.crossScaleLocations ?? 'keep', affected: KINDS.filter(kind => affected.has(kind)), regenerated: KINDS.filter(kind => regenerated.has(kind)),
		staleReview: staleLayers(preview), destructive, seed, settings, placements, ...(v2 ? { v2 } : {}), blocked: [...new Set(blocked)],
		movableGenerated: placements !== 'reset' ? doc.objects.filter(object => object.placementState === 'generated' && object.origin === 'generated' && regenerated.has(producer(object)) && !(areaIds.has(object.id) && linked.has(object.id)) && !(keepConnected && connected.has(object.id))).map(object => object.id) : [],
		preservedPinned: placements === 'preserve' ? doc.objects.filter(object => object.placementState === 'pinned' || object.origin === 'authored' || areaIds.has(object.id) && linked.has(object.id) || keepConnected && connected.has(object.id)).map(object => object.id) : [],
		resetPlacements: placements === 'reset' ? doc.objects.filter(object => object.geometry && !connected.has(object.id)).map(object => object.id) : [],
		conflicts: [...topologyConflicts, ...meshConflicts, ...doc.objects.flatMap(object => object.needsAttention ? [`${object.id}: ${object.needsAttention}`]
			: placements === 'preserve' && regenerated.has('water') && (object.placementState === 'pinned' || object.origin === 'authored') && object.geometry && !areaIds.has(object.id) && (doc.scale === 'region' || object.geometry.type === 'point')
				? [`${object.id}: ${WATER_CONFLICT}`] : [])] };
}
/** Country/Continent routes consume point objects, so intentional authoring invalidates their producer revision too.
 * Lore-only binding/protection changes are not route inputs. Generation already advances its layer revision. */
export function recordCountryPointChanges(before: MapDocument, after: MapDocument): void {
	if (after.scale !== 'country' && after.scale !== 'continent' || after.generator.v2) return;
	const fingerprint = (doc: MapDocument) => JSON.stringify(doc.objects.filter(object => object.kind !== areaKind(doc.scale) && object.geometry?.type === 'point')
		.map(object => ({ id: object.id, geometry: object.geometry })).sort((a, b) => a.id.localeCompare(b.id)));
	const layer = after.layers.find(item => item.kind === 'settlements'), previous = before.layers.find(item => item.kind === 'settlements');
	if (layer && previous && layer.revision === previous.revision && fingerprint(before) !== fingerprint(after)) layer.revision++;
}
