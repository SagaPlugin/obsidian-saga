import { chooseMapPinIcon, editMapPopulation } from '../maps/locations/maps-location-ui';
import { MapsToolbar, toolbarAnchor } from '../maps/rendering/maps-toolbar';
import { AtlasWorkspace, type AtlasData, type AtlasHost, type AtlasLeafState, type AtlasLoreFacts, type AtlasPrimaryMap } from '../maps/atlas/maps-atlas-leaf';
import { atlasConnectionAllowed, atlasLocalSource, clearAtlasTileCache, requestAtlasConnection, requestAtlasLook } from '../maps/atlas/maps-atlas-consent';
import { openSaveAreaDialog } from '../maps/atlas/maps-atlas-local-ui';
import { atlasFocusFromState, atlasTiltFromState, isAtlasBasemap, type AtlasBasemap } from '../maps/atlas/maps-atlas-model';
import { confirmAtlasOverOwnMap, firstVillageRecord, generateSettlementMap, removeFromAtlas, setAtlasPrimary } from '../maps/locations/maps-location-actions';
import { authoredImageRoute, imageRouteCurrent, mountImageRoutes, snapImageRoutePoint } from '../maps/image/maps-image-routes';
import { mountImageAreaPaint, type AreaPaintSurface } from '../maps/image/maps-image-area-paint';
import { ItemView, Menu, Notice, requestUrl, setIcon, TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type SagaPlugin from '../main';
import { areaKind, cartographyAreasShown, CITY_CARTOGRAPHY, emptyMap, isEmptyLandscapeMap, isEmptySettlementMap, sameMapData, forestCartographySupported, type MapGeometry, type MapPoint, type MapLayerKind, type MapSettings } from '../maps/maps-model';
import { isCartographyArea, setIllustratedFeature } from '../maps/landscape/maps-forest';
import { CITY_CARTOGRAPHY_STYLES, DEFAULT_CITY_CARTOGRAPHY, viewCartography } from '../maps/city/rendering/maps-city-cartography';
import { MAP_SCALE_CONTRACTS, mapLayerKinds } from '../maps/maps-contracts';
import type { MapRecordSnapshot, MapSnapshot } from '../maps/storage/maps-storage';
import type { MapsOwnerScope } from '../maps/storage/maps-owner';
import { configuredMapsOwners } from '../maps/storage/maps-owner';
import { staleLayers } from '../maps/landscape/maps-generator';
import { generateMap, influenceShortfalls, proceduralProposal, v2Proposal } from '../maps/generation/maps-generation';
import { AZGAAR_MAX_BYTES, AzgaarRefusal, azgaarProposal, azgaarTargetRefusal } from '../maps/azgaar/maps-azgaar';
import { reviewAzgaarImport } from '../maps/azgaar/maps-azgaar-modal';
import { cooperative } from '../maps/landscape/maps-region-v2';
import { openComputerImagePicker } from '../shared/image-source-picker';
import type { GenerationOptions } from '../maps/landscape/maps-generator';
import { generateFramedCity, generateResizedSettlement, standaloneFrameOwn, standaloneFrameRecipe } from '../maps/city/generation/maps-city-frame';
import { DETAIL_SITES, DEFAULT_REGION_RECIPE, divisionCount, IMPORTED_REFUSAL, normalizeRecipe, recipeSize, worldAtlas, routeDensity, urbanised, type V2Layer, type V2Recipe } from '../maps/landscape/maps-v2-recipe';
import { landSize, regionSize } from '../maps/landscape/maps-v2-domain';
import { continentLatitude } from '../maps/landscape/maps-continent-v2';
import { geographySummaryReader, summaryBiomes } from '../maps/landscape/maps-v2-geography-summary';
import { worldAreaKm2, worldFrameKm } from '../maps/landscape/maps-world-projection';
import { administrativeKinds, areaCells, areaPolygons, areaRole, areaStack, areasCurrent, areasLayer, completeDivision, pickArea, refitAreas, editAreas, setAreaCells, setAreaPolygon, setAreaKind, undividedLand, SEMANTIC_AREA_KINDS, type AreaRole, HANDED_AREA } from '../maps/landscape/maps-v2-areas';
import { mountAreaPolygons, areaBrushRadius, brushCells, cellLocator, cellSpacing, lassoCells, patchCells, riverNameAt } from '../maps/rendering/maps-v2-area-tools';
import { signedArea } from '../maps/landscape/maps-v2-mesh';
import { regionRecipeControls } from '../maps/rendering/maps-v2-controls';
import { cityCapabilities, cityCapabilityInput } from '../maps/city/engine/maps-city-lab-profile';
import { geometryPath } from '../maps/landscape/maps-v2-validation';
import { cartographyStyle, regionV2AreaPath, regionV2Context, regionV2Land, regionV2Runs, regionV2Water, reuseRegionV2Presentation, cityPresentationReady, prepareCityPresentation, preparedCityFabricSummary } from '../maps/rendering/maps-v2-presentation';
import { cityOutputWarnings } from '../maps/city/rendering/maps-city-fabric';
import { CityTiles, cityWindow, type CityBackend } from '../maps/city/rendering/maps-city-tiles';
import { LandscapeTiles } from '../maps/rendering/maps-landscape-tiles';
import { FABRIC_LOD, FARMLAND_LOD, fabricGrain, farmlandGrain, farmlandPaths, projectionPaths, projectionRoofTone, projectionSpan } from '../maps/city/rendering/maps-city-projection';
import { mountProjectionFabric, mountProjectionStructure } from '../maps/city/rendering/maps-city-projection-draw';
import { isVillageProjection, villageProjectionPaths, villageProjectionSpan } from '../maps/village/maps-village-projection';
import { isVillageMap, villageLayer, villageEffectivePopulation, type VillageRecord } from '../maps/village/maps-village';
import { applyVillageDetail, planVillageResize, villageReviewedFrame } from '../maps/village/maps-village-profile';
import { editVillageProfile } from '../maps/village/maps-village-profile-modal';
import { countrysideLevel, countrysideStripKm, type CountrysideLevel } from '../maps/city/generation/maps-city-countryside';
import { mapMarkerStyle, mapObjectKindLabel } from '../maps/rendering/maps-presentation';
import { LOCATION_KINDS as LOCATION_KIND_NAMES } from '../maps/locations/geography';
import { regionV2Diagnostics, REGION_V2_DIAGNOSTICS, REGION_V2_DIAGNOSTIC_LABELS, type RegionDiagnostic } from '../maps/landscape/maps-v2-diagnostics';
import { transferBoundaryCell } from '../maps/maps-topology';
import { largePhysicalPaths, type PhysicalPath } from '../maps/rendering/maps-render-model';
import { importedLayoutLevel, importedMapLayout, laidOutByFit, mapDetailLevel, mapLabels, mapVisibleRows } from '../maps/rendering/maps-lod';
import { conflictSummary, planRegeneration, updatableLayers } from '../maps/generation/maps-regeneration';
import { makesWhole, nextStep, stepKey, takesRoads, updateSteps, worthUpdating, type UpdateStep } from '../maps/generation/maps-linked-update';
import { clearable, clearLabel, frameKm, layerReview, lightReview, linkLine, listed, lostLine, lostPlaces, pairDialog, replacedBy, resizeReview, wholeReview, willNeedSync, type MapsReview, type ReviewCheck } from '../maps/generation/maps-regeneration-review';
import { chooseMapLinkAction, chooseMapLocation, chooseMapsAction, confirmMapsAction, MAP_LOCATION_CREATE, placeRegionMaps, requestMapLocation, requestMapName, reviewMapsAction } from '../maps/rendering/maps-modals';
import { filterMapLocations, formatKm, mapCoordinates, mapKindLabel, mapLabel, mapLocationRows, measurementText, scaleBar, type MapLocationRow } from '../maps/rendering/maps-presentation';
import { mapObjectRemovalReason, mapObjectUnplaceReason, moveUnlinkedPoint, removeMapObject, removeMapObjects, unplaceMapObject } from '../maps/locations/maps-placement';
import { fillsEmptyMap, hierarchyMaps, inspectHierarchy, mapLocationKind, mapNavigationStatuses, parentBindings, placeTitleReader, sharedPlaceReader, supportedChildGeneration, type ChildMapStatus, type SharedPlace } from '../maps/maps-hierarchy';
import { geographyType, readGeographyField } from '../maps/locations/geography';
import { resolveLoreType } from '../lore/types/lore-type-identity';
import { groundAgrees, connectedLocationIds, continuityOf, contractOf, takesPlaces, type ContinuityStatus } from '../maps/landscape/maps-continuity';
import { linkActions, placeKey, planPropagation, type LinkReview } from '../maps/landscape/maps-v2-sync';
import { borderBoundPlaces, cityFrameCurrent, cityFramePositionCurrent, cityFrameRequest, continuityStatus, continuitySummary, finishChildSync, planChildLink, imageAreaChildBoundary, planCityLink, planChildSync, planCityResize, type ChildSync } from '../maps/landscape/maps-v2-inheritance';
import { planBorderCuts, awaitsBorder, planProtectedLinks, planProtection, preferencesAround, projectCities, refreshProtection, upwardProjection, type BorderCut, type Placement } from '../maps/landscape/maps-v2-protection';
import { protectedAreas } from '../maps/landscape/maps-country-v2';
import { namesWater } from '../maps/landscape/maps-v2-water-names';
import { carriedOffset, ownGround, placementIssues, placementLimits, patchHasSea, patchOnLake, proposeOffsets, seaChoices, unplaceable, type Placed } from '../maps/landscape/maps-v2-patches';
import { ROUTE_CLASSES, routeConnectionIssueReader, routeConnectionIssues, routeIssues, routesLayer, routesSupported, type RouteClass, type RouteConnection } from '../maps/routes/maps-routes';
import { mapsTravelContext, type TravelContext } from '../maps/routes/maps-travel-context';
import { renderRouteTravel, type RouteTravel, type RouteTravelHost } from '../maps/routes/maps-route-travel';
import { routeTravelBasis, transportationForm, type TravelDistance } from '../maps/timeline/maps-journey-transportation';
import { TravelPlanner } from '../maps/rendering/maps-travel-planner';
import type { PlannedEnd } from '../maps/routes/maps-travel-estimate';
import { TimelineRouteReader } from '../maps/timeline/maps-timeline-journeys';
import type { RouteDiagnostics } from '../maps/routes/maps-route-generation';
import { routeGround } from '../maps/routes/maps-route-terrain';
import { authorRoute, editRouteGeometry, mergeRouteGeometry, ManualRouteFailure, snapRouteAnchor, type RouteAnchor, type RouteEdit } from '../maps/routes/maps-route-authoring';
import { acceptRouteReview, purgeRoutes, removeGeneratedConnection, removeRouteEdges, rerouteConnection, setRouteClasses, setRouteConnectionPolicy } from '../maps/routes/maps-route-updates';
import { givesRoads, regionRouteCandidates, takesAllRoads } from '../maps/routes/maps-route-continuity';

/** A City or Village map on ground of its own, linked to no Region. */
const standaloneSettlement = (doc: Pick<MapSnapshot['document'], 'generator'>): boolean => { const config = doc.generator.v2; return !!config && !config.inherited && config.recipe.scale === 'city' && !!config.recipe.local; };
/** What a V2 map that holds child maps is, what its areas are, and how they are generated, for the leaf's own sentences. */
const DIVIDED: Readonly<Record<string, { self: string; part: string; parts: string; generate: string }>> = {
	world: { self: 'World', part: 'Continent', parts: 'Continents', generate: 'Generate continents' },
	continent: { self: 'Continent', part: 'Country or Region', parts: 'Countries and Regions', generate: 'Generate countries' },
	country: { self: 'Country', part: 'Region', parts: 'Regions', generate: 'Generate regions' },
};
import { MapsTimelineOverlay } from '../maps/timeline/maps-timeline-overlay';
import { MapsLocationGallery } from '../maps/locations/maps-location-gallery';
import { mapsSelect } from '../maps/rendering/maps-select';
import { cityFrameFit, cityFrameKm, districtBinding, profileDraft, settlementFrameNeed, type CityFrameSuggestion } from '../maps/city/maps-city';
import { acceptSettlement, CITY_CHOICES, cityEnvironment, settlementReview, themeOf, withTheme, type CitySettlement, type SettlementReview } from '../maps/city/maps-city-profile';
import { CITY_THEME_DESCRIPTIONS, cityChoiceLabel } from '../maps/city/configuration/maps-city-profile-modal';
import type { CityProfileDraft } from '../maps/city/maps-city-profile';
import { reviewCityCreation } from '../maps/city/configuration/maps-city-creation-modal';
import { countrysideSummary } from '../maps/city/generation/maps-city-countryside';
import { mapsChangeAffectsOwner, mapsChangeOnlyImageAssets } from '../maps/storage/maps-storage';
import { createMapGenerationProgress, mapGenerationProgress, paintMapGenerationProgress, type MapGenerationProgress } from '../maps/generation/maps-generation-progress';
import { createCityPreparationProgress, paintCityPreparationProgress } from '../maps/city/rendering/maps-city-progress';
import { createTerrainPreparationProgress, paintTerrainPreparationProgress } from '../maps/generation/maps-terrain-progress';
import { createVillagePreparationProgress, paintVillagePreparationProgress } from '../maps/village/maps-village-progress';
import { isImageMap, type ImageMapDocument, type MapRecord } from '../maps/image/maps-image-model';
import { MapsImageStage } from '../maps/image/maps-image-stage';
import { mountImagePins, type ImagePinSurface } from '../maps/image/maps-image-pins';
import { chooseMapImage } from '../maps/image/maps-image-import-modal';
import { generatedMapProposal, imageConversionRefusal, imageMapProposal, linkedGeographyRefusal } from '../maps/image/maps-image-conversion';
import { INFLUENCE_SCALES } from '../maps/influence/maps-influence';
import { clearInfluence, influenceDraft, INFLUENCE_BRUSHES, mountInfluenceCanvas, undoInfluence, type InfluenceDraft, type InfluenceSurface } from '../maps/influence/maps-influence-canvas';
import { influenceAspectNotes, influenceNotes } from '../maps/influence/maps-influence-field';
import { importLocationMapImage, reviewIndependentSettlementImage } from '../maps/image/maps-image-location-actions';
import { configureMap, reviewImageMapGeneration, type ConfigurationProposal, type MapConfigurationOutcome, type ChildPlacements } from '../maps/configuration/maps-configuration-dialogs';
import { mountGeometryEditor, type GeometryEditor, type EditablePath } from '../maps/rendering/maps-geometry-editor';
import { imagePathLength, imageMeasurementText, requestImageCalibration } from '../maps/image/maps-image-calibration';
import { openPrimaryLocationMap } from '../maps/locations/maps-location-actions';
import { isDomInstance } from '../shared/dom-instance';

/** The visible text names the choice, so its one tooltip can describe it: Obsidian would show an `aria-label` as a second one. */
function describeChoice(button: HTMLElement, description: string): void { button.removeAttribute('aria-label'); button.title = description; }
export const VIEW_TYPE_MAPS = 'saga-maps';
const SVG_NS = 'http://www.w3.org/2000/svg';
/** Clip and filter IDs must be unique across every open Maps leaf. */
let surfaceIds = 0;
/** A transient area edit of one leaf: the accepted cells of the area and what the author's gestures add and remove.
 * Nothing here is map data until Apply commits it through the guarded save against `expected`. */
interface CellAreaSession { authored?: false; expected: MapSnapshot; objectId: string; role: AreaRole; create?: { role: AreaRole; kind: string; feature?: 'forest' | 'mountain' }; title: string;
	base: Set<number>; add: Set<number>; remove: Set<number>; tool: 'brush' | 'lasso' | 'patch'; erase: boolean; /** Brush radius in cell spacings. */ size: number; }
interface PolygonAreaSession { authored: true; expected: MapSnapshot<ImageMapDocument>; objectId: string; role: AreaRole; create?: { role: AreaRole; kind: string }; title: string; polygons: import('../maps/landscape/maps-v2-mesh').PolygonArea[]; tool: 'brush' | 'lasso' | 'patch'; erase: boolean; size: number; }
type AreaSession = CellAreaSession | PolygonAreaSession;
const AREA_TOOLS = [['brush', 'Brush', 'brush', 'Drag over the map'], ['lasso', 'Lasso', 'lasso', 'Draw a loop around the cells'], ['patch', 'Terrain patch', 'wand-sparkles', 'Click a forest, range, lake or other terrain mass']] as const;
type RouteSession = { expected: MapSnapshot; proposal: MapSnapshot['document'] | null; error: string; force?: () => void; forced?: boolean } &
	({ mode: 'draw'; anchors: RouteAnchor[]; classes: RouteClass[]; class: RouteClass; terrain: boolean; connectionId?: string } | { mode: 'edit'; edgeId: string; vertex: number; merge?: boolean });
export class MapsView extends ItemView {
	private mapId = '';
	private ownerId = '';
	private ownerKind = '';
	private snapshot: MapSnapshot | null = null;
	private imageSnapshot: MapSnapshot<ImageMapDocument> | null = null;
	private imageStage: MapsImageStage | null = null;
	private imageMessage = '';
	private updateImageZoom?: () => void;
	private areaEditor: GeometryEditor | null = null;
	private areaPaint: AreaPaintSurface | null = null;
	/** The influence canvas's private draft while it is open. Its gestures and undo die with the edit; only Apply writes the map. */
	private pendingInfluence: { expected: MapSnapshot; draft: InfluenceDraft } | null = null;
	private influenceCanvas: InfluenceSurface | null = null;
	private imageRouteDraft: {expected: MapSnapshot<ImageMapDocument>; id: string; value: EditablePath; class: RouteClass; vertex: number} | null = null;
	private refreshImageRoute?: () => void;
	private refreshImageAreas?: () => void;
	private influenceStatus?: () => void;
	private imageMeasureGroup: SVGGElement | null = null;
	private imagePins: ImagePinSurface | null = null;
	private geographyReader: ReturnType<typeof geographySummaryReader> | null = null;
	private owner: MapsOwnerScope | null = null;
	private error = '';
	private busy = false;
	private generation = 0;
	private unsubscribe?: () => void;
	private cleanup: { element: HTMLElement | SVGElement; remove: () => void }[] = [];
	private viewport = { x: 0, y: 0, width: 1, height: 1 };
	private selected = '';
	/** Additional routes in the one map selection. Selecting any other object clears this set. */
	private selectedRoutes = new Set<string>();
	/** This leaf's travel choice for route estimates, for its session: shared by its maps and the Atlas, never saved. */
	private travelForm = transportationForm();
	private travelCache: { key: string; settings: unknown; context: TravelContext } | null = null;
	private readonly routeTravelHost: RouteTravelHost = { listen: (element, type, run) => this.listen(element, type, run), clear: root => this.clearListeners(root) };
	/** Checkbox selection is confined to this leaf's visible Locations results, separate from the inspector. */
	private checkedLocations = new Set<string>();
	private viewId = '';
	private job: AbortController | null = null;
	/** What the running job is making, when that is not this map: a child map of another scale. */
	private jobLabel = '';
	private jobProgress: MapGenerationProgress | null = null;
	/** The step of a guided update the job is in; its progress is a part of the whole. */
	private jobStep: { index: number; total: number; title: string } | null = null;
	private pairUpdate: { parent: MapSnapshot['document']; child: MapSnapshot['document']; objectId: string; read: unknown; steps: UpdateStep[] } | null = null;
	private pendingPlacement: { path?: string; objectId?: string; expected: MapRecordSnapshot } | null = null;
	/** The measuring line's points while Measure is on; transient per leaf and never written to the map. */
	private measure: MapPoint[] | null = null;
	private drawMeasure?: () => void;
	/** Plan travel: an exclusive map tool like Measure. It saves nothing; its reader is built on first need and released with it. */
	private travelPlan: TravelPlanner | null = null;
	private travelPlanReader: { document: MapRecord; reader: TimelineRouteReader } | null = null;
	private travelPlanDocument: MapRecord | null = null;
	private drawTravelPlan?: () => void;
	/** Measure or Plan travel holds the map's clicks. */
	private get mapTool(): boolean { return !!this.measure || !!this.travelPlan; }
	private unsubscribeLore?: () => void;
	private childrenKey = '';
	private query = '';
	private placementFilter = '';
	private seedDraft: string | null = null;
	private viewNameDraft = '';
	private settingsDraft: MapSettings | null = null;
	private recipeDraft: V2Recipe | null = null;
	private diagnostic: RegionDiagnostic | null = null;
	private pendingBoundary: { expected: MapSnapshot; objectId: string } | null = null;
	private pendingArea: AreaSession | null = null;
	private pendingRoute: RouteSession | null = null;
	/** Only actionable physical exclusions from this leaf's last generation; dismissible, never stored. */
	private routeReport: RouteDiagnostics['skipped'] = [];
	private routeConnectionsOpen = false;
	private routeConnectionId = '';
	private routeConnectionNode = '';
	private routePreview?: (hover?: RouteAnchor) => void;
	private routeHandles?: () => void;
	private routeError = '';
	private areaStatus?: () => void;
	private hierarchy: Awaited<ReturnType<SagaPlugin['maps']['hierarchyInfo']>> = { maps: [], issues: [] };
	private placeReader: { document: MapSnapshot['document']; hierarchy: MapsView['hierarchy']; read: ReturnType<typeof sharedPlaceReader>; title: ReturnType<typeof placeTitleReader> } | null = null;
	private hierarchyGeneration = 0;
	private hierarchyError = '';
	/** Derived continuity lines per binding, read from the store on demand and dropped whenever it changes. Never written. */
	private continuityNotes = new Map<string, string>();
	/** The state behind each of those lines, for the actions a link offers; valid only while its line is. */
	private continuityStates = new Map<string, { status: ContinuityStatus; around: boolean }>();
	/** The parent map a linked child shows context of: the store's shared read-only document, never a copy and never written. */
	private contextParent: MapSnapshot['document'] | null = null;
	private contextToken = 0;
	private nudgeCleanup?: () => void;
	private updateSurfaceDetail?: (resized?: boolean) => void;
	private landscapeTiles: LandscapeTiles | null = null;
	private routeMessagePresentation?: { document: MapSnapshot['document']; panel: HTMLElement; key: string };
	private selectionElements: Map<string, (HTMLElement | SVGElement)[]> | null = null;
	private selectedElementKeys = new Set<string>();
	private presentationDirty = false;
	private synchronizedReload = false;
	private closed = false;
	private presentedRows: MapLocationRow[] = [];
	private refreshQueued = false;
	private refreshToken = 0;
	private renderQueued = false;
	private updateContinuityBanner?: () => void;
	private continuityToken = 0;
	private cancelScale?: () => void;
	private pendingZoom?: { cancel: () => void; flush: () => void };
	/** A City map's detail still being derived for the ground in view, and the document it is derived for. */
	private cityTiles: CityTiles | null = null;
	private cityTileScene: { paths: PhysicalPath[]; land: string; style: string; backend: CityBackend; aspect: number } | null = null;
	private scenePreparation: { document: MapSnapshot['document']; key: string; controller: AbortController } | null = null;
	private sceneFailure: MapSnapshot['document'] | null = null;
	private citySceneMeasure: { document: MapSnapshot['document']; elapsedMs: number; longestUnitMs: number } | null = null;
	/** Canvas always; SVG is kept for diagnosis and tests, without a control. */
	private cityBackend: CityBackend = 'canvas';
	/** The placement step of a Country generated around existing Region maps. */
	protected placeRegions = placeRegionMaps;
	/** The Map configuration dialog: every setting of a procedural map, reviewed before it is applied. */
	protected configureMap = configureMap;
	protected reviewCityCreation = reviewCityCreation;
	/** The City profile's standing for the document and Lore Population it was last derived for; presentation changes never derive it again. */
	private profileReview: { document: MapSnapshot['document']; population: number | undefined; review: SettlementReview } | null = null;
	/** What the City profile asks of the frame, for the documents and Lore Population it was last derived for; presentation changes never derive it again. */
	private frameAsk: { document: MapSnapshot['document']; parent: MapSnapshot['document'] | null; population: number | undefined; text: string } | null = null;
	private timeline: MapsTimelineOverlay;
	private locationGallery: MapsLocationGallery;
	constructor(leaf: WorkspaceLeaf, protected plugin: SagaPlugin) { super(leaf); this.timeline = new MapsTimelineOverlay(this.app, plugin, path => this.openLore(path), {
		get: () => this.selected.startsWith('timeline:') ? this.selected.slice(9) : '',
		select: key => this.selectLocation(key ? `timeline:${key}` : '', this.presentedRows),
		refresh: () => { if (this.selected.startsWith('timeline:')) { if (this.imageSnapshot) { const panel = this.contentEl.querySelector<HTMLElement>('.saga-maps-details'); if (panel) this.renderImageDetails(panel); } else this.refreshRouteDetails(); } },
	}, async mapId => {
		const owner = this.owner, generation = this.generation;
		if (!owner || this.closed) throw new Error('This map is no longer open.');
		if (this.busy || this.pendingPlacement || this.pendingBoundary || this.pendingArea || this.pendingRoute) throw new Error('Finish or cancel the current map edit before opening the relevant map.');
		const target = await this.plugin.maps.loadRecord(owner, mapId);
		if (generation === this.generation) await this.leaf.setViewState({ type: VIEW_TYPE_MAPS, state: { mapId, ownerId: owner.id, ownerKind: owner.kind, ...(this.atlasReturn ? { atlasReturn: this.atlasReturn } : {}), ...(target ? { loadingKind:(!isImageMap(target.document) && isVillageMap(target.document) || isImageMap(target.document) && target.document.settlement === 'village') ? 'village' : target.document.scale === 'city' ? 'city' : 'landscape' } : {}) } });
	}, () => { const snapshot = this.imageSnapshot ?? this.snapshot; return snapshot && this.plugin.maps.isCurrent(snapshot) ? snapshot.document : null; },
	() => !this.busy && !this.pendingPlacement && !this.pendingBoundary && !this.pendingArea && !this.imageRouteDraft && !this.pendingRoute && !this.mapTool,
	() => !!this.imageStage?.ready);
	this.locationGallery = new MapsLocationGallery(this.app, plugin, () => this.owner, () => this.visible()); }
	getViewType(): string { return VIEW_TYPE_MAPS; }
	getDisplayText(): string { return 'Maps'; }
	getIcon(): string { return 'map'; }
	private loadingKind: 'village' | 'city' | 'landscape' | null = null;
	private atlasLeaf: AtlasWorkspace | null = null;
	/** How this Atlas leaf was opened. The Atlas itself holds every position; the camera and selection stay in the leaf. */
	private atlasTarget: AtlasLeafState & { focus?: string; locate?: string; primary?: true } | null = null;
	private atlasToken = 0;
	/** Where a map opened from the Atlas returns to, across same-leaf map navigation. */
	private atlasReturn: AtlasLeafState | null = null;
	getState(): Record<string, unknown> { return { mapId: this.mapId, ownerId: this.ownerId, ownerKind: this.ownerKind, ...(this.loadingKind ? { loadingKind:this.loadingKind } : {}), ...(this.atlasTarget ? { atlas:true, ...(this.atlasTarget.locate ? { locate:this.atlasTarget.locate } : {}), ...(this.atlasTarget.primary ? { primary:true } : {}), ...(this.atlasLeaf?.state() ?? this.atlasTarget) } : {}), ...(this.atlasReturn ? { atlasReturn:this.atlasReturn } : {}) }; }
	async setState(state: Record<string, unknown>, _result: ViewStateResult): Promise<void> {
		if (this.atlasTarget) { this.atlasLeaf?.dispose(); this.atlasLeaf = null; this.atlasTarget = null; this.atlasToken++; this.owner = null; this.clearListeners(); this.contentEl.empty(); }
		this.atlasReturn = state.atlasReturn && typeof state.atlasReturn === 'object' ? this.atlasLeafState(state.atlasReturn as Record<string, unknown>) : null;
		this.areaEditor?.dispose(); this.areaEditor = null; this.areaPaint?.dispose(); this.areaPaint = null; this.refreshImageAreas=undefined; this.refreshImageRoute=undefined; this.influenceCanvas?.dispose(); this.influenceCanvas = null; this.pendingInfluence = null;
		this.imageStage?.dispose(); this.imageStage = null; this.imageSnapshot = null; this.imageMessage = '';
		this.loadingKind = state.loadingKind === 'village' || state.loadingKind === 'city' || state.loadingKind === 'landscape' ? state.loadingKind : null;
		this.loadingPaint?.abort(); this.loadingPaint = null;
		this.pendingZoom?.cancel();
		this.landscapeTiles?.dispose(); this.landscapeTiles = null;
		this.locationGallery.bind(null, null);
		this.scenePreparation?.controller.abort();this.scenePreparation=null;
		this.citySceneMeasure=null;this.sceneFailure=null;
		this.pendingRoute = null;
		this.routeConnectionsOpen = false; this.routeConnectionId = ''; this.routeConnectionNode = ''; this.selectedRoutes.clear(); this.routeError = '';
		this.checkedLocations.clear();
		this.timeline.bind('', '', '');
		this.job?.abort(); this.job = null; this.jobLabel = ''; this.jobProgress = null;
		this.hierarchyGeneration++; this.hierarchy = { maps: [], issues: [] }; this.placeReader = null; this.hierarchyError = '';
		if (this.mapId) this.plugin.maps.release(this.mapId);
		this.mapId = typeof state.mapId === 'string' ? state.mapId : ''; this.ownerId = typeof state.ownerId === 'string' ? state.ownerId : '';
		this.ownerKind = typeof state.ownerKind === 'string' ? state.ownerKind : ''; if (this.mapId) this.plugin.maps.retain(this.mapId);
		this.timeline.bind(this.ownerKind, this.ownerId, this.mapId);
		this.cityTiles?.dispose(); this.cityTiles = null; this.cityTileScene = null;
		this.snapshot = null; this.geographyReader = null; this.viewId = ''; this.selected = typeof state.select === 'string' ? state.select : ''; this.pendingPlacement = null; this.measure = null;
		// Changing map ends Plan travel; the leaf's choice of Mode stays.
		this.travelPlan = null; this.travelPlanReader = null; this.travelPlanDocument = null; this.contentEl.removeClass('is-travel-planning'); this.timeline.setPlanning(false);
		this.recipeDraft = null; this.diagnostic = null; this.contextParent = null; this.contextToken++;
		this.query = ''; this.placementFilter = ''; this.seedDraft = null; this.viewNameDraft = ''; this.settingsDraft = null; this.pendingBoundary = null; this.pendingArea = null; this.imageRouteDraft=null;
		this.viewport = { x: 0, y: 0, width: 1, height: 1 };
		if (state.atlas === true) {
			this.generation++; this.busy = false; this.error = ''; this.clearListeners(); this.contentEl.empty(); this.contentEl.addClass('saga-maps-view');
			this.atlasTarget = { ...this.atlasLeafState(state), ...(typeof state.focus === 'string' ? { focus: state.focus } : {}), ...(typeof state.locate === 'string' ? { locate: state.locate } : {}), ...(state.primary === true ? { primary: true as const } : {}) };
			await this.mountAtlas();
		}
		else if (state.pending === true) { this.generation++; this.busy = true; this.error = ''; this.render(); }
		else await this.reload();
	}
	async onOpen(): Promise<void> {
		this.closed = false;
		this.locationGallery.start(ref => this.registerEvent(ref));
		this.unsubscribeLore = this.plugin.loreIndex.subscribe((paths, change) => {
			if (this.atlasTarget) { const owner = this.atlasOwner(); if (owner && (!paths || paths.some(path => this.atlasLeaf?.holds(path)))) void this.refreshAtlas(owner); return; }
			if (this.imageSnapshot) {
				if (!this.visible()) { this.presentationDirty = true; return; }
				if (!paths || this.plugin.mapsLore.childrenAffected?.(paths, change) || paths.some(path => path === this.imageSnapshot!.document.locationPath || this.imageSnapshot!.document.objects.some(object => object.lorePath === path))) this.render();
				return;
			}
			if (!this.snapshot) return;
			if (!this.visible() && !this.busy) { this.presentationDirty = true; return; }
			const discover = this.plugin.mapsLore.childrenAffected?.(paths, change) ?? true;
			const relevant = !paths || paths.some(path => path === this.snapshot!.document.locationPath
				|| this.snapshot!.document.objects.some(object => object.lorePath === path) || this.presentedRows.some(row => row.path === path));
			if (!discover && !relevant) return;
			const key = discover ? JSON.stringify(this.plugin.mapsLore.children(this.snapshot.document.locationPath, this.snapshot.document.scale === 'country')) : this.childrenKey;
			if (key !== this.childrenKey || relevant) {
				const structural = !paths || !change || change.namingChanged || key !== this.childrenKey;
				this.childrenKey = key; if (!this.busy) { if (structural) this.render(); else this.refreshLoreRows(); }
			}
		});
		this.unsubscribe = this.plugin.maps.subscribe(change => {
			if (this.atlasTarget) { const owner = this.atlasOwner(); if (owner && mapsChangeAffectsOwner(change, owner)) void this.refreshAtlas(owner); return; }
			if (this.owner && !mapsChangeAffectsOwner(change, this.owner)) return;
			// A background sync writes its pair within moments; its final notice says what happened.
			if (change?.following) return;
			if (change?.followed?.parentMapId === this.mapId && this.takeRelink(change.followed.before)) return;
			if (change?.removed?.mapId === this.mapId) { void this.freshMapAfterRemoval(change.removed); return; }
			const imageAssetsOnly = !!this.owner && mapsChangeOnlyImageAssets(change, this.owner);
			if (imageAssetsOnly) {
				if (!this.imageSnapshot) return;
				const asset = `${this.owner!.folder}/Images/${this.imageSnapshot.document.image.file}`;
				if (!change!.paths.some(path => asset === path || asset.startsWith(path + '/'))) return;
			}
			if (this.imageSnapshot) {
				if (!this.plugin.maps.isCurrent(this.imageSnapshot)) {
					this.timeline.invalidate();
					const asset = `${this.owner?.folder}/Images/${this.imageSnapshot.document.image.file}`;
					if (!change || change.paths.some(path => asset === path || asset.startsWith(path + '/'))) this.imageStage?.setActive(false);
					if (!this.busy) this.imageMessage = 'Map or image changed. Reload and review before editing.';
				}
				if (imageAssetsOnly) {
					if (change?.deferPresentation || !this.visible()) this.presentationDirty = true;
					else this.render();
				} else {
					// Independent Location primaries also supply the inspector's child-map action.
					this.hierarchyGeneration++;
					if (change?.deferPresentation) this.presentationDirty = true;
					else this.requestStorageRefresh();
				}
				return;
			}
			this.continuityToken++; this.continuityNotes.clear(); this.continuityStates.clear(); this.contextToken++; this.hierarchyGeneration++;
			if (this.pendingRoute && !this.busy && !this.plugin.maps.isCurrent(this.pendingRoute.expected)) this.pendingRoute = null;
			if (change?.reason === 'synchronize' && this.snapshot && change.paths.includes(this.snapshot.path)) this.synchronizedReload = true;
			this.updateStaleWarning();
			if (change?.deferPresentation) this.presentationDirty = true;
			else this.requestStorageRefresh();
		});
		if (this.app.workspace?.on) {
			this.registerEvent(this.app.workspace.on('saga-atlas-connection-changed', () => this.atlasLeaf?.connectionChanged()));
			this.registerEvent(this.app.workspace.on('layout-change', () => this.onResize()));
			this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.onResize()));
            this.registerEvent(this.app.workspace.on('css-change', () => {
                if(!this.closed)this.atlasLeaf?.themeChanged();
                if(this.closed || !this.snapshot)return;
                this.landscapeTiles?.dispose();this.landscapeTiles=null;
                this.cityTiles?.dispose();this.cityTiles=null;this.cityTileScene=null;this.presentationDirty=true;
                if(this.visible()&&!this.busy){this.presentationDirty=false;this.render();}
            }));
		}
		if (this.mapId) await this.reload(); else this.render();
	}
	async onClose(): Promise<void> { this.plugin.mapsFollow?.idle(); this.influenceCanvas?.dispose(); this.influenceCanvas = null; this.pendingInfluence = null; this.atlasLeaf?.dispose(); this.atlasLeaf = null; this.atlasTarget = null; this.atlasReturn = null; this.atlasToken++; this.imageRouteDraft=null; this.imageStage?.dispose(); this.imageStage = null; this.imageSnapshot = null; this.loadingPaint?.abort(); this.loadingPaint = null; this.closed = true; this.pendingZoom?.cancel(); this.landscapeTiles?.dispose(); this.landscapeTiles = null; await this.locationGallery.dispose(); this.scenePreparation?.controller.abort();this.scenePreparation=null;this.sceneFailure=null;this.citySceneMeasure=null;this.refreshToken++; this.presentationDirty = false; this.presentedRows = []; this.contextParent = null; this.profileReview = null; this.frameAsk = null; this.contextToken++; this.continuityNotes.clear(); this.continuityStates.clear(); this.drawMeasure = undefined; this.pendingRoute = null; this.travelPlan = null; this.travelPlanReader = null; this.travelPlanDocument = null; this.drawTravelPlan = undefined; this.travelCache = null; this.timeline.dispose(); this.job?.abort(); this.job = null; this.jobLabel = ''; this.jobProgress = null; this.generation++; this.hierarchyGeneration++; this.hierarchy = { maps: [], issues: [] }; this.unsubscribe?.(); this.unsubscribeLore?.(); if (this.mapId) this.plugin.maps.release(this.mapId); this.cityTiles?.dispose(); this.cityTiles = null; this.snapshot = null; this.geographyReader = null; this.pendingBoundary = null; this.pendingPlacement = null; this.pendingArea = null; this.settingsDraft = null; this.clearListeners(); this.contentEl.empty(); }
	private visible(): boolean { return typeof this.contentEl.isShown !== 'function' || this.contentEl.isShown(); }
	onResize(): void {
		if (this.closed) return;
		// Hiding the leaf ends Plan travel.
		if (!this.visible()) this.endTravelPlan();
		if (this.atlasTarget) {
			// A change made while hidden may be the basemap style, so exposure reads it before building a renderer.
			const owner = this.visible() && this.presentationDirty ? this.atlasOwner() : null;
			if (owner) void this.refreshAtlas(owner).finally(() => this.atlasLeaf?.setActive(this.visible()));
			else this.atlasLeaf?.setActive(this.visible());
			return;
		}
		if (this.imageSnapshot) {
			this.timeline.setActive(this.visible());
			if (!this.visible()) { this.imagePins?.cancel(); this.areaPaint?.dispose(); this.areaPaint = null; this.areaEditor?.dispose(); this.areaEditor = null; this.presentationDirty = true; }
			this.imageStage?.setActive(this.visible());
			if (this.visible() && this.owner) void this.imageStage?.load(this.app.vault, this.owner);
			if (this.visible()) { if (this.presentationDirty) { this.presentationDirty = false; this.render(); this.requestStorageRefresh(); } else { this.imagePins?.resize(); this.areaEditor?.resize(); this.areaPaint?.refresh(); this.refreshImageAreas?.(); } }
			return;
		}
		this.landscapeTiles?.endZoom();
		if (this.landscapeTiles?.needsRemount) { this.pendingZoom?.cancel(); this.landscapeTiles.dispose(); this.landscapeTiles = null; this.presentationDirty = true; }
		this.timeline.setActive(this.visible());
		if (!this.visible()) {
			this.influenceCanvas?.dispose(); this.influenceCanvas = null;
			this.pendingZoom?.cancel();
			this.landscapeTiles?.dispose(); this.landscapeTiles = null;
			this.scenePreparation?.controller.abort(); this.scenePreparation = null;
			this.cityTiles?.dispose(); this.cityTiles = null; this.cityTileScene = null; this.presentationDirty = true; return;
		}
		this.pendingZoom?.flush();
		this.updateSurfaceDetail?.(true);
		if (this.closed || !this.presentationDirty || !this.visible()) return;
		// A map that was synced while it was hidden shows its new state at once, never the old one first.
		if (this.synchronizedReload && this.snapshot && !this.busy) { this.requestStorageRefresh(); return; }
		this.presentationDirty = false; this.render(); this.requestStorageRefresh();
	}
	private requestStorageRefresh(): void {
		this.presentationDirty = true;
		if (this.closed || this.refreshQueued || (!this.busy && !this.visible())) return;
		this.refreshQueued = true;
		queueMicrotask(() => {
			this.refreshQueued = false;
			if (this.closed || (!this.busy && !this.visible())) return;
			const token = ++this.refreshToken;
			if (this.synchronizedReload && !this.busy && this.owner && this.snapshot) {
				this.synchronizedReload = false;
				const before = this.snapshot, generation = this.generation;
				void this.plugin.maps.load(this.owner, before.document.mapId).then(accepted => {
					if (this.closed || token !== this.refreshToken || generation !== this.generation || this.snapshot !== before) return;
					this.snapshot = accepted; this.geographyReader = null; this.pendingPlacement = null; this.pendingArea = null; this.pendingBoundary = null; this.pendingRoute = null;
					this.requestStorageRefresh();
				}).catch(() => { if (!this.closed && !this.busy && this.presentationDirty && this.visible()) { this.presentationDirty = false; this.render(); } this.updateStaleWarning(); });
				return;
			}
			void Promise.all([this.refreshHierarchy(false), this.refreshContext(false)]).then(() => {
				if (this.closed || token !== this.refreshToken || this.busy) return;
				if (!this.visible()) { this.presentationDirty = true; return; }
				this.presentationDirty = false; this.render();
			});
		});
	}
	/** The map shown is the parent of a pair synced in the background: only its record of the link changed, so the drawing, the selection and the view stay. */
	private takeRelink(before: string): boolean {
		const next = this.snapshot && !this.busy ? this.plugin.maps.relinked(this.snapshot, before) : null; if (!this.snapshot || !next) return false;
		reuseRegionV2Presentation(this.snapshot.document, next.document); this.snapshot = next; this.geographyReader = null; this.pairUpdate = null; this.continuityToken++; this.continuityNotes.clear(); this.continuityStates.clear();
		if (continuityOf(next.document, this.selected)) { const panel = this.contentEl.querySelector<HTMLElement>('.saga-maps-details'); if (panel && this.visible()) this.renderDetails(panel, this.presentedRows.find(row => row.key === this.selected)); }
		return true;
	}
	/** Whether this leaf is at work on a map, so that nothing may be written beneath it. */
	occupies(mapId: string): boolean {
		return !this.closed && mapId === this.mapId && (this.busy || !!this.pendingArea || !!this.pendingBoundary || !!this.pendingRoute || !!this.pendingPlacement || !!this.pendingInfluence || !!this.mapTool || !!this.travelPlan || this.timeline.isAssigning);
	}
	private updateStaleWarning(): void {
		if (this.snapshot && !this.plugin.maps.isCurrent(this.snapshot)) this.timeline.invalidate();
		const messages = this.contentEl.querySelector<HTMLElement>('.saga-maps-messages'); if (!messages || !this.snapshot) return;
		const prior = messages.querySelector<HTMLElement>('[data-maps-stale]');
		if (this.plugin.maps.isCurrent(this.snapshot)) prior?.remove();
		else if (!prior) this.message(messages, 'This map may have changed. Reload it before editing.', { label: 'Reload map', icon: 'refresh-cw', key: 'stale-reload', run: () => { void this.reload(); } }, { role: 'alert', 'data-maps-stale': '' });
		this.updateMessageSeverity();
	}
	private requestRender(): void {
		if (this.closed || this.renderQueued) return;
		this.renderQueued = true;
		queueMicrotask(() => {
			this.renderQueued = false; if (this.closed || this.busy) return;
			if (!this.visible()) { this.presentationDirty = true; return; }
			if (this.snapshot?.document.scale === 'city') { this.render(); return; }
			// Continuity answers change warnings/actions, not the terrain. Replacing
			// the full surface here discarded pending tiles just after opening.
			this.updateContinuityBanner?.();
			const row = this.presentedRows.find(row => row.key === this.selected), details = this.contentEl.querySelector<HTMLElement>('.saga-maps-details');
			if (details && row?.object && continuityOf(this.snapshot!.document, row.object.id)) {
				const active = this.contentEl.ownerDocument.activeElement, focus = active?.getAttribute('data-maps-focus');
				const input = active?.tagName === 'INPUT' ? active as HTMLInputElement : null, start = input?.selectionStart, end = input?.selectionEnd;
				const middle = details.querySelector('.saga-maps-detail-middle'), scroll = middle?.scrollTop ?? 0;
				this.renderDetails(details, row); const next = details.querySelector('.saga-maps-detail-middle'); if (next) next.scrollTop = scroll;
				const target = focus ? details.querySelector<HTMLElement>(`[data-maps-focus="${focus}"]`) : null; target?.focus({ preventScroll: true });
				if (target?.tagName === 'INPUT' && start != null && end != null) (target as HTMLInputElement).setSelectionRange(start, end);
			}
			this.updateMessageSeverity();
		});
	}
	private refreshLoreRows(): void {
		if (!this.snapshot || !this.visible()) { this.presentationDirty = true; return; }
		const rows = this.locationRows(this.snapshot.document), previous = this.presentedRows;
		// Surface gestures capture rows. Reuse them only when marker identity/labels/kind AND facts are unchanged.
		// A facts-only change can renew those captured row objects, then replace just details/table.
		if (rows.length !== previous.length || rows.some((row, i) => row.key !== previous[i]?.key || row.title !== previous[i]?.title || row.kind !== previous[i]?.kind || row.path !== previous[i]?.path)) { this.render(); return; }
		const sameFacts = rows.every((row, i) => row.parent === previous[i]?.parent && row.population === previous[i]?.population && row.attention === previous[i]?.attention && row.state === previous[i]?.state);
		const details = this.contentEl.querySelector<HTMLElement>('.saga-maps-details'), locations = this.contentEl.querySelector<HTMLElement>('.saga-maps-locations');
		const shownMapFacts = !this.selected && details?.getAttribute('data-maps-map-facts');
		if (sameFacts && (!shownMapFacts || shownMapFacts === JSON.stringify(this.mapLoreFacts()))) return;
		rows.forEach((row, i) => Object.assign(previous[i]!, row));
		if (!details || !locations) { this.render(); return; }
		const active = this.contentEl.ownerDocument.activeElement, focusKey = active && this.contentEl.contains(active) ? active.getAttribute('data-maps-focus') : null;
		const selection = active?.tagName === 'INPUT' ? { start: (active as HTMLInputElement).selectionStart, end: (active as HTMLInputElement).selectionEnd } : null;
		const detailScroll = details.querySelector('.saga-maps-detail-middle')?.scrollTop ?? 0; this.renderDetails(details, previous.find(row => row.key === this.selected)); const middle = details.querySelector('.saga-maps-detail-middle'); if (middle) middle.scrollTop = detailScroll;
		const scroll = locations.querySelector<HTMLElement>('.saga-maps-table-scroll')?.scrollTop ?? 0;
		if (!sameFacts) { this.clearListeners(locations); locations.empty(); this.renderLocations(locations, previous); }
		const table = locations.querySelector<HTMLElement>('.saga-maps-table-scroll'); if (table) table.scrollTop = scroll;
		if (focusKey) {
			const target = this.contentEl.querySelector<HTMLElement>(`[data-maps-focus="${focusKey}"]`); target?.focus();
			if (selection && target?.tagName === 'INPUT') (target as HTMLInputElement).setSelectionRange(selection.start, selection.end);
		}
	}
	/** Developer aid: steps this leaf through the Region V2 pipeline views. Transient, never saved. */
	cycleDiagnostic(): string | null {
		const doc = this.snapshot?.document; if (!doc?.generator.v2 || !doc.layers.length) return null;
		const next = this.diagnostic ? REGION_V2_DIAGNOSTICS[REGION_V2_DIAGNOSTICS.indexOf(this.diagnostic) + 1] ?? null : REGION_V2_DIAGNOSTICS[0];
		this.diagnostic = next; this.render(); return next ? REGION_V2_DIAGNOSTIC_LABELS[next] : 'Off';
	}
	private clearListeners(root?: HTMLElement | SVGElement, keepCityTiles = false): void {
		if (!root) { this.imagePins?.dispose(); this.imagePins = null; }
		if (!root) { this.areaEditor?.dispose(); this.areaEditor = null; this.areaPaint?.dispose(); this.areaPaint = null; this.refreshImageAreas=undefined; this.refreshImageRoute=undefined; this.imageMeasureGroup?.remove(); this.imageMeasureGroup = null; }
		if (!root) this.pendingZoom?.cancel();
		if (!root) { this.landscapeTiles?.dispose(); this.landscapeTiles = null; this.updateContinuityBanner = undefined; this.routeMessagePresentation = undefined; this.selectionElements = null; this.selectedElementKeys.clear(); }
		if (!root) { if (!keepCityTiles) { this.cityTiles?.dispose(); this.cityTiles = null; this.cityTileScene = null; } this.cancelScale?.(); this.cancelScale = undefined; this.timeline.clearUI(); this.nudgeCleanup?.(); this.nudgeCleanup = undefined; this.updateSurfaceDetail = undefined; this.drawMeasure = undefined; this.areaStatus = undefined; this.routePreview = undefined; this.routeHandles = undefined; }
		this.cleanup = this.cleanup.filter(item => {
			if (!root || root.contains(item.element)) { item.remove(); return false; }
			return true;
		});
	}
	private listen<K extends keyof HTMLElementEventMap>(el: HTMLElement | SVGElement, type: K, callback: (event: HTMLElementEventMap[K]) => void): void {
		const listener = callback as EventListener; el.addEventListener(type, listener); this.cleanup.push({ element: el, remove: () => el.removeEventListener(type, listener) });
	}
	private loadingPaint: AbortController | null = null;
	protected async reload(): Promise<void> {
		this.pendingRoute = null; this.routeReport = [];
		this.loadingPaint?.abort(); const loading = new AbortController(); this.loadingPaint = loading;
		const generation = ++this.generation; this.busy = true; this.error = ''; this.render();
		const current = () => generation === this.generation && !this.closed && !loading.signal.aborted;
		const report = async (completed: number | null, description: string) => {
			if (!current()) return;
			const village = this.contentEl.querySelector<HTMLElement>('[data-village-preparation-panel]');
			if (village) { paintVillagePreparationProgress(village,{text:'Preparing village map',description,fraction:null});if(this.visible())await this.generationPaint(loading);return; }
			const panel = this.contentEl.querySelector<HTMLElement>('[data-terrain-preparation-panel]');
			if (panel) { paintTerrainPreparationProgress(panel, completed, description); if (this.visible()) await this.generationPaint(loading); }
		};
		try {
			const owner = configuredMapsOwners(this.plugin.settings).find(item => item.id === this.ownerId && item.kind === this.ownerKind);
			if (!owner) throw new Error('This map owner is no longer configured. Its files remain intact.');
			await report(null, 'Reading and validating the saved map'); if (!current()) return;
			const record = await this.plugin.maps.loadRecord(owner, this.mapId);
			if (!current()) return;
			if (isImageMap(record.document)) {
				this.imageStage?.dispose(); this.imageStage = null; this.imageMessage = '';
				// The discriminator was validated by storage; preserve the snapshot's native proof.
				this.owner = owner; this.snapshot = null; this.imageSnapshot = record as MapSnapshot<ImageMapDocument>; await this.refreshHierarchy(false); return;
			}
			const snapshot = record as MapSnapshot;
			const kind = isVillageMap(snapshot.document) ? 'village' : snapshot.document.scale === 'city' ? 'city' : 'landscape';
			if(this.loadingKind!==kind){this.loadingKind=kind;this.render();}
			await report(1, 'Reading linked maps'); if (!current()) return;
			const hierarchy = await this.plugin.maps.hierarchyInfo(owner);
			if (generation !== this.generation) return; this.owner = owner; this.snapshot = snapshot; this.geographyReader = null; this.hierarchy = hierarchy;
			await report(2, 'Preparing parent context'); if (!current()) return;
			if (snapshot.document.scale === 'city') void this.refreshContext();
			else await this.refreshContext(false);
			if (!current()) return;
			if (snapshot.document.scale !== 'city') {
				await report(3, 'Tracing coastlines, mountains and natural features'); if (!current()) return;
				const view = snapshot.document.views.find(item => item.id === this.viewId) ?? snapshot.document.views[0];
				if (this.visible() && this.contentEl.querySelector('[data-terrain-preparation-panel]') && view && snapshot.document.generator.v2) largePhysicalPaths(snapshot.document, view.visibleLayers, 1 / this.viewport.width, view.overlays);
				await report(4, 'Terrain ready');
			}
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Map could not load.'; }
		finally { if (this.loadingPaint === loading) this.loadingPaint = null; loading.abort(); if (generation === this.generation && !this.closed) { this.busy = false; this.render(); } }
	}
	private async refreshHierarchy(present = true): Promise<void> {
		if (!this.owner || !(this.imageSnapshot ?? this.snapshot)) return;
		const token = ++this.hierarchyGeneration, generation = this.generation;
		try {
			const hierarchy = await this.plugin.maps.hierarchyInfo(this.owner);
			if (token !== this.hierarchyGeneration || generation !== this.generation) return;
			const changed = JSON.stringify(hierarchy) !== JSON.stringify(this.hierarchy) || !!this.hierarchyError;
			this.hierarchy = hierarchy; this.hierarchyError = ''; if (changed && !this.busy && present) this.render();
		} catch (error) { if (token === this.hierarchyGeneration && generation === this.generation) { this.hierarchyError = error instanceof Error ? error.message : 'Map hierarchy needs review.'; if (!this.busy && present) this.render(); } }
	}
	private hierarchyStatuses(navigation = false): ChildMapStatus[] {
		const doc = this.imageSnapshot?.document ?? this.snapshot?.document; if (!doc) return [];
		// The current document is read as the store summarizes it, so it carries what the summaries carry (a Village map's identity).
		return (navigation ? mapNavigationStatuses : inspectHierarchy)([...this.hierarchy.maps.filter(map => map.mapId !== doc.mapId), hierarchyMaps([doc])[0]!], doc.owner, path => {
			const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) return false;
			const candidate = this.plugin.loreIndex.get(path);
			return !candidate || resolveLoreType(this.plugin.getActiveLoreCatalog(), candidate.loreType).status === 'eligible';
		}, path => {
			try { const content = this.plugin.loreIndex.content(path); return content === undefined ? undefined : String((this.plugin.loreIndex.geographyReadings?.(path)?.kind ?? readGeographyField(content, 'kind')).value ?? ''); }
			catch { return null; }
		});
	}
	/** The continuity line of one binding, or undefined while it is being read; the arriving answer renders once. */
	private continuityNote(parentMapId: string, objectId: string, settlement: 'City' | 'Village' = 'City'): string | undefined {
		const key = `${parentMapId}|${objectId}`, known = this.continuityNotes.get(key), owner = this.owner, generation = this.generation, token = this.continuityToken;
		if (known !== undefined || !owner) return known;
		this.continuityNotes.set(key, '');
		this.continuityStates.delete(key);
		void this.plugin.maps.continuityRead(owner, parentMapId, objectId).then(read => { if (generation === this.generation && token === this.continuityToken && this.continuityNotes.get(key) === '') this.continuityStates.set(key, read); return continuitySummary(read.status, read.around, settlement); }, error => `Linked geography could not be checked: ${error instanceof Error ? error.message : 'unknown error'}`)
			.then(note => { if (generation !== this.generation || token !== this.continuityToken || this.continuityNotes.get(key) !== '') return; this.continuityNotes.set(key, note || 'Linked.'); if (!this.busy) this.requestRender(); });
		return undefined;
	}
	/** What a link offers from this map, once its line has been read: nothing while it is being checked. */
	private linkOffers(parentMapId: string, objectId: string, side: LinkReview['side']): ReturnType<typeof linkActions> {
		const key = `${parentMapId}|${objectId}`, state = this.continuityNotes.get(key) ? this.continuityStates.get(key) : undefined;
		return state ? linkActions({ side, ...state }) : [];
	}
	/** Reads the parent map a linked child shows context of. The store returns its shared document, the same object while the
	 * parent file is unchanged, so an unrelated store change costs one comparison and no derivation. */
	protected async refreshContext(present = true): Promise<void> {
		const owner = this.owner, doc = this.snapshot?.document, token = ++this.contextToken, generation = this.generation;
		let parent: MapSnapshot['document'] | null = null;
		try { parent = owner && doc?.generator.v2?.inherited ? await this.plugin.maps.contextParent(owner, doc) : null; } catch { parent = null; }
		if (token !== this.contextToken || generation !== this.generation || parent === this.contextParent) return;
		// A parent saved with only its bindings or views changed draws exactly what it drew: its derived paths are carried over.
		if (this.contextParent && parent) reuseRegionV2Presentation(this.contextParent, parent);
		this.contextParent = parent; if (!this.busy && present) this.render();
	}
	/** Runs one link action; `objectId` names the linked area, null this map's own link to its parent. */
	private runLinkAction(action: string, objectId: string | null): void {
		if (action === 'update') { const held = this.snapshot!.document.generator.v2?.inherited; if (objectId !== null) void this.updateLinks(this.mapId, [objectId]); else if (held) void this.updateLinks(held.parentMapId, [held.parentObjectId]); }
		else if (action === 'fit') void this.fitBorder();
		else if (action === 'sync' && this.takesPlacesOnly()) void this.synchronizePlaces();
		else if (action === 'sync') void this.regenerate('region', this.snapshot!.document.generator.seed, false, 'sync');
		else if (action === 'take') void this.regenerate('region', this.snapshot!.document.generator.seed, false, 'take');
		else if (action === 'propagate') void this.propagateToParent();
		else if (action === 'resize') void this.resizeFrame();
		else if (action === 'detach') void this.detachGeography(objectId);
	}
	/** One line for a City map whose accepted profile no longer matches the map: the profile was changed and its streets wait
	 * for it, or its frame cannot hold it, and it asks for another frame than the map has. Accepting a profile changes no
	 * map, so the line only says so and that regenerating the map applies it. Empty otherwise. Derived once per accepted
	 * document, Region document and Lore Population; the Region is read only when there is something to say. */
	private cityFrameNotice(doc: MapSnapshot['document']): string {
		if (doc.scale !== 'city' || !doc.generator.v2?.settlement) { this.frameAsk = null; return ''; }
		const linked = !!doc.generator.v2.inherited, population = this.lorePopulation(doc), parent = linked ? this.contextParent : null, held = this.frameAsk;
		if (held?.document === doc && held.parent === parent && held.population === population) return held.text;
		const extent = doc.generator.v2.recipe.extent, km = (size: readonly number[]) => `${size[0]!.toLocaleString()} × ${size[1]!.toLocaleString()} km`; let text = '';
		if (!cityFrameFit(doc, population).fits || !doc.layers.some(layer => layer.kind === 'urban') || staleLayers(doc).includes('urban')) {
			let asked: CityFrameSuggestion | null = null;
			try { asked = parent ? cityFrameRequest(parent, doc, population) : null; } catch { asked = null; }
			const need = settlementFrameNeed(doc, population), size = asked?.frameKm ?? (need ? cityFrameKm(need) : null);
			if (size && (size[0] !== extent.widthKm || size[1] !== extent.heightKm)) text = `The accepted City profile does not match this map: it asks for a frame of ${asked ? '' : 'about '}${km(size)}, and this map is ${km([extent.widthKm, extent.heightKm])}. ${linked ? 'Regenerate the map to apply the profile; its frame follows it.' : doc.generator.v2.recipe.scale === 'city' && doc.generator.v2.recipe.local ? 'Regenerating its streets or the whole map offers to resize it.' : 'This map is detached: change Width and Height under Configure → General and regenerate it.'}`;
		}
		this.frameAsk = { document: doc, parent, population, text }; return text;
	}
	/** The frame a standalone City or Village map can be given while it is regenerated, when what was accepted for it no longer matches the map: its recipe, both sizes
	 * and one line that says so. It is on
	 * unless the author chose the frame (`own`): the size that waits for regeneration, or the one the map has. Null when the frame is right, or its streets or layout are neither missing nor stale, fit, and wait for no other size. */
	private standaloneFrame(doc: MapSnapshot['document'], layers: readonly string[], draft: V2Recipe | null): { recipe: V2Recipe; from: number[]; to: number[]; gap: string; own: boolean } | null {
		const config = doc.generator.v2, village = isVillageMap(doc), settled = village ? 'village' : 'urban';
		if (!config || !standaloneSettlement(doc) || !layers.some(kind => kind === 'region' || kind === settled)) return null;
		const set = draft && !sameMapData(draft.extent, config.recipe.extent) ? draft.extent : null, waits = !!set && layers.includes('region');
		const population = village ? undefined : this.lorePopulation(doc); if (!waits && (village || cityFrameFit(doc, population).fits) && doc.layers.some(layer => layer.kind === settled) && !staleLayers(doc).includes(settled)) return null;
		const recipe = standaloneFrameRecipe(doc, draft ?? config.recipe, population); if (!recipe) return null;
		const size = (extent: V2Recipe['extent']) => [extent.widthKm, extent.heightKm], from = size(config.recipe.extent), to = size(recipe.extent);
		return { recipe, from, to, own: !!set || standaloneFrameOwn(doc), gap: `The accepted ${village ? 'Village parameters ask' : 'City profile asks'} for a frame of about ${frameKm(to)}, and ${waits ? `you set ${frameKm(size(set))}` : `this map is ${frameKm(from)}`}.` };
	}
	/** Before streets are generated for a changed profile on a linked City map: the frame that profile asks for when it is another
	 * than the map has and can be taken, after the author chose the whole map on it; `undefined` for the streets alone in the
	 * frame as it is (also whenever there is nothing to choose); null when the author cancelled. */
	private async streetsFrameChoice(): Promise<CityFrameSuggestion | null | undefined> {
		const snapshot = this.snapshot, owner = this.owner, generation = this.generation, doc = snapshot?.document, held = doc?.generator.v2?.inherited;
		if (!snapshot || !owner || !doc || doc.scale !== 'city' || !held || !doc.generator.v2?.settlement) return undefined;
		// Only streets that wait for the accepted profile: a reroll of current streets is a reroll and asks nothing.
		if (doc.layers.some(layer => layer.kind === 'urban') && !staleLayers(doc).includes('urban')) return undefined;
		let asked: CityFrameSuggestion, plan: ChildSync;
		try {
			const parent = await this.plugin.maps.load(owner, held.parentMapId); if (generation !== this.generation || this.snapshot !== snapshot) return null;
			asked = cityFrameRequest(parent.document, doc, this.lorePopulation(doc)); if (cityFrameCurrent(doc, asked)) return undefined;
			plan = planCityResize(parent.document, doc, asked, this.lorePopulation(doc));
		} catch { return undefined; }
		const km = (size: readonly number[]) => `${size[0]!.toLocaleString()} × ${size[1]!.toLocaleString()} km`;
		const choice = await chooseMapsAction(this.app, 'Generate streets', `The accepted City profile asks for ${km(plan.transform.childKm)}, and this map is ${km(plan.previous.childKm)}. In the frame as it is, the streets would be ${plan.transform.childKm[0] * plan.transform.childKm[1] > plan.previous.childKm[0] * plan.previous.childKm[1] ? 'squeezed' : 'lost in empty ground'}.\n\nResizing makes the ground, streets and districts again. The profile, notes and position stay, and every place stays where it is.\n\nStreets only keeps the frame and the ground.`,
			[{ value: 'resize', label: 'Resize frame and regenerate', disabledReason: cityCapabilities(cityCapabilityInput(plan.input)).issues.join(' ') }, { value: 'streets', label: 'Streets only', disabledReason: cityCapabilities(cityCapabilityInput(doc)).issues.join(' ') }] as const);
		if (!choice || generation !== this.generation || this.snapshot !== snapshot) return null;
		return choice === 'resize' ? asked : undefined;
	}
	/** **Resize frame**: gives a linked City map the frame its accepted profile asks for on its Region's ground as it is now.
	 * It is the whole regeneration Sync from parent runs, on another frame, saved with the Region's link record in the one
	 * guarded transaction. A refusal is shown as it is, before anything is asked or generated. */
	private async resizeFrame(): Promise<void> {
		const snapshot = this.snapshot, owner = this.owner, generation = this.generation; if (!snapshot || !owner || this.busy) return;
		if (isVillageMap(snapshot.document)) {
			try {const prepared=await this.plugin.mapsLore.prepareVillageParameters(owner,snapshot,()=>generation===this.generation&&this.snapshot===snapshot);if(!prepared.parent)throw new Error('An independent Village is resized by its own recipe: Width and Height under Configure → General.');const frame=villageReviewedFrame(prepared.parent.document,snapshot.document,prepared.record);planVillageResize(prepared.parent.document,snapshot.document,prepared.record,frame);return this.regenerate('region',snapshot.document.generator.seed,false,'resize',frame,false,{record:prepared.record,current:prepared.current,parent:prepared.parent});}
			catch(error){if(generation===this.generation){this.error=error instanceof Error?error.message:'Frame unavailable.';this.render();}return;}
		}
		const doc = snapshot.document, held = doc.generator.v2?.inherited; let frame: CityFrameSuggestion;
		try {
			if (doc.scale !== 'city' || !held) throw new Error('Resize frame needs a City map whose geography is linked to its Region map. A detached or standalone City map is resized by its own recipe: change its Width and Height under Configure → General and regenerate it. Nothing was changed.');
			const parent = await this.plugin.maps.load(owner, held.parentMapId); if (generation !== this.generation) return;
			frame = cityFrameRequest(parent.document, doc, this.lorePopulation(doc));
			// A frame of the size asked for stays where the City was centred in it: only another size is another frame.
			if (cityFrameCurrent(doc, frame)) frame = { frameKm: [held.transform.childKm[0], held.transform.childKm[1]], ...(held.transform.anchorKm ? { anchorKm: [held.transform.anchorKm[0], held.transform.anchorKm[1]] } : {}) };
			// The same plan the regeneration makes, made here only so that a refusal is said before any dialog.
			planCityResize(parent.document, doc, frame, this.lorePopulation(doc));
		} catch (error) { if (generation === this.generation) { this.error = error instanceof Error ? error.message : 'Resize frame failed; nothing was changed.'; this.render(); } return; }
		await this.regenerate('region', doc.generator.seed, false, 'resize', frame);
	}
	/** Whether Sync from parent takes places and natural areas alone: the ground of both maps agrees. */
	private takesPlacesOnly(): boolean {
		const held = this.snapshot?.document.generator.v2?.inherited, state = held && this.continuityStates.get(`${held.parentMapId}|${held.parentObjectId}`); return !!state && takesPlaces(state.status);
	}
	/** What **Update both maps** would do for one link, from the accepted documents; nothing for a link that agrees. Derived once per pair of documents and reading. */
	private pairSteps(parent: MapSnapshot['document'] | null | undefined, child: MapSnapshot['document'] | null | undefined, objectId: string, read: { status: LinkReview['status']; around: boolean } | undefined): UpdateStep[] {
		if (!parent || !child || !read) return [];
		const known = this.pairUpdate; if (known?.parent === parent && known.child === child && known.objectId === objectId && known.read === read) return known.steps;
		const steps = updateSteps(parent, child, objectId, read); this.pairUpdate = { parent, child, objectId, read, steps }; return steps;
	}
	/** **Update both maps**: what is out of date on one linked pair, brought up to date in the right order after one review.
	 * Every step is an action the maps already have, with its own guards and its own paired save; the link is read again
	 * before each one. Cancelling or a refusal keeps the finished steps and says which they are.
	 * With `agreed` the author has just accepted it with the change of these areas: it begins without asking, brings this map's
	 * own layers up to date first, and leaves a link that would need a whole map for its own review. */
	private async updateLinks(parentMapId: string, objectIds: readonly string[], agreed = false): Promise<void> {
		const owner = this.owner, here = this.mapId, generation = this.generation; if (!owner || !this.snapshot || this.busy) return;
		if (this.pendingRoute || this.pendingInfluence || this.pendingArea || this.pendingBoundary || this.pendingPlacement) { new Notice('Finish or cancel the current edit first.'); return; }
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || JSON.stringify(active.owner) !== JSON.stringify(owner)) { new Notice('Activate this map’s owner before updating its maps.'); return; }
		const store = this.plugin.maps, job = this.job = new AbortController(), retained = [parentMapId]; this.busy = true; store.retain(parentMapId);
		const current = () => !job.signal.aborted && generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active);
		const pair = async (objectId: string) => {
			const parent = await store.load(owner, parentMapId), childMapId = parent.document.childMaps.find(binding => binding.objectId === objectId)?.childMapId; if (!childMapId) throw new Error('This area has no child map any more.');
			if (!retained.includes(childMapId)) { retained.push(childMapId); store.retain(childMapId); }
			const child = await store.load(owner, childMapId), read = await store.continuityRead(owner, parentMapId, objectId); return { parent, child, read, steps: updateSteps(parent.document, child.document, objectId, read) };
		};
		const touched = new Set<string>(); let done = 0, total = objectIds.length, title = '', started = agreed, lost = 0; const finished: { objectId: string; parent: string; child: string }[] = [];
		const begin = async (map: string, ahead: number) => { title = map; total = Math.max(total, done + ahead); this.jobStep = { index: done, total, title }; await this.showWork(job, 'Reading both maps…'); }, end = () => { done++; this.jobStep = null; };
		try {
			await this.showWork(job, 'Comparing both maps…');
			if (agreed) {
				const parent = await store.load(owner, parentMapId);
				if (updatableLayers(parent.document).length) { await begin(mapLabel(parent.document.locationPath), 1 + objectIds.length); if (current()) { await this.regenerateMap(job, owner, parent, 'stale', '', false, undefined, undefined, false, undefined, { lost }); end(); } }
			}
			for (const objectId of objectIds) {
				if (!current()) break;
				let now = await pair(objectId); if (!current()) break;
				const allowed = new Set<string>(), ran: string[] = [];
				if (!agreed) {
					if (!now.steps.length) { new Notice('These maps need no update, or their link has to be reviewed first.'); return; }
					const review = await this.pairReview(owner, now); if (!current()) return;
					if (!await reviewMapsAction(this.app, review.dialog) || !current()) return;
					for (const step of now.steps) allowed.add(stepKey(step)); lost = review.lost; started = true; total = now.steps.length;
				}
				for (;;) {
					// New ground under the child's own roads: they are laid again with the border, not left for another update.
					const roads: UpdateStep = { kind: 'stale', side: 'child' }, left = !now.steps.length && ran.includes(stepKey({ kind: 'border', side: 'child' })) && !ran.includes(stepKey(roads)) && updatableLayers(now.child.document).length > 0;
					const next = left ? { step: roads } : nextStep(now.steps, allowed, ran); if (!next) break;
					if ('stop' in next) { if (agreed) break; throw new Error(next.stop); }
					const step = next.step, snapshot = now[step.side]; await begin(mapLabel(snapshot.document.locationPath), now.steps.length); if (!current()) break;
					if (step.kind === 'refit') await this.refitMap(owner, snapshot, current);
					else if (step.kind === 'border') await this.plugin.mapsLore.fitBorder(owner, now.child, { signal: job.signal, progress: layer => this.reportGeneration(job, layer) }, current);
					else if (step.kind === 'places') {
						await this.showWork(job, 'Taking places and roads…', 1 / 3); const saving = () => this.showWork(job, 'Saving both maps…', 2 / 3);
						if (takesRoads(now.parent.document, now.child.document, now.read.status)) await store.synchronizeRoutes(owner, now.parent, now.child, false, current, saving); else await store.synchronizePlaces(owner, now.parent, now.child, current, saving);
					} else await this.regenerateMap(job, owner, snapshot, step.kind === 'stale' ? 'stale' : 'region', '', false, step.kind === 'stale' ? undefined : step.kind, undefined, false, undefined, { lost });
					ran.push(stepKey(step)); end(); touched.add(now.parent.path); touched.add(now.child.path); if (!current()) break;
					now = await pair(objectId);
				}
				finished.push({ objectId, parent: now.parent.document.locationPath, child: now.child.document.locationPath });
			}
			if (generation !== this.generation) return;
			if (job.signal.aborted) throw new Error('cancelled');
			this.error = ''; for (const link of finished) void this.noticeSynced(owner, parentMapId, link.objectId, link.parent, link.child);
		} catch (error) {
			if (generation !== this.generation) return;
			const sentence = (text: string) => /[.!?]$/u.test(text) ? text : `${text}.`, saved = done ? done === 1 ? 'Step 1 is saved.' : `Steps 1 to ${done} are saved.` : agreed ? 'The new border is saved.' : 'Nothing was saved.', why = (error instanceof Error ? error.message : 'A step failed.').replace(/ ?Nothing was (?:saved|changed)\.?/gu, '').trim();
			this.error = !started ? error instanceof Error ? error.message : 'The two maps could not be compared.' : job.signal.aborted ? `Update cancelled at step ${Math.min(done + 1, total)} of ${total}. ${saved}` : `Update stopped at step ${Math.min(done + 1, total)} of ${total}${title ? ` (${title})` : ''}. ${sentence(why)} ${saved}`;
		} finally {
			// This leaf goes on with its map as the update left it, whichever steps wrote it.
			if (generation === this.generation && started) try { const accepted = await store.load(owner, here); if (generation === this.generation) { this.snapshot = accepted; this.geographyReader = null; void this.refreshContext(); } } catch { /* The stale warning stays and offers a reload. */ }
			for (const id of retained) store.release(id);
			if (generation === this.generation) { this.job = null; this.jobStep = null; this.jobProgress = null; this.busy = false; this.render(); }
			// The other map may be open too: its leaf shows the result without being reloaded by hand.
			store.announce([...touched].filter(path => path !== this.snapshot?.path));
		}
	}
	/** The one review of a guided update: every step, and what the whole maps among them replace, leave behind and cannot keep. */
	private async pairReview(owner: MapsOwnerScope, pair: { parent: MapSnapshot; child: MapSnapshot; steps: UpdateStep[] }): Promise<{ dialog: MapsReview; lost: number }> {
		const { parent, child, steps } = pair, names = { parent: mapLabel(parent.document.locationPath), child: mapLabel(child.document.locationPath) }, whole = steps.find(makesWhole), warnings: string[] = [], blocked: string[] = []; let lost = 0;
		const summaries = await this.plugin.maps.hierarchyInfo(owner), nameOf = (id: string) => mapLabel(summaries.maps.find(map => map.mapId === id)?.locationPath ?? 'another map');
		for (const side of ['parent', 'child'] as const) {
			const { document } = pair[side], step = steps.find(item => item.side === side && (makesWhole(item) || item.kind === 'stale' || item.kind === 'border')); if (!step) continue;
			const again = step === whole, protectedIds = new Set(document.generator.v2?.protected?.map(block => block.childMapId)), other = pair[side === 'parent' ? 'child' : 'parent'].document.mapId, ground = again || step.kind === 'border' || updatableLayers(document).some(kind => kind !== 'settlements' && kind !== 'routes');
			if (step.kind !== 'border') {
				const plan = planRegeneration(document, { requested: again ? mapLayerKinds(document) : updatableLayers(document), includeAffected: true, seed: document.generator.seed });
				warnings.push(...replacedBy(names[side], again ? names[side === 'parent' ? 'child' : 'parent'] : null, step.kind, plan)); blocked.push(...plan.blocked);
				if (again) warnings.push(...conflictSummary(protectedIds.size ? plan.conflicts.filter(line => !line.includes('Re-fit areas')) : plan.conflicts));
			}
			if (step.kind === 'sync') { let sync: ChildSync | null = null; try { sync = planChildSync(parent.document, document, this.lorePopulation(document)); } catch { /* A step before it settles this, or refuses with its reason. */ } lost = lostPlaces(document, sync); if (lost) warnings.push(lostLine(lost)); }
			const behind = document.childMaps.filter(binding => binding.childMapId && binding.childMapId !== other && binding.continuity?.mode === 'linked' && !protectedIds.has(binding.childMapId)).map(binding => nameOf(binding.childMapId!));
			if (ground) warnings.push(...willNeedSync(behind, again));
			// The parent of the parent is not part of this pair: a whole map would take that one's changes along, which nobody was shown.
			const above = side === 'parent' ? await this.plugin.maps.contextParent(owner, document) : null;
			if (above && ground && above.generator.v2?.protected?.some(block => block.childMapId === document.mapId)) warnings.push(`${mapLabel(above.locationPath)} will need Take child’s changes.`);
			else if (above && step.kind === 'take' && !groundAgrees((await this.plugin.maps.continuityRead(owner, above.mapId, document.generator.v2!.inherited!.parentObjectId)).status)) blocked.push(`${names.parent} first needs Sync from parent, from ${mapLabel(above.locationPath)}.`);
			if (step.kind === 'take') { const { fresh } = await this.existingChildren(owner, parent, document); if (fresh.length) warnings.push(`${listed(fresh.map(item => item.candidate.title), 3)} ${fresh.length === 1 ? 'is' : 'are'} not placed on ${names.parent} yet and ${fresh.length === 1 ? 'is' : 'are'} left out. Regenerate ${names.parent} to place ${fresh.length === 1 ? 'it' : 'them'}.`); }
		}
		if (whole && this.recipeDraft && pair[whole.side].document.mapId === this.mapId) warnings.push(`Your changed settings of ${names[whole.side]} are not applied. Regenerate applies them.`);
		return { lost, dialog: pairDialog(names, steps, { stale: { parent: updatableLayers(parent.document).map(kind => this.layerLabel(parent.document, kind)), child: updatableLayers(child.document).map(kind => this.layerLabel(child.document, kind)) }, settlement: child.document.scale === 'city', warnings, blocked }) };
	}
	private async synchronizePlaces(): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation, held = expected?.document.generator.v2?.inherited;
		if (!expected || !held || !owner || this.busy) return;
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || JSON.stringify(active.owner) !== JSON.stringify(owner)) { new Notice('Activate this map’s owner before taking places from its parent map.'); return; }
		const job = this.job = new AbortController(); this.busy = true;
		try {
			await this.showWork(job, 'Comparing both maps…');
			const parent = (await this.plugin.maps.documents(owner, new Set([held.parentMapId]))).maps.find(map => map.document.mapId === held.parentMapId);
			if (!parent) throw new Error('The parent map could not be read.');
			if (!await reviewMapsAction(this.app, lightReview('Sync from parent', 'places', mapLabel(expected.document.locationPath), mapLabel(parent.document.locationPath)))) return;
			const current = () => !job.signal.aborted && generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active); if (!current()) return;
			await this.showWork(job, 'Taking places and natural areas…', 1 / 3);
			const result = await this.plugin.maps.synchronizePlaces(owner, parent, expected, current, () => this.showWork(job, 'Saving both maps…', 2 / 3));
			if (generation === this.generation) { this.snapshot = result.child; this.geographyReader = null; this.error = ''; void this.refreshContext(); void this.noticeSynced(owner, held.parentMapId, held.parentObjectId, parent.document.locationPath, expected.document.locationPath); }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Places could not be updated.'; }
		finally { if (generation === this.generation) { this.job = null; this.jobProgress = null; this.busy = false; this.render(); } }
	}
	private async synchronizeRoutes(adopt: boolean): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation;
		if (!expected || !owner || this.busy) return;
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || JSON.stringify(active.owner) !== JSON.stringify(owner)) { new Notice('Activate this map’s owner before synchronizing routes.'); return; }
		const job = this.job = new AbortController(); this.busy = true;
		try {
			await this.showWork(job, 'Comparing both maps…');
			const parent = await this.plugin.maps.contextParent(owner, expected.document);
			if (!parent || !givesRoads(parent, expected.document)) throw new Error('Route continuity needs a linked parent that hands down routes.');
			const snapshots = await this.plugin.maps.documents(owner, new Set([parent.mapId])), parentSnapshot = snapshots.maps.find(m => m.document.mapId === parent.mapId);
			if (!parentSnapshot) throw new Error('The parent map could not be read.');
			const allRoads = takesAllRoads(parent, contractOf(expected.document.generator.v2?.inherited));
			if (!(adopt ? await confirmMapsAction(this.app, 'Adopt route crossings', 'Accept Primary courses, city endpoints and branches reaching this Region’s territorial border in the Country. Region geometry stays fixed and its accepted generated source roads are pinned. Both maps are saved together. Local Secondary roads and Trails are excluded.'
				, 'Apply') : await reviewMapsAction(this.app, lightReview(allRoads ? 'Sync from parent' : 'Sync route crossings', allRoads ? 'roads' : 'crossings', mapLabel(expected.document.locationPath), mapLabel(parent.locationPath))))) return;
			const current = () => !job.signal.aborted && generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active);
			if (!current()) return;
			await this.showWork(job, 'Taking roads…', 1 / 3);
			const result = await this.plugin.maps.synchronizeRoutes(owner, parentSnapshot, expected, adopt, current, () => this.showWork(job, 'Saving both maps…', 2 / 3));
			if (generation === this.generation) { this.snapshot = result.child; this.geographyReader = null; this.error = ''; void this.refreshContext(); if (adopt) new Notice(`${result.crossings} route crossing${result.crossings === 1 ? '' : 's'} accepted.`); else void this.noticeSynced(owner, parent.mapId, expected.document.generator.v2!.inherited!.parentObjectId, parent.locationPath, expected.document.locationPath); }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Route continuity failed.'; }
		finally { if (generation === this.generation) { this.job = null; this.jobProgress = null; this.busy = false; this.render(); } }
	}
	/** **Detach geography**: ends the link of a linked area (`objectId`) or of this linked child map (null), after saying
	 * plainly what that means. Both maps are written in one guarded transaction or neither is. */
	private async detachGeography(objectId: string | null): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation; if (!expected || !owner || this.busy) return;
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || JSON.stringify(active.owner) !== JSON.stringify(owner)) { new Notice('Activate this map’s owner before detaching geography.'); return; }
		this.busy = true;
		try {
			const title = objectId === null ? 'This map' : `${this.locationRows(expected.document).find(row => row.key === objectId)?.title ?? 'This area'}’s child map`, other = objectId === null ? 'its parent map' : 'this map';
			if (!await confirmMapsAction(this.app, 'Detach geography', `${title} and ${other} stop being kept the same ground. Both maps keep exactly the geography they have now, and the child map binding, map navigation, the hierarchy and all Lore stay as they are. From then on each map is generated from its own recipe alone: regenerating either one no longer preserves the shared footprint, coast, relief, rivers or lakes, the child map may take another extent, and changes on one map are no longer reported on the other. The link stays on record as detached and is not restored automatically.`, 'Detach geography')) return;
			if (generation !== this.generation) return;
			const accepted = await this.plugin.mapsLore.detachGeography(owner, expected, objectId, () => generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active));
			if (generation === this.generation) { reuseRegionV2Presentation(expected.document, accepted.document); this.snapshot = accepted; this.geographyReader = null; this.recipeDraft = null; this.error = ''; void this.refreshContext(); }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Detach failed; both maps are as they were.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	/** **Regenerate border**: this linked child takes the border its area has on the parent map now, keeps the rest of the
	 * map, and grows its frame where the area reaches beyond it. Cancellable while it generates; both maps are saved together. */
	private async fitBorder(): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation; if (!expected || !owner || this.busy) return;
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || JSON.stringify(active.owner) !== JSON.stringify(owner)) { new Notice('Activate this map’s owner before regenerating its border.'); return; }
		this.busy = true;
		try {
			if (!await confirmMapsAction(this.app, 'Regenerate border', 'This map takes the border its area has on the parent map now. Ground the area gave up stops being this map’s land; ground it gained is added, and where that lies beyond this map’s frame the frame grows to hold it. Every existing cell keeps its place, its land or sea, its height and its climate, and placements stay at the same physical place. New places are added on the gained ground. Lakes, rivers and terrain cover are derived again from those kept fields and may shift near the new ground; areas are fitted to the map again. If the parent map was generated around this map, the parent keeps this area like any linked area from now on instead of holding this map as fixed ground. Both maps are saved together and stay linked.', 'Regenerate border')) return;
			if (generation !== this.generation) return;
			const job = new AbortController(); this.job?.abort(); this.job = job; this.jobLabel = 'border'; this.jobProgress = null; this.render();
			const saved = await this.plugin.mapsLore.fitBorder(owner, expected, { signal: job.signal, progress: layer => this.reportGeneration(job, layer) },
				() => !job.signal.aborted && generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active));
			if (generation === this.generation) { this.snapshot = saved.snapshot; this.geographyReader = null; this.recipeDraft = null; this.error = ''; void this.refreshContext();
				const fit = saved.fit; new Notice(fit.added || fit.cut ? `Border regenerated: ${fit.added.toLocaleString()} cell${fit.added === 1 ? '' : 's'} added, ${fit.cut.toLocaleString()} removed${fit.grown ? `; the map is now ${fit.grown[0].toLocaleString()} × ${fit.grown[1].toLocaleString()} km` : ''}${fit.placed ? `; ${fit.placed} new place${fit.placed === 1 ? '' : 's'}` : ''}${fit.flagged ? `; ${fit.flagged} placement${fit.flagged === 1 ? '' : 's'} beyond the border flagged` : ''}.` : 'The border was already this map’s area; the link was renewed.'); }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Regenerate border failed; both maps are as they were.'; }
		finally { if (generation === this.generation) { this.jobLabel = ''; this.jobProgress = null; this.job = null; this.busy = false; this.render(); } }
	}
	/** **Propagate to parent**: carries linked Locations moved on this child map up to its parent, or says why nothing can be. */
	private async propagateToParent(): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation; if (!expected || !owner || this.busy) return;
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || JSON.stringify(active.owner) !== JSON.stringify(owner)) { new Notice('Activate this map’s owner before propagating.'); return; }
		this.busy = true;
		try {
			const parent = await this.plugin.maps.contextParent(owner, expected.document); if (generation !== this.generation) return;
			if (!parent) throw new Error('This map’s geography is not linked to a parent map that can be read.');
			// The same plan the store makes inside its transaction, made here only to say what will happen; a refusal is shown as it is.
			const plan = planPropagation(parent, expected.document), names = plan.places.map(place => mapLabel(place.lorePath)).join(', ');
			if (!await confirmMapsAction(this.app, 'Propagate to parent', `${names} ${plan.places.length === 1 ? 'was' : 'were'} moved on this map. ${plan.places.length === 1 ? 'It is' : 'They are'} moved on the parent map to the same physical place, inside this map’s area, and pinned there; both maps are saved together and stay linked. Nothing else is carried up: this map’s footprint, coast, relief, rivers and lakes remain its parent area’s, and its own detail stays its own.`, 'Propagate')) return;
			if (generation !== this.generation) return;
			const saved = await this.plugin.mapsLore.propagateToParent(owner, expected, () => generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active));
			if (generation === this.generation) { reuseRegionV2Presentation(expected.document, saved.snapshot.document); this.snapshot = saved.snapshot; this.geographyReader = null; this.error = ''; new Notice(`${saved.places} place${saved.places === 1 ? '' : 's'} carried to the parent map.`); }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Propagation failed; both maps are as they were.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	/** The links of this map in one dialog, read when the author asks: every linked area and this map's own link to its
	 * parent, those needing review first, each with the actions it offers. Nothing is checked map-wide on its own, and the
	 * list takes no room from the map. */
	private async openLinks(): Promise<void> {
		const owner = this.owner, snapshot = this.snapshot, generation = this.generation; if (!owner || !snapshot || this.busy) return;
		let links: LinkReview[] = [];
		try { links = await this.plugin.maps.continuityReview(owner, this.mapId); } catch (error) { if (generation === this.generation) { this.error = error instanceof Error ? error.message : 'Links could not be read.'; this.render(); } return; }
		const waiting = new Set<string>();
		try {
			// Only a link that needs review is compared in full: both of its maps are read for it anyway.
			for (const link of links) if (link.status.state === 'review') { const { maps } = await this.plugin.maps.documents(owner, new Set([link.parentMapId, link.childMapId])), of = (id: string) => maps.find(map => map.document.mapId === id)?.document; if (worthUpdating(this.pairSteps(of(link.parentMapId), of(link.childMapId), link.objectId, link), link.side)) waiting.add(`${link.side}|${link.objectId}`); }
		} catch { /* The link's own actions remain. */ }
		if (generation !== this.generation) return;
		const rows = this.locationRows(snapshot.document), labels: Record<string, string> = { fit: 'Regenerate border', sync: 'Sync from parent', take: 'Take child’s changes', propagate: 'Propagate to parent', resize: 'Resize frame', detach: 'Detach geography' };
		const review = links.filter(link => link.status.state === 'review').length, titleOf = (id: string, objectId?: string) => mapLabel(this.hierarchy.maps.find(map => map.mapId === id)?.locationPath ?? (id === this.mapId ? snapshot.document.locationPath : rows.find(row => row.key === objectId)?.title ?? 'the other map'));
		const choice = await chooseMapLinkAction(this.app, review ? `${review} of ${links.length} link${links.length === 1 ? '' : 's'} need${review === 1 ? 's' : ''} review.` : links.length === 1 ? 'This link is up to date.' : 'Every link is up to date.',
			[...links].sort((a, b) => Number(b.status.state === 'review') - Number(a.status.state === 'review')).map(link => ({ key: link.side === 'parent' ? link.objectId : '', review: link.status.state === 'review', summary: linkLine(link, titleOf(link.parentMapId), titleOf(link.childMapId, link.objectId)),
				title: link.side === 'child' ? 'This map, in its parent map' : rows.find(row => row.key === link.objectId)?.title ?? link.objectId,
				actions: [...(waiting.has(`${link.side}|${link.objectId}`) ? [{ value: 'update', label: 'Update both maps', primary: true }] : []), ...(link.side === 'parent' ? [{ value: 'select', label: 'Select area' }] : []), ...linkActions(link).map(action => ({ value: action, label: labels[action]! }))] })));
		if (!choice || generation !== this.generation) return;
		if (choice.value === 'select') this.selectLocation(choice.key, rows); else this.runLinkAction(choice.value, choice.key || null);
	}
	/** One more point on the measuring line; only the line and its readout are redrawn. */
	private addMeasurePoint(point: MapPoint): void { if (!this.measure) return; this.measure.push([point[0], point[1]]); this.drawMeasure?.(); }
	/** A linked point object without attention is a Location end, as a journey would have it. Anything else is a point. */
	private planEnd(row: MapLocationRow | undefined, point: MapPoint): PlannedEnd {
		const object = row?.object;
		return row && object?.lorePath && !object.needsAttention && object.geometry?.type === 'point'
			? { kind: 'location', objectId: object.id, name: row.title, point: [...object.geometry.point] } : { kind: 'point', point: [point[0], point[1]] };
	}
	private planReader(): TimelineRouteReader | null {
		const document = this.imageSnapshot?.document ?? this.snapshot?.document; if (!document) return null;
		if (this.travelPlanReader?.document !== document) this.travelPlanReader = { document, reader: new TimelineRouteReader(document, !this.imageSnapshot || !!this.imageStage?.ready) };
		return this.travelPlanReader.reader;
	}
	/** Starts Plan travel, ending Measure. Refused during an edit, as Measure is. */
	private startTravelPlan(from?: PlannedEnd): void {
		const owner = this.owner;
		if (!owner || this.busy) return;
		if (this.pendingArea || this.pendingBoundary || this.pendingRoute || this.pendingPlacement || this.pendingInfluence || this.imageRouteDraft || this.timeline.isAssigning) { new Notice('Finish or cancel the current edit first.'); return; }
		this.measure = null; this.drawMeasure?.();
		const planner: TravelPlanner = new TravelPlanner({
			document: () => this.imageSnapshot?.document ?? this.snapshot?.document ?? null,
			reader: () => this.planReader(),
			imageReady: () => !this.imageSnapshot || !!this.imageStage?.ready,
			travel: distance => this.routeTravel(owner, `plan:${this.mapId}`, distance),
			basis: this.imageSnapshot ? 'image' : 'generated',
			button: (parent, text, action, icon, key) => this.button(parent, text, action, icon, key),
			listen: (element, type, run) => this.listen(element, type, run),
			clear: root => this.clearListeners(root),
			changed: () => { if (this.travelPlan === planner) this.refreshTravelPlan(); },
			close: () => this.endTravelPlan(),
		});
		this.travelPlan = planner; this.travelPlanDocument = this.imageSnapshot?.document ?? this.snapshot?.document ?? null;
		this.contentEl.addClass('is-travel-planning'); this.timeline.setPlanning(true);
		if (from) planner.pick(from); else this.refreshTravelPlan();
	}
	/** Ends Plan travel and releases its reader. Nothing it showed was saved. */
	private endTravelPlan(): void {
		if (!this.travelPlan) return;
		this.travelPlan = null; this.travelPlanReader = null; this.travelPlanDocument = null;
		this.contentEl.removeClass('is-travel-planning'); this.timeline.setPlanning(false);
		this.refreshTravelPlan();
	}
	/** Redraws the preview and the inspector, keeping the focused control. */
	private refreshTravelPlan(): void {
		this.drawTravelPlan?.();
		const panel = this.contentEl.querySelector<HTMLElement>('.saga-maps-details'); if (!panel) return;
		const active = this.contentEl.ownerDocument.activeElement, focus = active && panel.contains(active) ? active.getAttribute('data-maps-focus') : null;
		this.renderDetails(panel, this.presentedRows.find(row => row.key === this.selected));
		if (focus) panel.querySelector<HTMLElement>(`[data-maps-focus="${focus}"]`)?.focus();
	}
	/** New map data: Location ends are found again by object ID, a missing one is cleared, and the trip is planned again. */
	private syncTravelPlan(): void {
		const planner = this.travelPlan, document = this.imageSnapshot?.document ?? this.snapshot?.document ?? null;
		if (!planner || !document || document === this.travelPlanDocument) return;
		this.travelPlanDocument = document;
		planner.refresh(end => {
			if (end.kind !== 'location') return end;
			const object = document.objects.find(item => item.id === end.objectId), row = this.presentedRows.find(item => item.object?.id === end.objectId);
			return object?.lorePath && !object.needsAttention && object.geometry?.type === 'point' ? { kind: 'location', objectId: end.objectId, name: row?.title ?? end.name, point: [...object.geometry.point] } : null;
		}, false);
		this.drawTravelPlan?.();
	}
	/** The Location kinds an administrative area of this map stands for, the first being the usual one: a Country's are Regions,
	 * a Continent's are Countries and direct Regions, a World's are Continents. A Region map's own areas are drawn, not assigned, so it has none here. */
	private areaLoreKinds(doc: MapSnapshot['document']): string[] {
		return doc.scale === 'region' ? [] : doc.generator.v2 ? administrativeKinds(doc).map(mapObjectKindLabel) : areaKind(doc.scale) ? [MAP_SCALE_CONTRACTS[doc.scale].childKind] : [];
	}
	/** Held only while the Locations table builds its rows: every row then asks one calculation instead of the whole project's links again. Never kept longer, since a status also depends on notes, their Kinds and the Lore types. */
	private rowStatuses: { stored?: Map<string, ChildMapStatus>; navigation?: Map<string, ChildMapStatus> } | null = null;
	private statusOf(objectId: string, navigation: boolean): ChildMapStatus | undefined {
		const own = (binding: ChildMapStatus) => binding.parentMapId === this.mapId, held = this.rowStatuses, key = navigation ? 'navigation' : 'stored';
		if (!held) return this.hierarchyStatuses(navigation).find(binding => own(binding) && binding.objectId === objectId);
		let known = held[key];
		if (!known) { known = held[key] = new Map(); for (const binding of this.hierarchyStatuses(navigation)) if (own(binding) && !known.has(binding.objectId)) known.set(binding.objectId, binding); }
		return known.get(objectId);
	}
	private childStatus(objectId: string): ChildMapStatus | undefined { return this.statusOf(objectId, false); }
	/** The stored binding or, where either map is an image, the navigation reference: what opening a Location follows on every kind of map. */
	private navigationChildStatus(objectId: string): ChildMapStatus | undefined { return this.statusOf(objectId, true); }
	private renderParentNavigation(navigation: HTMLElement, doc: MapRecord): void {
		if (this.atlasReturn) { const state = this.atlasReturn; this.button(navigation, 'Back to atlas', () => { void this.leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { atlas: true, ownerId: this.ownerId, ownerKind: this.ownerKind, ...state } }); }, 'globe', 'atlas-return'); }
		const parents = parentBindings(this.hierarchyStatuses(true), doc.mapId);
		for (const parent of parents.filter(binding => binding.status === 'valid')) this.button(navigation, parents.length > 1 ? `Open parent map: ${mapLabel(this.hierarchy.maps.find(map => map.mapId === parent.parentMapId)?.locationPath ?? parent.parentMapId)}` : 'Open parent map', () => { void this.navigateMap(parent, true); }, 'arrow-up');
	}
	private openChildMapAt(hit: string, stack: readonly string[], fallbackId?: string): void {
		// Both sources open the selected overlapping area's child, then the first valid child beneath it.
		const ids = stack.includes(hit) ? [...(stack.includes(this.selected) ? [this.selected] : []), ...stack] : fallbackId ? [fallbackId] : [];
		const child = ids.map(id => this.navigationChildStatus(id)).find(status => status?.status === 'valid');
		if (child) void this.navigateMap(child);
	}
	private async navigateMap(binding: ChildMapStatus, parent = false): Promise<void> {
		const owner = this.owner, generation = this.generation; if (!owner || this.busy) return;
		try {
			const hierarchy = await this.plugin.maps.hierarchyInfo(owner);
			const current = mapNavigationStatuses(hierarchy.maps, owner, path => this.app.vault.getAbstractFileByPath(path) instanceof TFile)
				.find(item => item.parentMapId === binding.parentMapId && item.objectId === binding.objectId && item.childMapId === binding.childMapId);
			if (current?.status !== 'valid') throw new Error(current?.reason ?? 'Map binding changed or is missing. Reload and repair it.');
			const record = owner.kind === 'series' ? this.plugin.settings.series.find(item => item.id === owner.id) : this.plugin.settings.projects.find(item => item.id === owner.id);
			const parentMap = hierarchy.maps.find(map => map.mapId === current.parentMapId);
			for (const path of [current.locationPath, hierarchy.maps.find(map => map.mapId === current.parentMapId)?.locationPath]) {
				const file = path ? this.app.vault.getAbstractFileByPath(path) : null; if (!(file instanceof TFile)) throw new Error('Location Lore is missing.');
				const source = await this.plugin.lorePreparation.readAuthoritative(file);
				if (resolveLoreType(record ?? null, geographyType(source)).status !== 'eligible') throw new Error('Restore the Location semantic type before navigating this binding.');
				const map = hierarchy.maps.find(map => map.locationPath === path);
				if (map?.scale && (map.scale !== 'region' || parentMap?.scale && parentMap.scale !== 'region') && String(readGeographyField(source, 'kind').value).toLowerCase() !== mapLocationKind(map)) throw new Error('Location kind no longer matches its map scale. Review Geography before navigating.');
			}
			const mapId = parent ? current.parentMapId : current.childMapId!;
			await this.plugin.maps.loadRecord(owner, mapId);
			if (generation !== this.generation) return;
			const target = hierarchy.maps.find(map => map.mapId === mapId);
			await this.leaf.setViewState({ type: VIEW_TYPE_MAPS, state: { mapId, ownerId: owner.id, ownerKind: owner.kind, ...(this.atlasReturn ? { atlasReturn: this.atlasReturn } : {}), loadingKind:target?.settlement === 'village' ? 'village' : target?.scale === 'city' ? 'city' : 'landscape' } });
		} catch (error) { if (generation === this.generation) { this.error = error instanceof Error ? error.message : 'Map navigation failed.'; this.render(); } }
	}
	private async childAction(row: MapLocationRow, create: boolean): Promise<void> {
		if (this.imageSnapshot) {
			const expected=this.imageSnapshot,owner=this.owner,generation=this.generation;if(!owner||!row.object||this.busy)return;this.busy=true;
			try {
				const boundary=create?imageAreaChildBoundary(expected.document,row.object.id):null;
				if(!await confirmMapsAction(this.app,create?`Generate ${row.kind} child map`:'Bind existing child map',boundary?`Use this area's exact boundary and calibrated size in a ${boundary.transform.childKm[0].toLocaleString()} × ${boundary.transform.childKm[1].toLocaleString()} km frame. Terrain and geography will be generated independently; none come from the parent image.`:'Bind the existing primary map. Its saved geography stays unchanged.',create?'Generate and bind':'Bind')||generation!==this.generation)return;
				const job=new AbortController();this.job=job;this.jobLabel='area child map';this.render();
				const accepted=await this.plugin.mapsLore.childMap(owner,expected,row.object.id,create,`${expected.document.mapId}:${row.object.id}`,{signal:job.signal,progress:layer=>this.reportGeneration(job,layer)},()=>!this.closed&&generation===this.generation,create?await this.emptyPrimary(owner,row.path):{});
				if(generation===this.generation){this.imageSnapshot=accepted;this.error='';await this.refreshHierarchy();}
			} catch(error){if(generation===this.generation)this.error=error instanceof Error?error.message:'Child action failed.';}
			finally{if(generation===this.generation){this.busy=false;this.job=null;this.jobLabel='';this.render();}}return;
		}
		const expected = this.snapshot, owner = this.owner, generation = this.generation; if (!expected || !owner || !row.object || this.busy) return;
		this.busy = true; let parametersOpened = false;
		try {
			// A Region, Country or Continent child of a V2 administrative area is generated on that area's own ground; say so, with the extent it will have.
			// A City child is anchored on its point: its frame is sized from its population and lies on this map's ground.
			const planned = create && (row.kind === 'Region' || row.kind === 'Country' || row.kind === 'Continent') ? planChildLink(expected.document, row.object.id) : null,
				link = planned?.scale === row.kind.toLowerCase() ? planned : null;
			// A linked child stops this map using its drawing, which is decided here because the child's own parameters come next.
			if (create && (link || row.kind === 'City' || row.kind === 'Village') && expected.document.generator.v2?.influence?.state === 'active' && !await confirmMapsAction(this.app, 'Stop using the influence drawing', `A linked child shares this map’s ground, so this map’s influence drawing will stop being used. It is kept, and its effects on the geography stay. Detach every link and choose Apply to use it again.`, 'Continue')) return;
			// New settlements review their own profile/frame inside the guarded service
			// action, using authoritative population rather than a cached UI reading.
			if (!(create && (row.kind === 'City' || row.kind === 'Village')) && !await confirmMapsAction(this.app, create ? `Generate ${row.kind} child map` : 'Bind existing child map',
				link ? `Generate a ${row.kind} map of ${row.title} on the same ground: ${link.transform.childKm[0].toLocaleString()} × ${link.transform.childKm[1].toLocaleString()} km of this map, with this area as its exact footprint.${expected.document.scale === 'world' ? ' Those are its true kilometres, measured along the parallel through its middle: the atlas draws it wider the nearer a pole it lies, and its map does not.' : ''} Its coast, relief, ranges, rivers and lakes come from this map${link.anchors.some(anchor => anchor.type === HANDED_AREA) ? ', as do the states and provinces on it, with their names' : link.anchors.some(anchor => anchor.attributes?.handed) ? ', as do its roads and named places' : ''}; the child adds finer detail and stays linked. Lore and this map’s geometry are preserved.`
				: create ? `Generate a ${row.kind} map for ${row.title} and bind it to this object. Lore and parent geometry are preserved.` : `Bind ${row.title}’s existing primary map to this object. Any previous child association is replaced; its map file is preserved.`, create ? 'Generate and bind' : 'Bind')) return;
			if (generation !== this.generation) return;
			const job = new AbortController(); this.job = job; this.jobLabel = create ? `${row.kind.toLowerCase()} child map` : ''; this.jobProgress = null; this.render();
			const importImage = async (anchor?: HTMLElement, stillOpen: () => boolean = () => true) => {
				const file = row.path ? this.app.vault.getAbstractFileByPath(row.path) : null;
				if (!(file instanceof TFile)) throw new Error('Location Lore is missing.');
				const imported = await importLocationMapImage(this.plugin, owner, file, () => !this.closed && generation === this.generation && stillOpen(), anchor);
				if (imported) await this.plugin.openMap(imported.document.mapId, owner, row.kind === 'Village' ? 'village' : 'city');
				return !!imported;
			};
			const empty = create ? await this.emptyPrimary(owner, row.path) : {};
			const accepted = await this.plugin.mapsLore.childMap(owner, expected, row.object.id, create, `${expected.document.generator.seed}:${row.object.id}`,
				{ signal: job.signal, progress: layer => this.reportGeneration(job, layer) }, () => generation === this.generation,
				create && row.kind === 'City' ? { ...empty, reviewProfile: request => { parametersOpened = true; return this.reviewCityCreation(this.app, { ...request, importImage }); } } : create && row.kind === 'Village' ? { ...empty, reviewVillageProfile: request => { parametersOpened = true; return editVillageProfile(this.app, { ...request, importImage }); } } : empty).catch(async error => {
				if (parametersOpened || !create || row.kind !== 'City' && row.kind !== 'Village' || generation !== this.generation || this.closed) throw error;
				const file = row.path ? this.app.vault.getAbstractFileByPath(row.path) : null; if (!(file instanceof TFile)) throw error;
				const imported = await reviewIndependentSettlementImage(this.plugin, owner, file, row.kind, error instanceof Error ? error.message : 'Procedural geography is unavailable.', () => !this.closed && generation === this.generation);
				if (imported) await this.plugin.openMap(imported.document.mapId, owner, row.kind === 'Village' ? 'village' : 'city');
				return expected;
			});
			if (generation === this.generation) { reuseRegionV2Presentation(expected.document, accepted.document); this.snapshot = accepted; this.geographyReader = null; this.error = ''; await this.refreshHierarchy(); }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Child action failed.'; }
		finally { if (generation === this.generation) { this.jobLabel = ''; this.jobProgress = null; this.job = null; this.busy = false; this.render(); } }
	}
	/** The empty map a Location already has, for its child map to fill; anything an author made there keeps its refusal. */
	private async emptyPrimary(owner: MapsOwnerScope, path: string | undefined): Promise<{ replaceEmpty?: MapSnapshot }> {
		const primary = path ? await this.plugin.maps.primaryRecord(owner, path) : null;
		return primary && !isImageMap(primary.document) && (isEmptySettlementMap(primary.document) || isEmptyLandscapeMap(primary.document)) ? { replaceEmpty: primary as MapSnapshot } : {};
	}
	/** Explicit Lore Population of the Location this map belongs to, where its note has a valid one. Read, never written. */
	private lorePopulation(doc: MapSnapshot['document']): number | undefined {
		let reading; try { reading = this.plugin.mapsLore.readings(doc.locationPath)?.population; } catch { return undefined; }
		return reading?.state === 'valid' && typeof reading.value === 'number' ? reading.value : undefined;
	}
	/** Whether the City map's accepted statistics still stand, derived once per accepted document and Lore Population. */
	private cityReview(doc: MapSnapshot['document']): SettlementReview {
		const population = this.lorePopulation(doc), held = this.profileReview;
		if (held?.document === doc && held.population === population) return held.review;
		const review = settlementReview(doc, population); this.profileReview = { document: doc, population, review }; return review;
	}
	/** The Map configuration dialog of this map: its recipe, City profile or Village parameters, generation facts and statistics,
	 * opened at `section` (Statistics from details). Its drafts never touch the map. What the author applies is saved through the
	 * ordinary guarded save (a profile or parameters, for the ground and Lore Population as they are when saved), or kept as the
	 * map's pending recipe, which regeneration applies after its own review. Only this map is written: no layer, no Region, no Lore. */
	private async openMapConfiguration(section?: string): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation;
		if (!expected || this.busy || !expected.document.generator.v2 || expected.document.generator.v2.imported) return;
		if (isEmptySettlementMap(expected.document)) return this.generateSettlement();
		// A Region made before its Width and Height were its own is shown with the size its land has.
		const held = expected.document, own = regionSize(held), doc = own && held.generator.v2!.recipe.scale === 'region' && !held.generator.v2!.recipe.size ? { ...held, generator: { ...held.generator, v2: { ...held.generator.v2!, recipe: normalizeRecipe({ ...held.generator.v2!.recipe, size: own }) } } } : held, config = doc.generator.v2!, village = isVillageMap(doc);
		if (village && !owner) return;
		const city = doc.scale === 'city' && !village, population = this.lorePopulation(doc), title = mapLabel(doc.locationPath);
		try {
			const prepared = village && owner ? await this.plugin.mapsLore.prepareVillageParameters(owner, expected, () => generation === this.generation && this.snapshot === expected) : null;
			if (generation !== this.generation || this.snapshot !== expected) return;
			const standalone = config.recipe.scale === 'city' && !!config.recipe.local;
			const outcome = await this.configureMap(this.app, { title, kind: `${standalone ? 'Standalone ' : ''}${village ? 'Village' : doc.scale.charAt(0).toUpperCase() + doc.scale.slice(1)}`, ...(section ? { section } : {}),
				document: doc, recipe: this.recipeDraft ?? config.recipe, linked: !!config.inherited, boundaryOnly: !!config.authoredBoundary, village, ...(doc.scale !== 'city' && landSize(doc) ? { land: landSize(doc)! } : {}), ...(city ? { capabilityInput: cityCapabilityInput(doc) } : {}),
				layers: mapLayerKinds(doc), layerLabel: kind => this.layerLabel(doc, kind),
				...(city ? { city: { title, draft: profileDraft(doc, population), accepted: config.settlement ?? null, review: this.cityReview(doc), environment: cityEnvironment(doc),
					capabilities: (draft: CityProfileDraft) => this.cityGenerationCapability({ ...doc, generator: { ...doc.generator, v2: { ...config, settlement: { ...config.settlement!, ...draft } } } }, true),
					ground: districtBinding(doc), countryside: countrysideSummary(doc), fabric: preparedCityFabricSummary(doc), ...(doc.layers.find(layer => layer.kind === 'urban')?.urban?.development.adaptations ? { adaptations: doc.layers.find(layer => layer.kind === 'urban')!.urban!.development.adaptations! } : {}), ...(population === undefined ? {} : { lorePopulation: population }) } } : {}),
				...(prepared ? { villageRequest: { title, seed: doc.generator.seed, record: prepared.record, document: doc, ...(prepared.lorePopulation === undefined ? {} : { lorePopulation: prepared.lorePopulation }),
					...(prepared.populationWarning ? { populationWarning: prepared.populationWarning } : {}), ...(prepared.parent ? { parent: prepared.parent.document } : {}) } } : {}),
				notes: proposed => this.configurationNotes(doc, proposed), ...(owner ? { placements: this.childPlacements(owner, expected) } : {}),
				...(city ? { regenerationIssue: (proposed: ConfigurationProposal) => { try { return this.cityGenerationCapability({ ...doc, generator: { ...doc.generator, v2: { ...config, recipe: normalizeRecipe(proposed.recipe) } } }, true).issues.join(' '); } catch (error) { return error instanceof Error ? error.message : 'This recipe cannot be generated.'; } } } : {}) });
			if (!outcome || generation !== this.generation) return;
			await this.applyConfiguration(expected, outcome, prepared);
		} catch (error) { if (generation === this.generation) { this.error = error instanceof Error ? error.message : 'Map configuration unavailable.'; this.render(); } }
	}
	/** An empty City or Village map, opened from its Location, given its procedural source: the creation review its Location calls for
	 * (linked on its one Region placement, otherwise standalone), then generation in place, keeping this map's identity. */
	private async generateSettlement(): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation;
		if (!expected || !owner || this.busy || !isEmptySettlementMap(expected.document)) return;
		const active = this.plugin.getMapsOwner(); if (active.status !== 'ready' || JSON.stringify(active.owner) !== JSON.stringify(owner)) { new Notice('Activate this map’s owner before generation.'); return; }
		const file = this.app.vault.getAbstractFileByPath(expected.document.locationPath);
		if (!(file instanceof TFile)) { this.error = 'Location Lore is missing. Restore the note before generating its map.'; this.render(); return; }
		const job = new AbortController(), current = () => !this.closed && generation === this.generation && !job.signal.aborted;
		this.busy = true; this.job = job; this.jobLabel = `${isVillageMap(expected.document) ? 'village' : 'city'} child map`; this.jobProgress = null; this.render();
		try {
			const saved = await generateSettlementMap(this.plugin, owner, file, expected, current, { signal: job.signal, progress: layer => this.reportGeneration(job, layer) });
			if (saved && generation === this.generation) { this.snapshot = saved; this.geographyReader = null; this.recipeDraft = null; this.error = ''; await this.refreshHierarchy(); }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Generation failed; the map is as it was.'; }
		finally { if (generation === this.generation) { this.busy = false; this.job = null; this.jobLabel = ''; this.jobProgress = null; this.render(); } }
	}
	/** Review lines only the view can state for a proposal: what the influence drawing makes of the recipe, and the frame a City profile asks for. */
	private configurationNotes(doc: MapSnapshot['document'], proposed: ConfigurationProposal): string[] {
		const config = doc.generator.v2!, lines: string[] = [];
		let recipe: V2Recipe; try { recipe = normalizeRecipe(proposed.recipe); } catch { return lines; }
		if (config.influence) lines.push(...influenceNotes(config.influence, recipe, !!config.authoredBoundary, DETAIL_SITES[recipe.detail]), ...this.influenceAspectNotesOf(doc, recipe));
		if (doc.scale === 'city' && proposed.city) {
			const population = this.lorePopulation(doc), next = { ...doc, generator: { ...doc.generator, v2: { ...config, settlement: acceptSettlement(proposed.city, cityEnvironment(doc), population) } } };
			const need = settlementFrameNeed(next, population), size = need ? cityFrameKm(need) : null, extent = recipe.extent, km = (value: readonly number[]) => `${value[0]!.toLocaleString()} × ${value[1]!.toLocaleString()} km`;
			if (size && (size[0] !== extent.widthKm || size[1] !== extent.heightKm)) lines.push(`The profile asks for a frame of about ${km(size)}, and this map is ${km([extent.widthKm, extent.heightKm])}. ${config.inherited ? 'Regenerating the whole map applies it: its frame follows the profile.' : sameMapData(extent, config.recipe.extent) ? 'Regenerating offers to resize it.' : 'Width and Height stay as you set them, unless you choose that frame when you regenerate.'}`);
		}
		if (isVillageMap(doc) && proposed.village) {
			const framed = standaloneFrameRecipe({ ...doc, generator: { ...doc.generator, v2: { ...config, village: proposed.village } } }, recipe);
			if (framed) lines.push(`These parameters ask for a frame of about ${frameKm([framed.extent.widthKm, framed.extent.heightKm])}, and this map is ${frameKm([recipe.extent.widthKm, recipe.extent.heightKm])}. ${sameMapData(recipe.extent, config.recipe.extent) ? 'Regenerating offers to resize it.' : 'Width and Height stay as you set them, unless you choose that frame when you regenerate.'}`);
		}
		return lines;
	}
	/** Whether the pending recipe changes anything on this map. */
	private recipeWaits(doc: MapSnapshot['document']): boolean { return !!this.recipeDraft && !!doc.generator.v2 && !sameMapData(this.recipeDraft, doc.generator.v2.recipe); }
	/** Saves what the configuration dialog accepted. A recipe becomes the pending recipe that regeneration applies; a profile or
	 * Village parameters are saved as their own dialogs always saved them; then the regeneration the author chose runs, with its review. */
	private async applyConfiguration(expected: MapSnapshot, outcome: MapConfigurationOutcome, prepared: Awaited<ReturnType<SagaPlugin['mapsLore']['prepareVillageParameters']>> | null): Promise<void> {
		if (this.snapshot !== expected) { new Notice('This map changed while its configuration was open. Review it again; nothing was saved.'); return; }
		const doc = expected.document, generation = this.generation, /* Kept for a map without geography even when nothing differs: a draft is never fitted to the child maps. */ pending = outcome.recipe && (!doc.layers.length || !sameMapData(outcome.recipe, doc.generator.v2!.recipe)) ? outcome.recipe : null;
		const moved = !sameMapData(pending, this.recipeDraft); this.recipeDraft = pending;
		let saved = true;
		if (outcome.city) {
			const accepted = acceptSettlement(outcome.city, cityEnvironment(doc), this.lorePopulation(doc));
			if (!sameMapData(accepted, doc.generator.v2!.settlement)) { await this.save(next => { next.generator.v2!.settlement = accepted; }, expected); saved = !this.error; }
			else if (moved) this.render();
		} else if (outcome.village && prepared) {
			if (!prepared.current() || !prepared.parentCurrent()) throw new Error('Village inputs changed while its configuration was open. Review again; nothing was saved.');
			const accepted = { ...outcome.village, population: villageEffectivePopulation(outcome.village, prepared.lorePopulation) };
			await this.save(next => { next.generator.v2!.village = accepted; applyVillageDetail(next, accepted.detailSalt ?? 0); }, expected, () => prepared.current() && prepared.parentCurrent()); saved = !this.error;
		} else if (moved) this.render();
		if (outcome.regenerate && saved && generation === this.generation && this.snapshot) await this.regenerate(outcome.regenerate, this.snapshot.document.generator.seed);
	}
	/** Assess the exact frame whole generation will request, without accepting or changing it. */
	private cityGenerationCapability(doc: MapSnapshot['document'], resize: boolean) {
		const parent = this.contextParent, held = doc.generator.v2?.inherited, config = doc.generator.v2;
		// A standalone City's whole regeneration replaces its ground: what its recipe asks for is what is known.
		let known = cityCapabilityInput(resize && !held && config?.recipe.scale === 'city' && config.recipe.local ? { generator: doc.generator, layers: [] } : doc);
		if (resize && parent && held) {
			try {
				const frame = cityFrameRequest(parent, doc, this.lorePopulation(doc)), link = planCityLink(parent, held.parentObjectId, { ...frame, surroundings: doc.generator.v2!.recipe.scale === 'city' && doc.generator.v2!.recipe.surroundings });
				if (link) {
					// Accepted local streams remain known on the same physical ground.
					// A different frame or inherited input cannot borrow that evidence.
					const sameGround = JSON.stringify(link.transform) === JSON.stringify(held.transform) && JSON.stringify(link.inherited.anchors) === JSON.stringify(held.anchors);
					known = cityCapabilityInput({ generator: { ...doc.generator, v2: { ...doc.generator.v2!, recipe: link.recipe, inherited: link.inherited } }, layers: sameGround ? doc.layers : [] });
				}
			} catch { /* The current frame remains reviewable while its Region is unavailable. */ }
		}
		return cityCapabilities({ ...known, lakes: doc.generator.v2?.recipe.constraints.lakes.max });
	}
	protected async save(change: (doc: MapSnapshot['document']) => void, expected = this.snapshot, canProceed: () => boolean = () => true, onAccepted?: () => void, routeOperation = false): Promise<void> {
		if (this.pendingRoute && !onAccepted) { new Notice('Finish or cancel the route edit before other changes.'); return; }
		if (!this.snapshot || !this.owner || this.busy) return;
		if (!expected) return;
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || active.owner.id !== this.owner.id || active.owner.kind !== this.owner.kind) { new Notice('Activate this map’s lore owner before editing.'); return; }
		const generation = this.generation; this.busy = true;
		try {
			const proposed = structuredClone(expected.document); change(proposed);
			if (sameMapData(proposed, expected.document)) {
				if (!canProceed() || !this.plugin.maps.isCurrent(expected)) throw new Error('Map changed during review. Reload and review.');
				this.error = ''; if (routeOperation) this.routeError = ''; onAccepted?.(); return;
			}
			// The border of a Region this map was generated around changes only together with that Region's own map (`commitBorder`).
			// Enlarging it is this map's to do: the area's own map takes the added ground with Regenerate border.
			for (const block of expected.document.generator.v2?.protected ?? []) { const was = areaCells(expected.document, block.objectId) ?? [], now = new Set(areaCells(proposed, block.objectId) ?? []);
				if (was.length !== now.size && !(now.size > was.length && was.every(cell => now.has(cell))) || was.some(cell => !now.has(cell)))
				throw new Error(`${expected.document.scale === 'world' ? 'A Continent' : expected.document.scale === 'continent' ? 'A Country or Region' : 'A Region'} that has a map of its own keeps its area on this map: it cannot be unplaced here. Its border is moved with the area tools. Nothing was saved.`); }
			const accepted = await this.plugin.maps.save(this.owner, expected, proposed, () => {
				const now = this.plugin.getMapsOwner(); return canProceed() && generation === this.generation && now.status === 'ready' && JSON.stringify(now.owner) === JSON.stringify(this.owner);
			}); if (generation === this.generation) { reuseRegionV2Presentation(expected.document, accepted.document); this.snapshot = accepted; this.geographyReader = null; this.error = ''; if (routeOperation) this.routeError = ''; onAccepted?.(); }
		} catch (error) { if (generation === this.generation) { const message = error instanceof Error ? error.message : 'Save failed; the last accepted map remains visible.'; if (routeOperation) this.routeError = message; else this.error = message; } }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private button(parent: HTMLElement, text: string, action: () => void, icon?: string, key?: string): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-maps-button', attr: { type: 'button', title: text, 'aria-label': text, 'data-maps-focus': key ?? text } });
		if (icon) { setIcon(button.createSpan('saga-maps-icon'), icon); button.setAttribute('data-maps-icon', icon); }
		button.createSpan({ text }); button.disabled = this.busy; this.listen(button, 'click', action); return button;
	}
	private reportGeneration(job: AbortController, task: string, stages: readonly string[] = []): void {
		if (this.closed || this.job !== job || job.signal.aborted) return;
		this.jobProgress = this.stepProgress(mapGenerationProgress(task, stages));
		this.contentEl.querySelectorAll<HTMLElement>('[data-maps-generation-progress]').forEach(row => paintMapGenerationProgress(row, this.jobProgress!));
	}
	/** Paint feedback on the current map before planning/serialization can occupy the UI thread. Every scale shows it over the map: inside a closed popover it tells no one the map is working. Routes report in their own panel. */
	private showGenerationProgress(): void {
		if (!this.snapshot || !this.job || this.job.signal.aborted || this.jobLabel === 'routes') return;
		const parent = this.contentEl.querySelector<HTMLElement>('.saga-maps-stage') ?? this.contentEl;
		if (!parent.querySelector('[data-city-generation-progress]')) {
			const overlay = parent.createDiv({ cls: 'saga-maps-city-progress', attr: { 'data-city-generation-progress': '' } });
			createMapGenerationProgress(overlay, this.jobProgress ?? mapGenerationProgress(this.jobLabel || this.snapshot.document.scale));
			this.button(overlay, 'Cancel generation', () => this.cancelGeneration(), 'x').disabled = false;
		}
		this.contentEl.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button,input,select').forEach(control => { if (!control.closest('[data-city-generation-progress]') && control.getAttribute('aria-label') !== 'Cancel generation') control.disabled = true; });
		this.contentEl.setAttribute('aria-busy', 'true');
	}
	private async generationPaint(job: AbortController): Promise<void> {
		await new Promise<void>(resolve => {
			const done = () => { window.clearTimeout(timer); job.signal.removeEventListener('abort', done); resolve(); };
			const timer = window.setTimeout(done, 32); job.signal.addEventListener('abort', done, { once: true }); if (job.signal.aborted) done();
		});
	}
	private stepProgress(progress: MapGenerationProgress): MapGenerationProgress {
		const step = this.jobStep; if (!step) return progress; const lead = `Step ${step.index + 1} of ${step.total} · ${step.title} · `;
		return { text: lead + progress.text, fraction: (step.index + (progress.fraction ?? 0)) / step.total, description: lead + progress.description };
	}
	/** One step of the running job that no layer reports: shown and painted before the work that follows can occupy the UI thread. */
	private async showWork(job: AbortController, text: string, fraction: number | null = null): Promise<void> {
		if (this.closed || this.job !== job || job.signal.aborted) return;
		this.jobProgress = this.stepProgress({ text, fraction, description: text });
		const rows = this.contentEl.querySelectorAll<HTMLElement>('[data-maps-generation-progress]');
		if (rows.length) rows.forEach(row => paintMapGenerationProgress(row, this.jobProgress!)); else this.showGenerationProgress();
		await this.generationPaint(job);
	}
	/** Says that a sync is done, and whether the two maps agree now: something kept here by hand can leave the link in review. */
	private async noticeSynced(owner: MapsOwnerScope, parentMapId: string, objectId: string, parentPath: string, childPath: string, up = false): Promise<void> {
		const [here, there] = (up ? [parentPath, childPath] : [childPath, parentPath]).map(mapLabel); let agrees = false;
		try { agrees = (await this.plugin.maps.continuityRead(owner, parentMapId, objectId)).status.state === 'current'; } catch { /* The link's own line says what is wrong. */ }
		new Notice(agrees ? `${here} is up to date with ${there}.` : `${here} took the changes from ${there}. The link still needs review.`);
	}
	private cancelGeneration(): void {
		this.job?.abort(); this.jobProgress = null;
		this.contentEl.querySelectorAll<HTMLElement>('[data-maps-generation-progress]').forEach(row => row.remove());
		this.contentEl.querySelectorAll<HTMLElement>('[data-city-generation-progress]').forEach(row => row.remove());
	}
	private toolbar(): MapsToolbar {
		const bar = new MapsToolbar(this.contentEl, 'Map controls', (parent, text, icon, action, key) => this.iconButton(parent, text, icon, action, key));
		this.cleanup.push({ element: bar.el, remove: () => bar.dispose() }); return bar;
	}
	/** The other sources this map could be made from, only those it can have: ground it shares with another map keeps its source. */
	private mapSources(doc: MapRecord): { label: string; icon: string; key: string; run: () => void }[] {
		const image = isImageMap(doc), related = this.contextParent && !image ? [doc, this.contextParent] : [doc];
		return [
			...(image ? [{ label: 'Generate map instead', icon: 'sparkles', key: 'generate-instead', run: () => { void this.generateInstead(); } }] : []),
			...(!image && !imageConversionRefusal(doc, related) ? [{ label: 'Import image', icon: 'image-plus', key: 'import-image', run: () => { void this.importBackground(); } }] : []),
			...(!azgaarTargetRefusal(doc, related) ? [{ label: 'Import Azgaar map', icon: 'file-input', key: 'import-azgaar', run: () => { void this.importAzgaar(); } }] : []),
			...(this.app.vault.getAbstractFileByPath(doc.locationPath) instanceof TFile ? [{ label: 'Use atlas', icon: 'globe', key: 'use-atlas', run: () => { void this.useAtlasSource(doc); } }] : []),
		];
	}
	/** The end of the first control's menu on every map. */
	private renderSources(menu: { disclosure: HTMLDetailsElement; body: HTMLElement }, doc: MapRecord): void {
		const sources = this.mapSources(doc); if (!sources.length) return;
		menu.body.createDiv({ cls: 'saga-maps-menu-heading', text: 'Use another source' });
		for (const source of sources) this.button(menu.body, source.label, () => { menu.disclosure.open = false; source.run(); }, source.icon, source.key);
	}
	private iconButton(parent: HTMLElement, text: string, icon: string, action: () => void, key?: string): HTMLButtonElement {
		const button = this.button(parent, text, action, icon, key); button.addClass('saga-maps-icon-button'); return button;
	}
	/** Shared disclosures stay in this leaf's DOM; the top layer keeps them clear of toolbar scrolling.
	 * Global dismissal/position listeners exist only while open and belong to the disclosure's cleanup. */
	private popover(parent: HTMLElement, label: string, icon: string, key: string): { disclosure: HTMLDetailsElement; summary: HTMLElement; body: HTMLElement } {
		const disclosure = parent.createEl('details', { cls: 'saga-maps-save-view saga-maps-popover', attr: { 'data-maps-popup': key } });
		const summary = disclosure.createEl('summary', { attr: { title: label, 'aria-label': label, 'aria-expanded': 'false', 'data-maps-focus': key } });
		setIcon(summary.createSpan('saga-maps-icon'), icon); summary.createSpan({ text: label });
		const body = disclosure.createDiv({ cls: 'saga-maps-popup-body', attr: { popover: 'manual', 'aria-label': label } });
		const document = parent.ownerDocument, window = document.defaultView;
		let dismiss: (() => void) | undefined;
		const close = (restoreFocus = false) => { disclosure.open = false; body.hidePopover?.(); summary.setAttribute('aria-expanded', 'false'); dismiss?.(); dismiss = undefined; if (restoreFocus) summary.focus({ preventScroll: true }); };
		const position = () => {
			const anchor = summary.getBoundingClientRect(), leaf = this.contentEl.getBoundingClientRect();
			const left = Math.max(8, leaf.left), right = Math.min(window?.innerWidth ?? leaf.left + leaf.width, leaf.left + leaf.width) - 8;
			const viewportHeight = window?.innerHeight ?? 800;
			body.setCssProps({ '--saga-maps-popup-max-width': `${Math.max(0, right - left)}px`, '--saga-maps-popup-max-height': `${Math.max(80, viewportHeight - 16)}px` });
			const box = body.getBoundingClientRect(), below = anchor.top + anchor.height + 4;
			const above = below + box.height > viewportHeight - 8 && anchor.top > viewportHeight - below;
			body.setCssProps({ '--saga-maps-popup-left': `${Math.max(left, Math.min(anchor.left, right - box.width))}px`, '--saga-maps-popup-top': `${above ? Math.max(8, anchor.top - box.height - 4) : below}px`,
				'--saga-maps-popup-max-height': `${Math.max(80, above ? anchor.top - 12 : viewportHeight - below - 8)}px` });
		};
		this.listen(disclosure, 'toggle', () => {
			if (!disclosure.open) { close(); return; }
			for (const other of Array.from(this.contentEl.querySelectorAll<HTMLDetailsElement>('.saga-maps-popover'))) if (other !== disclosure) other.open = false;
			summary.setAttribute('aria-expanded', 'true'); body.showPopover?.(); position();
			if (dismiss) return;
			const outside = (event: Event) => { if (!disclosure.contains(event.target as Node)) close(); };
			const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); } };
			const focus = (event: Event) => { if (!disclosure.contains(event.target as Node)) close(); };
			document.addEventListener?.('pointerdown', outside, true); document.addEventListener?.('keydown', escape, true); document.addEventListener?.('focusin', focus);
			window?.addEventListener('resize', position); document.addEventListener?.('scroll', position, true);
			dismiss = () => { document.removeEventListener?.('pointerdown', outside, true); document.removeEventListener?.('keydown', escape, true); document.removeEventListener?.('focusin', focus);
				window?.removeEventListener('resize', position); document.removeEventListener?.('scroll', position, true); };
		});
		this.cleanup.push({ element: disclosure, remove: () => close() });
		return { disclosure, summary, body };
	}
	private openLore(path: string): void {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
		else new Notice('The lore binding is unresolved; geometry is preserved.');
	}
	private locationRows(doc: MapRecord, presented = false): MapLocationRow[] {
		const children = this.plugin.mapsLore.children(doc.locationPath, doc.scale === 'country');
		if (presented) this.childrenKey = JSON.stringify(children);
		return mapLocationRows(doc, children, path => ({
			title: this.plugin.loreIndex.get(path)?.title, content: this.plugin.loreIndex.content(path), readings: () => this.plugin.loreIndex.geographyReadings?.(path),
		}), (link, source) => { const path = this.app.metadataCache.getFirstLinkpathDest(link, source)?.path; return path ? mapLabel(path) : undefined; }, isImageMap(doc) ? undefined : id => this.placesOf(doc).title(doc.mapId, id));
	}
	private async removeLocation(row: MapLocationRow): Promise<void> {
		if (this.imageSnapshot) { const expected = this.imageSnapshot, generation = this.generation; if (this.busy || mapObjectRemovalReason(expected.document, row.key)) return;
			if (await confirmMapsAction(this.app, 'Remove Location', `Remove ${row.title} from this map. Lore and image files are preserved.`, 'Remove') && generation === this.generation) await this.saveImageMap(next => { removeMapObject(next, row.key); }, expected); return; }
		const expected = this.snapshot, generation = this.generation; if (!expected || this.busy || this.pendingRoute) return;
		const reason = mapObjectRemovalReason(expected.document, row.key); if (reason) { new Notice(reason); return; }
		const role = areaRole(expected.document, row.key), divided = role === 'administrative' && completeDivision(expected.document);
		const message = `Remove ${row.title} from this map. Lore notes are preserved.${divided ? ' Its land joins an eligible neighbouring area through the existing area rules; that neighbour is pinned. Land without an eligible neighbour remains undivided.' : ''}${routesLayer(expected.document)?.routes?.nodes.some(n => n.objectId === row.key) ? ' Existing routes keep their physical endpoint as a waypoint and retain their IDs and protection.' : ''}`;
		if (!await confirmMapsAction(this.app, 'Remove Location', message, 'Remove') || generation !== this.generation) return;
		await this.save(next => { removeMapObject(next, row.key); }, expected, () => generation === this.generation, () => {
			if (this.selected === row.key) this.selectLocation('', this.presentedRows); this.refreshRouteWarnings(this.snapshot!.document);
		});
	}
	/** Selection only updates selection chrome and details; accepted SVG geometry stays mounted. */
	private selectLocation(key: string, rows: readonly MapLocationRow[]): void {
		if (this.closed) { this.selected = key; return; }
		// While planning, choosing a placed Location (from the table or a pin by keyboard) sets the end being picked.
		if (this.travelPlan) {
			const row = rows.find(item => item.key === key), point = row?.object?.geometry?.type === 'point' ? row.object.geometry.point : null;
			if (row && point) this.travelPlan.pick(this.planEnd(row, point));
			return;
		}
		if (this.pendingRoute && (key !== this.selected || !key)) {
			this.pendingRoute = null; this.contentEl.querySelector('.saga-map-route-draft')?.remove(); this.routePreview = undefined;
		}
		this.selected = key;
		this.selectedRoutes.clear(); this.routeConnectionsOpen = false; this.routeConnectionId = ''; this.routeConnectionNode = ''; this.routeError = '';
		if (this.snapshot && routesLayer(this.snapshot.document)?.routes?.edges.some(e => e.id === key)) this.selectedRoutes.add(key);
		this.syncSelection(rows);
	}
	private selectRoute(key: string, rows: readonly MapLocationRow[], additive = false): void {
		if (!additive) { this.selectLocation(key, rows); return; }
		this.pendingRoute = null; this.routeConnectionsOpen = false; this.routeError = '';
		this.contentEl.querySelector('.saga-map-route-draft')?.remove(); this.routePreview = undefined;
		if (this.selectedRoutes.has(key)) this.selectedRoutes.delete(key); else this.selectedRoutes.add(key);
		this.selected = this.selectedRoutes.has(key) ? key : [...this.selectedRoutes].at(-1) ?? '';
		this.syncSelection(rows);
	}
	private syncSelection(rows: readonly MapLocationRow[]): void {
		this.updateSurfaceDetail?.();
		this.routeHandles?.(); this.timeline.refreshSelection();
		if (!this.selectionElements) {
			this.selectionElements = new Map(); this.selectedElementKeys.clear();
			for (const element of Array.from(this.contentEl.querySelectorAll<HTMLElement | SVGElement>('[data-map-selection]'))) {
				const key = element.getAttribute('data-map-selection') ?? '', elements = this.selectionElements.get(key) ?? [];
				elements.push(element); this.selectionElements.set(key, elements);
				if (element.classList.contains('is-selected') || element.getAttribute('aria-pressed') === 'true') this.selectedElementKeys.add(key);
			}
		}
		const next = new Set([...this.selectedRoutes, ...(this.selected ? [this.selected] : []), ...(this.selected === 'route-ineligible:' ? this.routeReport.map(item => item.objectId) : [])]);
		for (const key of new Set([...this.selectedElementKeys, ...next])) for (const element of this.selectionElements.get(key) ?? []) {
			const selected = this.isMapSelected(key);
			element.classList.toggle('is-selected', selected);
			if ((element.getAttribute('role') === 'button' || element.tagName === 'BUTTON') && element.getAttribute('aria-pressed') !== String(selected)) element.setAttribute('aria-pressed', String(selected));
		}
		this.selectedElementKeys = next;
		const details = this.contentEl.querySelector<HTMLElement>('.saga-maps-details');
		if (this.imageSnapshot) { for(const ink of Array.from(this.contentEl.querySelectorAll<SVGElement>('.saga-map-route-ink[data-map-route]')))ink.toggleClass('is-selected',ink.getAttribute('data-map-route')===this.selected); if (details) this.renderImageDetails(details); return; }
		if (details) this.renderDetails(details, rows.find(row => row.key === this.selected));
		const messages = this.contentEl.querySelector<HTMLElement>('.saga-maps-messages');
		if (messages) { this.renderRouteMessages(messages); this.updateMessageSeverity(); }
	}
	private isMapSelected(key: string): boolean { return this.selectedRoutes.has(key) || key === this.selected || this.selected === 'route-ineligible:' && this.routeReport.some(item => item.objectId === key); }
	private refreshRouteWarnings(doc: MapSnapshot['document']): void {
		if (!this.routeReport.length) return;
		try {
			const ground = routeGround(doc);
			this.routeReport = this.routeReport.flatMap(item => { const object = doc.objects.find(o => o.id === item.objectId); if (object?.geometry?.type !== 'point') return []; const barrier = ground.barrier[ground.locator.at(object.geometry.point)]; return barrier === 2 || barrier === 3 ? [{ ...item, reason: barrier === 2 ? 'on water' : 'outside this map’s land' }] : []; });
		} catch { this.routeReport = this.routeReport.filter(item => doc.objects.some(o => o.id === item.objectId && o.geometry?.type === 'point')); }
		if (!this.routeReport.length && this.selected === 'route-ineligible:') this.selected = '';
	}
	/** The Region maps a Country holds as fixed ground, as the store has them now: what a link is established against. */
	private async regionSnapshots(owner: MapsOwnerScope, doc: MapSnapshot['document']): Promise<Map<string, MapSnapshot>> {
		const ids = new Set((doc.generator.v2?.protected ?? []).map(block => block.childMapId)); if (!ids.size) return new Map();
		return new Map((await this.plugin.maps.documents(owner, ids)).maps.map(map => [map.document.mapId, map]));
	}
	/** The child maps a parent is generated around: those it holds, each as its map is now, and those that exist under its Location and are not placed yet. */
	private async existingChildren(owner: MapsOwnerScope, snapshot: MapSnapshot, input: MapSnapshot['document']) {
		const candidates = await this.plugin.mapsLore.regionMaps(owner, snapshot), ids = new Set([...(input.generator.v2?.protected ?? []).map(block => block.childMapId), ...candidates.map(candidate => candidate.snapshot.document.mapId)]);
		const inventory = await this.plugin.maps.documents(owner, ids), kept = refreshProtection(input, inventory.maps.map(map => map.document)), titles = new Map<string, string>(), held = new Set(kept.map(block => block.childMapId));
		for (const block of kept) titles.set(block.childMapId, mapLabel(inventory.maps.find(map => map.document.mapId === block.childMapId)?.document.locationPath ?? block.objectId));
		const fresh = candidates.filter(candidate => !held.has(candidate.snapshot.document.mapId) && !candidate.snapshot.document.generator.v2?.imported).flatMap(candidate => {
			// A Region map that cannot be projected now (stale layers) is not offered; it can be placed once it is regenerated.
			try { const projection = upwardProjection(candidate.snapshot.document, input.scale === 'world' ? 'world' : input.scale === 'continent' ? 'continent' : 'country'); titles.set(projection.childMapId, candidate.title); return [{ candidate, projection }]; } catch { return []; }
		});
		return { inventory, kept, held, fresh, name: (patch: Pick<Placed, 'childMapId'>) => titles.get(patch.childMapId) ?? patch.childMapId };
	}
	/** What those child maps leave the parameters, by the rules of the placement step (`placementIssues`) but before any place is chosen, and what a new map's climate and cover start from. */
	private async childPlacements(owner: MapsOwnerScope, snapshot: MapSnapshot): Promise<ChildPlacements | null> {
		const doc = snapshot.document, config = doc.generator.v2; if (!config || doc.scale === 'region' || doc.scale === 'city') return null;
		const pending = !!this.recipeDraft, { kept, fresh, name } = await this.existingChildren(owner, snapshot, doc); if (!kept.length && !fresh.length) return null;
		// A pending recipe is what the author already settled on; it is never fitted again.
		const preferences = pending ? null : preferencesAround(doc, fresh.map(({ candidate }) => candidate.snapshot.document));
		return { ...(preferences ? { start: { preferences, from: fresh.map(({ candidate }) => candidate.title) } } : {}), limits: placementLimits(config.recipe, [...kept, ...fresh.map(({ projection }) => projection)].map(patch => ({ patch, title: name(patch) }))), refused: recipe => kept.flatMap(block => unplaceable(recipe, block, name(block))) };
	}
	/** A whole-Country generation is generated around Region maps that existed first: those the Country already holds, each as
	 * its map is now, and those that exist under its Location and are not placed yet. The author sees every one of them in the
	 * Country's own ground before anything is generated and may move any of them: a Region the Country holds starts at its place
	 * (at the same relative place when the Country's size was changed), a new one at a proposed place. Returns the Country as
	 * generation takes it, or null when the author cancels. Nothing is saved. */
	private async planAround(owner: MapsOwnerScope, snapshot: MapSnapshot, input: MapSnapshot['document'], locationInputs: Set<string>, draft: V2Recipe | null = this.recipeDraft, /** A guided update: every child map stays where it lies, and one that is not placed yet is left out. */ asIs = false): Promise<MapSnapshot['document'] | null> {
		const recipe = normalizeRecipe(draft ?? input.generator.v2!.recipe), { inventory, kept, held, fresh, name } = await this.existingChildren(owner, snapshot, input), blocks = new Map<string, Placed>();
		const ground = ownGround(recipe), before = ownGround(input.generator.v2!.recipe);
		// A Country given another size keeps each Region where it lay in proportion, inside the new ground.
		for (const block of kept) blocks.set(block.childMapId, { ...block, offsetKm: carriedOffset(block, before, ground) });
		if (!kept.length && !fresh.length) return input.generator.v2!.protected ? planProtection(input, [], []) : input;
		// On a World a Continent is proposed at the latitude its own climate was made for.
		const proposed = fresh.map(({ candidate, projection }): Omit<Placed, 'offsetKm'> & { latitude?: number } => ({ ...(projection.contract ? { contract: projection.contract } : {}), objectId: `placing-${projection.childMapId}`, childMapId: projection.childMapId, childKm: projection.childKm, footprint: projection.footprint, anchors: projection.anchors,
			...(input.scale === 'world' && candidate.snapshot.document.generator.v2 ? { latitude: continentLatitude(candidate.snapshot.document.generator.v2.recipe)(.5) } : {}) }));
		const offsets = proposeOffsets(recipe, [...blocks.values()], proposed);
		proposed.forEach((item, k) => blocks.set(item.childMapId, { ...item, offsetKm: offsets[k]! }));
		const refused = asIs ? placementIssues(recipe, [...blocks.values()].filter(block => held.has(block.childMapId)), name) : []; if (refused.length) throw new Error(`${refused.join(' ')} Regenerate this map to place its child maps again.`);
		const seas = seaChoices(recipe, !!input.generator.v2?.inherited);
		const chosen = asIs ? [...blocks.values()].filter(block => held.has(block.childMapId)).map(block => ({ id: block.childMapId, offsetKm: block.offsetKm, ...(block.sea ? { sea: block.sea } : {}) })) : await this.placeRegions(this.app, { country: mapLabel(input.locationPath), ...(input.scale === 'continent' ? { scale: 'continent' as const } : input.scale === 'world' ? { scale: 'world' as const, frame: (childKm: [number, number], offsetYKm: number) => worldFrameKm(ground, childKm, offsetYKm) } : {}), groundKm: ground,
			items: [...blocks.values()].map(patch => ({ id: patch.childMapId, title: name(patch), childKm: patch.childKm, outline: geometryPath({ type: 'multipolygon', polygons: patch.footprint }), offsetKm: patch.offsetKm, ...(held.has(patch.childMapId) ? { held: true } : {}), ...(patchHasSea(patch) ? { coast: true } : {}), ...(patch.sea ? { sea: patch.sea } : seas.includes('lake') && !held.has(patch.childMapId) && patchOnLake(patch) ? { sea: 'lake' as const } : {}) })),
			seas, landlocked: recipe.constraints.landform === 'landlocked',
			issues: placed => placementIssues(recipe, placed.map(item => ({ ...blocks.get(item.id)!, offsetKm: item.offsetKm, sea: item.sea })), name) });
		if (!chosen) return null;
		const placed = (id: string) => chosen.find(item => item.id === id), place = (id: string) => placed(id)?.offsetKm;
		// Each placed map is linked by this generation, so its own drawing stops being used.
		const drawn = fresh.filter(({ candidate, projection }) => place(projection.childMapId) && candidate.snapshot.document.generator.v2?.influence?.state === 'active').map(({ candidate }) => candidate.title);
		if (drawn.length && !await confirmMapsAction(this.app, 'Stop using influence drawings', `${drawn.join(', ')} ${drawn.length === 1 ? 'has an influence drawing' : 'have influence drawings'} that will stop being used once linked here. Each is kept, and its effects on the geography stay. Detach the link and choose Apply to use it again.`, 'Continue')) return null;
		const placements = fresh.flatMap(({ candidate, projection }): Placement[] => { const offsetKm = place(projection.childMapId); const sea = placed(projection.childMapId)?.sea; return offsetKm ? [{ child: candidate.snapshot.document, offsetKm, ...(sea ? { sea } : {}) }] : []; });
		// The plan is laid out for the recipe the generation will use, so a city stands where its Region will lie.
		const planned = planProtection(input, kept.map(({ sea: _before, ...block }) => { const now = placed(block.childMapId), sea = now ? now.sea : _before; return { ...block, offsetKm: now?.offsetKm ?? block.offsetKm, ...(sea ? { sea } : {}) }; }), placements);
		const fitDefaults = !draft && !input.layers.length;
		if (fitDefaults) recipe.preferences = planned.generator.v2!.recipe.preferences;
		planned.generator.v2!.recipe = recipe;
		const city = (path: string) => { try { return readGeographyField(this.plugin.loreIndex.content(path) ?? '', 'kind').value === 'City'; } catch { return false; } };
		// Across a World only a Continent's great cities are seen: a linked city the Continent's own map ranks first.
		const cities = projectCities(planned, inventory.maps.map(map => map.document), object => (input.scale !== 'world' || object.importance === 1) && (object.kind === 'city' || !!object.lorePath && city(object.lorePath)), object => object.lorePath ? this.routeLore(object.lorePath)?.population : undefined, id => locationInputs.add(id));
		cities.generator.v2!.recipe = fitDefaults ? { ...input.generator.v2!.recipe, preferences: recipe.preferences } : input.generator.v2!.recipe; return cities;
	}
	/** Saves a generated or re-fitted map. A Country that holds Region maps as fixed ground establishes or renews their links
	 * in the same transaction: the Region maps take their copy of what the Country hands down, and nothing else of them changes. */
	private async commitAround(owner: MapsOwnerScope, expected: MapSnapshot, proposed: MapSnapshot['document'], regions: Map<string, MapSnapshot>, canProceed: () => boolean, upgradeV2 = false, rebase = false): Promise<MapSnapshot> {
		const connected = connectedLocationIds(expected.document);
		if (!upgradeV2 && !rebase && (JSON.stringify(routesLayer(expected.document)?.routes) !== JSON.stringify(routesLayer(proposed)?.routes) || expected.document.objects.some(o => connected.has(o.id) && JSON.stringify(o.geometry) !== JSON.stringify(proposed.objects.find(p => p.id === o.id)?.geometry)))) return this.plugin.maps.save(owner, expected, proposed, canProceed);
		const links = proposed.generator.v2?.protected?.length ? planProtectedLinks(proposed, [...regions.values()].map(region => region.document), undefined, upgradeV2 || rebase ? undefined : awaitsBorder(expected.document)) : null;
		if (!links) return upgradeV2 ? this.plugin.maps.upgradeRegionV2(owner, expected, proposed, canProceed) : this.plugin.maps.save(owner, expected, proposed, canProceed);
		const guard = await this.plugin.mapsLore.adoptionGuard(owner, proposed.locationPath, links.children.map(child => child.locationPath));
		return this.plugin.maps.adoptChildren(owner, expected, proposed, links.children.map(child => ({ expected: regions.get(child.mapId)!, proposed: child })), links.link, () => canProceed() && guard(), upgradeV2);
	}
	private async regenerate(/** The whole map, one layer, or every stale layer as it is. */ mode: 'region' | 'stale' | MapLayerKind, seed: string, upgradeV2 = false,
		/** The explicit link actions: the same whole-map regeneration, asked for by what it does to the link, and refused when it would not do that. */ intent?: 'sync' | 'take' | 'resize',
		/** For `resize`: the reviewed settlement frame. */ frame?: CityFrameSuggestion, /** The author already agreed to this resize in another dialog. */ confirmed = false,
		villageReview?: { record: VillageRecord; current: () => boolean; parent: MapSnapshot }): Promise<void> {
		if (this.pendingRoute || this.pendingInfluence) { new Notice('Finish or cancel the current edit before generation.'); return; }
		if (mode === 'region' && !upgradeV2 && !intent && this.snapshot && isEmptySettlementMap(this.snapshot.document)) return this.generateSettlement();
		// Streets asked for after the profile changed, on a frame that profile no longer asks for: laid out there they would be squeezed in or
		// lost in it. The author chooses between the whole map on the profile's frame and the streets alone, before anything else is asked.
		if ((mode === 'urban' || mode === 'stale') && !intent && !this.busy) {
			const choice = await this.streetsFrameChoice(); if (choice === null) return;
			if (choice) return this.regenerate('region', seed, false, 'resize', choice, true);
		}
		const snapshot = this.snapshot, owner = this.owner, generation = this.generation;
		if (!snapshot || !owner || this.busy) return;
		if (snapshot.document.generator.v2?.imported) { this.error = IMPORTED_REFUSAL; this.render(); return; }
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || JSON.stringify(active.owner) !== JSON.stringify(owner)) { new Notice('Activate this map’s owner before generation.'); return; }
		this.busy = true;
		const job = new AbortController(); this.job?.abort(); this.job = job; this.jobLabel = mode === 'routes' ? 'routes' : '';
		this.jobProgress = intent ? { text: 'Comparing both maps…', fraction: null, description: 'Reading both maps and what changed' } : { text: 'Reviewing generation…', fraction: null, description: 'Reading the map and preparing generation review' };
		this.showGenerationProgress();
		try { await this.regenerateMap(job, owner, snapshot, mode, seed, upgradeV2, intent, frame, confirmed, villageReview); }
		catch (error) { if (generation === this.generation) { const message = error instanceof Error ? error.message : 'Generation failed; no result accepted.'; if (mode === 'routes') this.routeError = message; this.error = message; } }
		finally { if (generation === this.generation) { this.job = null; this.jobLabel = ''; this.jobProgress = null; this.busy = false; this.render(); } }
	}
	/** The regeneration itself: review, generation and the guarded save. The caller holds the busy state and the job, and shows a refusal. */
	private async regenerateMap(job: AbortController, owner: MapsOwnerScope, snapshot: MapSnapshot, mode: 'region' | 'stale' | MapLayerKind, seed: string, upgradeV2: boolean, intent: 'sync' | 'take' | 'resize' | undefined, frame: CityFrameSuggestion | undefined, confirmed: boolean,
		villageReview: { record: VillageRecord; current: () => boolean; parent: MapSnapshot } | undefined, /** One step of a guided update, already reviewed there: nothing is asked, this leaf's drafts are left alone and the caller takes up the result. `lost` placements were disclosed. */ guided?: { lost: number }): Promise<void> {
		const generation = this.generation, active = this.plugin.getMapsOwner(), draft = guided ? null : this.recipeDraft;
		if (villageReview && !villageReview.current()) throw new Error('Village review inputs changed. Nothing was saved.');
		if (snapshot.document.generator.v2?.influence?.state === 'active') { const refusal = await this.plugin.maps.influenceAccess(owner, snapshot); if (refusal) throw new Error(refusal); }
		const villageInputs=isVillageMap(snapshot.document)?await this.plugin.mapsLore.prepareVillageParameters(owner,snapshot,()=>!job.signal.aborted&&generation===this.generation):null;
		if(villageInputs&&(!villageInputs.current()||!villageInputs.parentCurrent()))throw new Error('Village parameters changed before generation.');
		await this.generationPaint(job);
		if (generation !== this.generation) return;
		// Cancelled during the paint opportunity reads the same as cancelled during generation.
		if (job.signal.aborted) throw new Error('Generation cancelled. No output was committed.');
		let input = upgradeV2 ? v2Proposal(snapshot.document, draft ?? undefined) : snapshot.document;
		if(villageInputs)input={...input,generator:{...input.generator,v2:{...input.generator.v2!,village:villageInputs.record}}};
		// A linked child whose parent area changed takes the area as it is now when the whole map is regenerated: footprint,
		// extent and inherited features. A layer reroll keeps the geography the map was given.
		const held = mode === 'region' || mode === 'village' && villageInputs ? snapshot.document.generator.v2?.inherited : undefined, parent = held ? await this.plugin.maps.load(owner, held.parentMapId).catch(() => null) : null;
		if (villageReview && (!parent || parent.path !== villageReview.parent.path || parent.content !== villageReview.parent.content)) throw new Error('The Region changed after Village frame review. Nothing was saved.');
		// Resize frame is that same plan on another frame: it refuses, rather than unplaces, what the new frame cannot hold.
		if (intent === 'resize' && (!parent || !frame)) throw new Error('The Region map this City map is linked to could not be read. Nothing was changed.');
		// A linked City map regenerated as a whole takes the frame its accepted profile asks for now: the frame follows the City and is
		// never left for the author to resize afterwards. A frame that cannot be taken refuses the operation before any map is saved.
		let sync: ChildSync | null = null, reframed = intent === 'resize';
		if (parent && intent === 'resize') sync = isVillageMap(snapshot.document) ? planVillageResize(parent.document, snapshot.document, villageInputs?.record ?? villageReview?.record ?? snapshot.document.generator.v2!.village!, frame) : planCityResize(parent.document, snapshot.document, frame!, this.lorePopulation(snapshot.document));
		// Accepted Village parameters authorize their frame. A Village-layer request
		// becomes whole-map generation when its physical frame must change.
		else if(parent&&!intent&&isVillageMap(input)&&villageInputs){const asked=villageReviewedFrame(parent.document,input,villageInputs.record);if(!cityFrameCurrent(snapshot.document,asked)){sync=planVillageResize(parent.document,snapshot.document,villageInputs.record,asked);frame=asked;reframed=true;intent='resize';mode='region';}}
		else if (parent && (!intent || intent === 'sync') && snapshot.document.scale === 'city' && !isVillageMap(snapshot.document) && !upgradeV2) {
			const asked = cityFrameRequest(parent.document, snapshot.document, this.lorePopulation(snapshot.document));
			if (!cityFramePositionCurrent(parent.document, snapshot.document, asked)) { sync = planCityResize(parent.document, snapshot.document, asked, this.lorePopulation(snapshot.document), false); reframed = true; }
		}
		if (mode === 'region' && parent && !sync) sync = planChildSync(parent.document, input, this.lorePopulation(snapshot.document));
		const straight = mode === 'region' && parent ? borderBoundPlaces(parent.document, snapshot.document).map(place => place.name ?? (place.lorePath ? place.lorePath.replace(/^.*\//u, '').replace(/\.md$/u, '') : 'an unnamed place')) : [];
		if (sync) input = sync.input;
		if (intent === 'sync' && !sync) throw new Error('There is nothing to take from the parent map: this map already agrees with its parent area, or that area has no footprint now. Nothing was changed.');
		if (generation !== this.generation) return;
		// A Country generated as a whole is generated around the Region maps that existed first; the author places new ones before anything is generated.
		const locationInputs = new Set<string>();
		const around = mode === 'region' && (input.generator.id === 'country-v2' || input.generator.id === 'continent-v2' || input.generator.id === 'world-v2') ? await this.planAround(owner, snapshot, input, locationInputs, draft, !!guided) : input;
		if (!around || generation !== this.generation) return;
		input = around; const protectedCount = input.generator.v2?.protected?.length ?? 0, regions = protectedCount ? await this.regionSnapshots(owner, input) : new Map<string, MapSnapshot>();
		if (intent === 'take' && !protectedCount) throw new Error('This map holds no child map it was generated around. Nothing was changed.');
		if (generation !== this.generation) return;
		if (mode === 'subdivisions' && input.generator.v2 && !areasLayer(input) && !divisionCount(draft ?? input.generator.v2.recipe)) { new Notice('Set a number of divisions under Configure → Counts & routes first, or draw an area yourself.'); return; }
		const v2 = !!input.generator.v2;
		const behindTimes = mode === 'stale' ? updatableLayers(input) : [];
		if (mode === 'stale' && !behindTimes.length) { new Notice('No layer needs an update.'); return; }
		// Taking what changed on the other map is no wish for another map: the seed stays. Only a plain regeneration of an unlocked map picks a new one.
		const request = { requested: mode === 'region' ? mapLayerKinds(input) : mode === 'stale' ? behindTimes : [mode], seed: v2 && mode !== 'stale' && intent !== 'sync' && intent !== 'take' ? undefined : mode === 'region' && !v2 ? seed : snapshot.document.generator.seed,
			// Generate locations applies the drafted counts and their policy, leaving physical controls alone.
			...(v2 && mode !== 'stale' ? mode === 'region' ? { recipe: sync ? { ...(draft ?? input.generator.v2!.recipe), extent: input.generator.v2!.recipe.extent, ...(villageReview ? { surroundings: villageReview.record.profile.countryside !== 'near' } : {}) } : draft ?? input.generator.v2!.recipe } : {
				// A City's streets and districts that do not exist yet, or are stale after an accepted profile, are generated for the settlement
				// as it is, with the salt they have: that applies the profile and is no reroll. Current ones are rerolled like any layer.
				...(mode === 'urban' && (!input.layers.some(layer => layer.kind === 'urban') || staleLayers(input).includes('urban')) ? {} : { reroll: mode as V2Layer }),
				...(mode === 'settlements' && this.recipeDraft?.locations ? { recipe: { ...input.generator.v2!.recipe, locations: this.recipeDraft.locations,
					...(['region', 'country'].includes(input.scale) ? { settlementCounts: this.recipeDraft.settlementCounts } : {}) } } : {}),
				// Generate routes applies the drafted density; a map that has never asked for routes starts at Normal.
				...(mode === 'routes' ? { recipe: { ...input.generator.v2!.recipe, routes: (this.recipeDraft?.scale === 'region' || this.recipeDraft?.scale === 'country' ? this.recipeDraft.routes : undefined) ?? (routeDensity(input.generator.v2!.recipe) === 'none' && !routesLayer(input)?.generatedWith ? 'normal' : routeDensity(input.generator.v2!.recipe)) } as V2Recipe } : {}),
				...(mode === 'subdivisions' && this.recipeDraft ? { recipe: { ...input.generator.v2!.recipe, divisions: this.recipeDraft.divisions, ...(this.recipeDraft.scale === 'continent' ? { regions: this.recipeDraft.regions } : {}) } as V2Recipe } : {}) } : {}),
			...(mode === 'region' && !v2 && snapshot.document.scale !== 'region' && this.settingsDraft ? { settings: this.settingsDraft } : {}) };
		// A standalone settlement whose accepted profile or parameters ask for another frame can have it from this same review: that is the whole map again, on ground of its own.
		const framed = intent || guided || upgradeV2 ? null : this.standaloneFrame(input, mode === 'stale' ? behindTimes : [mode], draft); let wholeSeed: string | undefined;
		const framedPlan = (on: Readonly<Record<string, boolean>>) => { const next = planRegeneration(input, { requested: mapLayerKinds(input), recipe: framed!.recipe, seed: mode === 'region' ? request.seed : wholeSeed, placements: on.clear ? 'reset' : 'preserve' }); wholeSeed ??= next.seed; return next; };
		const doc = snapshot.document, title = mapLabel(doc.locationPath), label = (kind: string) => this.layerLabel(input, kind), planFor = (on: Readonly<Record<string, boolean>>) => on.frame && framed ? framedPlan(on) : planRegeneration(input, { ...request, crossScaleLocations: on.move ? 'randomize' : 'keep', includeAffected: mode === 'stale' || !!on.related, placements: on.clear ? 'reset' : 'preserve' });
		let plan = planFor({}), moves = false; request.seed = plan.seed;
		if (guided && lostPlaces(doc, sync) > guided.lost) throw new Error(`${lostLine(lostPlaces(doc, sync))} Use Sync from parent on ${title} to review that. Nothing was saved.`);
		// Accepted Village parameters or an explicit City frame choice authorize a resize without asking again.
		if (doc.layers.length && !guided && !(intent === 'resize' && sync && (confirmed || isVillageMap(doc)))) {
			const aroundIds = new Set(input.generator.v2?.protected?.map(block => block.childMapId)), linkedChildren = doc.childMaps.filter(binding => binding.childMapId && binding.continuity?.mode === 'linked' && !aroundIds.has(binding.childMapId))
				.map(binding => mapLabel(this.hierarchy.maps.find(map => map.mapId === binding.childMapId)?.locationPath ?? doc.objects.find(object => object.id === binding.objectId)?.lorePath ?? 'A child map'));
			const above = parent?.document ?? this.contextParent, aboveTitle = above ? mapLabel(above.locationPath) : undefined, aroundThis = !!above?.generator.v2?.protected?.some(block => block.childMapId === doc.mapId), connected = connectedLocationIds(input);
			const loseable = plan.destructive ? clearable(plan, planFor({ clear: true })) : 0, clear: ReviewCheck[] = plan.destructive ? [{ key: 'clear', label: clearLabel(loseable) }] : [];
			const frameCheck: ReviewCheck[] = framed ? [{ key: 'frame', on: !framed.own, label: `Resize the frame to ${frameKm(framed.to)}, which the ${isVillageMap(input) ? 'Village parameters ask' : 'City profile asks'} for${mode === 'region' ? '' : ', and regenerate the whole map'}.` }] : [];
			const framedReview = (on: Readonly<Record<string, boolean>>) => { const next = planFor(on); return wholeReview({ kind: 'regenerate', doc, plan: next, ...(on.clear ? { cleared: clearable(planFor({ frame: true }), next) } : {}), title, around: [], sync: null, reframed: true, frame: framed!, straight: [], behind: linkedChildren, parentBehind: false, shared: connected.size > 0, notes: [], draft: !!draft }); };
			let review: MapsReview;
			if (intent === 'resize' && sync) { const text = resizeReview(sync), blocked = plan.blocked; review = { title: 'Resize frame', accept: 'Resize frame', describe: () => ({ ...text, blocked }) }; }
			else if (mode === 'region') {
				const kind = intent === 'sync' || intent === 'take' ? intent : 'regenerate' as const, aroundTitles = [...regions.values()].map(region => mapLabel(region.document.locationPath)), change = sync, frameFollows = reframed;
				review = { title: kind === 'sync' ? 'Sync from parent' : kind === 'take' ? 'Take child’s changes' : `Regenerate ${title}`, accept: kind === 'sync' ? 'Sync from parent' : kind === 'take' ? 'Take child’s changes' : 'Regenerate', checks: [...frameCheck, ...clear],
					describe: on => { if (on.frame) return framedReview(on); const next = on.clear ? planFor(on) : plan; return wholeReview({ kind, doc, plan: next, ...(on.clear ? { cleared: loseable } : {}), title, parent: aboveTitle, around: protectedCount && !aroundTitles.length ? ['its child maps'] : aroundTitles, sync: change, reframed: frameFollows, straight,
						behind: linkedChildren, parentBehind: aroundThis, shared: connected.size > 0, notes: [...(framed ? [framed.gap] : []), ...this.influenceNotesOf(input), ...this.influenceAspectNotesOf(doc, next.v2?.recipe)], draft: v2 && this.recipeWaits(doc) }); } };
			} else {
				const all = planFor({ related: true }), extra = all.regenerated.filter(kind => !plan.regenerated.includes(kind)), follow = extra.filter(kind => plan.affected.includes(kind)), need = extra.filter(kind => !plan.affected.includes(kind)), was = new Set(staleLayers(doc));
				const movable = mode === 'settlements' ? doc.objects.filter(object => connected.has(object.id) && object.placementState !== 'pinned' && object.origin !== 'authored').length : 0;
				const applied = mode === 'urban' && !('reroll' in request), frameNote = framed?.gap ?? (mode === 'urban' ? this.cityFrameNotice(doc) : '');
				review = { title: mode === 'stale' ? 'Update stale layers' : `Regenerate ${label(mode)}`, accept: mode === 'stale' ? 'Update' : 'Regenerate', checks: [...frameCheck,
					...(mode !== 'stale' && extra.length ? [{ key: 'related', on: true, label: `Also regenerate what ${[...(need.length ? ['it needs'] : []), ...(follow.length ? ['depends on it'] : [])].join(' and what ')}: ${extra.map(label).join(', ')}.${follow.length ? ` Otherwise ${extra.length === 1 ? 'it becomes' : 'they become'} stale.` : ''}` }] : []),
					...(movable ? [{ key: 'move', label: `Also move the ${movable === 1 ? 'place' : `${movable} places`} shared with other maps. ${movable === 1 ? 'It moves' : 'They move'} there too. Pinned places stay.` }] : []), ...clear],
					describe: on => { if (on.frame) return framedReview(on); const next = planFor(on), ground = next.regenerated.some(kind => kind !== 'routes'); return layerReview({ layer: mode === 'stale' ? null : label(mode), applied, plan: next, also: next.regenerated.filter(kind => mode === 'stale' || kind !== mode).map(label), stale: next.staleReview.filter(kind => !was.has(kind)).map(label), routes: mode === 'routes' && next.regenerated.length === 1, moved: on.move ? movable : 0, shared: movable > 0,
						behind: ground ? linkedChildren : [], ...(on.clear ? { cleared: loseable } : {}), notes: [...(ground && aroundThis && aboveTitle ? [`${aboveTitle} may need Take child’s changes.`] : []), ...(frameNote ? [frameNote] : [])] }); } };
			}
			const chosen = await reviewMapsAction(this.app, review); if (!chosen) return;
			moves = !!chosen.move; plan = planFor(chosen);
			if (chosen.frame && framed) mode = 'region';
		}
		if (plan.blocked.length) throw new Error(plan.blocked.join(' '));
		if (generation !== this.generation || !this.plugin.maps.isCurrent(snapshot)) throw new Error('Map changed during regeneration review. Reload and review.');
		if (job.signal.aborted) return;
		if (!guided) { this.jobProgress = null; this.render(); }
		let report: RouteDiagnostics['skipped'] = [];
		const stages = plan.regenerated.filter(layer => !(routesSupported(input) && plan.placements === 'reset' && layer === 'routes'));
		const locationPlacement = moves ? await this.plugin.maps.locationPlacement(owner, snapshot) : undefined;
		const options: GenerationOptions = { signal: job.signal, locationInputs, locationPosition: locationPlacement?.accepts, locationMovable: locationPlacement?.movable, progress: layer => this.reportGeneration(job, layer, stages),
			routes: { lore: path => this.routeLore(path), report: diagnostics => { report = diagnostics.skipped.filter(item => item.reason === 'on water' || item.reason === 'outside this map’s land'); } } };
		// A Village is laid out on its frame as it is; City founding measurement does not apply to it.
		const generated = mode === 'region' && parent && input.scale === 'city' && input.generator.v2?.inherited && !isVillageMap(input)
			? await generateFramedCity(input, plan, options, frame => {
				if (cityFramePositionCurrent(parent.document, snapshot.document, frame) && continuityStatus(parent.document, snapshot.document.generator.v2!.inherited!.parentObjectId, snapshot.document).state === 'current') {
					// The preflight returned to the accepted frame. Regenerate
					// there directly, preserving exact placement coordinates; a link of
					// an earlier contract is still renewed, on that same frame.
					const renewal = planChildSync(parent.document, snapshot.document, this.lorePopulation(snapshot.document)), source = renewal?.input ?? snapshot.document; sync = renewal; reframed = false;
					return { ...source, generator: { ...source.generator, v2: { ...source.generator.v2!, settlement: input.generator.v2!.settlement } } };
				}
				const next = planCityResize(parent.document, snapshot.document, frame, this.lorePopulation(snapshot.document));
				sync = next; reframed = true; return next.input;
			}) : mode === 'region' && standaloneSettlement(input) && !sameMapData(plan.v2!.recipe.extent, input.generator.v2!.recipe.extent) ? await generateResizedSettlement(input, plan, options, this.lorePopulation(doc)) : await generateMap(input, plan, options);
		const result = sync ? finishChildSync(generated, sync) : generated;
		if (mode === 'subdivisions') this.showAreas(result);
		const current = () => !job.signal.aborted && generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active) && (!villageReview || villageReview.current()) && (!villageInputs || villageInputs.current());
		if (this.job === job && !job.signal.aborted) {
			await this.showWork(job, sync && parent || intent === 'take' ? 'Saving both maps…' : 'Saving map…', stages.length / (stages.length + 1));
		}
		// Child and parent record are one guarded transaction; neither is written if the parent changed meanwhile.
		let accepted = sync && parent ? (await this.plugin.maps.syncChild(owner, parent, snapshot, result, sync.link, current)).child : await this.commitAround(owner, snapshot, result, regions, current, upgradeV2, mode === 'region' && protectedCount > 0);
		// A renewed map generated around maps of its own renews their links as its ordinary regeneration does, in the same guarded way.
		if (sync?.renewal && protectedCount) { if (!guided) this.snapshot = accepted; accepted = await this.commitAround(owner, accepted, accepted.document, regions, current, false, true); }
		if (generation === this.generation && !guided) { this.snapshot = accepted; this.geographyReader = null; this.routeReport = report; this.routeError = ''; if (plan.placements === 'reset') this.selectLocation('', this.presentedRows); if (mode === 'region') { this.seedDraft = null; this.settingsDraft = null; this.recipeDraft = null; } this.error = '';
			if (reframed && sync) new Notice(`Frame resized to ${sync.transform.childKm[0].toLocaleString()} × ${sync.transform.childKm[1].toLocaleString()} km.`);
			else if (mode === 'region' && standaloneSettlement(input) && !sameMapData(plan.v2!.recipe.extent, doc.generator.v2!.recipe.extent)) new Notice(`Frame resized to ${frameKm([plan.v2!.recipe.extent.widthKm, plan.v2!.recipe.extent.heightKm])}.`);
			// Only a sync the author asked for is reported as one.
			else if (intent === 'sync' && held && parent) void this.noticeSynced(owner, held.parentMapId, held.parentObjectId, parent.document.locationPath, accepted.document.locationPath);
			else if (intent === 'take') { const block = accepted.document.generator.v2?.protected ?? []; if (block.length === 1) void this.noticeSynced(owner, accepted.document.mapId, block[0]!.objectId, accepted.document.locationPath, regions.get(block[0]!.childMapId)?.document.locationPath ?? 'its child map', true); else new Notice(`${mapLabel(accepted.document.locationPath)} took the changes of its child maps.`); } }
	}
	/** A linked Location's semantic Kind and Population, read from its Lore for route demand and cross-scale settlement selection. */
	private routeLore(path: string): { kind?: string; population?: number } | undefined {
		const content = this.plugin.loreIndex.content(path); if (content === undefined) return undefined;
		try { const kind = readGeographyField(content, 'kind'), population = readGeographyField(content, 'population');
			return { ...(kind.state === 'valid' && typeof kind.value === 'string' ? { kind: kind.value } : {}), ...(population.state === 'valid' && typeof population.value === 'number' ? { population: population.value } : {}) }; } catch { return undefined; }
	}
	/** Settles the note of a place that several maps show, before anything is saved. Another note is never replaced without this choice, and a map that cannot take the note stops it with the reason. Null: cancelled. */
	private async agreeNote(owner: MapsOwnerScope, expected: MapRecordSnapshot, objectId: string | undefined, path: string): Promise<{ path: string; replaces: Map<string, string>; maps: string[] } | null> {
		const object = expected.document.objects.find(item => item.id === objectId); if (!object || isImageMap(expected.document)) return { path, replaces: new Map(), maps: [] };
		let review = await this.plugin.mapsLore.reviewNote(owner, expected, object.id, path);
		const titled = (value: string) => this.plugin.loreIndex.get(value)?.title ?? mapLabel(value), held = [...new Set(review.flatMap(place => place.lorePath && place.lorePath !== path ? [place.lorePath] : []))];
		if (held.length) {
			const reviews = new Map([[path, review]]); for (const other of held) reviews.set(other, await this.plugin.mapsLore.reviewNote(owner, expected, object.id, other));
			const chosen = await chooseMapsAction(this.app, 'One place, different notes', 'These maps show the same place, but not with the same note:\n\nChoose the note it has on every one of them. The other note is kept and only loses this link.',
				[...reviews].map(([value, places]) => ({ value, label: `Use “${titled(value)}”`, disabledReason: [...new Set(places.flatMap(place => place.refusal ? [place.refusal] : []))].join(' ') || undefined })),
				review.map(place => `${mapLabel(place.locationPath)}: ${place.lorePath ? titled(place.lorePath) : 'no note'}`));
			if (!chosen) return null; path = chosen; review = reviews.get(chosen)!;
		}
		const refusals = [...new Set(review.flatMap(place => place.refusal ? [place.refusal] : []))]; if (refusals.length) throw new Error(`${refusals.join(' ')} Nothing was changed.`);
		return { path, replaces: new Map(review.flatMap(place => place.lorePath && place.lorePath !== path ? [[placeKey(place), place.lorePath] as const] : [])), maps: review.slice(1).map(place => mapLabel(place.locationPath)) };
	}
	private async place(path: string, point: MapPoint, state: 'pinned' | 'generated', objectId?: string, expected: MapRecordSnapshot | null = this.imageSnapshot ?? this.snapshot): Promise<void> {
		const owner = this.owner, generation = this.generation;
		if (!expected || !owner || this.busy) return;
		this.busy = true;
		try {
			const linking = expected.document.objects.some(item => item.id === objectId && item.lorePath !== path), agreed = linking ? await this.agreeNote(owner, expected, objectId, path) : null;
			if (linking && !agreed || generation !== this.generation) return; path = agreed?.path ?? path;
			const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) throw new Error('Location is unresolved.');
			const proposal = linking ? await this.plugin.mapsLore.proposalFor(expected, file, point, objectId) : this.plugin.mapsLore.proposal(expected, file, point);
			const parent = isImageMap(expected.document) ? undefined : proposal.reason ? await chooseMapLocation(this.app, this.plugin, proposal.paths, proposal.reason) : proposal.paths[0]!;
			if ((!parent && !isImageMap(expected.document)) || generation !== this.generation) return;
			const intent = await this.plugin.mapsLore.prepare(owner, expected, file, point, state, objectId, parent ?? undefined); if (agreed) intent.replaces = agreed.replaces;
			if (!await confirmMapsAction(this.app, state === 'pinned' ? 'Place and pin Location' : 'Auto-place Location',
				`${file.path} will be ${state} at ${point.map(value => value.toFixed(3)).join(', ')} on this map. Parent: ${intent.parentPath}. ${intent.conflicts.join(' ')}${this.alsoLinked(agreed?.maps)}`, 'Place')) return;
			if (generation !== this.generation) return;
			this.render();
			const accepted = await this.plugin.mapsLore.commit(intent, true, () => generation === this.generation);
			if (generation === this.generation && accepted) { if (isImageMap(accepted.document)) this.imageSnapshot = accepted as MapSnapshot<ImageMapDocument>; else this.snapshot = accepted as MapSnapshot; this.geographyReader = null; this.selected = intent.objectId; this.pendingPlacement = null; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Placement failed.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private alsoLinked(maps: readonly string[] = []): string { return maps.length ? ` The note is also linked on every other map that shows this place: ${maps.join(', ')}.` : ''; }
	/** This place on the other maps that show it, as the last read summaries have it. */
	private sharedPlaces(objectId: string): SharedPlace[] {
		const doc = this.snapshot?.document; return doc ? this.placesOf(doc).read(doc.mapId, objectId).slice(1) : [];
	}
	private placesOf(doc: MapSnapshot['document']): NonNullable<MapsView['placeReader']> {
		if (this.placeReader?.document === doc && this.placeReader.hierarchy === this.hierarchy) return this.placeReader;
		const maps = [...this.hierarchy.maps.filter(map => map.mapId !== doc.mapId), hierarchyMaps([doc])[0]!];
		return this.placeReader = { document: doc, hierarchy: this.hierarchy, read: sharedPlaceReader(maps), title: placeTitleReader(maps, { note: path => this.plugin.loreIndex.get(path)?.title ?? mapLabel(path), kind: mapObjectKindLabel }) };
	}
	/** Another map that shows the selected place, opened with that place selected. */
	private async openSharedPlace(place: SharedPlace): Promise<void> {
		const owner = this.owner, generation = this.generation; if (!owner || this.busy) return;
		try {
			await this.plugin.maps.loadRecord(owner, place.map.mapId); if (generation !== this.generation) return;
			await this.leaf.setViewState({ type: VIEW_TYPE_MAPS, state: { mapId: place.map.mapId, ownerId: owner.id, ownerKind: owner.kind, select: place.object.id, ...(this.atlasReturn ? { atlasReturn: this.atlasReturn } : {}), loadingKind: place.map.settlement === 'village' ? 'village' : place.map.scale === 'city' ? 'city' : 'landscape' } });
		} catch (error) { if (generation === this.generation) { this.error = error instanceof Error ? error.message : 'The map could not be opened.'; this.render(); } }
	}
	/** Whether the maps that show a place agree on its note: what the inspector says and offers. Null when they do. */
	private noteDifference(objectId: string): { path: string; text: string; action: 'Link on every map' | 'Choose one note' } | null {
		const own = this.snapshot?.document.objects.find(item => item.id === objectId)?.lorePath, others = this.sharedPlaces(objectId), held = [...new Set([own, ...others.map(place => place.object.lorePath)].flatMap(path => path ? [path] : []))]; if (!held.length || own && others.every(place => place.object.lorePath === own)) return null;
		const titled = (path: string) => this.plugin.loreIndex.get(path)?.title ?? mapLabel(path), on = (places: readonly SharedPlace[]) => places.map(place => mapLabel(place.map.locationPath)).join(', '), path = own ?? held[0]!;
		if (held.length > 1) return { path, action: 'Choose one note', text: `The maps that show this place link it to different notes: ${[...(own ? [`this map to “${titled(own)}”`] : []), ...others.flatMap(place => place.object.lorePath ? [`${mapLabel(place.map.locationPath)} to “${titled(place.object.lorePath)}”`] : [])].join(', ')}.` };
		return { path, action: 'Link on every map', text: own ? `“${titled(path)}” is not linked to this place on: ${on(others.filter(place => !place.object.lorePath))}.` : `This place is linked to “${titled(path)}” on: ${on(others.filter(place => place.object.lorePath))}. It is not linked here.` };
	}
	/** Completes a note linked on some of the maps only. Always the author's action, with every map named first. */
	private async completeNote(objectId: string): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation, difference = this.noteDifference(objectId); if (!expected || !owner || this.busy || !difference) return;
		this.busy = true;
		try {
			const agreed = await this.agreeNote(owner, expected, objectId, difference.path); if (!agreed || generation !== this.generation) return;
			if (difference.action === 'Link on every map' && !await confirmMapsAction(this.app, 'Link on every map', `Link “${this.plugin.loreIndex.get(agreed.path)?.title ?? mapLabel(agreed.path)}” to this place on this map and on: ${agreed.maps.join(', ')}. The note itself, with its Parent, stays as it is.`, 'Link') || generation !== this.generation) return;
			const accepted = await this.plugin.mapsLore.shareNote(owner, expected, objectId, agreed.path, agreed.replaces, () => generation === this.generation);
			if (generation === this.generation) { this.snapshot = accepted; this.geographyReader = null; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'The note could not be linked.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private async linkSelected(): Promise<void> {
		const expected = this.imageSnapshot ?? this.snapshot, generation = this.generation, object = expected?.document.objects.find(item => item.id === this.selected);
		const role = expected && object?.geometry?.type === 'multipolygon' ? areaRole(expected.document, object.id) : null;
		if (expected && object && role && !object.lorePath) {
			// An administrative area is what its kind says (a Region; on a Continent a Country or a direct Region); a semantic area may stand for a Region, Natural feature or Site, or a Location whose kind is not set yet.
			const own = mapObjectKindLabel(object.kind), kinds: readonly unknown[] = role === 'administrative' ? [own] : ['Region', 'Natural feature', 'Site', null];
			const paths = this.plugin.loreIndex.all().filter(candidate => { if (candidate.path === expected.document.locationPath) return false;
				try { const kind = readGeographyField(this.plugin.loreIndex.content(candidate.path) ?? '', 'kind'); return kind.state !== 'invalid' && kinds.includes(kind.value); } catch { return false; } }).map(candidate => candidate.path);
			const path = await chooseMapLocation(this.app, this.plugin, paths, role === 'administrative' ? `Link existing ${own} Lore to this administrative area.` : 'Link existing Region, Natural feature or Site Lore to this area.');
			if (path && generation === this.generation) await this.linkArea(path, object.id, object.placementState === 'pinned' ? 'pinned' : 'generated', expected); return;
		}
		if (expected && areaKind(expected.document.scale) && object?.kind === areaKind(expected.document.scale) && object.geometry?.type === 'polygon' && !object.lorePath) {
			// The guarded service validates kind/scope authoritatively; offer eligible Region Lore beyond direct children too.
			const childKind = MAP_SCALE_CONTRACTS[expected.document.scale].childKind;
			const paths = this.plugin.loreIndex.all().filter(candidate => { try { return readGeographyField(this.plugin.loreIndex.content(candidate.path) ?? '', 'kind').value === childKind; } catch { return false; } }).map(candidate => candidate.path);
			const path = await chooseMapLocation(this.app, this.plugin, paths, `Link existing ${childKind} Lore to this area.`);
			if (path && generation === this.generation) await this.linkArea(path, object.id, object.placementState === 'pinned' ? 'pinned' : 'generated', expected); return;
		}
		if (!object || object.geometry?.type !== 'point' || object.lorePath) return;
		const path = await chooseMapLocation(this.app, this.plugin); if (path && generation === this.generation) await this.place(path, object.geometry.point, 'pinned', object.id, expected);
	}
	private async promoteSelected(point?: MapPoint, expected: MapRecordSnapshot | null = this.imageSnapshot ?? this.snapshot): Promise<void> {
		const owner = this.owner, generation = this.generation, objectId = point ? `object-${crypto.randomUUID()}` : this.selected;
		if (!expected || !owner || this.busy) return;
		// Another map may already have a note for this place. It is offered first, before a second one is created.
		let replaces: Map<string, string> | undefined;
		if (!point && !isImageMap(expected.document)) try {
			const review = await this.plugin.mapsLore.reviewNote(owner, expected, objectId), held = [...new Set(review.flatMap(place => place.lorePath ? [place.lorePath] : []))]; if (generation !== this.generation) return;
			if (held.length) {
				const titled = (path: string) => this.plugin.loreIndex.get(path)?.title ?? mapLabel(path), chosen = await chooseMapsAction(this.app, 'This place has a note', 'Other maps show the same place, and it has a note there:\n\nLink that note, or create another one, which then takes its place on every map.',
					[...held.map(value => ({ value, label: `Link “${titled(value)}”` })), { value: MAP_LOCATION_CREATE, label: 'Create another note', disabledReason: [...new Set(review.flatMap(place => place.refusal ? [place.refusal] : []))].join(' ') || undefined }],
					review.flatMap(place => place.lorePath ? [`${mapLabel(place.locationPath)}: ${titled(place.lorePath)}`] : []));
				if (!chosen || generation !== this.generation) return;
				if (chosen !== MAP_LOCATION_CREATE) { const object = expected.document.objects.find(item => item.id === objectId)!; if (object.geometry?.type === 'point') await this.place(chosen, object.geometry.point, 'pinned', objectId, expected); else await this.linkArea(chosen, objectId, object.placementState === 'pinned' ? 'pinned' : 'generated', expected); return; }
				replaces = new Map(review.flatMap(place => place.lorePath ? [[placeKey(place), place.lorePath] as const] : []));
			}
		} catch (error) { if (generation === this.generation) { this.error = error instanceof Error ? error.message : 'Promotion failed.'; this.render(); } return; }
		const generated = !isImageMap(expected.document) ? expected.document : null;
		const area = !!generated && !point && !!areaKind(generated.scale) && generated.objects.find(object => object.id === objectId)?.kind === areaKind(generated.scale);
		// A generated candidate proposes its own kind; the author can still choose another.
		const candidate = mapObjectKindLabel(expected.document.objects.find(object => object.id === objectId)?.kind ?? ''), suggested = !point && (LOCATION_KIND_NAMES as readonly string[]).includes(candidate) ? candidate : '';
		const required = area ? mapKindLabel(areaKind(expected.document.scale)!) as 'Region' | 'Country' | 'Continent' : !point && areaRole(expected.document, objectId) === 'administrative' ? (candidate === 'Country' || candidate === 'Continent' ? candidate : 'Region') : undefined;
		const input = await requestMapLocation(this.app, this.plugin, owner, required, suggested, point ? '' : expected.document.objects.find(object => object.id === objectId)?.name ?? ''); if (!input || generation !== this.generation) return;
		const active = this.plugin.getMapsOwner(); this.busy = true; this.render();
		try {
			const result = await this.plugin.mapsLore.promote(owner, expected, objectId, input, () => ({ project: this.plugin.getActiveProject(), scope: this.plugin.getActiveEffectiveLoreScope(),
				projects: this.plugin.settings.projects, loreTypes: this.plugin.getActiveLoreTypes(), catalog: this.plugin.getActiveLoreCatalog() }),
			() => generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active), point, replaces);
			if (result.repair) { this.error = result.repair; new Notice(result.repair, 15000); }
			else if (result.snapshot && generation === this.generation) { if (isImageMap(result.snapshot.document)) this.imageSnapshot = result.snapshot as MapSnapshot<ImageMapDocument>; else this.snapshot = result.snapshot as MapSnapshot; this.geographyReader = null; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Promotion failed.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private autoPlace(path: string): void {
		const doc = this.snapshot?.document;
		if (doc && this.areaLoreKinds(doc).includes(this.locationRows(doc).find(row => row.path === path)?.kind ?? '')) { void this.assignRegion(path, 'generated'); return; }
		if (doc && staleLayers(doc).includes('terrain')) { new Notice('Terrain is stale. Regenerate its required inputs before auto-placement.'); return; }
		const terrain = doc?.layers.find(layer => layer.kind === 'terrain'); if (!doc || !terrain) { new Notice('Generate the region before auto-placement.'); return; }
		const domain = doc.layers.find(l => l.kind === 'boundary')?.simulation, water = doc.layers.find(l => l.kind === 'water')?.simulation;
		const lakes = new Set(water?.kind === 'drainage' ? water.lakes.flat() : []);
		const available = (domain?.kind === 'domain' ? domain.mesh.sites.filter((_, i) => domain.mask[i]! > 0 && !lakes.has(i)) : terrain.features.flatMap(feature => {
			if (feature.geometry.type !== 'polygon') return []; const points = feature.geometry.points;
			return [points.reduce<MapPoint>((sum, point) => [sum[0] + point[0] / points.length, sum[1] + point[1] / points.length], [0, 0])];
		}))
			.filter(point => !doc.objects.some(object => object.geometry?.type === 'point' && Math.hypot(object.geometry.point[0] - point[0], object.geometry.point[1] - point[1]) < .01));
		if (!available.length) { new Notice('No dry placement is available. Use manual placement.'); return; }
		let hash = 0; for (const character of path + doc.generator.seed) hash = Math.imul(hash, 31) + character.charCodeAt(0);
		void this.place(path, available[(hash >>> 0) % available.length]!, 'generated');
	}
	private beginPlacement(row: MapLocationRow): void {
		if (this.timeline.isAssigning || this.mapTool) { new Notice('Finish or cancel the current edit first.'); return; }
		if (this.pendingRoute) { new Notice('Finish or cancel the route edit before placement.'); return; }
		if (this.imageSnapshot && !this.busy) { this.selected = row.key; this.pendingPlacement = { path: row.path, objectId: row.object?.id, expected: this.imageSnapshot }; this.render(); return; }
		if (!this.snapshot || this.busy) return;
		if (this.areaLoreKinds(this.snapshot.document).includes(row.kind) && row.path) { void this.assignRegion(row.path, 'pinned'); return; }
		this.selected = row.key; this.pendingPlacement = { path: row.path, objectId: row.object?.id, expected: this.snapshot }; this.render();
	}
	private async linkArea(path: string, objectId: string, state: 'generated' | 'pinned', expected: MapRecordSnapshot): Promise<void> {
		const owner = this.owner, generation = this.generation; if (!owner || this.busy) return; this.busy = true;
		try {
			const v2 = isImageMap(expected.document) || !!expected.document.generator.v2;
			if (!isImageMap(expected.document) && !v2 && staleLayers(expected.document).includes('subdivisions')) throw new Error('Subdivisions are stale. Regenerate their inputs before assigning child Lore.');
			const linking = expected.document.objects.some(item => item.id === objectId && item.lorePath !== path), agreed = linking ? await this.agreeNote(owner, expected, objectId, path) : null;
			if (linking && !agreed || generation !== this.generation) return; path = agreed?.path ?? path;
			const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) throw new Error('Location Lore is unresolved.');
			const intent = await this.plugin.mapsLore.prepareArea(owner, expected, file, objectId, state); if (agreed) intent.replaces = agreed.replaces;
			if (!await confirmMapsAction(this.app, v2 ? 'Link Location to area' : `Assign ${MAP_SCALE_CONTRACTS[expected.document.scale].childKind} area`, `${mapLabel(path)} will use this area (${state}). Parent: ${mapLabel(intent.parentPath)}. ${intent.conflicts.join(' ')}${this.alsoLinked(agreed?.maps)}`, v2 ? 'Link' : 'Assign')) return;
			const accepted = await this.plugin.mapsLore.commit(intent, true, () => generation === this.generation);
			if (accepted && generation === this.generation) { if (isImageMap(accepted.document)) this.imageSnapshot = accepted as MapSnapshot<ImageMapDocument>; else this.snapshot = accepted as MapSnapshot; this.geographyReader = null; this.selected = accepted.document.objects.find(object => object.lorePath === path)?.id ?? objectId; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Area assignment failed.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private async assignRegion(path: string, state: 'generated' | 'pinned'): Promise<void> {
		const expected = this.snapshot, generation = this.generation; if (!expected || this.busy) return;
		// A V1 partition polygon, or a Region of a V2 Country, or a Country or direct Region of a V2 Continent: an administrative area of the Location's own kind that has no Lore yet.
		const rows = this.locationRows(expected.document), kind = rows.find(row => row.path === path)?.kind ?? MAP_SCALE_CONTRACTS[expected.document.scale].childKind;
		const available = rows.filter(row => row.object?.kind === kind.toLowerCase() && (row.object.geometry?.type === 'polygon' || row.object.geometry?.type === 'multipolygon' && areaRole(expected.document, row.object.id) === 'administrative') && !row.path && (state === 'pinned' || row.state === 'generated'));
		if (!available.length) { new Notice('No free child area is available. Generate subdivisions or unlink an area deliberately.'); return; }
		const choice = await chooseMapsAction(this.app, `Choose ${kind} area`, 'Assign one existing subdivision. Its neighbours and Lore facts are preserved.', available.map(row => ({ value: row.key, label: row.title })));
		if (choice && generation === this.generation) await this.linkArea(path, choice, state, expected);
	}
	private async editBoundaryCell(cell: number): Promise<void> {
		const pending = this.pendingBoundary, generation = this.generation; if (!pending || this.busy) return;
		try {
			const preview = structuredClone(pending.expected.document); transferBoundaryCell(preview, cell, pending.objectId);
			const from = pending.expected.document.layers.find(layer => layer.kind === 'subdivisions')!.partition!.areas.find(area => area.cells.includes(cell))!;
			const rows = this.locationRows(pending.expected.document), name = (id: string) => rows.find(row => row.key === id)?.title ?? id;
			if (!await confirmMapsAction(this.app, 'Transfer boundary cell', `Move this cell from ${name(from.objectId)} to ${name(pending.objectId)}. Both area boundaries will be pinned together. Lore parents remain unchanged.`, 'Transfer and pin')) return;
			if (generation !== this.generation) return; this.pendingBoundary = null;
			await this.save(next => transferBoundaryCell(next, cell, pending.objectId), pending.expected);
		} catch (error) { this.error = error instanceof Error ? error.message : 'Boundary needs review.'; this.render(); }
	}
	/** Areas that were just drawn, generated or re-fitted are shown: the current named view gets the Areas layer back if it was switched off,
	 * and Cartography areas too when the area drawn is a Forest or a Mountain. */
	private showAreas(doc: MapSnapshot['document'], objectId?: string): void {
		const layer = areasLayer(doc), view = doc.views.find(item => item.id === this.viewId) ?? doc.views[0];
		if (layer && view && !view.visibleLayers.includes(layer.id)) view.visibleLayers.push(layer.id);
		const object = objectId ? doc.objects.find(item => item.id === objectId) : undefined;
		if (view?.overlays?.includes('cartography-areas-hidden') && object && isCartographyArea(doc, object)) view.overlays = [...view.overlays.filter(overlay => overlay !== 'cartography-areas-hidden'), 'cartography-areas'];
	}
	/** The hidden mesh the area tools resolve gestures on; null unless this is a generated Region V2 map. */
	private areaGround(doc: MapSnapshot['document']): { mesh: Parameters<typeof areaPolygons>[0]; mask: number[]; aspect: number } | null {
		const data = doc.layers.find(layer => layer.kind === 'boundary')?.simulation, v2 = doc.generator.v2;
		return v2 && data?.kind === 'domain' ? { mesh: data.mesh, mask: data.mask, aspect: v2.recipe.extent.widthKm / v2.recipe.extent.heightKm } : null;
	}
	/** Starts drawing: an existing area's footprint, the first footprint of an Unplaced object, or (no ID) a new area. */
	private beginArea(objectId: string | null, create?: { role: AreaRole; kind: string; feature?: 'forest' | 'mountain' }): void {
		if (this.imageRouteDraft || this.pendingRoute || this.pendingArea || this.mapTool || this.timeline.isAssigning || this.pendingPlacement) { new Notice('Finish or cancel the current edit before drawing an area.'); return; }
		if (this.imageSnapshot) {
			const expected = this.imageSnapshot, doc = expected.document, id = objectId ?? `area-${crypto.randomUUID()}`, object = doc.objects.find(o => o.id === id), role = areaRole(doc, id) ?? create?.role; if (this.busy || !role) return;
			const polygons = object?.geometry?.type === 'multipolygon' ? structuredClone(object.geometry.polygons) : [];
			this.pendingArea = { expected, objectId: id, role, create, title: this.presentedRows.find(row => row.key === id)?.title ?? `New ${role} area`, authored: true, polygons, tool: 'brush', erase: false, size: 2 };
			if(objectId)this.selected = id; this.error = ''; this.render(); return;
		}
		const expected = this.snapshot; if (!expected || this.busy) return;
		const doc = expected.document;
		if (!this.areaGround(doc)) { new Notice('Generate this map before drawing areas.'); return; }
		if (!areasCurrent(doc)) { new Notice('These areas were drawn on an earlier mesh. Re-fit them before editing.'); return; }
		const id = objectId ?? `area-${crypto.randomUUID()}`, known = areaRole(doc, id), role = known ?? create?.role; if (!role) return;
		const title = this.locationRows(doc).find(row => row.key === id)?.title ?? (role === 'administrative' ? doc.scale === 'world' ? 'New Continent' : doc.scale === 'continent' ? `New ${create?.kind === 'country' ? 'Country' : 'direct Region'}` : 'New administrative area' : `New ${create?.feature === 'forest' ? 'Forest' : create?.feature === 'mountain' ? 'Mountain' : mapObjectKindLabel(create?.kind ?? '').toLowerCase()} area`);
		this.pendingArea = { expected, objectId: id, role, ...(known ? {} : { create }), title, base: new Set(areaCells(doc, id) ?? []), add: new Set(), remove: new Set(), tool: 'brush', erase: false, size: 2 };
		this.pendingPlacement = null; this.pendingBoundary = null; this.error = ''; this.render();
	}
	private areaDraft(session: CellAreaSession): number[] {
		const cells = new Set(session.base); for (const cell of session.add) cells.add(cell); for (const cell of session.remove) cells.delete(cell);
		return [...cells].sort((a, b) => a - b);
	}
	/** The cells of one gesture join or leave the draft. Administrative areas divide the land, so open sea never enters one. */
	private strokeArea(cells: readonly number[]): void {
		const session = this.pendingArea; if (!session || session.authored) return; const ground = this.areaGround(session.expected.document); if (!ground) return;
		for (const cell of cells) {
			if (session.erase) { session.add.delete(cell); if (session.base.has(cell)) session.remove.add(cell); }
			else if (session.role !== 'administrative' || ground.mask[cell]! > 0) { session.remove.delete(cell); if (!session.base.has(cell)) session.add.add(cell); }
		}
		this.areaStatus?.();
	}
	private async commitArea(): Promise<void> {
		const session = this.pendingArea, generation = this.generation; if (!session || this.busy) return;
		if (session.authored) {
			try {
				const edited = structuredClone(session.expected.document), changed = setAreaPolygon(edited, session);
				if ((changed.length>1 || edited.childMaps.some(b => changed.includes(b.objectId))) && !await confirmMapsAction(this.app, 'Change area borders', `${changed.length>1?'Painting moves the shared border and pins the neighbouring areas together. ':''}Lore parents remain unchanged. Any child map keeps its accepted size and shape; this edit changes only the parent areas.`, 'Apply and pin')) return;
				if (generation !== this.generation || this.pendingArea !== session) return;
				await this.saveImageMap(next => { setAreaPolygon(next, session); const view = next.views.find(v => v.id === this.viewId) ?? next.views[0]!; if (!view.visibleLayers.includes('areas')) view.visibleLayers.push('areas'); }, session.expected, true);
				if (this.imageSnapshot !== session.expected && generation === this.generation) { this.pendingArea = null; this.selected = session.objectId; this.render(); }
			} catch (error) { this.error = error instanceof Error ? error.message : 'Area needs review.'; this.render(); } return;
		}
		const edit = { objectId: session.objectId, cells: this.areaDraft(session), ...(session.create ? { create: session.create } : {}) };
		try {
			// The whole edit is validated on a copy first: a refused edit keeps both the draft and the accepted map.
			const edited = structuredClone(session.expected.document), changed = editAreas(edited, () => setAreaCells(edited, edit)); this.showAreas(edited, edit.objectId);
			if (!changed.length) { this.pendingArea = null; this.render(); return; }
			const rows = this.locationRows(session.expected.document), name = (id: string) => rows.find(row => row.key === id)?.title ?? id;
			// A Region the Country was generated around has a map of its own: this map decides its border, that map its contents.
			// Its border is cut on that map in the same save, so neither map is left needing review.
			const around = new Set((session.expected.document.generator.v2?.protected ?? []).map(block => block.objectId)), owner = this.owner;
			const regions = owner && changed.some(id => around.has(id)) ? await this.regionSnapshots(owner, session.expected.document) : new Map<string, MapSnapshot>();
			let follow = false;
			const cut = regions.size ? await planBorderCuts(session.expected.document, edited, [...regions.values()].map(region => region.document), name) : null;
			if (generation !== this.generation || this.pendingArea !== session) return;
			const others = changed.filter(id => id !== session.objectId), linked = changed.filter(id => !around.has(id) && continuityOf(session.expected.document, id)?.mode === 'linked'), own = changed.filter(id => around.has(id));
			// A mapped area that only gained ground: this map is saved alone, and that area's own map takes the ground when asked.
			const enlarged = cut ? [] : own.filter(id => { const was = areaCells(session.expected.document, id) ?? [], now = new Set(areaCells(edited, id) ?? []); return now.size > was.length && was.every(cell => now.has(cell)); });
			const larger = enlarged.length ? `${enlarged.map(name).join(', ')} ${enlarged.length === 1 ? 'has a map of its own' : 'have maps of their own'}. The area is enlarged on this map only: open ${enlarged.length === 1 ? 'that map' : 'those maps'} and use Regenerate border to add the new ground, which keeps the rest of ${enlarged.length === 1 ? 'that map' : 'each map'} as it is. Until then both maps report that the link needs review.` : '';
			if (others.length || linked.length || cut || larger) {
				// An edit never touches a child map. Changing the footprint of an area whose child shows the same ground is said before it is applied.
				// Painting takes land from a neighbour; erasing in a divided map gives it to the areas beside it.
				const size = (doc: MapSnapshot['document'], id: string) => areaCells(doc, id)?.length ?? 0, gains = others.filter(id => size(edited, id) > size(session.expected.document, id)), loses = others.filter(id => !gains.includes(id));
				const border = others.length ? `${[loses.length ? `${session.title} takes land from ${loses.map(name).join(', ')}.` : '', gains.length ? `The land erased from ${session.title} joins ${gains.map(name).join(', ')}, because this map stays divided.` : ''].filter(Boolean).join(' ')} Their common border moves as one change and every area involved is pinned. Lore parents remain unchanged.` : '';
				const children = linked.length ? `${linked.map(name).join(', ')} ${linked.length === 1 ? 'has a child map' : 'have child maps'} on the same ground. This edit does not change a child map: it keeps its geography and reports that it needs review until it is regenerated as a whole.` : '';
				const maps = cut ? `${own.map(name).join(', ')} ${own.length === 1 ? 'has a map of its own' : 'have maps of their own'}. This map decides the border and that map its contents: the border is cut on ${own.length === 1 ? 'that map' : 'those maps'} in the same save, and coast, relief, rivers and places inside the new border stay exactly as they are.${cut.flagged ? ` ${cut.flagged} kept placement${cut.flagged === 1 ? '' : 's'} there will lie beyond the border and ${cut.flagged === 1 ? 'is' : 'are'} flagged for review.` : ''} The border can only be moved inward from here.` : '';
				// The maps that wait for this border, and this map's own places, which are chosen by its areas.
				const waiting = [...linked, ...enlarged], stay = linked.length || enlarged.length ? `${waiting.map(name).join(', ')} ${waiting.length === 1 ? 'takes the new border on its own map, keeps the rest as it is, and gets places on ground it gains' : 'take the new border on their own maps, keep the rest as it is, and get places on ground they gain'}.` : '';
				const chosen = await reviewMapsAction(this.app, { title: others.length ? 'Move the shared border' : 'Change a linked area', accept: 'Apply and pin', checks: [{ key: 'update', on: true, label: waiting.length ? `Then update Locations here and ${waiting.length === 1 ? `the map of ${name(waiting[0]!)}` : `the ${waiting.length} child maps`}.` : 'Then update Locations here.' }],
					describe: on => ({ lead: [border, maps, ...(on.update ? [stay] : [children, larger])].filter(Boolean).join(' '), stays: '', warnings: on.update ? ['Generated places on this map may change. Pinned places stay.'] : [], after: on.update && waiting.length ? 'The border is saved first. If you cancel the update, it stays.' : undefined }) });
				if (!chosen) return; follow = !!chosen.update;
				if (generation !== this.generation || this.pendingArea !== session) return;
			}
			this.pendingArea = null; this.selected = session.objectId;
			if (cut && owner) await this.commitBorder(owner, session.expected, cut, regions);
			else await this.save(next => { editAreas(next, () => setAreaCells(next, edit)); this.showAreas(next, edit.objectId); }, session.expected);
			if (follow && !this.error && generation === this.generation && this.snapshot !== session.expected) await this.updateLinks(this.mapId, [...linked, ...enlarged], true);
		} catch (error) { if (generation === this.generation) { this.error = error instanceof Error ? error.message : 'The area needs review.'; this.render(); } }
	}
	/** The Country with a protected Region's new border and that Region's map cut at it, as one guarded transaction: a
	 * failure, a stale snapshot or another leaf's save leaves both files exactly as they were. */
	private async commitBorder(owner: MapsOwnerScope, expected: MapSnapshot, cut: BorderCut, regions: Map<string, MapSnapshot>): Promise<void> {
		const active = this.plugin.getMapsOwner(), generation = this.generation;
		if (active.status !== 'ready' || active.owner.id !== owner.id || active.owner.kind !== owner.kind) { new Notice('Activate this map’s lore owner before editing.'); return; }
		this.busy = true;
		try {
			const guard = await this.plugin.mapsLore.adoptionGuard(owner, cut.parent.locationPath, cut.children.map(child => child.locationPath));
			const accepted = await this.plugin.maps.adoptChildren(owner, expected, cut.parent, cut.children.map(child => ({ expected: regions.get(child.mapId)!, proposed: child, border: cut.cut.includes(child.mapId) })), cut.link,
				() => generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active) && guard());
			if (generation === this.generation) { this.snapshot = accepted; this.geographyReader = null; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'The border change failed; both maps are as they were.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private async refit(): Promise<void> {
		const expected = this.snapshot, generation = this.generation; if (!expected || this.busy) return;
		if (!await confirmMapsAction(this.app, 'Re-fit areas', `The mesh of this map was replaced after its areas were drawn. Each area takes the cells of the current map that lie inside its earlier outline, so pinned outlines change slightly and stay pinned. An area with no land left becomes Unplaced; Lore and child-map bindings are kept.${expected.document.generator.v2?.protected?.length ? ' A Region that has a map of its own takes exactly its own ground first; the other areas follow on the land that is left.' : ''}`, 'Re-fit areas') || generation !== this.generation) return;
		const owner = this.owner; if (!owner || !expected.document.generator.v2?.protected?.length) { await this.save(next => { refitAreas(next); this.showAreas(next); }, expected); return; }
		// The area of a Region map that existed first has its footprint again after the re-fit, so its link is renewed with it.
		const active = this.plugin.getMapsOwner();
		if (active.status !== 'ready' || active.owner.id !== owner.id || active.owner.kind !== owner.kind) { new Notice('Activate this map’s lore owner before editing.'); return; }
		this.busy = true;
		try {
			const accepted = await this.refitMap(owner, expected, () => generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify(active), true);
			if (generation === this.generation) { this.snapshot = accepted; this.geographyReader = null; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Re-fit failed; the last accepted map remains visible.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private async refitMap(owner: MapsOwnerScope, expected: MapSnapshot, canProceed: () => boolean, show = false): Promise<MapSnapshot> {
		const proposed = structuredClone(expected.document); refitAreas(proposed, proposed.generator.v2?.protected?.length ? protectedAreas(proposed) : []); if (show) this.showAreas(proposed);
		return this.commitAround(owner, expected, proposed, await this.regionSnapshots(owner, proposed), canProceed);
	}
	private commitPoint(expected: MapRecordSnapshot, row: MapLocationRow, point: MapPoint): void {
		if (isImageMap(expected.document)) { void this.moveImagePoint(expected as MapSnapshot<ImageMapDocument>, row, point); return; }
		this.commitGeneratedPoint(expected as MapSnapshot, row, point);
	}
	private commitGeneratedPoint(expected: MapSnapshot, row: MapLocationRow, point: MapPoint): void {
		if (row.object && connectedLocationIds(expected.document).has(row.object.id)) { void this.save(next => { const object = next.objects.find(o => o.id === row.object!.id)!; object.geometry = { type: 'point', point }; object.placementState = 'pinned'; delete object.needsAttention; }, expected); return; }
		if (row.path) void this.place(row.path, point, 'pinned', row.object?.id, expected);
		else if (row.object) void this.save(next => moveUnlinkedPoint(next, row.object!.id, point), expected);
	}
	private beginRoute(edgeId?: string, start?: RouteAnchor, render = true): void {
		const expected = this.snapshot; if (!expected || this.busy || !routesSupported(expected.document)) return;
		if (this.pendingArea || this.pendingBoundary || this.pendingPlacement || this.mapTool || this.pendingRoute) { new Notice('Finish or cancel the current edit first.'); return; }
		if (!this.plugin.maps.isCurrent(expected)) { new Notice('Reload this changed map before drawing routes.'); return; }
		this.pendingRoute = edgeId ? { mode: 'edit', expected, proposal: expected.document, error: '', edgeId, vertex: 0 }
			: { mode: 'draw', expected, proposal: null, error: '', anchors: start ? [start] : [], classes: [], class: 'secondary', terrain: true };
		this.selected = edgeId ?? ''; this.selectedRoutes = new Set(edgeId ? [edgeId] : []);
		this.routeConnectionsOpen = false; this.routeError = '';
		if (render) this.render();
	}
	private refreshRouteDetails(): void {
		const panel = this.contentEl.querySelector<HTMLElement>('.saga-maps-details');
		if (panel) this.renderDetails(panel, this.presentedRows.find(r => r.key === this.selected));
		const messages = this.contentEl.querySelector<HTMLElement>('.saga-maps-messages');
		if (messages) { this.renderRouteMessages(messages); this.updateMessageSeverity(); }
		this.routePreview?.(); this.routeHandles?.();
	}
	private updateRouteDraft(force = false): void {
		const session = this.pendingRoute; if (!session || session.mode !== 'draw') return;
		session.error = ''; session.force = undefined; session.proposal = null;
		while (session.classes.length < session.anchors.length - 1) session.classes.push(session.class);
		session.classes.length = Math.max(0, session.anchors.length - 1);
		if (session.anchors.length >= 2) try {
			const result = authorRoute(session.expected.document, session.anchors, session.classes, undefined, session.terrain, force);
			session.proposal = result.document; session.connectionId = result.connectionId; session.forced = force;
		} catch (error) {
			session.error = error instanceof Error ? error.message : 'This route needs review.';
			if (error instanceof ManualRouteFailure) session.force = () => this.updateRouteDraft(true);
		}
		this.refreshRouteDetails();
	}
	private addRouteWaypoint(anchor: RouteAnchor): void {
		const session = this.pendingRoute; if (!session || session.mode !== 'draw' || this.busy) return;
		const previous = { proposal: session.proposal, connectionId: session.connectionId };
		session.anchors.push(anchor); if (session.anchors.length > 1) session.classes.push(session.class);
		this.updateRouteDraft();
		// A physical refusal retains the explicit endpoint for Force route. Invalid topology retains the preceding valid preview.
		if (session.error && !session.force) {
			session.anchors.pop(); if (session.classes.length) session.classes.pop();
			session.proposal = previous.proposal; session.connectionId = previous.connectionId;
			session.error = `Waypoint not added: ${session.error} Previous preview kept.`;
			this.refreshRouteDetails();
		}
	}
	private previewRoutePosition(point: MapPoint, tolerance = .012): void {
		const session = this.pendingRoute; if (!session || session.mode !== 'edit' || !session.proposal) return;
		const graph = routesLayer(session.proposal)!.routes!, edge = graph.edges.find(e => e.id === session.edgeId); if (!edge) return;
		const endpoint = session.vertex === 0 ? edge.from : session.vertex === edge.points.length - 1 ? edge.to : undefined;
		if (endpoint) {
			try {
				const anchor = snapRouteAnchor(session.proposal, point, tolerance), node = graph.nodes.find(n => n.id === endpoint)!;
				const terminal = graph.edges.filter(e => e.from === node.id || e.to === node.id).length === 1;
				if (node.objectId || terminal && (anchor.type === 'node' || anchor.type === 'edge' || anchor.type === 'location')) { this.previewRouteEdit({ type: 'reconnect', index: session.vertex, anchor }); return; }
			} catch (error) { session.error = error instanceof Error ? error.message : 'Invalid endpoint.'; this.refreshRouteDetails(); return; }
			this.previewRouteEdit({ type: 'move', index: session.vertex, point });
		} else this.previewRouteEdit({ type: 'waypoint', index: session.vertex, point });
	}
	private previewRouteEdit(edit: RouteEdit, force = false): void {
		const session = this.pendingRoute; if (!session || session.mode !== 'edit' || !session.proposal || this.busy) return;
		const before = session.proposal; session.force = undefined;
		try {
			session.proposal = editRouteGeometry(before, session.edgeId, edit, force, true); session.error = ''; session.forced = force;
			const graph = routesLayer(session.proposal)!.routes!;
			// A request satisfied entirely through accepted corridors cannot steal an unrelated edge's stable identity.
			if (!graph.edges.some(e => e.id === session.edgeId)) {
				const old = routesLayer(before)!.routes!, c = old.connections.find(c => c.edgeIds.includes(session.edgeId));
				session.edgeId = graph.connections.find(n => n.id === c?.id)?.edgeIds[0] ?? graph.edges[0]?.id ?? '';
				this.selected = session.edgeId; this.selectedRoutes = new Set(session.edgeId ? [session.edgeId] : []);
			}
			session.vertex = 0;
		} catch (error) {
			session.error = error instanceof Error ? error.message : 'This edit needs review. Previous preview kept.';
			if (error instanceof ManualRouteFailure) session.force = () => this.previewRouteEdit(edit, true);
		}
		this.render();
	}
	private async commitRoute(): Promise<void> {
		const session = this.pendingRoute, generation = this.generation; if (!session?.proposal || session.force || this.busy) return;
		if (session.mode === 'edit') {
			const graph = routesLayer(session.proposal)!.routes!, original = routesLayer(session.expected.document)!.routes!;
			const changed = new Set([...graph.edges, ...original.edges].filter(e => JSON.stringify(e) !== JSON.stringify((graph.edges.includes(e) ? original : graph).edges.find(old => old.id === e.id))).map(e => e.id));
			const uses = original.connections.filter(c => c.edgeIds.some(id => changed.has(id)));
			if (!changed.size) { this.pendingRoute = null; this.render(); return; }
			if ((session.merge || uses.length > 1) && (!await confirmMapsAction(this.app, session.merge ? 'Merge routes' : 'Apply route edit', `${uses.length ? `Affected connections: ${uses.map(c => this.connectionName(c)).join('; ')}. ` : 'The preview connects the selected corridor’s endpoints. '}${session.merge ? 'Selected fragments and their internal waypoints are replaced by the preview. External junctions stay fixed. ' : ''}Changed geometry is protected. Locations stay in place.`, 'Apply') || generation !== this.generation || this.pendingRoute !== session)) return;
		}
		await this.save(next => { next.layers = session.proposal!.layers; next.views = session.proposal!.views; }, session.expected,
			() => this.pendingRoute === session, () => { this.pendingRoute = null; if (session.mode === 'edit') this.selected = session.edgeId; }, true);
	}
	private routeNodeName(id: string): string {
		const graph = this.snapshot && routesLayer(this.snapshot.document)?.routes, node = graph?.nodes.find(n => n.id === id);
		if (node?.crossing && this.snapshot?.document.generator.v2?.inherited?.anchors.some(a => a.ref.id === node.lineage?.crossingId && a.attributes?.pending === 'true')) return 'Neighbor route crossing';
		return this.presentedRows.find(r => r.object?.id === node?.objectId)?.title ?? (node ? `${mapKindLabel(node.role)} ${graph!.nodes.filter(n => n.role === node.role).findIndex(n => n.id === id) + 1}` : 'Destination');
	}
	private connectionName(connection: RouteConnection): string { return `${this.routeNodeName(connection.from)} ↔ ${this.routeNodeName(connection.to)}`; }
	/** Keep graph identifiers in diagnostic errors, but name the affected pairs in ordinary details. */
	private routeMessage(message: string): string {
		const graph = this.snapshot && routesLayer(this.snapshot.document)?.routes;
		for (const connection of graph?.connections ?? []) if (message.includes(connection.id)) message = message.split(connection.id).join(this.connectionName(connection));
		return message;
	}
	private routeSessionControls(panel: HTMLElement): void {
		const session = this.pendingRoute; if (!session) return;
		panel.createDiv({ cls: `saga-maps-route-edit ${session.error ? 'saga-maps-warning' : 'saga-maps-hint'}`, text: this.routeMessage(session.error) || (session.mode === 'draw' ? `${session.anchors.length} waypoints. ${session.anchors.length < 2 ? 'Add at least two distinct waypoints to enable Apply.' : 'Click the map to add an endpoint or waypoint; Apply finishes.'}` : 'Drag a handle on the map. Release to preview the terrain route; Apply saves it. Shift-drag pans.'), attr: { role: 'status', 'data-maps-routes': 'edit-status' } });
		if (session.forced) panel.createDiv({ cls: 'saga-maps-warning', text: 'This preview includes an explicit terrain exception. Apply protects the authored route.' });
		const controls = panel.createDiv('saga-maps-detail-primary');
		if (session.mode === 'draw') {
			const choice = mapsSelect(controls, ROUTE_CLASSES.map(c => [c, mapKindLabel(c)] as const), session.class, { 'aria-label': 'Next segment class', 'data-maps-focus': 'route-class' }, (el, run) => this.listen(el, 'change', run));
			this.listen(choice, 'change', () => { session.class = choice.value as RouteClass; });
			const follow = this.button(controls, 'Follow terrain', () => { session.terrain = !session.terrain; this.updateRouteDraft(); }, 'mountain', 'route-terrain');
			follow.addClass('saga-maps-toggle'); follow.toggleClass('is-active', session.terrain); follow.setAttribute('aria-pressed', String(session.terrain));
			this.button(controls, 'Undo waypoint', () => { session.anchors.pop(); this.updateRouteDraft(); }, 'undo-2');
		}
		if (session.force) {
			this.button(controls, 'Force route', () => { session.force?.(); }, 'waypoints', 'route-force');
			this.button(controls, 'Cancel', () => { this.pendingRoute = null; this.render(); }, 'x', 'route-cancel').disabled = false;
		} else {
			const apply = this.button(controls, 'Apply', () => { void this.commitRoute(); }, 'check', 'route-apply'); apply.addClass('saga-maps-primary-action');
			const g = session.proposal && routesLayer(session.proposal)?.routes, original = routesLayer(session.expected.document)?.routes;
			apply.disabled = this.busy || !g || session.mode === 'edit' && JSON.stringify(g) === JSON.stringify(original);
			this.button(controls, 'Cancel', () => { this.pendingRoute = null; this.render(); }, 'x', 'route-cancel').disabled = false;
		}
	}
	private renderRouteDetails(panel: HTMLElement): boolean {
		const doc = this.snapshot?.document, graph = doc && routesLayer(this.pendingRoute?.mode === 'edit' && this.pendingRoute.proposal ? this.pendingRoute.proposal : doc)?.routes;
		const selected = graph?.edges.filter(e => this.selectedRoutes.has(e.id) || e.id === this.selected) ?? [];
		if (!doc || !selected.length) return false;
		const session = this.pendingRoute?.mode === 'edit' ? this.pendingRoute : null;
		const shown = session?.proposal ? routesLayer(session.proposal)!.routes!.edges.find(e => e.id === session.edgeId) ?? selected[0]! : selected[0]!;
		const header = panel.createDiv('saga-maps-panel-header'); header.createEl('h3', { text: session?.merge ? 'Merge routes' : 'Route details' });
		this.iconButton(header, 'Close details', 'x', () => this.selectLocation('', this.presentedRows));
		const identity = panel.createDiv('saga-maps-detail-identity'); setIcon(identity.createSpan('saga-maps-icon'), 'signpost');
		const heading = identity.createDiv('saga-maps-detail-heading'); heading.createEl('h2', { text: selected.length > 1 ? `${selected.length} routes` : shown.name ?? `${mapKindLabel(shown.class)} route` });
		heading.createSpan({ cls: 'saga-maps-muted', text: selected.length > 1 ? 'Multiple selection' : `${this.routeNodeName(shown.from)} ↔ ${this.routeNodeName(shown.to)}` });
		const facts = panel.createEl('dl', { cls: 'saga-maps-facts' });
		const fact = (label: string, value: string, icon: string) => { const row = facts.createDiv('saga-maps-fact'), term = row.createEl('dt'); setIcon(term.createSpan('saga-maps-icon'), icon); term.createSpan({ text: label }); return row.createEl('dd', { text: value }); };
		const lengthKm = selected.length > 1 ? selected.reduce((sum, e) => sum + e.lengthKm, 0) : shown.lengthKm;
		fact('Length', formatKm(lengthKm), 'ruler');
		fact('Protection', selected.every(e => e.placementState === 'pinned') ? 'Pinned' : selected.every(e => e.placementState === 'generated') ? 'Generated' : 'Mixed', 'pin');
		const ids = new Set(selected.map(e => e.id)), uses = graph!.connections.filter(c => c.edgeIds.some(id => ids.has(id)));
		fact('Connections', String(uses.length), 'waypoints');
		if (!session) {
			const same = selected.every(e => e.class === shown.class), cell = fact('Class', '', 'signpost');
			const choice = mapsSelect(cell, [...(!same ? [['', 'Mixed'] as const] : []), ...ROUTE_CLASSES.map(c => [c, mapKindLabel(c)] as const)], same ? shown.class : '', { 'aria-label': 'Route class', 'data-maps-focus': 'route-detail-class' }, (el, run) => this.listen(el, 'change', run));
			choice.disabled = this.busy; this.listen(choice, 'change', () => { if (choice.value) void this.applyRouteControl(() => setRouteClasses(doc, ids, choice.value as RouteClass)); });
		}
		for (const issue of new Set(selected.flatMap(e => [...routeIssues(doc, e), ...(e.terrainException ? [`Forced route: ${e.terrainException}`] : [])]))) panel.createDiv({ cls: 'saga-maps-warning', text: issue });
		if (uses.length) panel.createDiv({ cls: 'saga-maps-hint', text: uses.map(c => `${this.connectionName(c)} · ${mapKindLabel(c.policy)}`).join('; ') });
		if (session) { if (session.merge) panel.createDiv({ cls: 'saga-maps-hint', text: 'Preview replaces selected local fragments and internal waypoints. Shared source courses, Locations and external junctions stay fixed.' }); this.routeSessionControls(panel); }
		else {
			// Several routes are timed as one journey of their summed length. Not while a route is being edited.
			if (this.owner) renderRouteTravel(panel, this.routeTravel(this.owner, `${this.mapId}:${[...ids].sort().join(',')}`,
				{ km: lengthKm, basis: routeTravelBasis(selected.length, 'generated'), straight: false, approximate: false }), this.routeTravelHost);
			panel.createDiv({ cls: 'saga-maps-hint', text: 'Drag a route handle to edit. Ctrl/Cmd-click routes to select several.' });
			const actions = panel.createDiv({ cls: 'saga-maps-detail-actions', attr: { role: 'group', 'aria-label': 'Route actions' } }); actions.createDiv({ cls: 'saga-maps-section-label', text: 'Actions' });
			if (selected.length === 1) this.button(actions, 'Edit route', () => this.beginRoute(shown.id), 'pencil');
			if (selected.length > 1) this.button(actions, 'Merge routes', () => this.beginRouteMerge(ids), 'merge', 'route-merge');
			this.button(actions, selected.length > 1 ? 'Remove routes' : 'Remove route', () => { void this.removeRoutes(ids); }, 'trash-2', 'route-remove');
			if (selected.length === 1 && routeIssues(doc, shown).length && !shown.terrainException) this.button(actions, 'Accept reviewed route', () => { void this.applyRouteControl(() => acceptRouteReview(doc, shown.id)); }, 'check');
		}
		return true;
	}
	/** A route estimate's inputs. The owner's Events are read again only for another selection or calendar choice, or after a settings change. */
	private routeTravel(owner: { kind: 'project' | 'series'; id: string }, selection: string, distance: TravelDistance | null): RouteTravel {
		const calendarOwner = { kind: owner.kind, id: owner.id };
		const key = JSON.stringify([owner.kind, owner.id, selection, this.plugin.chronologyCalendar(calendarOwner)?.choice ?? null]);
		let cached = this.travelCache;
		if (!cached || cached.key !== key || cached.settings !== this.plugin.settings) {
			cached = { key, settings: this.plugin.settings, context: mapsTravelContext(this.app, this.plugin, calendarOwner) };
			this.travelCache = cached;
		}
		return { form: this.travelForm, context: cached.context, distance, disabled: this.busy };
	}
	private beginRouteMerge(ids: ReadonlySet<string>, force = false): void {
		const expected = this.snapshot; if (!expected || this.busy) return;
		const active = this.pendingRoute;
		if (this.pendingArea || this.pendingBoundary || this.pendingPlacement || this.mapTool || active && !(force && active.mode === 'edit' && active.merge && active.force)) { new Notice('Finish or cancel the current edit first.'); return; }
		if (!this.plugin.maps.isCurrent(expected)) { new Notice('Reload this changed map before merging routes.'); return; }
		const session: RouteSession = { mode: 'edit', merge: true, expected, proposal: null, error: '', edgeId: [...ids][0] ?? '', vertex: 0 };
		try {
			const result = mergeRouteGeometry(expected.document, ids, force); session.proposal = result.document; session.edgeId = result.edgeIds[0] ?? ''; session.forced = force;
			this.selectedRoutes = new Set(result.edgeIds); this.selected = session.edgeId;
		} catch (error) {
			session.error = error instanceof Error ? error.message : 'The selected fragments could not be merged.';
			this.selectedRoutes = new Set(ids); this.selected = session.edgeId;
			if (error instanceof ManualRouteFailure) session.force = () => this.beginRouteMerge(ids, true);
		}
		this.pendingRoute = session; this.routeConnectionsOpen = false; this.routeError = ''; this.render();
	}
	private async removeRoutes(ids: ReadonlySet<string>): Promise<void> {
		const doc = this.snapshot?.document; if (!doc) return;
		const affected = routesLayer(doc)?.routes?.connections.filter(c => c.edgeIds.some(id => ids.has(id))) ?? [];
		await this.applyRouteControl(() => removeRouteEdges(doc, ids, { allowProtected: true }), { title: ids.size > 1 ? 'Remove routes' : 'Remove route', message: `Remove the selected geometry, including pinned or authored portions. Affected connections: ${affected.map(c => this.connectionName(c)).join('; ') || 'None'}. Affected journeys keep no path until you explicitly route them again. Received source courses are blocked locally so synchronization cannot restore the removed segments; change their connection policy to accept them again. Unrelated geometry is preserved.` });
	}
	private async purgeAllRoutes(): Promise<void> {
		const doc = this.snapshot?.document; if (!doc || !routesLayer(doc)) return;
		await this.applyRouteControl(() => purgeRoutes(doc), { title: 'Purge all routes', message: 'Remove every route on this map, including pinned and authored geometry, all route nodes, connection policies and connections under review. Locations, terrain, Lore and child-map bindings are preserved. No routes are regenerated by this action.' }, () => {
			this.routeReport = []; this.selectLocation('', this.presentedRows);
		});
	}
	private async applyRouteControl(propose: () => MapSnapshot['document'], confirm?: { title: string; message: string }, onAccepted?: () => void): Promise<void> {
		const expected = this.snapshot, generation = this.generation; if (!expected || this.busy || this.pendingRoute) return;
		if (this.pendingArea || this.pendingBoundary || this.pendingPlacement || this.mapTool) { new Notice('Finish or cancel the current edit first.'); return; }
		try {
			const proposed = propose();
			if (confirm && !await confirmMapsAction(this.app, confirm.title, confirm.message, 'Apply')) return;
			if (generation !== this.generation || this.snapshot !== expected) throw new Error('Map changed before accepting the route control. Reload and review.');
			await this.save(next => { next.layers = proposed.layers; next.views = proposed.views; }, expected, undefined, onAccepted, true);
		} catch (error) { if (!this.pendingRoute) this.routeError = error instanceof Error ? error.message : 'Route change refused. The previous graph was preserved.'; this.refreshRouteDetails(); }
	}
	private async retryRouteConnection(connection: RouteConnection): Promise<void> {
		const doc = this.snapshot?.document, graph = doc && routesLayer(doc)?.routes; if (!doc || !graph) return;
		await this.applyRouteControl(() => {
			const proposed = rerouteConnection(doc, connection.id), changed = routesLayer(proposed)!.routes!.connections.find(c => c.id === connection.id)!;
			if (changed.attempt && !changed.edgeIds.length) {
				// A requested retry that fails becomes the same manual draft/exception flow. No failed proposal is saved here.
				this.beginRoute();
				const session = this.pendingRoute;
				if (session?.mode === 'draw') {
					const ids = [connection.from]; let at = connection.from;
					for (const id of connection.edgeIds) { const edge = graph.edges.find(e => e.id === id)!; at = edge.from === at ? edge.to : edge.from;
						const node = graph.nodes.find(n => n.id === at)!; if (node.role === 'waypoint' || node.lineage || edge.placementState === 'pinned') ids.push(at); }
					if (ids[ids.length - 1] !== connection.to) ids.push(connection.to);
					session.anchors = [...new Set(ids)].map(id => { const node = graph.nodes.find(n => n.id === id)!; return { type: 'node', nodeId: id, point: node.point }; });
					this.updateRouteDraft();
				}
				throw new ManualRouteFailure('No valid terrain route reaches these endpoints. Review the manual draft or cancel.');
			}
			return proposed;
		});
	}
	private async deleteRouteConnection(connection: RouteConnection): Promise<void> {
		const expected = this.snapshot, generation = this.generation; if (!expected || this.busy) return;
		const choice = await chooseMapsAction(this.app, 'Remove generated connection', 'Remove only this pair’s demand. Shared edges still used by other connections and protected geometry survive.',
			[{ value: 'later', label: 'Remove / regenerate later' }, { value: 'prevent', label: 'Prevent auto-generation' }]);
		if (!choice || generation !== this.generation || this.snapshot !== expected) return;
		await this.applyRouteControl(() => removeGeneratedConnection(expected.document, connection.id, choice === 'prevent'));
	}
	private openRouteConnections(nodeKey: string, connectionId = ''): void {
		if (!this.snapshot || this.pendingRoute) return;
		const node = routesLayer(this.snapshot.document)?.routes?.nodes.find(n => n.id === nodeKey || n.objectId === nodeKey);
		this.selectLocation(node?.objectId ?? nodeKey, this.presentedRows);
		this.routeConnectionNode = node?.id ?? nodeKey; this.routeConnectionId = connectionId; this.routeConnectionsOpen = true;
		this.refreshRouteDetails();
	}
	private renderRouteConnections(panel: HTMLElement): void {
		const doc = this.snapshot!.document, graph = routesLayer(doc)?.routes;
		const header = panel.createDiv('saga-maps-panel-header'); header.createEl('h3', { text: 'Route connections' });
		this.iconButton(header, 'Close connections', 'x', () => { this.routeConnectionsOpen = false; this.refreshRouteDetails(); });
		const rows = this.locationRows(doc), name = (id: string) => this.routeNodeName(id);
		const identity = panel.createDiv('saga-maps-detail-identity'), heading = identity.createDiv('saga-maps-detail-heading'); heading.createEl('h2', { text: name(this.routeConnectionNode) });
		const controls = panel.createDiv('saga-maps-route-editor');
		const current = graph?.connections.find(c => c.id === this.routeConnectionId);
		const selected = mapsSelect(controls, [['', 'New destination pair'], ...(graph?.connections ?? []).filter(c => c.from === this.routeConnectionNode || c.to === this.routeConnectionNode).map(c => [c.id, `${name(c.from)} ↔ ${name(c.to)} · ${mapKindLabel(c.policy)}${!c.edgeIds.length && c.policy !== 'blocked' ? ' · no path' : ''}`] as const)], current?.id ?? '',
			{ 'aria-label': 'Route connection', 'data-maps-focus': 'route-connection' }, (el, run) => this.listen(el, 'change', run));
		this.listen(selected, 'change', () => { this.routeConnectionId = selected.value; this.refreshRouteDetails(); });
		const anchors = new Map<string, RouteAnchor>();
		for (const n of graph?.nodes ?? []) anchors.set(n.id, { type: 'node', nodeId: n.id, point: n.point });
		for (const object of doc.objects) if (object.geometry?.type === 'point' && !object.needsAttention && !graph?.nodes.some(n => n.objectId === object.id)) anchors.set(object.id, { type: 'location', objectId: object.id, point: object.geometry.point });
		const destinations = [...anchors].map(([id, a]) => [id, a.type === 'location' ? rows.find(r => r.object?.id === a.objectId)?.title ?? a.objectId : name(id)] as const);
		const onChange = (el: HTMLSelectElement, run: () => void) => this.listen(el, 'change', run);
		const from = mapsSelect(controls.createEl('label', { text: 'From' }), destinations, current?.from ?? this.routeConnectionNode, { 'aria-label': 'Connection from', 'data-maps-focus': 'route-from' }, onChange);
		const to = mapsSelect(controls.createEl('label', { text: 'To' }), destinations, current?.to ?? destinations.find(d => d[0] !== this.routeConnectionNode)?.[0] ?? '', { 'aria-label': 'Connection to', 'data-maps-focus': 'route-to' }, onChange);
		from.disabled = true; to.disabled = !!current || this.busy;
		const policy = mapsSelect(controls.createEl('label', { text: 'Policy' }), [['auto', 'Auto'], ['required', 'Required'], ['blocked', 'Blocked']], current?.policy ?? 'required', { 'aria-label': 'Connection policy', 'data-maps-focus': 'route-policy' }, onChange); policy.disabled = this.busy;
		panel.createDiv({ cls: 'saga-maps-hint', text: 'Required routes this pair over terrain, even with automatic routes off. Auto leaves demand to generation. Blocked prevents this direct automatic demand; indirect travel remains possible.' });
		this.button(panel, 'Apply policy', () => {
			const a = anchors.get(from.value), b = anchors.get(to.value); if (!a || !b) { this.routeError = 'Choose two placed destinations.'; this.refreshRouteDetails(); return; }
			const target = current ?? graph?.connections.find(c => c.from === from.value && c.to === to.value || c.from === to.value && c.to === from.value);
			void this.applyRouteControl(() => setRouteConnectionPolicy(doc, a, b, policy.value as RouteConnection['policy'], { allowProtected: true }), policy.value === 'blocked' && target?.edgeIds.length ? { title: 'Block connection', message: `Remove the ${target.origin === 'authored' ? 'authored ' : ''}${target.policy === 'required' ? 'Required ' : ''}intent for ${this.connectionName(target)}. Corridors used by other connections and protected geometry are kept. This pair will have no direct automatic demand; travel through surviving roads remains possible.` } : undefined);
		}, 'check', 'route-policy-apply');
		if (current) {
			panel.createDiv({ cls: 'saga-maps-hint', text: `${this.connectionName(current)}${current.origin === 'authored' ? ' · Authored' : ''}.` });
			for (const issue of routeConnectionIssues(doc, current)) panel.createDiv({ cls: 'saga-maps-warning', text: issue });
			if (current.policy !== 'blocked') this.button(panel, 'Retry connection routing', () => { void this.retryRouteConnection(current); }, 'refresh-cw', 'route-connection-retry');
			if (current.origin === 'generated' && current.policy === 'auto') this.button(panel, 'Remove connection…', () => { void this.deleteRouteConnection(current); }, 'trash-2', 'route-connection-remove');
			const shared = (graph?.edges ?? []).filter(e => current.edgeIds.includes(e.id) && graph!.connections.filter(c => c.edgeIds.includes(e.id)).length > 1);
			if (shared.length) panel.createDiv({ cls: 'saga-maps-hint', text: `Shares geometry with: ${graph!.connections.filter(c => c.id !== current.id && c.edgeIds.some(id => shared.some(e => e.id === id))).map(c => this.connectionName(c)).join('; ')}.` });
		}
	}
	private objectActions(row: MapLocationRow): { label: string; icon: string; run: () => void }[] {
		if (this.imageSnapshot) return this.imageObjectActions(row);
		const expected = this.snapshot!;
		const actions: { label: string; icon: string; run: () => void }[] = [];
		const add = (label: string, icon: string, run: () => void) => actions.push({ label, icon, run });
		const object = row.object;
		if (object?.geometry?.type === 'point') this.pinIconActions(actions, object);
		const resolved = !row.path || this.app.vault.getAbstractFileByPath(row.path) instanceof TFile;
		if (row.path) add('Open lore', 'arrow-up-right', () => this.openLore(row.path!));
		if (!resolved) add('Review unresolved binding', 'triangle-alert', () => { new Notice(`Restore or repair ${row.path} in Lore, or unlink this map association. Its placement is preserved.`); });
		if (resolved && (!object?.geometry || object.geometry.type === 'point')) {
			if (!object?.areaRole && (!object?.geometry || object.geometry.type === 'point')) add(object?.geometry ? 'Move' : 'Place manually', 'move', () => this.beginPlacement(row));
			if (row.path && row.state === 'unplaced') add('Auto-place', 'wand-sparkles', () => this.autoPlace(row.path!));
			if (row.state === 'generated' && object?.geometry?.type === 'point') {
				const point = object.geometry.point; add('Accept and pin', 'pin', () => this.commitPoint(expected, row, point));
			}
		}
		if (!object) {
			return actions;
		}
		if (object.geometry?.type === 'point' && routesSupported(expected.document)) add('Route connections', 'waypoints', () => this.openRouteConnections(object.id));
		const area = !!areaKind(expected.document.scale) && object.kind === areaKind(expected.document.scale) && object.geometry?.type === 'polygon';
		// A V2 area is what the area topology lists, administrative or semantic; its footprint is edited on the hidden mesh.
		const role = object.geometry?.type === 'multipolygon' ? areaRole(expected.document, object.id) : null;
		if (role) {
			add('Edit area', 'brush', () => this.beginArea(object.id));
			if (role === 'semantic' && object.kind === 'natural-feature' && forestCartographySupported(expected.document) && (!row.path || row.kind === 'Natural feature' || row.kind === 'Not set') && !object.needsAttention && areasCurrent(expected.document)) {
				// Forest and Mountain are classifications of the same Natural feature area; each offers the way back.
				if (object.feature === 'forest' || object.feature === 'mountain') {
					const feature = object.feature;
					add('Change to Natural feature', feature === 'forest' ? 'trees' : 'mountain', () => { void this.save(next => setIllustratedFeature(next, object.id, feature, false), expected); });
				} else {
					add('Change to Forest', 'trees', () => { void this.save(next => { setIllustratedFeature(next, object.id, 'forest', true); this.showAreas(next, object.id); }, expected); });
					add('Change to Mountain', 'mountain', () => { void this.save(next => { setIllustratedFeature(next, object.id, 'mountain', true); this.showAreas(next, object.id); }, expected); });
				}
			}
			if (object.placementState === 'generated') add('Accept and pin', 'pin', () => {
				if (object.lorePath) void this.linkArea(object.lorePath, object.id, 'pinned', expected);
				else void this.save(next => { next.objects.find(item => item.id === object.id)!.placementState = 'pinned'; }, expected);
			});
		} else if (!object.geometry && expected.document.generator.v2 && expected.document.layers.length && resolved) {
			// An Unplaced object can take a footprint and keep its identity and bindings: a Region as an administrative area, a feature or site as a semantic one.
			const kind = (SEMANTIC_AREA_KINDS as readonly string[]).includes(object.kind) ? object.kind : row.kind === 'Natural feature' ? 'natural-feature' : 'site';
			if (administrativeKinds(expected.document).includes(row.kind.toLowerCase())) add('Draw administrative area', 'layout-grid', () => this.beginArea(object.id, { role: 'administrative', kind: row.kind.toLowerCase() }));
			else if (['Natural feature', 'Site', 'Not set'].includes(row.kind) || !row.path) add('Draw semantic area', 'brush', () => this.beginArea(object.id, { role: 'semantic', kind }));
		}
		if (area) {
			if (object.placementState === 'generated') add('Accept and pin', 'pin', () => {
				if (object.lorePath) void this.linkArea(object.lorePath, object.id, 'pinned', expected);
				else void this.save(next => { next.objects.find(item => item.id === object.id)!.placementState = 'pinned'; }, expected);
			});
			if (expected.document.scale !== 'world') add(`Edit ${MAP_SCALE_CONTRACTS[expected.document.scale].childKind} boundary`, 'move', () => { this.pendingBoundary = { expected, objectId: object.id }; this.pendingPlacement = null; this.render(); });
		}
		// A larger map's copy of a City can have no Lore of its own and still be that City.
		if (!object.lorePath) { const navigation = this.navigationChildStatus(object.id); if (navigation?.status === 'valid') add('Open child map', 'map', () => { void this.navigateMap(navigation); }); }
		if (object.lorePath) {
			const child = this.childStatus(object.id), navigation = child ?? this.navigationChildStatus(object.id);
			if (navigation?.status === 'valid') add('Open child map', 'map', () => { void this.navigateMap(navigation); });
			else if (resolved) {
				const existing = this.hierarchy.maps.find(map => map.locationPath === object.lorePath && map.mapId !== expected.document.mapId);
				const generates = supportedChildGeneration(row.kind) && (expected.document.generator.id === 'continent-v2' ? ['Country', 'Region'] : expected.document.generator.id === 'region-v2' ? ['Region', ...(object.geometry?.type === 'point' ? ['City', 'Village'] : [])] : [MAP_SCALE_CONTRACTS[expected.document.scale].childKind]).includes(row.kind);
				if (existing?.source === 'image') add('Open map', 'map', () => { const file = this.app.vault.getAbstractFileByPath(object.lorePath!); if (file instanceof TFile) void openPrimaryLocationMap(this.plugin, file).catch(error => new Notice(error instanceof Error ? error.message : 'Map could not be opened.')); });
				else if (existing && !(generates && fillsEmptyMap(existing, row.kind))) add('Bind existing child map', 'link', () => { void this.childAction(row, false); });
				else if (generates) add(`Generate ${row.kind} child map`, 'map', () => { void this.childAction(row, true); });
				else add('Child generator unavailable', 'info', () => { new Notice('Child maps support regions, countries and continents at their parent scale, and cities and villages placed as points on a region map. Review the Kind in Lore Details or bind an existing map.'); });
			}
			// A linked area's explicit link actions; ending the link is never a side effect of unlinking.
			for (const offer of this.linkOffers(expected.document.mapId, object.id, 'parent')) {
				if (offer === 'take') add('Take child’s changes', 'arrow-up-from-line', () => this.runLinkAction('take', object.id));
				if (offer === 'detach') add('Detach geography', 'unlink-2', () => this.runLinkAction('detach', object.id));
			}
			if (child) add('Unlink child map', 'unlink', () => { void this.save(next => { next.childMaps = next.childMaps.filter(binding => binding.objectId !== object.id); }, expected); });
		}
		// A place that has a note on any of its maps is called what that note is called.
		const shared = this.sharedPlaces(object.id);
		if (!object.lorePath && !shared.some(place => place.object.lorePath) && (shared.length || expected.document.generator.v2?.imported || object.name || namesWater(object) || role === 'semantic' && (object.feature === 'forest' || object.feature === 'mountain') && forestCartographySupported(expected.document))) add('Rename', 'pencil', () => { void (async () => {
			const generation = this.generation, name = await requestMapName(this.app, object.name ?? row.title, shared.map(place => mapLabel(place.map.locationPath)));
			// A reroll of the locations may drop a generated point, but never one the author has named.
			if (name !== null && generation === this.generation) await this.save(next => { const target = next.objects.find(item => item.id === object.id)!; target.name = name; if (shared.length && target.geometry?.type === 'point' && target.placementState === 'generated') target.placementState = 'pinned'; }, expected);
		})(); });
		const difference = this.noteDifference(object.id); if (difference) add(difference.action, 'link-2', () => { void this.completeNote(object.id); });
		if (!object.lorePath && (object.geometry?.type === 'point' || area || role)) {
			add('Link existing Location', 'link', () => { this.selected = object.id; void this.linkSelected(); });
			add('Create Location', 'plus', () => { this.selected = object.id; void this.promoteSelected(); });
			// Unlinked candidates keep the child-map entry, with the existing Create/Link prerequisite.
			// No child map or Lore note is made by this guidance action.
			const childKind = (object.kind === 'city' || object.kind === 'village') && object.geometry?.type === 'point' && expected.document.generator.id === 'region-v2' ? object.kind === 'city' ? 'City' : 'Village' :
				(role === 'administrative' || area) && administrativeKinds(expected.document).includes(object.kind) ? mapKindLabel(object.kind) : '';
			if (childKind && supportedChildGeneration(childKind)) add(`Generate ${childKind} child map`, 'map', () => {
				new Notice(`This ${childKind.toLowerCase()} has no location note yet. Use Create location or Link existing location first; its child map is then generated from this map.`);
			});
		}
		// In a divided map the land of an unplaced area becomes a free generated area at once. For a generated area with no Lore
		// and no child map that would only swap it for another one, so it is not offered: such an area is edited or removed.
		if (!mapObjectUnplaceReason(expected.document, object.id)) add('Unplace', 'circle-slash', () => { void this.save(next => unplaceMapObject(next, object.id), expected); });
		if (!mapObjectRemovalReason(expected.document, object.id)) add(role ? 'Remove area' : 'Remove from map', 'x', () => { void this.removeLocation(row); });
		// A Continent's area is a Country or a direct Region. Until Lore or a child map says which, the author can.
		if (role === 'administrative' && !object.lorePath && !this.childStatus(object.id)) for (const kind of administrativeKinds(expected.document)) if (kind !== object.kind)
			add(kind === 'country' ? 'Make this a Country' : 'Make this a direct Region', 'replace', () => { void this.save(next => { setAreaKind(next, object.id, kind); }, expected); });
		if (object.lorePath) add('Unlink', 'unlink', () => { void this.save(next => {
			delete next.objects.find(item => item.id === object.id)!.lorePath; next.childMaps = next.childMaps.filter(binding => binding.objectId !== object.id);
		}, expected); });
		if (object.placementState === 'pinned' && role !== 'semantic') add('Unpin', 'pin-off', () => { void (async () => {
			const generation = this.generation;
			if (await confirmMapsAction(this.app, 'Unpin placement', `This geometry becomes generated and may change when ${role ? 'areas' : area ? 'subdivisions' : 'settlements'} are regenerated. Lore facts remain unchanged.`, 'Unpin') && generation === this.generation)
				await this.save(next => { const target = next.objects.find(item => item.id === object.id)!; target.placementState = 'generated'; target.origin = 'generated'; }, expected);
		})(); });
		return actions;
	}
	private contextMenu(event: MouseEvent, row?: MapLocationRow, point?: MapPoint): void {
		event.preventDefault(); event.stopPropagation();
		if (this.imageSnapshot) {
   const expected=this.imageSnapshot,generation=this.generation,menu=new Menu(),doc=expected.document,key=(event.target as Element).closest('[data-map-selection]')?.getAttribute('data-map-selection'),route=doc.routes?.find(r=>r.id===key);
   const add=(label:string,icon:string,run:()=>void)=>menu.addItem(item=>item.setTitle(label).setIcon(icon).onClick(()=>{if(expected===this.imageSnapshot&&generation===this.generation&&!this.busy)run();}));
   if(route){add('Edit route','pencil',()=>this.beginImageRoute(undefined,route.id));add('Remove route','trash-2',()=>{void this.removeImageRoute(route.id);});}
   else if(row)for(const action of this.imageObjectActions(row))add(action.label,action.icon,action.run);
   else if(point){add('Create Location here','plus',()=>{void this.promoteSelected(point);});add('Add unlinked point','map-pin',()=>{void this.addImagePoint(point);});}
   const start=row?.object?.geometry?.type==='point'?row.object.geometry.point:point;
   if(start)add('Add new route','signpost',()=>this.beginImageRoute(start));
   if(start)add('Plan travel from here','route',()=>this.startTravelPlan(this.planEnd(row,start)));menu.showAtMouseEvent(event);return;
  }

		// No menu while a map tool holds the clicks, as on image maps.
		if (!this.snapshot || this.busy || this.mapTool) return;
		const expected = this.snapshot, generation = this.generation;
		const menu = new Menu();
		const add = (label: string, icon: string, run: () => void) => menu.addItem(item => item.setTitle(label).setIcon(icon).onClick(() => {
			if (generation === this.generation && this.snapshot === expected && !this.busy) run();
		}));
		const key = (event.target as SVGElement | null)?.getAttribute('data-map-selection') ?? '', graph = routesLayer(expected.document)?.routes;
		const edge = graph?.edges.find(e => e.id === key), node = graph?.nodes.find(n => n.id === key);
		if (edge) {
			if (!this.selectedRoutes.has(edge.id)) this.selectLocation(edge.id, this.presentedRows);
			const ids = new Set(this.selectedRoutes);
			if (ids.size > 1 && !this.pendingRoute) add('Merge routes', 'merge', () => this.beginRouteMerge(ids));
			add(ids.size > 1 ? 'Remove routes' : 'Remove route', 'trash-2', () => { void this.removeRoutes(ids); });
			for (const routeClass of ROUTE_CLASSES) add(`Set class: ${mapKindLabel(routeClass)}`, 'signpost', () => { void this.applyRouteControl(() => setRouteClasses(expected.document, ids, routeClass)); });
		} else if (node) {
			this.selectLocation(node.id, this.presentedRows); add('Route connections', 'waypoints', () => this.openRouteConnections(node.id));
		} else if (row) {
			this.selectLocation(row.key, this.presentedRows);
			for (const action of this.objectActions(row)) add(action.label, action.icon, action.run);
		}
		else if (point && point.every(value => value >= 0 && value <= 1)) {
			add('Link existing Location here', 'link', () => { void (async () => {
				const path = await chooseMapLocation(this.app, this.plugin);
				if (path && generation === this.generation) await this.place(path, point, 'pinned', undefined, expected);
			})(); });
			add('Create Location here', 'plus', () => { void this.promoteSelected(point, expected); });
			const selected = this.locationRows(expected.document).find(item => item.key === this.selected);
			if (selected && (!selected.object?.geometry || selected.object.geometry.type === 'point'))
				add(selected.object?.geometry ? 'Move selected here' : 'Place selected here', 'map-pin', () => this.commitPoint(expected, selected, point));
		}
		const start = row?.object?.geometry?.type === 'point' ? row.object.geometry.point : node?.point ?? point;
		if (start && start.every(value => value >= 0 && value <= 1) && routesSupported(expected.document) && expected.document.layers.length)
			add('Add new route', 'signpost', () => this.beginRoute(undefined, snapRouteAnchor(expected.document, start, row || node ? 0 : .012)));
		const planFrom = row?.object?.geometry?.type === 'point' ? row.object.geometry.point : point;
		if (planFrom && planFrom.every(value => value >= 0 && value <= 1) && expected.document.generator.v2?.recipe.extent)
			add('Plan travel from here', 'route', () => this.startTravelPlan(this.planEnd(row, planFrom)));
		if (routesLayer(expected.document) && !this.pendingRoute) add('Purge all routes', 'trash-2', () => { void this.purgeAllRoutes(); });
		menu.showAtMouseEvent(event);
	}
	private async freshMapAfterRemoval(removed: NonNullable<import('../maps/storage/maps-storage').MapsChange['removed']>): Promise<void> {
		const owner = this.owner; if (!owner || this.closed) return;
		await this.setState({ pending: true, ownerId: owner.id, ownerKind: owner.kind }, { history: false });
		const generation = this.generation, catalog = JSON.stringify(this.plugin.getActiveLoreCatalog()), current = () => !this.closed && generation === this.generation && JSON.stringify(this.plugin.getMapsOwner()) === JSON.stringify({ status: 'ready', owner });
		try {
			const file = this.app.vault.getAbstractFileByPath(removed.locationPath); if (!(file instanceof TFile)) throw new Error('This Location note is missing.');
			await this.plugin.geography.eligible(file);
			const source = await this.plugin.lorePreparation.readAuthoritative(file), village = removed.village ? firstVillageRecord(readGeographyField(source, 'population')) : undefined;
			const sourceCurrent = this.plugin.lorePreparation.guardAuthoritative(file, source);
			const guarded = () => current() && sourceCurrent() && catalog === JSON.stringify(this.plugin.getActiveLoreCatalog()) && file.path === removed.locationPath;
			const existing = (await this.plugin.maps.geographyInfo(owner, removed.locationPath)).primary;
			let id = existing?.mapId;
			if (!id) {
				try { id = (await this.plugin.maps.create(owner, removed.locationPath, crypto.randomUUID(), guarded, removed.scale, village)).document.mapId; }
				catch (error) { id = (await this.plugin.maps.geographyInfo(owner, removed.locationPath)).primary?.mapId; if (!id) throw error; }
			}
			if (current()) await this.setState({ mapId: id, ownerId: owner.id, ownerKind: owner.kind }, { history: false });
		} catch (error) { if (generation === this.generation) { this.busy = false; this.error = String(error); this.render(); } }
	}
	private trashButton(parent: HTMLElement, doc: MapRecord): void {
		const button = this.iconButton(parent, 'Remove map content', 'trash-2', () => {
			if (this.pendingArea || this.pendingInfluence || this.pendingRoute || this.imageRouteDraft || this.timeline.isAssigning) { new Notice('Apply or cancel the current edit first.'); return; }
			const menu = new Menu(), expected = this.imageSnapshot ?? this.snapshot;
			if (!expected) return;
			const add = (title: string, run: () => void) => menu.addItem(item => item.setTitle(title).setIcon('trash-2').onClick(() => { if (!this.busy && expected === (this.imageSnapshot ?? this.snapshot)) run(); }));
			if (isImageMap(doc) ? doc.routes?.length : routesLayer(doc)) add('Remove routes', () => { if (isImageMap(doc)) void this.removeAllImageRoutes(); else void this.purgeAllRoutes(); });
			if (doc.objects.some(o => !o.areaRole && o.geometry?.type !== 'multipolygon' && o.geometry?.type !== 'polygon')) add('Remove locations', () => { void this.removeObjects(false); });
			if (doc.objects.some(o => o.areaRole || o.geometry?.type === 'multipolygon' || o.geometry?.type === 'polygon')) add('Remove areas', () => { void this.removeObjects(true); });
			if (!isImageMap(doc) && doc.generator.v2?.influence) add('Remove influence canvas', () => { void this.removeSavedInfluence(); });
			menu.addSeparator();
			menu.addItem(item => { const title = this.contentEl.ownerDocument.createDocumentFragment(), label = this.contentEl.ownerDocument.createElement('span'); label.className = 'saga-maps-trash-remove'; label.textContent = 'Remove map'; title.appendChild(label); item.setTitle(title).setIcon('trash-2').setWarning(true).onClick(() => { void this.removeCurrentMap(); }); });
			const box = toolbarAnchor(button); menu.showAtPosition({ x: box.left, y: box.bottom });
		}, 'map-trash'); button.setAttribute('aria-haspopup', 'menu');
	}
	private async removeCurrentMap(): Promise<void> {
		const expected = this.imageSnapshot ?? this.snapshot, owner = this.owner, generation = this.generation;
		if (!expected || !owner || this.busy) return;
		if (!await confirmMapsAction(this.app, 'Remove map', `Delete the map of ${mapLabel(expected.document.locationPath)}, including its routes, locations, areas, named views and influence drawing? Connected maps are unlinked and their shared geography detached. Child maps, their geography, Lore notes and image files are kept. Assigned journeys may need review. Open copies return to an empty map for this Location.`, 'Remove map') || generation !== this.generation) return;
		this.busy = true; this.render();
		try { await this.plugin.maps.removeMap(owner, expected, () => !this.closed && generation === this.generation); }
		catch (error) { if (generation === this.generation) this.error = String(error); }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private async removeAllImageRoutes(): Promise<void> {
		const expected = this.imageSnapshot, generation = this.generation;
		if (expected && await confirmMapsAction(this.app, 'Remove routes', 'Remove every authored route on this map? Assigned journeys will need review. Lore and areas stay as they are.', 'Remove routes') && generation === this.generation) await this.saveImageMap(next => { delete next.routes; }, expected);
	}
	private async removeSavedInfluence(): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation;
		if (!expected || !owner || !await confirmMapsAction(this.app, 'Remove influence canvas', 'Remove the saved influence drawing? Generated geography stays as it is. This is separate from clearing a painting draft.', 'Remove drawing') || generation !== this.generation) return;
		try { this.snapshot = await this.plugin.maps.removeInfluence(owner, expected, () => generation === this.generation && !this.closed); this.render(); }
		catch (error) { new Notice(String(error)); }
	}
	private async removeObjects(areas: boolean): Promise<void> {
		const expected = this.imageSnapshot ?? this.snapshot, generation = this.generation; if (!expected) return;
		const targets = expected.document.objects.filter(o => !!(o.areaRole || o.geometry?.type === 'multipolygon' || o.geometry?.type === 'polygon') === areas);
		const available = targets.filter(o => !mapObjectRemovalReason(expected.document, o.id));
		if (!available.length) { new Notice('Unplace, unlink or detach protected objects through their details before removing them.'); return; }
		if (!await confirmMapsAction(this.app, areas ? 'Remove areas' : 'Remove locations', `Remove ${available.length} unprotected ${areas ? 'areas' : 'locations'} from this map? ${targets.length - available.length} protected or linked objects are kept. Lore and child maps are preserved.`, 'Remove') || generation !== this.generation) return;
		const edit = (next: MapRecord) => removeMapObjects(next, available.map(object => object.id));
		if (this.imageSnapshot) await this.saveImageMap(edit, this.imageSnapshot); else await this.save(edit, this.snapshot);
	}
	private locationBatchBlocked(): boolean {
		return this.closed || this.busy || !!(this.pendingRoute || this.pendingArea || this.pendingBoundary || this.pendingPlacement || this.pendingInfluence || this.imageRouteDraft || this.mapTool) || this.timeline.isAssigning;
	}
	private async editCheckedLocations(action: 'unplace' | 'remove'): Promise<void> {
		const imageExpected = this.imageSnapshot, proceduralExpected = this.snapshot, expected = imageExpected ?? proceduralExpected, generation = this.generation;
		if (!expected || this.locationBatchBlocked()) return;
		const selected = filterMapLocations(this.presentedRows, this.query, this.placementFilter).filter(row => this.checkedLocations.has(row.key));
		const reason = action === 'remove' ? mapObjectRemovalReason : mapObjectUnplaceReason;
		const available = selected.filter(row => !reason(expected.document, row.key)).map(row => row.key);
		if (!available.length) return;
		const verb = action === 'remove' ? 'Remove' : 'Unplace', kept = selected.length - available.length;
		const message = `${verb} ${available.length} selected locations and sites? ${kept ? `${kept} unavailable or protected selected rows will be kept. ` : ''}Lore notes and child maps are preserved.${action === 'remove' ? ' Removed areas release their land through the existing area rules; eligible surviving neighbours may be enlarged and pinned.' : ' Location identities and bindings are kept.'}`;
		if (!await confirmMapsAction(this.app, `${verb} selected locations`, message, verb) || generation !== this.generation || this.locationBatchBlocked()) return;
		// The confirmation covers this exact snapshot, never whichever document happens to be current later.
		if ((this.imageSnapshot ?? this.snapshot) !== expected || !this.plugin.maps.isCurrent(expected)) { new Notice('Map changed during review. Select and review the rows again.'); return; }
		const edit = (next: MapRecord) => { if (action === 'remove') removeMapObjects(next, available); else for (const id of available) unplaceMapObject(next, id); };
		if (imageExpected) await this.saveImageMap(edit, imageExpected);
		else await this.save(edit, proceduralExpected);
	}
	private createDetailsPanel(workspace: HTMLElement): HTMLElement { return workspace.createEl('aside', {cls:'saga-maps-details saga-maps-panel', attr:{'aria-label':'Location details'}}); }
	/** The fourth source beside generating and importing. Nothing changes until Place here, or at once for a Location the
	 * Atlas already holds. Cancelling comes back to this map. */
	private async useAtlasSource(document: MapRecord): Promise<void> {
		// Choosing the Atlas as this map's source is where its connection is decided. Declining leaves this map as it is.
		if (!await requestAtlasConnection(this.plugin, 'map')) return;
		const owner = this.owner, mapId = this.mapId, generation = this.generation, file = this.app.vault.getAbstractFileByPath(document.locationPath);
		if (!owner || this.busy) return;
		try {
			if (!(file instanceof TFile)) throw new Error('This Location note is missing, so the atlas cannot be chosen for it.');
			if (!await confirmAtlasOverOwnMap(this.plugin, owner, file) || generation !== this.generation) return;
			const placed = (await this.plugin.maps.atlasInfo(owner, file.path))?.focus;
			if (placed) await this.plugin.maps.placeOnAtlas(owner, file.path, placed, true, () => generation === this.generation);
			if (generation !== this.generation) return;
			await this.leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { atlas: true, ownerId: owner.id, ownerKind: owner.kind, ...(placed ? { focus: file.path } : { locate: file.path, primary: true, fromMap: mapId }) } });
		} catch (error) { new Notice(error instanceof Error ? error.message : 'The atlas could not be chosen.'); }
	}
	/** A placed Location on any map also offers the Atlas, in this same leaf and back. Asked per selection, never held. */
	private atlasNavigation(panel: HTMLElement, path: string, key: string): void {
		const owner = this.owner, mapId = this.mapId; if (!owner) return;
		void this.plugin.maps.atlasInfo?.(owner, path).then(info => {
			const group = panel.querySelector<HTMLElement>('.saga-maps-detail-navigation');
			if (!info?.focus || this.closed || this.selected !== key || this.owner !== owner || !group?.isConnected) return;
			this.button(group, 'Show in atlas', () => { void this.leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { atlas: true, ownerId: owner.id, ownerKind: owner.kind, focus: path, fromMap: mapId } }); }, 'globe', 'show-in-atlas').addClass('saga-maps-secondary-action');
		}).catch(() => {});
	}
	private renderDetails(panel: HTMLElement, row?: MapLocationRow): void {
		this.renderDetailsBody(panel, row);
		const gallery = panel.querySelector<HTMLElement>('.saga-maps-location-gallery');
		this.locationGallery.bind(gallery, gallery?.getAttribute('data-lore-path') ?? null);
		if (this.busy && this.jobLabel === 'routes') {
			if (!this.job?.signal.aborted) createMapGenerationProgress(panel, this.jobProgress ?? mapGenerationProgress('routes'), true);
			this.button(panel, 'Cancel generation', () => this.cancelGeneration(), 'x').disabled = false;
		}
		this.layoutDetails(panel);
	}
	/** Every inspector kind shares fixed identity/actions and one independently scrolling body. */
	private layoutDetails(panel: HTMLElement): void {
		const children = Array.from(panel.children);
		const header = panel.createDiv('saga-maps-detail-header'), middle = panel.createDiv('saga-maps-detail-middle'), footer = panel.createDiv('saga-maps-detail-footer');
		for (const child of children) {
			if (child.hasClass('saga-maps-panel-header') || child.hasClass('saga-maps-detail-identity') || child.hasClass('saga-maps-detail-navigation') || child.hasClass('saga-maps-location-gallery')) header.appendChild(child);
			else if (child.hasClass('saga-maps-detail-actions') || child.hasClass('saga-maps-detail-primary') || child.hasClass('saga-maps-button')) footer.appendChild(child);
			else middle.appendChild(child);
		}
		panel.setAttribute('aria-label', header.querySelector('h3')?.textContent ?? 'Map details');
	}
	/** One line in Messages. With an action it asks for something and turns the control orange; without one it only informs. */
	private message(parent: HTMLElement, text: string, action?: { label: string; icon: string; key: string; run: () => void } | null, attr: Record<string, string> = {}): HTMLElement {
		const line = parent.createDiv({ cls: action ? 'saga-maps-warning' : 'saga-maps-hint', attr }); line.createSpan({ text });
		if (action) this.button(line, action.label, action.run, action.icon, action.key); return line;
	}
	private updateMessageSeverity(): void {
		const control = this.contentEl.querySelector<HTMLElement>('.saga-maps-message-control'); if (!control) return;
		const messages = control.querySelector<HTMLElement>('.saga-maps-messages')!;
		const error = !!messages.querySelector('.saga-maps-error'), needed = !!messages.querySelector('.saga-maps-warning'), active = error || needed || !!messages.querySelector('.saga-maps-hint, .saga-maps-progress');
		// Orange means that something is the author's to do, and its button stands beside it. Information alone leaves the control as it is.
		control.toggleClass('is-error', error); control.toggleClass('is-warning', needed && !error);
		const summary = control.querySelector('summary')!;
		summary.setAttribute('aria-label', error ? 'Messages: errors or refusals' : needed ? 'Messages: something to do' : active ? 'Messages: information' : 'Messages: no active messages');
		summary.setAttribute('title', summary.getAttribute('aria-label')!);
		const empty = messages.querySelector('.saga-maps-no-messages');
		if (active) empty?.remove(); else if (!empty) messages.createDiv({ cls: 'saga-maps-muted saga-maps-no-messages', text: 'No active messages.' });
	}
	private renderRouteMessages(parent: HTMLElement): void {
		let panel = parent.querySelector<HTMLElement>('.saga-maps-route-messages');
		const doc = this.snapshot?.document, key = JSON.stringify([this.routeError, this.error, this.routeReport, !!this.pendingRoute, this.routeConnectionsOpen]);
		const held = this.routeMessagePresentation;
		if (panel && held?.panel === panel && held.document === doc && held.key === key) return;
		if (panel) { this.clearListeners(panel); panel.empty(); } else panel = parent.createDiv('saga-maps-route-messages');
		if (this.routeError && this.routeError !== this.error) panel.createDiv({ cls: 'saga-maps-error', text: this.routeMessage(this.routeError), attr: { role: 'alert' } });
		if (this.routeReport.length) {
			const warning = panel.createDiv({ cls: 'saga-maps-warning saga-maps-route-exclusions', attr: { 'data-maps-routes': 'report' } });
			this.button(warning, `${this.routeReport.length} Location${this.routeReport.length === 1 ? ' is' : 's are'} on water or outside this map’s land. Show Locations to move them onto land.`, () => this.selectLocation('route-ineligible:', this.presentedRows), 'triangle-alert', 'route-show-ineligible');
			this.iconButton(warning, 'Dismiss ineligible Location warning', 'x', () => { this.routeReport = []; if (this.selected === 'route-ineligible:') this.selectLocation('', this.presentedRows); else this.refreshRouteDetails(); }, 'route-dismiss-ineligible');
		}
		if (!doc) return;
		const review = routeConnectionIssueReader(doc), connections = routesLayer(doc)?.routes?.connections.filter(c => review(c).length) ?? [];
		const pending = new Set(doc.generator.v2?.inherited?.anchors.filter(a => a.attributes?.pending === 'true').map(a => a.ref.id));
		const graph = routesLayer(doc)?.routes, used = new Set(graph?.edges.flatMap(e => [e.from, e.to]) ?? []), isolated = graph?.nodes.filter(n => n.crossing && !used.has(n.id) && !pending.has(n.lineage?.crossingId ?? '')).length ?? 0;
		const loose = isolated ? graph?.nodes.find(n => n.crossing && !used.has(n.id) && !pending.has(n.lineage?.crossingId ?? '')) : undefined;
		if (loose) this.message(panel, `${isolated} route crossing${isolated === 1 ? ' has' : 's have'} no accepted local continuation. Review terrain and route connections.`, { label: isolated === 1 ? 'Show it' : 'Show the first', icon: 'map-pin', key: 'route-loose-crossing', run: () => this.selectLocation(loose.id, this.presentedRows) }, { 'data-maps-routes': 'crossing-review' });
		if (connections.length && !this.pendingRoute && !this.routeConnectionsOpen) {
			const warning = panel.createDiv({ cls: 'saga-maps-warning', text: `${connections.length} route connection${connections.length === 1 ? '' : 's'} need review.`, attr: { 'data-maps-routes': 'review' } });
			this.button(warning, 'Review connections', () => this.openRouteConnections(connections[0]!.from, connections[0]!.id), 'waypoints');
		} else if (!connections.length && staleLayers(doc).includes('routes') && !updatableLayers(doc).includes('routes')) this.message(panel, 'What some routes were drawn on has changed. They are kept as they are.');
		this.routeMessagePresentation = { document: doc, panel, key };
	}
	private renderDetailsBody(panel: HTMLElement, row?: MapLocationRow): void {
		this.timeline.clearDetails();
		// Plan travel owns the inspector while it's on, whatever is selected.
		if (this.travelPlan) { this.clearListeners(panel); panel.empty(); this.syncTravelPlan(); this.travelPlan.render(panel); return; }
		if (this.routeConnectionsOpen && !this.pendingRoute) { this.clearListeners(panel); panel.empty(); this.renderRouteConnections(panel); return; }
		this.clearListeners(panel); panel.empty();
		if (this.renderImageRouteDetails(panel)) return;
		if (this.pendingRoute?.mode === 'draw') {
			const header = panel.createDiv('saga-maps-panel-header'); header.createEl('h3', { text: 'Add new route' });
			this.routeSessionControls(panel); return;
		}
		if (this.selected === 'route-ineligible:') {
			const header = panel.createDiv('saga-maps-panel-header'); header.createEl('h3', { text: 'Ineligible locations' });
			this.iconButton(header, 'Close details', 'x', () => this.selectLocation('', this.presentedRows));
			const actions = panel.createDiv('saga-maps-ineligible-list');
			for (const item of this.routeReport) { const own = this.presentedRows.find(r => r.key === item.objectId); if (own) this.button(actions, `${own.title} — ${item.reason}`, () => this.selectLocation(own.key, this.presentedRows), 'map-pin'); }
			return;
		}
		if (!this.imageSnapshot && this.renderRouteDetails(panel)) return;
		if (this.selected.startsWith('timeline:') && this.timeline.renderDetails(panel, this.selected.slice(9))) return;
		const doc = this.imageSnapshot?.document ?? this.snapshot!.document;
		const node = (!isImageMap(doc) ? routesLayer(doc) : undefined)?.routes?.nodes.find(n => n.id === this.selected);
		if (node && !row) {
			const header = panel.createDiv('saga-maps-panel-header'); header.createEl('h3', { text: 'Route node details' });
			this.iconButton(header, 'Close details', 'x', () => this.selectLocation('', this.presentedRows));
			const identity = panel.createDiv('saga-maps-detail-identity'), heading = identity.createDiv('saga-maps-detail-heading'); heading.createEl('h2', { text: this.routeNodeName(node.id) });
			const actions = panel.createDiv('saga-maps-detail-actions'); actions.createDiv({ cls: 'saga-maps-section-label', text: 'Actions' });
			this.button(actions, 'Route connections', () => this.openRouteConnections(node.id), 'waypoints'); return;
		}
		const header = panel.createDiv('saga-maps-panel-header');
		header.createEl('h3', { text: row ? 'Location details' : 'Map details' });
		if (!row) {
			const lore = this.mapLoreFacts(), identity = panel.createDiv('saga-maps-detail-identity'), heading = identity.createDiv('saga-maps-detail-heading');
			panel.setAttribute('data-maps-map-facts', JSON.stringify(lore));
			heading.createEl('h2', { text: lore.title }); heading.createSpan({ cls: 'saga-maps-muted', text: isImageMap(doc) ? `${mapKindLabel(doc.settlement ?? doc.scale)} \u00b7 Image map` : mapKindLabel(this.mapKind(doc)) });
			panel.createDiv({ cls: 'saga-maps-location-gallery', attr: { 'data-lore-path': doc.locationPath } });
			const primary = panel.createDiv('saga-maps-detail-primary saga-maps-detail-navigation'); this.button(primary, 'Open lore', () => this.openLore(doc.locationPath), 'file-text').addClass('saga-maps-primary-action');
			// A City's statistics open from its details as well as from its profile.
			if (!isImageMap(doc) && doc.scale === 'city' && doc.generator.v2?.settlement) this.button(primary, 'Statistics', () => { void this.openMapConfiguration('statistics'); }, 'bar-chart-3').addClass('saga-maps-secondary-action');
			const facts = panel.createEl('dl', { cls: 'saga-maps-facts' });
			const parentId = (!isImageMap(doc) ? doc.generator.v2?.inherited?.parentMapId : undefined) ?? parentBindings(this.hierarchyStatuses(true), doc.mapId).find(binding => binding.status === 'valid')?.parentMapId;
			const parent = this.hierarchy.maps.find(map => map.mapId === parentId);
			this.detailFact(facts, 'Parent', parent ? mapLabel(parent.locationPath) : 'Not set', 'folder');
			const land = !isImageMap(doc) && doc.scale !== 'city' && !worldAtlas(doc) ? landSize(doc) : undefined;
			if (land) this.detailFact(facts, 'Size', `${formatKm(land.widthKm)} x ${formatKm(land.heightKm)}`, 'ruler');
			if (!isImageMap(doc) && doc.generator.v2) this.detailFact(facts, land ? 'Map frame' : 'Extent', `${formatKm(doc.generator.v2.recipe.extent.widthKm)} x ${formatKm(doc.generator.v2.recipe.extent.heightKm)}`, 'ruler');
			if (!isImageMap(doc)) this.geographyFacts(panel, facts);
			else {
				this.detailFact(facts, 'Image size', `${doc.image.width.toLocaleString()} \u00d7 ${doc.image.height.toLocaleString()} pixels`, 'image');
				const scale = this.detailFact(facts, 'Scale', this.imageCalibrationText(doc), 'ruler'); scale.setAttribute('data-image-calibration','');
				const actions = panel.createDiv('saga-maps-detail-actions'); actions.createDiv({cls:'saga-maps-section-label',text:'Actions'});
				this.button(actions, doc.calibration ? 'Recalibrate' : 'Set map scale', () => { if(this.pendingArea || this.pendingPlacement || this.timeline.isAssigning) {new Notice('Finish or cancel the current edit first.');return;} this.measure=[];this.drawMeasure?.(); }, 'ruler');
				if(doc.calibration)this.button(actions,'Clear calibration',()=>{void this.saveImageMap(next=>{delete next.calibration;});},'eraser');
			}
			this.populationFact(this.detailFact(facts, 'Population', lore.population, 'users'), doc.locationPath);
			if (!isImageMap(doc) && isVillageMap(doc)) this.button(primary, 'Statistics', () => { void this.openMapConfiguration('statistics'); }, 'bar-chart-3').addClass('saga-maps-secondary-action');
			return;
		}
		this.iconButton(header, 'Close details', 'x', () => {
			this.selectLocation('', this.locationRows(this.imageSnapshot?.document ?? this.snapshot!.document));
			const target = Array.from(this.contentEl.querySelectorAll<HTMLElement | SVGElement>('[data-map-selection]')).find(element =>
				element.getAttribute('data-map-selection') === row.key && (element.getAttribute('role') === 'button' || element.tagName === 'BUTTON'));
			target?.focus({ preventScroll: true });
		});
		const identity = panel.createDiv('saga-maps-detail-identity');
		identity.createSpan({ cls: 'saga-maps-location-dot is-selected', attr: { 'aria-hidden': 'true' } });
		const heading = identity.createDiv('saga-maps-detail-heading'); heading.createEl('h2', { text: row.title });
		heading.createSpan({ cls: 'saga-maps-muted', text: row.kind });
		if (row.path) panel.createDiv({ cls: 'saga-maps-location-gallery', attr: { 'data-lore-path': row.path } });
		if (row.path) this.atlasNavigation(panel, row.path, row.key);
		// Navigation actions lead (mockup's primary row); placement/link/protection actions follow the facts.
		const actions = this.objectActions(row), primary = new Set(['Open lore', 'Open child map', 'Open map']);
		const leading = actions.filter(action => primary.has(action.label)).sort((a, b) => Number(b.label === 'Open child map') - Number(a.label === 'Open child map'));
		if (leading.length) {
			const group = panel.createDiv('saga-maps-detail-primary saga-maps-detail-navigation');
			for (const action of leading) {
				const button = this.button(group, action.label, action.run, action.icon); button.addClass(action.label === 'Open child map' ? 'saga-maps-primary-action' : 'saga-maps-secondary-action');
				if (action.label === 'Open child map') {
					button.children[button.children.length - 1]?.addClass('saga-maps-child-map-full');
					button.createSpan({ cls: 'saga-maps-child-map-short', text: 'Open map', attr: { 'aria-hidden': 'true' } });
				}
			}
		}
		const facts = panel.createEl('dl', { cls: 'saga-maps-facts' });
		const fact = (label: string, value: string, icon: string) => {
			const group = facts.createDiv('saga-maps-fact'); const term = group.createEl('dt');
			setIcon(term.createSpan('saga-maps-icon'), icon); term.createSpan({ text: label });
			return group.createEl('dd', { text: value });
		};
		fact('Parent', row.parent, 'folder');
		const shared = row.object ? this.sharedPlaces(row.object.id) : [];
		if (shared.length) { const maps = fact('Also on', '', 'layers-2'); maps.addClass('saga-maps-shared-maps'); maps.setAttribute('data-maps-shared-place', row.key); for (const place of shared) { const name = mapLabel(place.map.locationPath), open = this.button(maps, name, () => { void this.openSharedPlace(place); }, undefined, `shared-map:${place.map.mapId}`); open.addClass('saga-maps-shared-map'); open.title = `Open ${name} at this place`; open.setAttribute('aria-label', open.title); } }
		const state = fact('Placement', '', 'map-pin'); this.placementBadge(state, row.state);
		const coordinates = fact('Coordinates', mapCoordinates(row.object), 'locate-fixed');
		coordinates.title = 'Normalized map coordinates (0–1)';
		const footprint = row.object?.geometry?.type === 'multipolygon' ? areaRole(doc, row.object.id) : null, recipe = !isImageMap(doc) ? doc.generator.v2?.recipe : undefined;
		if (footprint && row.object?.geometry?.type === 'multipolygon' && recipe) {
			const share = row.object.geometry.polygons.reduce((sum, part) => sum + Math.abs(signedArea(part.outer)) - part.holes.reduce((inner, hole) => inner + Math.abs(signedArea(hole)), 0), 0), parts = row.object.geometry.polygons.length;
			fact('Footprint', `${footprint === 'administrative' ? 'Administrative' : 'Semantic'} area · ${Math.round(recipe.scale === 'world' && !recipe.planar ? worldAreaKm2(recipe.extent, row.object.geometry.polygons) : share * recipe.extent.widthKm * recipe.extent.heightKm).toLocaleString()} km²${parts > 1 ? ` · ${parts} parts` : ''}`, 'pentagon');
		}
		if (footprint && isImageMap(doc)) {
			const geometry = row.object!.geometry!; const share = geometry.type === 'multipolygon' ? geometry.polygons.reduce((n, p) => n + Math.abs(signedArea(p.outer)) - p.holes.reduce((n, h) => n + Math.abs(signedArea(h)), 0), 0) : 0;
			fact('Footprint', `${mapKindLabel(footprint)} area${doc.calibration ? ` · ${(share * doc.image.width * doc.image.height * doc.calibration.kmPerPixel ** 2).toLocaleString(undefined, {maximumFractionDigits: 2})} km²` : ' · Not calibrated'}`, 'pentagon');
		}
		if (row.object && !isImageMap(doc)) this.geographyFacts(panel, facts, row.object);
		this.populationFact(fact('Population', row.population, 'users'), row.path);
		if (row.path) fact('Lore', row.path, 'file-text');
		if (row.attention) panel.createDiv({ cls: 'saga-maps-warning', text: row.attention });
		const difference = row.object ? this.noteDifference(row.object.id) : null;
		if (difference) panel.createDiv({ cls: 'saga-maps-hint', text: difference.text, attr: { 'data-maps-shared-note': row.object!.id } });
		const child = row.object ? this.childStatus(row.object.id) : undefined;
		if (child?.status === 'repair') panel.createDiv({ cls: 'saga-maps-warning', text: child.reason });
		if (row.object && !isImageMap(doc) && continuityOf(doc, row.object.id)) {
			const linked = this.snapshot!.document.childMaps.find(binding => binding.objectId === row.object!.id);
			const note = this.continuityNote(this.snapshot!.document.mapId, row.object.id, linked?.projection && 'kind' in linked.projection && linked.projection.kind === 'village' ? 'Village' : 'City') || 'Linked geography: checking…';
			panel.createDiv({ cls: note.includes('needs review') || note.includes('could not') ? 'saga-maps-warning' : 'saga-maps-hint', text: note, attr: { 'data-maps-continuity': row.object.id } });
		}
		if (row.object?.geometry && !this.objectVisible(row.object)) panel.createDiv({ cls: 'saga-maps-hint', text: row.object.geometry.type === 'multipolygon' ? !isImageMap(doc) && isCartographyArea(doc, row.object) ? 'Cartography areas are switched off in this view, so this area is not drawn. Switch on Cartography areas in the Layers menu to see it.' : 'The Areas layer is switched off in this view, so this area is not drawn. Switch on Areas in the Layers menu to see it.' : 'This marker’s layer is hidden in the current view.' });
		const rest = actions.filter(action => !primary.has(action.label));
		if (rest.length) {
			const group = panel.createDiv({ cls: 'saga-maps-detail-actions', attr: { role: 'group', 'aria-label': 'Placement actions' } });
			group.createDiv({ cls: 'saga-maps-section-label', text: 'Actions' });
			const order = [...new Set(['Link on every map', 'Choose one note', 'Rename', ...this.detailActionOrder(row, rest)])].filter(label => label !== 'Change icon' && label !== 'Use default icon');
			const removal = rest.find(action => action.label === 'Remove from map' || action.label === 'Remove area');
			const display = (parent: HTMLElement, action: typeof rest[number]) => {
				const label = action.label === 'Create Location' ? 'Create location' : action.label === 'Link existing Location' ? 'Link existing location' : action.label;
				const button = this.button(parent, label, () => { const popup = parent.closest('details'); if (popup) { popup.open = false; popup.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true }); } action.run(); }, action.icon);
				if (action === removal) button.addClass('saga-maps-danger');
			};
			for (const label of order) { const action = rest.find(action => action.label === label); if (action && (row.path || action !== removal)) display(group, action); }
			const other = rest.filter(action => !order.includes(action.label));
			if (other.length) {
				const more = this.popover(group, 'More actions', 'ellipsis', 'more-actions');
				for (const action of other) display(more.body, action);
			}
			if (!row.path && removal && order.includes(removal.label)) display(group, removal);
		}
	}
	/** Presentation only: every offered action still comes from objectActions and its existing guards. */
	private pinIconActions(actions: { label: string; icon: string; run: () => void }[], object: MapSnapshot['document']['objects'][number]): void {
		const expected = this.imageSnapshot ?? this.snapshot, generation = this.generation;
		const save = (icon: string | null) => { if (generation !== this.generation || expected !== (this.imageSnapshot ?? this.snapshot)) return; const edit = (next: MapRecord) => { const target = next.objects.find(o => o.id === object.id); if (!target) throw new Error('Pin changed.'); if (icon) target.icon = icon; else delete target.icon; }; if (this.imageSnapshot) void this.saveImageMap(edit, this.imageSnapshot); else void this.save(edit, this.snapshot); };
		actions.push({ label: 'Change icon', icon: 'shapes', run: () => { void chooseMapPinIcon(this.app, object.icon, icon => save(icon)); } });
		if (object.icon) actions.push({ label: 'Use default icon', icon: 'rotate-ccw', run: () => save(null) });
	}
	private populationFact(value: HTMLElement, path?: string): void {
		const lore = path ? this.plugin.loreIndex.get(path) : null;
		if (!path || !lore || resolveLoreType(this.plugin.getActiveLoreCatalog(), lore.loreType).status !== 'eligible') return;
		const generation = this.generation;
		value.addClass('saga-maps-editable-fact');
		const pen = this.iconButton(value, 'Edit population', 'pencil', () => { void editMapPopulation(this.plugin, path, pen, () => generation === this.generation).catch(error => new Notice(String(error))); }, 'edit-population');
	}
	private detailActionOrder(row: MapLocationRow, actions: readonly { label: string }[]): string[] {
		const doc = this.imageSnapshot?.document ?? this.snapshot!.document, linked = !!row.path;
		const administrative = administrativeKinds(doc).includes(row.object?.kind ?? row.kind.toLowerCase()) || ['Continent', 'Country', 'Region'].includes(row.kind);
		const childGeneration = actions.filter(action => action.label.startsWith('Generate ') && action.label.endsWith(' child map')).map(action => action.label);
		if (isImageMap(doc) && row.object?.areaRole === 'administrative' && linked) return [...childGeneration, 'Bind existing child map', 'Edit area', 'Unlink child map', 'Unlink'];
		if (doc.scale === 'world' && !linked) return [...new Set(['Edit area', 'Accept and pin', ...childGeneration, ...actions.map(action => action.label)])];
		if (DIVIDED[doc.scale] && administrative) {
			const primary = ['Edit area', 'Accept and pin', ...childGeneration];
			if (!linked) return [...primary, ...actions.filter(action => !primary.includes(action.label)).map(action => action.label)];
			if (doc.scale === 'world') return [...primary, 'Detach geography'];
			if (doc.scale === 'continent') return primary;
			return [...primary];
		}
		if (doc.scale === 'region' && !linked) return ['Rename', 'Edit area', 'Draw administrative area', 'Draw semantic area', 'Accept and pin', 'Create Location', 'Link existing Location', ...childGeneration];
		return linked ? ['Edit area', 'Draw administrative area', 'Draw semantic area', 'Accept and pin', ...childGeneration, 'Bind existing child map', 'Take child?s changes', 'Detach geography', 'Unlink child map', 'Unplace', 'Unlink'] :
			['Accept and pin', 'Create Location', 'Link existing Location', 'Unplace', ...actions.filter(action => action.label === 'Remove from map' || action.label === 'Remove area').map(action => action.label)];
	}
	/** What the map is called by kind: its scale, or Village for a Village map. */
	private mapKind(doc: MapSnapshot['document']): string { return isVillageMap(doc) ? 'village' : doc.scale; }
	/** The map's title and population. A City without an explicit Lore Population shows the population its accepted profile
	 * was generated for (provisional, drawn with the profile), so the figure always matches the map. */
	private mapLoreFacts(): { title: string; population: string } {
		const doc = this.imageSnapshot?.document ?? this.snapshot!.document, population = readGeographyField(this.plugin.loreIndex.content(doc.locationPath) ?? '', 'population'), held = !isImageMap(doc) && doc.scale === 'city' ? doc.generator.v2?.settlement : undefined;
		const provisional = !isImageMap(doc) ? doc.generator.v2?.village : undefined;
		const shown = population.state === 'valid' && typeof population.value === 'number' ? population.value.toLocaleString() : provisional ? (provisional.provisionalPopulation ?? provisional.population.value).toLocaleString() : held ? `${held.statistics.population.toLocaleString()} (map profile)` : 'Not set';
		return { title: this.plugin.loreIndex.get(doc.locationPath)?.title ?? mapLabel(doc.locationPath), population: shown };
	}
	private detailFact(facts: HTMLElement, label: string, value: string, icon: string): HTMLElement {
		const group = facts.createDiv('saga-maps-fact'), term = group.createEl('dt'); setIcon(term.createSpan('saga-maps-icon'), icon); term.createSpan({ text: label }); return group.createEl('dd', { text: value });
	}
	private geographyFacts(panel: HTMLElement, facts: HTMLElement, object?: MapLocationRow['object']): void {
		const doc = this.snapshot!.document; if (!doc.generator.v2) return;
		if (this.geographyReader?.document !== doc) this.geographyReader = geographySummaryReader(doc);
		const summary = this.geographyReader.read(object);
		if (!summary) { this.detailFact(facts, 'Climate', object ? 'No accepted land climate at this placement' : 'Not generated', 'cloud-sun'); return; }
		this.detailFact(facts, 'Biomes', summaryBiomes(summary), 'trees');
		this.detailFact(facts, 'Climate', summary.climate, 'cloud-sun');
		this.detailFact(facts, 'Relief', summary.relief, 'mountain');
		if (!object) this.detailFact(facts, 'Land area', `${Math.round(summary.areaKm2).toLocaleString()} km\u00b2`, 'pentagon');
		if (summary.latitude) {
			const degrees = (v: number) => `${Math.abs(v).toFixed(1)}\u00b0${v >= 0 ? 'N' : 'S'}`;
			this.detailFact(facts, 'Latitude', `${degrees(summary.latitude[0])} to ${degrees(summary.latitude[1])}`, 'globe');
		}
		if (summary.stale) panel.createDiv({ cls: 'saga-maps-hint', text: 'Geography describes accepted stored layers. Some layers need regeneration.' });
	}
	private placementBadge(parent: HTMLElement, state: string): void {
		parent.createSpan({ cls: `saga-maps-badge is-${state}`, text: mapKindLabel(state) });
	}
	private objectVisible(object: MapSnapshot['document']['objects'][number]): boolean {
		const doc = this.imageSnapshot?.document ?? this.snapshot!.document, view = doc.views.find(item => item.id === this.viewId) ?? doc.views[0]!;
		if (isImageMap(doc)) return view.visibleLayers.includes(object.areaRole ? 'areas' : 'pins');
		// Forest and Mountain areas have their own Cartography areas choice; every other area follows Areas.
		if (object.geometry?.type === 'multipolygon') { const areas = doc.layers.find(layer => layer.kind === 'subdivisions'), shown = !areas || view.visibleLayers.includes(areas.id); return isCartographyArea(doc, object) ? cartographyAreasShown(view, shown) : shown; }
		if (doc.scale === 'region') { const settlements = doc.layers.find(layer => layer.kind === 'settlements'); return object.geometry?.type !== 'point' || !settlements || view.visibleLayers.includes(settlements.id); }
		const layer = doc.layers.find(layer => layer.kind === (object.kind === areaKind(doc.scale) ? 'subdivisions' : 'settlements'));
		return !layer || view.visibleLayers.includes(layer.id);
	}
	private renderLocations(panel: HTMLElement, rows: readonly MapLocationRow[]): void {
		this.selectionElements = null;
		const header = panel.createDiv('saga-maps-panel-header');
		setIcon(header.createSpan('saga-maps-icon'), 'list');
		header.createEl('h3', { text: 'Locations and sites' });
		const count = header.createSpan({ cls: 'saga-maps-count', attr: { role: 'status' } });
		const filters = header.createDiv('saga-maps-list-filters');
		const search = filters.createDiv('saga-maps-search'); setIcon(search.createSpan('saga-maps-icon'), 'search');
		const input = search.createEl('input', { type: 'search', value: this.query,
			attr: { placeholder: 'Search locations…', 'aria-label': 'Search locations and sites', 'data-maps-focus': 'search-locations' } });
		const state = mapsSelect(filters, [['', 'All placement states'], ...(this.imageSnapshot ? ['pinned', 'unplaced'] : ['generated', 'pinned', 'unplaced']).map(value => [value, mapKindLabel(value)] as const)], this.placementFilter,
			{ 'aria-label': 'Filter placement states', 'data-maps-focus': 'placement-filter' }, (select, run) => this.listen(select, 'change', run));
		const selection = panel.createDiv('saga-maps-list-selection'), allLabel = selection.createEl('label', { cls: 'saga-maps-select-all' });
		const all = allLabel.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Select all matching locations', 'data-maps-focus': 'locations-select-all' } }); allLabel.createSpan({ text: 'Select all' });
		const selectedCount = selection.createSpan({ cls: 'saga-maps-muted', attr: { role: 'status' } });
		const unplace = this.button(selection, 'Unplace', () => { void this.editCheckedLocations('unplace'); }, 'circle-slash', 'locations-unplace');
		const remove = this.button(selection, 'Remove', () => { void this.editCheckedLocations('remove'); }, 'x', 'locations-remove'); remove.addClass('saga-maps-remove-location');
		const clear = this.button(selection, 'Clear selection', () => { this.checkedLocations.clear(); updateSelection(); }, undefined, 'locations-clear-selection');
		const scroll = panel.createDiv('saga-maps-table-scroll'), table = scroll.createEl('table', { cls: 'saga-maps-table', attr: { 'aria-label': 'Locations and sites' } });
		const head = table.createEl('thead').createEl('tr');
		head.createEl('th', { cls: 'saga-maps-check-column', attr: { scope: 'col', 'aria-label': 'Select rows' } });
		for (const label of ['Name', 'Kind', 'Parent', 'Placement', 'Population', 'Coordinates', 'Actions']) head.createEl('th', { text: label, cls: label === 'Actions' ? 'saga-maps-actions-column' : '', attr: { scope: 'col' } });
		const body = table.createEl('tbody');
		let filtered: MapLocationRow[] = [], checks: { key: string; input: HTMLInputElement; row: HTMLElement }[] = [];
		const updateSelection = () => {
			const doc = (this.imageSnapshot ?? this.snapshot)!.document, blocked = this.locationBatchBlocked();
			const selected = filtered.filter(row => this.checkedLocations.has(row.key));
			all.checked = !!filtered.length && selected.length === filtered.length; all.indeterminate = !!selected.length && selected.length < filtered.length; all.disabled = blocked || !filtered.length;
			selectedCount.setText(`${selected.length} selected`); clear.disabled = blocked || !selected.length;
			for (const { key, input: check, row } of checks) { check.checked = this.checkedLocations.has(key); check.disabled = blocked; row.toggleClass('is-checked', check.checked); }
			const unplaceCount = selected.filter(row => !mapObjectUnplaceReason(doc, row.key)).length, removeCount = selected.filter(row => !mapObjectRemovalReason(doc, row.key)).length;
			unplace.disabled = blocked || !unplaceCount; remove.disabled = blocked || !removeCount;
			unplace.title = `Unplace ${unplaceCount} selected locations; ${selected.length - unplaceCount} unavailable`;
			remove.title = `Remove ${removeCount} selected locations; ${selected.length - removeCount} protected or unavailable`;
		};
		const update = () => {
			this.selectionElements = null;
			this.clearListeners(body); body.empty(); checks = [];
			filtered = filterMapLocations(rows, this.query, this.placementFilter);
			// D-06: a search or placement filter keeps the checks it still shows and drops the rest for good.
			const visible = new Set(filtered.map(row => row.key)); for (const key of this.checkedLocations) if (!visible.has(key)) this.checkedLocations.delete(key);
			count.setText(filtered.length === rows.length ? `(${rows.length})` : `(${filtered.length} of ${rows.length})`);
			this.rowStatuses = {};
			try { for (const row of filtered) {
				const tr = body.createEl('tr', { cls: this.isMapSelected(row.key) ? 'is-selected' : '', attr: { 'data-map-selection': row.key } });
				const check = tr.createEl('td', { cls: 'saga-maps-check-column' }).createEl('input', { type: 'checkbox', attr: { 'aria-label': `Select ${row.title}`, 'data-maps-focus': `check-location:${row.key}` } });
				checks.push({ key: row.key, input: check, row: tr }); this.listen(check, 'change', () => { if (check.checked) this.checkedLocations.add(row.key); else this.checkedLocations.delete(row.key); updateSelection(); });
				const name = tr.createEl('td');
				const choose = this.button(name, row.title, () => this.selectLocation(row.key, rows), undefined, `select:${row.key}`);
				choose.addClass('saga-maps-location-name'); choose.setAttribute('data-map-selection', row.key); choose.setAttribute('aria-pressed', String(this.isMapSelected(row.key)));
				choose.createSpan({ cls: 'saga-maps-location-dot', attr: { 'aria-hidden': 'true' } });
				choose.title = row.path ?? row.title;
				const shared = row.object ? this.sharedPlaces(row.object.id) : [];
				if (shared.length) { const note = `Also on ${shared.map(place => mapLabel(place.map.locationPath)).join(', ')}`, sign = name.createSpan({ cls: 'saga-maps-icon saga-maps-shared-sign', attr: { role: 'img', title: note, 'aria-label': note } }); setIcon(sign, 'layers-2'); }
				tr.createEl('td', { text: row.kind }); tr.createEl('td', { text: row.parent });
				const placement = tr.createEl('td'); this.placementBadge(placement, row.state);
				if (row.attention) { const warning = placement.createSpan({ cls: 'saga-maps-icon saga-maps-attention', attr: { title: row.attention, 'aria-label': row.attention } }); setIcon(warning, 'triangle-alert'); }
				tr.createEl('td', { text: row.population }); tr.createEl('td', { text: mapCoordinates(row.object), attr: { title: 'Normalized map coordinates (0–1)' } });
				this.listen(tr, 'contextmenu', event => this.contextMenu(event, row));
				const actions = tr.createEl('td', { cls: 'saga-maps-actions-column' }).createDiv('saga-maps-row-actions');
				this.iconButton(actions, `Details for ${row.title}`, 'panel-right', () => this.selectLocation(row.key, rows), `details:${row.key}`);
				for (const action of this.objectActions(row).filter(action => !['Move', 'Route connections', 'Remove area', 'Remove from map'].includes(action.label) && !action.label.startsWith('Generate '))) {
					this.iconButton(actions, `${action.label} for ${row.title}`, action.icon, action.run, `row:${row.key}:${action.label}`);
				}
				const removal = mapObjectRemovalReason((this.imageSnapshot ?? this.snapshot)!.document, row.key), remove = this.iconButton(actions, `Remove ${row.title} from map`, 'x', () => { void this.removeLocation(row); }, `remove:${row.key}`);
				remove.addClass('saga-maps-remove-location'); remove.disabled = this.busy || !!this.pendingRoute || !!removal; if (removal) { remove.title = removal; remove.setAttribute('aria-label', `${row.title}: ${removal}`); }
			} } finally { this.rowStatuses = null; }
			if (!filtered.length) body.createEl('tr').createEl('td', { cls: 'saga-maps-table-empty', text: rows.length ? 'No locations match these filters.' : this.imageSnapshot ? 'Place a Location or add child Location lore to see locations and sites.' : `Generate the ${this.mapKind(this.snapshot!.document)} or add child Location lore to see locations and sites.`, attr: { colspan: '8' } });
			updateSelection();
		};
		this.listen(all, 'change', () => { this.checkedLocations.clear(); if (all.checked) for (const row of filtered) this.checkedLocations.add(row.key); updateSelection(); });
		this.listen(input, 'input', () => { this.query = input.value; update(); });
		this.listen(state, 'change', () => { this.placementFilter = state.value; update(); }); update();
	}
	private async moveImagePoint(expected: MapSnapshot<ImageMapDocument>, row: MapLocationRow, point: MapPoint): Promise<void> {
		if (this.busy || this.timeline.isAssigning || this.mapTool || this.imageSnapshot !== expected) return;
		if (row.path) { await this.place(row.path, point, 'pinned', row.object?.id, expected); return; }
		if (row.object) await this.saveImageMap(next => { moveUnlinkedPoint(next, row.object!.id, point); }, expected);
	}
	private async addImagePoint(point: MapPoint): Promise<void> {
		const id = `object-${crypto.randomUUID()}`;
		await this.saveImageMap(next => { next.objects.push({ id, kind: 'site', origin: 'authored', geometry: { type: 'point', point }, placementState: 'pinned' }); });
		if (this.imageSnapshot?.document.objects.some(object => object.id === id)) this.selectLocation(id, this.presentedRows);
	}
	private imageObjectActions(row: MapLocationRow): { label: string; icon: string; run: () => void }[] {
		const expected = this.imageSnapshot, object = row.object, actions: { label: string; icon: string; run: () => void }[] = [];
		if (!expected) return actions;
		if (object?.geometry?.type === 'point') this.pinIconActions(actions, object);
		const add = (label: string, icon: string, run: () => void) => actions.push({ label, icon, run });
		const child=object?this.childStatus(object.id):undefined, navigationChild=object?this.navigationChildStatus(object.id):undefined;
		if (row.path) {
			add('Open lore', 'arrow-up-right', () => this.openLore(row.path!));
			if(navigationChild?.status==='valid')add('Open child map','map',()=>{void this.navigateMap(navigationChild);});
			else if(!child && (!object?.areaRole || this.hierarchy.maps.some(map=>map.locationPath===row.path&&map.mapId!==expected.document.mapId))) add(this.hierarchy.maps.some(map=>map.locationPath===row.path&&map.mapId!==expected.document.mapId)?'Open child map':'Open map', 'map', () => { const file = this.app.vault.getAbstractFileByPath(row.path!); if (file instanceof TFile) void openPrimaryLocationMap(this.plugin, file).catch(error => new Notice(error instanceof Error ? error.message : 'Map could not be opened.')); });
		}
		if (!object?.areaRole && (!object?.geometry || object.geometry.type === 'point')) add(object?.geometry ? 'Move' : 'Place manually', 'move', () => this.beginPlacement(row));
		if (!object) return actions;
		if (object.needsAttention && object.geometry?.type === 'point') add('Accept and pin', 'pin', () => { void (async () => {
			const generation = this.generation; if (!this.imageStage?.ready) { new Notice('Verify or relink the image before accepting alignment.'); return; }
			if (await confirmMapsAction(this.app, 'Accept pin alignment', `Confirm ${row.title} at its current coordinates against this artwork. Lore facts stay unchanged.`, 'Accept and pin') && generation === this.generation && this.imageStage?.ready)
				await this.saveImageMap(next => { delete next.objects.find(item => item.id === object.id)!.needsAttention; }, expected);
		})(); });
		if(row.path && object.areaRole==='administrative' && object.geometry && child?.status!=='valid'){const existing=this.hierarchy.maps.find(map=>map.locationPath===row.path&&map.mapId!==expected.document.mapId);const bind=existing&&!fillsEmptyMap(existing,row.kind);add(bind?'Bind existing child map':`Generate ${row.kind} child map`,'map',()=>{void this.childAction(row,!bind);});}
		if(child)add('Unlink child map','unlink',()=>{void this.saveImageMap(next=>{next.childMaps=next.childMaps.filter(b=>b.objectId!==object.id);},expected);});
		if (object.areaRole) add(object.geometry ? 'Edit area' : object.areaRole === 'administrative' ? 'Draw administrative area' : 'Draw semantic area', 'brush', () => this.beginArea(object.id, {role: object.areaRole!, kind: object.kind}));
		if (!object.geometry && !object.areaRole) {
			if (administrativeKinds(expected.document).includes(object.kind)) add('Draw administrative area', 'layout-grid', () => this.beginArea(object.id, {role:'administrative', kind:object.kind}));
			if ((SEMANTIC_AREA_KINDS as readonly string[]).includes(object.kind)) add('Draw semantic area', 'brush', () => this.beginArea(object.id, {role:'semantic',kind:object.kind}));
		}
		if (!row.path && (object.geometry?.type === 'point' || object.areaRole)) {
			const point = object.geometry?.type === 'point' ? object.geometry.point : undefined;
			add('Link existing Location', 'link', () => { void (async () => { const generation = this.generation, path = await chooseMapLocation(this.app, this.plugin); if (path && generation === this.generation) { if (object.areaRole) await this.linkArea(path, object.id, 'pinned', expected); else if (point) await this.place(path, point, 'pinned', object.id, expected); } })(); });
			add('Create Location', 'plus', () => { this.selected = object.id; void this.promoteSelected(undefined, expected); });
		}
		if (!mapObjectUnplaceReason(expected.document, object.id)) add('Unplace', 'circle-slash', () => { void this.saveImageMap(next => unplaceMapObject(next, object.id), expected); });
		if (row.path) add('Unlink', 'unlink', () => { void this.saveImageMap(next => { delete next.objects.find(o => o.id === object.id)!.lorePath; next.childMaps = next.childMaps.filter(binding => binding.objectId !== object.id); }, expected); });
		if (!mapObjectRemovalReason(expected.document, object.id)) add('Remove from map', 'x', () => { void this.removeLocation(row); });
		return actions;
	}
	private renderImageDetails(panel: HTMLElement): void { this.renderDetails(panel, this.presentedRows.find(row => row.key === this.selected)); }
	private timelineToggle(parent: HTMLElement): void {
		const button = this.button(parent, 'Timeline', () => { if (this.timeline.enabled) this.timeline.disable(); else { this.timeline.enabled = true; this.timeline.bind(this.ownerKind, this.ownerId, this.mapId); } this.render(); }, 'calendar-range');
		button.setAttribute('aria-pressed', String(this.timeline.enabled)); button.toggleClass('is-active', this.timeline.enabled); button.addClass('saga-maps-toggle');
	}
	private newAreaButton(parent: HTMLElement, doc: MapRecord): void {
 const create = this.button(parent, 'New area', () => {
  const menu = new Menu(), box = toolbarAnchor(create);
  if (doc.scale !== 'city') for (const kind of administrativeKinds(doc)) menu.addItem(item => item.setTitle(doc.scale === 'world' ? 'Administrative area (Continent)' : doc.scale === 'continent' ? kind === 'country' ? 'Administrative area (Country)' : 'Administrative area (direct Region)' : !isImageMap(doc) && completeDivision(doc) ? 'Administrative area (Region)' : 'Administrative area (sub-region)').setIcon('layout-grid').onClick(() => this.beginArea(null, {role:'administrative',kind})));
  for (const kind of SEMANTIC_AREA_KINDS) menu.addItem(item => item.setTitle(`Semantic area: ${mapObjectKindLabel(kind).toLowerCase()}`).setIcon('brush').onClick(() => this.beginArea(null,{role:'semantic',kind})));
  if (!isImageMap(doc) && forestCartographySupported(doc)) {
   menu.addItem(item => item.setTitle('Semantic area: Forest').setIcon('trees').onClick(() => this.beginArea(null, {role:'semantic',kind:'natural-feature',feature:'forest'})));
   menu.addItem(item => item.setTitle('Semantic area: Mountain').setIcon('mountain').onClick(() => this.beginArea(null, {role:'semantic',kind:'natural-feature',feature:'mountain'})));
  }
  menu.showAtPosition({x:box.left,y:box.top+box.height});
 }, 'pentagon', 'new-area'); create.addClass('saga-maps-icon-button'); create.setAttribute('aria-haspopup','menu');
 }
	/** The existing Areas layer/selection uses authored polygons on an image, not terrain cells. */
 private mountImageAreas(surface: HTMLElement, visible: boolean): void {
  const stage=this.imageStage, snapshot=this.imageSnapshot; if(!stage||!snapshot)return;
  const doc=snapshot.document;
  const remove=mountAreaPolygons(stage.plane,doc,visible,this.selected,{
   title:id=>this.presentedRows.find(row=>row.key===id)?.title??id,
   select:(id,event)=>{const point=event?stage.coordinate(event):null;this.selectLocation(point?pickArea(doc,areaStack(doc,point),id,this.selected,!!event&&(event.ctrlKey||event.metaKey)):id,this.presentedRows);},
   open:(id,event)=>{const point=event?stage.coordinate(event):null;this.openChildMapAt(id,point?areaStack(doc,point):[],id);},
   editable:()=>!this.busy&&!this.imageRouteDraft&&!this.pendingArea&&!this.pendingPlacement&&!this.mapTool&&!this.timeline.isAssigning,omit:this.pendingArea?.objectId,
  });this.cleanup.push({element:stage.svg,remove});stage.plane.appendChild(stage.overlays);
  this.refreshImageAreas=()=>remove.resize();
  const session=this.pendingArea;if(!session?.authored)return;
  this.areaPaint=mountImageAreaPaint(stage,session,{editable:()=>!this.busy&&this.pendingArea===session,changed:()=>this.areaStatus?.(),error:message=>new Notice(message),title:session.title});
 }

	/** The frame the edited recipe will have against the accepted one: a sized Country or Continent takes its size's proportions. */
	private influenceAspectNotesOf(doc: MapSnapshot['document'], recipe: V2Recipe | undefined): string[] {
		const v2 = doc.generator.v2; if (!v2?.influence || !recipe || v2.authoredBoundary) return [];
		// A Region given no other size keeps the proportions it was painted in.
		const own = regionSize(doc), asked = recipeSize(recipe); if (own && (!asked || asked.widthKm === own.widthKm && asked.heightKm === own.heightKm)) return [];
		const frame = asked ?? recipe.extent; return influenceAspectNotes(v2.recipe.extent.widthKm / v2.recipe.extent.heightKm, frame.widthKm / frame.heightKm);
	}
	private influenceNotesOf(doc: MapSnapshot['document']): string[] {
		const v2 = doc.generator.v2; return v2 ? influenceNotes(v2.influence, v2.recipe, !!v2.authoredBoundary, DETAIL_SITES[v2.recipe.detail]) : [];
	}
	/** Opens the canvas on the saved drawing, after asking the whole owner whether this map may use one. A refusal says why and changes nothing. */
	private async beginInfluence(): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation; if (!expected || !owner || this.busy) return;
		if (this.pendingInfluence || this.imageRouteDraft || this.pendingArea || this.pendingRoute || this.pendingBoundary || this.pendingPlacement || this.mapTool || this.timeline.isAssigning) { new Notice('Finish or cancel the current edit first.'); return; }
		try {
			const refusal = await this.plugin.maps.influenceAccess(owner, expected); if (generation !== this.generation || this.snapshot !== expected) return;
			if (refusal) { new Notice(refusal); return; }
			this.pendingInfluence = { expected, draft: influenceDraft(expected.document.generator.v2?.influence) }; this.selected = ''; this.error = ''; this.render();
		} catch (error) { if (generation === this.generation) { this.error = error instanceof Error ? error.message : 'The influence drawing could not be opened.'; this.render(); } }
	}
	/** **Apply** saves the drawing and nothing else. A map changed elsewhere refuses and keeps the private draft; it may go onto the reloaded map only if that map's saved drawing is the one this draft started from. */
	private async commitInfluence(): Promise<void> {
		const session = this.pendingInfluence, owner = this.owner, generation = this.generation; if (!session || !owner || this.busy) return;
		const current = () => !this.closed && generation === this.generation && this.pendingInfluence === session;
		this.busy = true;
		try {
			let expected = session.expected;
			if (!this.plugin.maps.isCurrent(expected)) {
				const latest = await this.plugin.maps.load(owner, expected.document.mapId); if (!current()) return;
				if (!sameMapData(latest.document.generator.v2?.influence, expected.document.generator.v2?.influence)) throw new Error('This map’s drawing changed in another leaf. Your painting is kept here until you cancel, but it cannot be applied over the newer drawing.');
				expected = latest; session.expected = latest;
			}
			const saved = await this.plugin.maps.applyInfluence(owner, expected, session.draft.grids, current); if (!current()) return;
			this.snapshot = saved; this.geographyReader = null; this.pendingInfluence = null; this.error = '';
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'The drawing could not be saved. Your painting is kept.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private renderInfluenceControls(parent: HTMLElement): void {
		const session = this.pendingInfluence; if (!session) { this.influenceStatus = undefined; return; }
		const { draft } = session, pending = parent.createDiv('saga-maps-placement-hint saga-maps-area-edit'), status = pending.createSpan({ attr: { role: 'status' } }), syncs: (() => void)[] = [];
		const toggle = (group: HTMLElement, label: string, icon: string, key: string, active: () => boolean, run: () => void) => {
			const button = this.iconButton(group, label, icon, () => { run(); for (const sync of syncs) sync(); this.influenceCanvas?.resize(); this.influenceStatus?.(); }, key); button.addClass('saga-maps-toggle');
			const sync = () => { button.toggleClass('is-active', active()); button.setAttribute('aria-pressed', String(active())); }; syncs.push(sync); sync();
		};
		const group = (label: string) => pending.createDiv({ cls: 'saga-maps-control-group', attr: { role: 'group', 'aria-label': label } });
		const brushes = group('Influence brushes'); for (const [owning, tool, label, icon] of INFLUENCE_BRUSHES) toggle(brushes, label, icon, `influence-brush:${tool}`, () => !draft.erase && draft.tool === tool, () => { draft.group = owning; draft.tool = tool; draft.erase = false; });
		const strengths = group('Brush strength'); for (const [strength, label, icon] of [['gentle', 'Gentle', 'signal-low'], ['firm', 'Firm', 'signal-medium'], ['strong', 'Strong', 'signal-high']] as const) toggle(strengths, label, icon, `influence-strength:${strength}`, () => draft.strength === strength, () => { draft.strength = strength; });
		const tools = group('Influence tools'); toggle(tools, 'Brush', 'brush', 'influence-shape:brush', () => draft.shape === 'brush', () => { draft.shape = 'brush'; }); toggle(tools, 'Lasso', 'lasso', 'influence-shape:lasso', () => draft.shape === 'lasso', () => { draft.shape = 'lasso'; }); toggle(tools, 'Erase', 'eraser', 'influence-erase', () => draft.erase, () => { draft.erase = !draft.erase; });
		const size = pending.createEl('label', { cls: 'saga-maps-seed', text: 'Brush size' }).createEl('input', { type: 'range', value: String(draft.size), attr: { min: '0', max: '12', step: '1', 'aria-label': 'Brush size', 'data-maps-focus': 'influence-brush-size' } });
		const shown = size.parentElement!.createEl('output', { text: String(draft.size) });
		this.listen(size, 'input', () => { shown.setText(size.value); const value = Number(size.value); if (Number.isFinite(value)) draft.size = Math.max(0, Math.min(12, value)); this.influenceCanvas?.resize(); });
		this.iconButton(pending, 'Undo', 'undo-2', () => { if (undoInfluence(draft)) { this.influenceCanvas?.refresh(); this.influenceStatus?.(); } }, 'influence-undo');
		this.iconButton(pending, 'Clear drawing', 'trash-2', () => { void (async () => { if (await confirmMapsAction(this.app, 'Clear drawing', 'Remove everything painted in this drawing. Apply saves the change; Undo or Cancel takes it back. Generated geography is not changed.', 'Clear') && this.pendingInfluence === session) { clearInfluence(draft); this.influenceCanvas?.refresh(); this.influenceStatus?.(); } })(); }, 'influence-clear');
		this.button(pending, 'Apply', () => { void this.commitInfluence(); }, 'check', 'influence-apply');
		this.button(pending, 'Cancel drawing', () => { this.pendingInfluence = null; this.render(); }, 'x', 'influence-cancel').disabled = false;
		this.influenceStatus = () => { status.setText(`${draft.erase ? `Erasing ${({ land: 'Land and Sea', relief: 'relief', water: 'Lake and River', cover: 'Forest and Desert' } as const)[draft.group]}` : `${INFLUENCE_BRUSHES.find(([, tool]) => tool === draft.tool)![2]}, ${draft.strength}`}. ${draft.shape === 'lasso' ? 'Draw a loop' : 'Drag over the map'}; Shift-drag pans. Apply saves the drawing; then use Regenerate. This guides generation and is not traced exactly.`); };
		this.listen(this.contentEl, 'keydown', event => { if (event.key === 'Escape' && this.pendingInfluence === session) { event.preventDefault(); event.stopPropagation(); this.pendingInfluence = null; this.render(); } });
		this.influenceStatus();
	}
	private renderAreaControls(parent: HTMLElement): void {
		if (this.pendingArea) {
			const session = this.pendingArea, pending = parent.createDiv('saga-maps-placement-hint saga-maps-area-edit'), status = pending.createSpan({ attr: { role: 'status' } });
			const tools = pending.createDiv({ cls: 'saga-maps-control-group', attr: { role: 'group', 'aria-label': 'Area tools' } }), toggles: (() => void)[] = [];
			const toggle = (label: string, icon: string, key: string, active: () => boolean, run: () => void) => {
				const button = this.button(tools, label, () => { run(); for (const sync of toggles) sync(); this.areaStatus?.(); this.areaPaint?.refresh(); }, icon, key); button.addClass('saga-maps-toggle');
				const sync = () => { button.toggleClass('is-active', active()); button.setAttribute('aria-pressed', String(active())); }; toggles.push(sync); sync();
			};
			// Tool changes only restyle these controls; the map stays mounted while an area is drawn.
			for (const [tool, label, icon] of AREA_TOOLS.filter(([tool])=>!session.authored||tool!=='patch')) toggle(label, icon, `area-tool:${tool}`, () => session.tool === tool, () => { session.tool = tool; });
			toggle('Erase', 'eraser', 'area-erase', () => session.erase, () => { session.erase = !session.erase; });
			const size = pending.createEl('label', { cls: 'saga-maps-seed', text: 'Brush size' }).createEl('input', { type: 'range', value: String(session.size), attr: { min: '0', max: '12', step: '1', 'aria-label': session.authored ? 'Brush size' : 'Brush size in cells', 'data-maps-focus': 'area-brush-size' } });
			const shown = size.parentElement!.createEl('output', { text: String(session.size) });
			this.listen(size, 'input', () => { shown.setText(size.value); const value = Number(size.value); if (Number.isFinite(value)) session.size = Math.max(0, Math.min(12, value)); this.areaPaint?.refresh(); this.areaStatus?.(); });
			this.button(pending, 'Apply', () => { void this.commitArea(); }, 'check', 'area-apply');
			this.button(pending, 'Cancel area edit', () => { this.pendingArea = null; this.render(); }, 'x', 'area-cancel').disabled = false;
			this.areaStatus = () => {
				if(session.authored){ status.setText(`${session.title}. ${session.tool==='lasso'?'Draw a loop':'Drag over the map'} to ${session.erase?'erase':'paint'} the area; Shift-drag pans. Nothing is saved until you apply.`); return; }
				const count = session.base.size + session.add.size - session.remove.size, hint = AREA_TOOLS.find(([tool]) => tool === session.tool)![3];
				status.setText(`${session.title}: ${count.toLocaleString()} cell${count === 1 ? '' : 's'} (${session.add.size} added, ${session.remove.size} removed). ${hint} to ${session.erase ? 'remove' : 'add'} cells; Shift-drag pans. Nothing is saved until you apply.`);
			};
			this.listen(this.contentEl,'keydown',event=>{if(event.key==='Escape'&&this.pendingArea===session){event.preventDefault();event.stopPropagation();this.pendingArea=null;this.render();}});
			this.areaStatus();
		}
	}
 private beginImageRoute(start?: MapPoint,id?:string):void {
  const expected=this.imageSnapshot;if(!expected||this.busy||this.imageRouteDraft||this.pendingArea||this.pendingPlacement||this.mapTool||this.timeline.isAssigning){new Notice('Finish or cancel the current edit first.');return;}
  if(!this.imageStage?.ready){new Notice('Verify or relink the image before drawing a route.');return;}
  const route=id?expected.document.routes?.find(r=>r.id===id):undefined;if(id&&!route)return;
  this.imageRouteDraft={expected,id:id??`route-${crypto.randomUUID()}`,class:route?.class??'primary',vertex:0,value:{type:'polyline',points:route?structuredClone(route.points):start?[snapImageRoutePoint(expected.document,start,Math.min(.025,this.viewport.width*.012))]:[]}};
  this.selected=this.imageRouteDraft.id;this.error='';this.render();
 }
 private mountImageRouteDraft():void {
  const session=this.imageRouteDraft,stage=this.imageStage;if(!session||!stage)return;
  this.areaEditor=mountGeometryEditor(stage.plane,session.value,{editable:()=>!this.busy&&this.imageRouteDraft===session,snap:point=>snapImageRoutePoint(session.expected.document,point,Math.min(.025,this.viewport.width*.012)),vertex:index=>{session.vertex=index;this.refreshImageRoute?.();},changed:()=>this.refreshImageRoute?.()});
  this.listen(this.contentEl,'keydown',event=>{if(event.key==='Escape'&&this.imageRouteDraft===session){event.preventDefault();this.imageRouteDraft=null;this.selected='';this.render();}});
 }
 private renderImageRouteDetails(panel:HTMLElement):boolean {
  const expected=this.imageSnapshot;if(!expected)return false;const session=this.imageRouteDraft,route=expected.document.routes?.find(r=>r.id===this.selected);if(!session&&!route)return false;
  const header=panel.createDiv('saga-maps-panel-header');header.createEl('h3',{text:session?(route?'Edit route':'Add new route'):'Route details'});
  this.iconButton(header,'Close details','x',()=>{this.imageRouteDraft=null;this.selectLocation('',this.presentedRows);if(session)this.render();});
  const identity=panel.createDiv('saga-maps-detail-identity');setIcon(identity.createSpan('saga-maps-icon'),'signpost');const heading=identity.createDiv('saga-maps-detail-heading');heading.createEl('h2',{text:`${mapKindLabel(session?.class??route!.class)} route`});
  heading.createSpan({cls:'saga-maps-muted',text:'Authored map route'});
  if(session){
   panel.createDiv({cls:'saga-maps-hint',text:'Click to add waypoints; drag handles to edit. Points snap to placed Locations and existing route vertices. Shift-drag pans. Apply saves the route on this map.'});
   const controls=panel.createDiv('saga-maps-detail-primary'),label=controls.createEl('label',{cls:'saga-maps-seed',text:'Route class'}),choice=label.createEl('select',{attr:{'aria-label':'Route class'}});
   for(const value of ROUTE_CLASSES)choice.createEl('option',{value,text:mapKindLabel(value)});choice.value=session.class;this.listen(choice,'change',()=>{session.class=choice.value as RouteClass;});
   const status=panel.createDiv({cls:'saga-maps-hint',attr:{role:'status'}}),actions=panel.createDiv('saga-maps-detail-actions');
   this.button(actions,'Undo last waypoint',()=>{session.value.points.pop();session.vertex=Math.max(0,session.value.points.length-1);this.areaEditor?.refresh();this.refreshImageRoute?.();},'undo-2');
   this.button(actions,'Delete selected waypoint',()=>{session.value.points.splice(session.vertex,1);session.vertex=Math.max(0,session.vertex-1);this.areaEditor?.refresh();this.refreshImageRoute?.();},'minus');
   const apply=this.button(actions,'Apply',()=>{void this.commitImageRoute();},'check','route-apply');
   this.button(actions,'Cancel',()=>{this.imageRouteDraft=null;this.selected='';this.render();},'x','route-cancel').disabled=false;
   this.refreshImageRoute=()=>{const points=session.value.points,valid=points.length>=2&&points.length<=2000&&!points.some((p,i)=>i>0&&p[0]===points[i-1]![0]&&p[1]===points[i-1]![1]);status.setText(`${points.length} waypoints. ${this.imageStage?.ready?'':'Verify or relink the image before applying.'}`);apply.disabled=this.busy||!valid||!this.imageStage?.ready||this.imageSnapshot!==session.expected;};this.refreshImageRoute();
  }else{
   const facts=panel.createEl('dl',{cls:'saga-maps-facts'}),length=imagePathLength(expected.document,route!.points,!!this.imageStage?.ready);this.detailFact(facts,'Length',length===null?'Not calibrated':formatKm(length),'ruler');this.detailFact(facts,'Protection','Pinned','pin');
   if(!imageRouteCurrent(expected.document,route!))panel.createDiv({cls:'saga-maps-warning',text:'This route needs alignment review because its image or endpoint pin changed. Edit and apply it after reviewing the artwork.'});
   if(this.owner)renderRouteTravel(panel,this.routeTravel(this.owner,`${this.mapId}:${route!.id}`,length===null?null:{km:length,basis:routeTravelBasis(1,'image'),straight:false,approximate:false}),this.routeTravelHost);
   const actions=panel.createDiv('saga-maps-detail-actions');actions.createDiv({cls:'saga-maps-section-label',text:'Actions'});this.button(actions,'Edit route',()=>this.beginImageRoute(undefined,route!.id),'pencil');this.button(actions,'Remove route',()=>{void this.removeImageRoute(route!.id);},'trash-2');
  }return true;
 }
 private async commitImageRoute():Promise<void>{
  const session=this.imageRouteDraft;if(!session||this.busy||!this.imageStage?.ready)return;
  await this.saveImageMap(next=>{const route=authoredImageRoute(next,session.id,session.class,session.value.points);next.routes=[...(next.routes??[]).filter(r=>r.id!==session.id),route];const view=next.views.find(v=>v.id===this.viewId)??next.views[0]!;if(!view.visibleLayers.includes('routes'))view.visibleLayers.push('routes');},session.expected,false,true);
  if(this.imageSnapshot!==session.expected&&this.imageRouteDraft===session){this.imageRouteDraft=null;this.selected=session.id;this.render();}
 }
 private async removeImageRoute(id:string):Promise<void>{const expected=this.imageSnapshot,generation=this.generation;if(!expected||this.busy||this.imageRouteDraft)return;if(!await confirmMapsAction(this.app,'Remove route','Remove this route from the map. Lore and existing Event instructions are preserved.','Remove')||generation!==this.generation)return;await this.saveImageMap(next=>{next.routes=(next.routes??[]).filter(r=>r.id!==id);},expected);if(this.imageSnapshot!==expected){this.selected='';this.render();}}
	private imageCalibrationText(doc: ImageMapDocument): string {
		if (!doc.calibration) return 'Not calibrated';
		if (!this.imageStage?.ready) return 'Calibration requires review';
		return `${(doc.calibration.kmPerPixel * 1000).toLocaleString(undefined, { maximumSignificantDigits: 5 })} km per 1,000 image pixels · uniform planar scale`;
	}
	private mountImageMeasure(surface: HTMLElement, tools: HTMLElement, doc: ImageMapDocument): void {
		const stage = this.imageStage; if (!stage) return;
		const toggle = this.iconButton(tools, 'Measure distance', 'ruler', () => {
			if (this.imageRouteDraft || this.pendingArea || this.pendingPlacement || this.timeline.isAssigning) { new Notice('Finish or cancel the current edit first.'); return; }
			if (!this.measure) this.endTravelPlan();
			this.measure = this.measure ? null : []; this.drawMeasure?.();
		}, 'measure');
		toggle.addClass('saga-maps-toggle');
		const planning = this.iconButton(tools, 'Plan travel', 'route', () => { if (this.travelPlan) this.endTravelPlan(); else this.startTravelPlan(); }, 'travel-plan');
		planning.addClass('saga-maps-toggle');
		const group = surface.ownerDocument.createElementNS(SVG_NS, 'g'); group.setAttribute('pointer-events', 'none'); stage.plane.appendChild(group);
		this.imageMeasureGroup = group;
		const preview = surface.ownerDocument.createElementNS(SVG_NS, 'g'); preview.setAttribute('class', 'saga-maps-travel-preview'); group.appendChild(preview);
		this.drawTravelPlan = () => {
			planning.toggleClass('is-active', !!this.travelPlan); planning.setAttribute('aria-pressed', String(!!this.travelPlan));
			stage.element.toggleClass('is-placing', !!this.pendingArea || !!this.imageRouteDraft || !!this.pendingPlacement || this.mapTool);
			if (this.travelPlan) this.travelPlan.draw(preview); else preview.replaceChildren();
		};
		const make = (cls: string) => { const path = surface.ownerDocument.createElementNS(SVG_NS, 'path'); path.setAttribute('class', cls); group.appendChild(path); return path; };
		const halo = make('saga-map-measure-halo'), line = make('saga-map-measure'), dots = make('saga-map-measure-points');
		const readout = surface.createDiv({ cls: 'saga-maps-measure-readout', attr: { role: 'status' } });
		const calibrationControl = surface.createDiv('saga-maps-image-calibration-action');
		const calibrate = this.button(calibrationControl, 'Set map scale', () => { void (async () => {
			const expected = this.imageSnapshot, generation = this.generation, points = this.measure?.map(point => [...point] as MapPoint);
			if (!expected || !stage.ready || points?.length !== 2) return;
			const calibration = await requestImageCalibration(this.app, expected.document.image, points[0]!, points[1]!);
			if (!calibration || this.imageSnapshot !== expected || generation !== this.generation || !stage.ready) return;
			await this.saveImageMap(next => { next.calibration = calibration; });
		})(); }, 'ruler');
		this.drawMeasure = () => {
			const points = this.measure ?? [], d = points.length > 1 ? `M${points.map(p => p.join(',')).join('L')}` : '';
			halo.setAttribute('d', d); line.setAttribute('d', d); dots.setAttribute('d', points.map(p => `M${p.join(',')}h0`).join(''));
			toggle.setAttribute('aria-pressed', String(!!this.measure)); toggle.toggleClass('is-active', !!this.measure);
			readout.toggleClass('is-hidden', !this.measure); readout.setText(this.measure ? imageMeasurementText(doc, points, stage.ready) : '');
			calibrationControl.hidden = !this.measure || points.length !== 2; calibrate.disabled = this.busy || !stage.ready;
		};
		stage.onClick((event, point) => {
			if (this.busy || this.imageRouteDraft || this.pendingArea || this.timeline.isAssigning || !point || !point.every(n => n >= 0 && n <= 1)) return;
			if (this.measure) { this.addMeasurePoint(point); return; }
			if (this.travelPlan) {
				// The nearest pin within 10 px on screen, else the point itself.
				const matrix = stage.plane.getScreenCTM?.();
				let near: MapLocationRow | undefined, best = 10;
				if (matrix) for (const row of this.presentedRows) {
					const geometry = row.object?.geometry; if (geometry?.type !== 'point') continue;
					const px = Math.hypot((geometry.point[0] - point[0]) * matrix.a, (geometry.point[1] - point[1]) * matrix.d);
					if (px <= best) { best = px; near = row; }
				}
				this.travelPlan.pick(this.planEnd(near, point)); return;
			}
			const pending = this.pendingPlacement;
			if (pending) { const row = this.presentedRows.find(item => item.object?.id === pending.objectId || pending.path && item.path === pending.path); this.pendingPlacement = null; if (row) this.commitPoint(pending.expected, row, point); else if (!pending.objectId && !pending.path) void this.addImagePoint(point); return; }
			if (!isDomInstance(event.target, Element) || !event.target.closest('[data-map-selection], .saga-map-pin, .saga-maps-timeline-marker')) this.selectLocation('', this.presentedRows);
		});
		this.listen(this.contentEl, 'keydown', event => { if (event.key === 'Escape' && this.measure) { event.preventDefault(); this.measure = null; this.drawMeasure?.(); } });
		this.listen(this.contentEl, 'keydown', event => { if (event.key === 'Escape' && this.travelPlan) { event.preventDefault(); this.endTravelPlan(); } });
		this.drawMeasure(); this.drawTravelPlan();
	}
	/** Source-specific background/chrome uses the same leaf, toolbar builders,
	 * popovers, guarded store and viewport as procedural Maps. */
	private renderImageMap(): void {
		const snapshot = this.imageSnapshot, owner = this.owner; if (!snapshot || !owner || this.closed) return;
		if (!this.busy && !this.visible()) { this.presentationDirty = true; return; }
		const doc = snapshot.document, el = this.contentEl;
		const active = el.ownerDocument.activeElement, focusKey = active && el.contains(active) ? active.getAttribute('data-maps-focus') : null;
		const tableScroll = el.querySelector('.saga-maps-table-scroll')?.scrollTop ?? 0, detailScroll = el.querySelector('.saga-maps-detail-middle')?.scrollTop ?? 0;
		const popovers = new Set(Array.from(el.querySelectorAll<HTMLDetailsElement>('.saga-maps-popover')).filter(item => item.open).map(item => item.getAttribute('data-maps-popup')));
		this.imageStage?.element.remove(); this.clearListeners(); el.empty(); el.addClass('saga-maps-view'); el.setAttribute('aria-busy', String(this.busy));
		const bar = this.toolbar(), identity = bar.identity;
		this.renderParentNavigation(bar.place, doc);
		setIcon(identity.createSpan({ cls: 'saga-maps-icon', attr: { 'aria-hidden': 'true' } }), 'map');
		identity.createSpan({ text: mapLabel(doc.locationPath), attr: { title: doc.locationPath } });
		const type = `${doc.settlement === 'village' ? 'Village' : mapKindLabel(doc.scale)} · Image map`; identity.createSpan({ cls: 'saga-maps-badge', text: type, attr: { title: type } });
		const source = bar.make.createDiv({ cls: 'saga-maps-split saga-maps-generation', attr: { role: 'group', 'aria-label': 'Map source' } });
		this.button(source, 'Replace image', () => { void this.importBackground(); }, 'image-plus').addClass('saga-maps-primary-action', 'saga-maps-main-action');
		const others = this.popover(source, 'Other map sources', 'chevron-down', 'map-sources'); others.disclosure.addClass('saga-maps-split-menu'); this.renderSources(others, doc);
		const messagePopover = this.popover(bar.make, 'Messages', 'triangle-alert', 'messages'); messagePopover.disclosure.addClass('saga-maps-message-control');
		const messages = messagePopover.body;
		messages.addClass('saga-maps-messages');
		messages.createDiv({ text: this.error || this.imageMessage, attr: { role: 'status', 'data-image-status': '' } });
		if (this.imageMessage) this.button(messages, 'Relink image', () => { void this.importBackground(true); }, 'link', 'image-relink');
		const view = doc.views.find(v => v.id === this.viewId) ?? doc.views[0]!; this.viewId = view.id;
		const views = this.popover(bar.view, 'Views', 'bookmark', 'views');
		const namedView = mapsSelect(views.body, doc.views.map(v => [v.id, v.name] as const), view.id, { 'aria-label': 'Named view', 'data-maps-focus': 'map-view' }, (target, run) => this.listen(target, 'change', run));
		this.listen(namedView, 'change', () => { this.viewId = namedView.value; this.render(); });
		const saveName = views.body.createEl('input', { value: this.viewNameDraft, attr: { 'aria-label': 'View name', placeholder: 'View name', 'data-maps-focus': 'view-name' } });
		saveName.disabled = this.busy; this.listen(saveName, 'input', () => { this.viewNameDraft = saveName.value; });
		this.button(views.body, 'Save', () => { if (saveName.value.trim()) void this.saveImageMap(next => { next.views.push({ id: `view-${crypto.randomUUID()}`, name: saveName.value.trim(), visibleLayers: [...view.visibleLayers] }); }); }, 'check');
		const layers = this.popover(bar.view, 'Layers', 'layers', 'layers').body;
		for (const [id, label] of [['pins', 'Location pins'], ['areas', 'Areas'], ['routes', 'Routes']] as const) {
			const toggle = this.button(layers, label, () => { void this.saveImageMap(next => { const selected = next.views.find(v => v.id === view.id)!; selected.visibleLayers = selected.visibleLayers.includes(id) ? selected.visibleLayers.filter(k => k !== id) : [...selected.visibleLayers, id]; }); }, id === 'pins' ? 'map-pin' : 'pencil');
			toggle.setAttribute('aria-pressed', String(view.visibleLayers.includes(id))); toggle.toggleClass('is-active', view.visibleLayers.includes(id));
		}
		this.timelineToggle(bar.view); this.newAreaButton(bar.edit, doc);
		this.iconButton(bar.reload, 'Reload map', 'refresh-cw', () => { void this.reload(); });
		this.iconButton(bar.zoom, 'Zoom out', 'minus', () => this.imageStage?.zoom(1.25));
		const zoom = bar.zoom.createSpan('saga-maps-zoom-label');
		this.iconButton(bar.zoom, 'Zoom in', 'plus', () => this.imageStage?.zoom(.8));
		this.iconButton(bar.zoom, 'Fit', 'maximize', () => this.imageStage?.fit());
		this.trashButton(bar.end, doc);
		this.updateImageZoom = () => { zoom.setText(`${Math.round(100 / this.viewport.width)}%`); this.areaEditor?.resize(); this.areaPaint?.refresh(); this.refreshImageAreas?.(); this.imagePins?.resize(); this.timeline.refreshViewport(); };
		this.renderAreaControls(el);
		const workspace = el.createDiv('saga-maps-workspace'), surface = workspace.createDiv('saga-maps-stage'), details = this.createDetailsPanel(workspace);
		if (!this.imageStage) this.imageStage = new MapsImageStage(el.ownerDocument, this.viewport, doc, () => this.updateImageZoom?.(), message => {
			this.imageMessage = message; this.contentEl.querySelector<HTMLElement>('[data-image-status]')?.setText(message);
			const actions = this.contentEl.querySelector<HTMLElement>('.saga-maps-messages');
			if (message && actions && !actions.querySelector('[data-maps-focus="image-relink"]')) this.button(actions, 'Relink image', () => { void this.importBackground(true); }, 'link', 'image-relink');
			this.drawMeasure?.();
			this.timeline.imageSourceChanged();
			if (this.imageSnapshot) this.contentEl.querySelector<HTMLElement>('[data-image-calibration]')?.setText(this.imageCalibrationText(this.imageSnapshot.document));
		});
		surface.append(this.imageStage.element); this.imageStage.element.toggleClass('is-placing',!!this.pendingArea||!!this.imageRouteDraft||!!this.pendingPlacement||!!this.mapTool); this.imageStage.setActive(this.visible()); this.updateImageZoom();
		const rows = this.locationRows(doc, true); this.presentedRows = rows;
		this.imageStage.plane.append(this.imageStage.overlays);
		this.imagePins = mountImagePins(this.imageStage, rows, view.visibleLayers.includes('pins'), this.selected, {
			editable: () => !this.busy && !this.imageRouteDraft && !this.pendingArea && !this.mapTool && !this.pendingPlacement && !this.timeline.isAssigning,
			select: row => this.selectLocation(row.key, rows), move: (row, point) => this.moveImagePoint(snapshot, row, point), open: row => { const child = row.object ? this.navigationChildStatus(row.object.id) : undefined; if (child?.status === 'valid') void this.navigateMap(child); },
		}); this.imagePins.resize();
		this.mountImageAreas(surface, view.visibleLayers.includes('areas'));
		const removeRoutes=mountImageRoutes(this.imageStage.plane,doc,view.visibleLayers.includes('routes'),this.selected,{editable:()=>!this.busy&&!this.imageRouteDraft&&!this.pendingArea&&!this.mapTool&&!this.pendingPlacement&&!this.timeline.isAssigning,select:id=>this.selectLocation(id,rows),omit:this.imageRouteDraft?.id});this.cleanup.push({element:this.imageStage.svg,remove:removeRoutes});this.imageStage.plane.append(this.imageStage.overlays);
		this.mountImageMeasure(surface, bar.measure, doc);
		if (this.pendingPlacement) { const pending = surface.createDiv('saga-maps-placement'); pending.createSpan({ text: this.pendingPlacement.path ? `Click on the map to place ${mapLabel(this.pendingPlacement.path)}.` : 'Click on the map to place a point.' }); this.button(pending, 'Cancel placement', () => { this.pendingPlacement = null; this.render(); }, 'x').disabled = false; }
		this.listen(el, 'keydown', event => { if (event.key === 'Escape' && this.pendingPlacement) { event.preventDefault(); this.pendingPlacement = null; this.render(); } });
		this.listen(this.imageStage.svg, 'contextmenu', event => { if (this.busy || this.imageRouteDraft || this.pendingArea || this.pendingPlacement || this.mapTool || this.timeline.isAssigning) return; const key = (event.target as Element).closest('[data-map-selection]')?.getAttribute('data-map-selection'), point = this.imageStage?.coordinate(event); this.contextMenu(event, rows.find(row => row.key === key), point?.every(n => n >= 0 && n <= 1) ? point : undefined); });
		this.timeline.setActive(this.visible()); this.timeline.mount(el, this.imageStage.plane); this.mountImageRouteDraft(); this.renderImageDetails(details);
		this.renderLocations(el.createEl('section', { cls: 'saga-maps-locations saga-maps-panel' }), rows);
		const table = el.querySelector('.saga-maps-table-scroll'), middle = el.querySelector('.saga-maps-detail-middle'); if (table) table.scrollTop = tableScroll; if (middle) middle.scrollTop = detailScroll;
		for (const popover of Array.from(el.querySelectorAll<HTMLDetailsElement>('.saga-maps-popover'))) popover.open = popovers.has(popover.getAttribute('data-maps-popup'));
		if (focusKey) el.querySelector<HTMLElement>(`[data-maps-focus="${focusKey}"]`)?.focus({ preventScroll: true });
		if (this.visible() && this.plugin.maps.isCurrent(snapshot)) void this.imageStage.load(this.app.vault, owner);
	}
	private async saveImageMap(change: (doc: ImageMapDocument) => void, expected = this.imageSnapshot, areaEdit = false, routeEdit = false): Promise<void> {
		const owner = this.owner, generation = this.generation, projectId = this.plugin.settings.activeProjectId;
		if (expected !== this.imageSnapshot || this.timeline.isAssigning) return;
		if (this.imageRouteDraft && !routeEdit) { new Notice('Finish or cancel the route edit first.'); return; }
		if (this.pendingArea && !areaEdit) { new Notice('Finish or cancel the area edit first.'); return; }
		if (!expected || !owner || this.busy || !this.plugin.maps.isCurrent(expected)) return;
		const active = this.plugin.getMapsOwner(); if (active.status !== 'ready' || active.owner.id !== owner.id || active.owner.kind !== owner.kind) { new Notice('Activate this map’s lore owner before editing.'); return; }
		const proposed = structuredClone(expected.document); change(proposed); this.busy = true; this.error = ''; this.render();
		try { const saved = await this.plugin.maps.saveImage(owner, expected, proposed, () => { const now = this.plugin.getMapsOwner(); return !this.closed && generation === this.generation && projectId === this.plugin.settings.activeProjectId && now.status === 'ready' && JSON.stringify(now.owner) === JSON.stringify(owner); });
			if (generation === this.generation) this.imageSnapshot = saved;
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Image map save failed.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	private async importBackground(relink = false): Promise<void> {
		const expected = this.imageSnapshot ?? this.snapshot, owner = this.owner, generation = this.generation, projectId = this.plugin.settings.activeProjectId;
		if (!expected || !owner || this.busy || this.imageRouteDraft || this.pendingArea || this.pendingRoute || this.pendingBoundary || this.pendingPlacement || this.mapTool) { new Notice('Finish or cancel the current edit first.'); return; }
		const current = () => !this.closed && generation === this.generation && this.plugin.settings.activeProjectId === projectId;
		const active = this.plugin.getMapsOwner(); if (active.status !== 'ready' || active.owner.id !== owner.id || active.owner.kind !== owner.kind) { new Notice('Activate this map’s lore owner before editing.'); return; }
		const anchor = this.contentEl.querySelector<HTMLElement>(relink ? '[data-maps-focus="image-relink"]' : this.imageSnapshot ? '[aria-label="Replace image"]' : '[aria-label="Import image"]') ?? this.contentEl;
		const chosen = await chooseMapImage(this.app, anchor); if (!chosen) return;
		try {
			if (!current() || !this.plugin.maps.isCurrent(expected) || !chosen.current()) throw new Error('Map, source image or project changed. Choose the image again.');
			const { catalog, refusal } = await this.plugin.maps.sourceAudit(owner, expected.document, imageConversionRefusal);
			if (catalog.issues.length) throw new Error('Maps inventory needs repair before changing source.');
			if (refusal) throw new Error(refusal);
			const before = expected.document, replacing = isImageMap(before), proposal = imageMapProposal(before, chosen.prepared.asset, relink);
			const message = replacing ? `Keep this primary map, its normalized pins, areas and named views. Artwork can change alignment even when dimensions match.${before.image.width * proposal.image.height !== before.image.height * proposal.image.width ? ' The new image has different proportions.' : ''} ${relink && before.image.sha256 === proposal.image.sha256 ? 'Identical source content preserves its alignment identity and calibration.' : 'Calibration will be cleared and image journeys will need review.'} The previous image is kept.`
				: `Keep this primary map ID, Lore binding. Keep ${proposal.objects.filter(o => o.placementState === 'pinned').length} accepted or linked points as manually pinned coordinates. ${proposal.objects.filter(o => o.placementState === 'unplaced').length} other objects become Unplaced for review. Discard ${before.layers.length} generated layers, recipes, roads and procedural area/fabric geometry. Existing Event journeys and image assets are preserved for review. No geographic alignment is inferred.${before.generator.v2?.influence ? ' This map’s influence drawing will be deleted.' : ''}`;
			// An ungenerated frame has no procedural background to replace. Its
			// compatible pins survive adding the first image. A saved drawing is lost only after this review.
			const empty = !isImageMap(before) && !before.layers.length && !before.generator.v2?.influence;
			if (!empty && !await confirmMapsAction(this.app, replacing ? relink ? 'Relink image' : 'Replace image' : 'Import image map', message, replacing ? 'Use image' : 'Switch to image')) return;
			if (!current() || !this.plugin.maps.isCurrent(expected) || !chosen.current()) throw new Error('Map or image changed during review.');
			this.busy = true;
			const saved = await this.plugin.maps.switchSource(owner, expected, proposal, () => current() && chosen.current(), chosen.prepared);
			if (generation === this.generation) { this.imageStage?.dispose(); this.imageStage = null; this.imageMessage = ''; this.snapshot = null; this.imageSnapshot = saved; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Image import failed.'; }
		finally { chosen.release(); if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	/** One file, one preview, one guarded save of this empty map. The source is read only for the dialog and is not kept. */
	private async importAzgaar(): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation, projectId = this.plugin.settings.activeProjectId;
		if (!expected || !owner || this.busy) return;
		const active = this.plugin.getMapsOwner(); if (active.status !== 'ready' || active.owner.id !== owner.id || active.owner.kind !== owner.kind) { new Notice('Activate this map’s lore owner before editing.'); return; }
		// `live` is what a save may be cancelled by. It is asked again after the write of a map with routes, when `current` has become false because of that write; storage compares the bytes itself.
		const live = () => !this.closed && generation === this.generation && this.plugin.settings.activeProjectId === projectId, current = () => live() && this.plugin.maps.isCurrent(expected);
		try {
			const { catalog, refusal } = await this.plugin.maps.sourceAudit(owner, expected.document, azgaarTargetRefusal); if (catalog.issues.length) throw new Error('Maps inventory needs repair before import.');
			if (refusal) throw new Error(refusal);
			const file = await new Promise<{ name: string; data: ArrayBuffer } | null>((resolve, reject) => openComputerImagePicker(this.contentEl.ownerDocument, sources => {
				const source = sources[0]; resolve(source?.kind === 'data' ? { name: source.name, data: source.data } : null);
			}, reject, { multiple: false, accept: '.json,application/json', maxBytes: AZGAAR_MAX_BYTES, tooLarge: 'This file is larger than an Azgaar Full JSON export can be.', current, cancelled: () => resolve(null) }));
			if (!file || !current()) return;
			const proposed = await reviewAzgaarImport(this.app, { fileName: file.name, run: async (kmPerUnit, signal) => {
				const { checkpoint } = cooperative({ signal }); await checkpoint();
				let source: unknown; try { source = JSON.parse(new TextDecoder().decode(file.data)); } catch { throw new AzgaarRefusal('This file is not JSON. Choose Export, then Full JSON, in Azgaar.'); }
				const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', file.data))].map(byte => byte.toString(16).padStart(2, '0')).join('');
				return azgaarProposal(source, expected.document, { sha256, fileName: file.name, ...(kmPerUnit === undefined ? {} : { kmPerUnit }) }, checkpoint);
			} });
			if (!proposed) return;
			if (!current()) throw new Error('The map changed during review. Nothing was imported.');
			this.busy = true; this.render();
			const saved = await this.plugin.maps.applyAzgaarImport(owner, expected, proposed, live);
			if (generation === this.generation) { this.snapshot = saved; this.geographyReader = null; this.seedDraft = null; this.recipeDraft = null; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Azgaar import failed; the map is as it was.'; }
		finally { if (generation === this.generation) { this.busy = false; this.render(); } }
	}
	/** Convert to procedural, the one way out of an import: a review of what is replaced, then the ordinary recipe and whole-map generation, saved as one guarded write. */
	private async convertToProcedural(): Promise<void> {
		const expected = this.snapshot, owner = this.owner, generation = this.generation, projectId = this.plugin.settings.activeProjectId;
		if (!expected || !owner || this.busy) return;
		const active = this.plugin.getMapsOwner(); if (active.status !== 'ready' || active.owner.id !== owner.id || active.owner.kind !== owner.kind) { new Notice('Activate this map’s lore owner before editing.'); return; }
		// `live` is what a save may be cancelled by. It is asked again after the write of a map with routes, when `current` has become false because of that write; storage compares the bytes itself.
		const live = () => !this.closed && generation === this.generation && this.plugin.settings.activeProjectId === projectId, current = () => live() && this.plugin.maps.isCurrent(expected);
		try {
			const { catalog, refusal } = await this.plugin.maps.sourceAudit(owner, expected.document, linkedGeographyRefusal); if (catalog.issues.length) throw new Error('Maps inventory needs repair before conversion.');
			if (refusal) throw new Error(refusal);
			const points = expected.document.objects.filter(object => object.geometry?.type === 'point').length, shapes = expected.document.objects.filter(object => object.geometry && object.geometry.type !== 'point').length;
			if (!await confirmMapsAction(this.app, 'Convert to procedural', `All of this map’s imported physical geography is replaced by generated geography, and it cannot be brought back except by importing the file again. Replaced: land and water, relief, rivers, climate and cover, and any routes. Kept: this map’s identity, its Lore and child bindings, and ${points} pinned point${points === 1 ? '' : 's'}, which stay where they are even where the new ground differs. ${shapes} area${shapes === 1 ? '' : 's'} become Unplaced, keeping their IDs and bindings.${expected.document.scale === 'world' ? ' A generated World is a whole globe on a 2:1 atlas, so its size comes from the recipe you review next, not from this map.' : ''}`, 'Continue')) return;
			const input = proceduralProposal(expected.document, crypto.randomUUID());
			const recipe = await reviewImageMapGeneration(this.app, input.generator.v2!.recipe, 'Convert to procedural'); if (!recipe || !current()) return;
			input.generator.v2!.recipe = recipe;
			const job = new AbortController(); this.job = job; this.busy = true; this.jobProgress = mapGenerationProgress(expected.document.scale); this.render();
			const generated = await generateMap(input, planRegeneration(input, { requested: mapLayerKinds(input) }), { signal: job.signal, progress: layer => this.reportGeneration(job, layer, mapLayerKinds(input)) });
			const saved = await this.plugin.maps.convertImported(owner, expected, generated, () => live() && !job.signal.aborted);
			if (generation === this.generation) { this.snapshot = saved; this.geographyReader = null; this.seedDraft = null; this.recipeDraft = null; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Conversion failed; the map is as it was.'; }
		finally { if (generation === this.generation) { this.job = null; this.jobProgress = null; this.busy = false; this.render(); } }
	}
	private async generateInstead(): Promise<void> {
		const expected = this.imageSnapshot, owner = this.owner, generation = this.generation, projectId = this.plugin.settings.activeProjectId;
		if (!expected || !owner || this.busy) return;
		if (this.imageRouteDraft || this.pendingArea || this.mapTool || this.pendingPlacement) { new Notice('Finish or cancel the current edit first.'); return; }
		const active = this.plugin.getMapsOwner(); if (active.status !== 'ready' || active.owner.id !== owner.id || active.owner.kind !== owner.kind) { new Notice('Activate this map’s lore owner before editing.'); return; }
		try {
			if (!await confirmMapsAction(this.app, 'Generate map instead', 'Keep the primary map ID, Lore, normalized pins, areas and named views. Review the ordinary generation parameters before creating new geography. Image calibration is removed; image journey assignments remain available for review. The image asset is kept.', 'Generate')) return;
			const current = () => !this.closed && generation === this.generation && this.plugin.settings.activeProjectId === projectId, job = new AbortController(); this.job = job;
			if (expected.document.scale === 'city') {
				const info = await this.plugin.maps.geographyInfo(owner, expected.document.locationPath), hierarchy = await this.plugin.maps.hierarchyInfo(owner);
				const regions = info.placements.filter(p => p.state !== 'unplaced' && hierarchy.maps.some(m => m.mapId === p.mapId && m.scale === 'region'));
				if (regions.length !== 1) throw new Error('Procedural City/Village conversion requires one valid placement on a generated Region map. Place it there, or resolve competing placements, before converting.');
				const parent = await this.plugin.maps.load(owner, regions[0]!.mapId), object = parent.document.objects.find(o => o.lorePath === expected.document.locationPath && o.geometry?.type === 'point');
				if (!object || !current()) throw new Error('The Region anchor changed. Reload and review.');
				this.busy = true;
				const accepted = await this.plugin.mapsLore.childMap(owner, parent, object.id, true, crypto.randomUUID(), { signal: job.signal }, current, {
					replaceImage: expected,
					...(expected.document.settlement === 'village' ? { reviewVillageProfile: request => editVillageProfile(this.app, request) } : { reviewProfile: request => this.reviewCityCreation(this.app, request) }),
				});
				if (accepted === parent) return;
				const converted = await this.plugin.maps.load(owner, expected.document.mapId);
				if (current()) { this.imageStage?.dispose(); this.imageStage = null; this.imageSnapshot = null; this.snapshot = converted; this.error = ''; }
				return;
			}
			const input = generatedMapProposal(expected.document, emptyMap(expected.document.scale, expected.document.owner, expected.document.locationPath, crypto.randomUUID()));
			const recipe = await reviewImageMapGeneration(this.app, input.generator.v2!.recipe); if (!recipe || !current()) return;
			input.generator.v2!.recipe = recipe; this.busy = true;
			const generated = await generateMap(input, planRegeneration(input, { requested: mapLayerKinds(input) }), { signal: job.signal });
			const saved = await this.plugin.maps.switchSource(owner, expected, generated, current);
			if (generation === this.generation) { this.imageStage?.dispose(); this.imageStage = null; this.imageSnapshot = null; this.snapshot = saved; this.error = ''; }
		} catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Generation failed.'; }
		finally { if (generation === this.generation) { this.job = null; this.busy = false; this.render(); } }
	}
	/** This leaf's owner while it is still the effective one. The Atlas is never shown across owners. */
	private atlasOwner(): MapsOwnerScope | null {
		const owner = this.plugin.getMapsOwner();
		return owner.status === 'ready' && owner.owner.id === this.ownerId && owner.owner.kind === this.ownerKind ? owner.owner : null;
	}
	private atlasMessage(text: string): void { this.clearListeners(); this.contentEl.empty(); this.contentEl.createEl('p', { cls: 'wa-panel-empty', text }); }
	/** Workspace layout is no Saga authority, so anything that isn't plainly valid is ignored. */
	private atlasLeafState(state: Record<string, unknown>): AtlasLeafState {
		const camera = atlasFocusFromState(state.camera), tilt = atlasTiltFromState(state.tilt), basemap = isAtlasBasemap(state.basemap) ? state.basemap : undefined;
		return { ...(camera ? { camera } : {}), ...(tilt ? { tilt } : {}), ...(basemap ? { basemap } : {}), ...(typeof state.view === 'string' ? { view: state.view } : {}), ...(typeof state.selected === 'string' ? { selected: state.selected } : {}), ...(typeof state.origin === 'string' ? { origin: state.origin } : {}), ...(typeof state.fromMap === 'string' ? { fromMap: state.fromMap } : {}) };
	}
	private async mountAtlas(): Promise<void> {
		const token = ++this.atlasToken, owner = this.atlasOwner(), target = this.atlasTarget;
		if (!owner || !target) { this.atlasMessage('This atlas belongs to another project or series. Open the atlas from the active one.'); return; }
		const current = () => token === this.atlasToken && !this.closed && this.atlasOwner()?.id === owner.id;
		try {
			const data = await this.atlasData(owner); if (!current()) return;
			if (target.locate) { const file = this.app.vault.getAbstractFileByPath(target.locate); if (!(file instanceof TFile)) throw new Error('This Location note is missing, so it cannot be placed.'); await this.plugin.geography.eligible(file); if (!current()) return; }
			this.owner = owner;
			const focus = target.focus ? data.locations.find(item => item.lorePath === target.focus)?.focus : undefined;
			const camera = target.camera ?? focus, start = { ...target, ...(camera ? { camera } : {}) };
			this.atlasLeaf = new AtlasWorkspace(this.contentEl, this.atlasHost(owner, current), start);
			this.atlasLeaf.update(data);
			if (target.focus) this.atlasLeaf.openFrom(target.focus);
			if (target.locate) this.atlasLeaf.beginLocate(target.locate, { closeOnCancel: true, ...(target.primary ? { primary: true } : {}) });
			this.atlasLeaf.setActive(this.visible());
		} catch (error) { if (current()) this.atlasMessage(error instanceof Error ? error.message : 'The atlas needs repair.'); }
	}
	private async atlasData(owner: MapsOwnerScope): Promise<AtlasData> {
		const [atlas, hierarchy] = await Promise.all([this.plugin.maps.atlas(owner), this.plugin.maps.hierarchyInfo(owner)]);
		const primaries = new Map<string, AtlasPrimaryMap>();
		for (const map of hierarchy.maps) primaries.set(map.locationPath, { mapId: map.mapId, label: map.settlement === 'village' ? 'Village map' : map.scale ? `${mapKindLabel(map.scale)} map` : 'Map' });
		return { locations: atlas?.document.locations ?? [], primaries, saved: !!atlas, ...(atlas?.document.basemap ? { basemap: atlas.document.basemap } : {}), ...(atlas?.document.areas ? { areas: atlas.document.areas } : {}), ...(atlas?.document.routes ? { routes: atlas.document.routes } : {}), ...(atlas?.document.views ? { views: atlas.document.views } : {}), ...(atlas ? { document: atlas.document } : {}) };
	}
	private atlasFacts(path: string): AtlasLoreFacts {
		const candidate = this.plugin.loreIndex.get(path), missing = !(this.app.vault.getAbstractFileByPath(path) instanceof TFile);
		const facts: AtlasLoreFacts = { title: candidate?.title ?? mapLabel(path), kind: '', parent: '', population: '', applicable: candidate?.applicability.applicable ?? !missing, missing };
		try {
			const readings = this.plugin.loreIndex.geographyReadings?.(path);
			if (readings?.kind.state === 'valid') facts.kind = String(readings.kind.value);
			if (readings?.population.state === 'valid') facts.population = Number(readings.population.value).toLocaleString();
			if (readings?.parent.state === 'valid') {
				const link = /\[\[([^\]|#]+)/u.exec(String(readings.parent.value))?.[1], target = link ? this.app.metadataCache.getFirstLinkpathDest(link, path)?.path : undefined;
				facts.parent = target ? mapLabel(target) : link ?? '';
			}
		} catch { /* Malformed Lore YAML is reported where it is edited; the Atlas position stands. */ }
		return facts;
	}
	private atlasHost(owner: MapsOwnerScope, current: () => boolean): AtlasHost {
		const still = () => { const now = this.plugin.getMapsOwner(); return current() && now.status === 'ready' && JSON.stringify(now.owner) === JSON.stringify(owner); };
		const report = (error: unknown, fallback: string) => new Notice(error instanceof Error ? error.message : fallback);
		let held: AtlasBasemap | undefined;
		const saved = (write: Promise<unknown>, fallback: string) => write.then(() => true, (error: unknown) => { report(error, fallback); return false; });
		return {
			heldBasemap: choice => { held = choice; },
			connectionAllowed: () => atlasConnectionAllowed(this.plugin.settings, 'map'),
			askConnection: () => requestAtlasConnection(this.plugin, 'map'),
			localSource: () => atlasLocalSource(this.plugin.settings),
			saveAreaOffline: (bounds, saving) => openSaveAreaDialog(this.plugin, bounds, 'Saved area', saving),
			lookOnline: () => requestAtlasLook(this.plugin),
			forgetLook: () => { void clearAtlasTileCache().catch(() => undefined); },
			roadsAllowed: () => atlasConnectionAllowed(this.plugin.settings, 'roads'),
			allowRoads: () => requestAtlasConnection(this.plugin, 'roads'),
			chooseSharedRoute: (route, users) => chooseMapsAction(this.app, 'Route used by other journeys',
				`The road course ${route} is also used by the journeys and travel routes below. Updating it moves them onto the new course, and each authored travel route on it will need review. Saving a new route leaves them as they are; a journey follows the new course only once you apply it.`,
				[{ value: 'new' as const, label: 'Save as a new route' }, { value: 'update' as const, label: 'Update the shared route' }],
				[...users.journeys.slice(0, 8), ...users.journeys.length > 8 ? [`and ${users.journeys.length - 8} more journeys`] : [], ...users.authored.slice(0, 8).map(row => `Authored travel route: ${row}`), ...users.authored.length > 8 ? [`and ${users.authored.length - 8} more authored travel routes`] : []]),
			timeline: options => {
				const overlay = new MapsTimelineOverlay(this.app, this.plugin, path => this.openLore(path), options.selection, undefined, options.map, options.canAssign, () => true, options.journeyActions, options.checkpointRoads);
				return { overlay, bind: mapId => overlay.bind(owner.kind, owner.id, mapId) };
			},
			routeTravel: (route, distance) => this.routeTravel(owner, `atlas:${route}`, distance),
			saveArea: (area, expected) => saved(this.plugin.maps.setAtlasArea(owner, area, expected, still, held), 'The area could not be saved.'),
			saveRoute: (route, expected) => saved(this.plugin.maps.setAtlasRoute(owner, route, expected, still, held), 'The route could not be saved.'),
			removeArea: (area, title) => { void confirmMapsAction(this.app, 'Remove area', `Forget the outline of ${title}? Its Location and any note stay as they are.`, 'Remove').then(yes => yes ? this.plugin.maps.removeAtlasArea(owner, area, still).then(() => undefined) : undefined).catch(error => report(error, 'The area could not be removed.')); },
			removeRoute: (route, title) => { void confirmMapsAction(this.app, 'Remove route', `Remove ${title} from the atlas?`, 'Remove').then(yes => yes ? this.plugin.maps.removeAtlasRoute(owner, route, still).then(() => undefined) : undefined).catch(error => report(error, 'The route could not be removed.')); },
			saveView: view => this.plugin.maps.setAtlasView(owner, view, still).then(() => undefined, (error: unknown) => { report(error, 'The view could not be saved.'); throw error; }),
			// Obsidian's request, not the page's: a browser fetch can't name Saga in its User-Agent, which the service requires.
			// The last gate: whatever asked, nothing leaves while this is off.
			roadRequest: async url => { if (!atlasConnectionAllowed(this.plugin.settings, 'roads')) throw new Error('Online road routing is off.'); const reply = await requestUrl({ url, throw: false, headers: { 'User-Agent': `Saga-Obsidian-plugin/${this.plugin.manifest.version}` } }); return { status: reply.status, json: reply.status === 200 || reply.status === 400 ? reply.json as unknown : null }; },
			button: (parent, text, action, icon, key) => this.button(parent, text, action, icon, key),
			iconButton: (parent, text, icon, action, key) => this.iconButton(parent, text, icon, action, key),
			popover: (parent, label, icon, key) => this.popover(parent, label, icon, key),
			listen: (element, type, callback) => this.listen(element, type, callback),
			clear: root => this.clearListeners(root),
			layoutDetails: panel => this.layoutDetails(panel),
			bindGallery: (element, path) => this.locationGallery.bind(element, path),
			facts: path => this.atlasFacts(path),
			openLore: path => this.openLore(path),
			editPopulation: (path, anchor) => { void editMapPopulation(this.plugin, path, anchor, still).catch(error => report(error, 'Population could not be edited.')); },
			changeIcon: location => { void chooseMapPinIcon(this.app, location.icon, icon => this.plugin.maps.setAtlasIcon(owner, location, icon, still).then(() => undefined)); },
			resetIcon: location => { void this.plugin.maps.setAtlasIcon(owner, location, null, still).catch(error => report(error, 'Pin icon could not be reset.')); },
			removeContent: (kind, expected) => { void confirmMapsAction(this.app, `Remove ${kind}`, `Remove every ${kind === 'locations' ? 'Location association' : kind === 'routes' ? 'route' : 'area'} from this atlas? Lore and other maps stay as they are. Assigned journeys may need review.`, 'Remove').then(yes => yes ? this.plugin.maps.removeAtlasContent(owner, expected, kind, still) : undefined).catch(error => report(error, 'Atlas content could not be removed.')); },
			openPrimaryMap: map => { if (current()) void this.leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { mapId: map.mapId, ownerId: owner.id, ownerKind: owner.kind, atlasReturn: this.atlasLeaf?.state() ?? {} } }); },
			backToMap: mapId => { if (current()) void this.leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { mapId, ownerId: owner.id, ownerKind: owner.kind } }); },
			// The picker offers making a new note, so a place with no Lore yet needn't leave the map. Nothing is bound until it is placed or linked.
			chooseLocation: async (known, message, offer) => {
				const chosen = await chooseMapLocation(this.app, this.plugin, this.plugin.loreIndex.all().filter(item => !known.includes(item.path) && item.loreType === 'Location').map(item => item.path), message, 'Create new location');
				if (chosen !== MAP_LOCATION_CREATE) return chosen;
				try {
					const input = await requestMapLocation(this.app, this.plugin, owner, offer?.required, offer?.suggested ?? '', offer?.name ?? ''); if (!input || !still()) return null;
					const file = await this.plugin.mapsLore.createLocation(input, () => ({ project: this.plugin.getActiveProject(), scope: this.plugin.getActiveEffectiveLoreScope(), projects: this.plugin.settings.projects, loreTypes: this.plugin.getActiveLoreTypes(), catalog: this.plugin.getActiveLoreCatalog() }), still);
					return file.path;
				} catch (error) { report(error, 'The location could not be created.'); return null; }
			},
			linkArea: async (area, path) => {
				try {
					const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) throw new Error('This Location note is missing, so it cannot be linked.');
					await this.plugin.geography.eligible(file);
					// Read from the note, not the index: a note made a moment ago may not be indexed yet, and Lore owns the Kind.
					const kind = readGeographyField(await this.app.vault.read(file), 'kind'), saved = await this.plugin.maps.linkAtlasArea(owner, area, path, kind.state === 'valid' ? String(kind.value) : '', still);
					return saved.document.locations.find(item => item.lorePath === path)?.id ?? null;
				} catch (error) { report(error, 'The area could not be linked.'); return null; }
			},
			unlinkArea: area => { void this.plugin.maps.unlinkAtlasArea(owner, area, still).catch(error => report(error, 'The area could not be unlinked.')); },
			setBasemap: async basemap => {
				try { await this.plugin.maps.setAtlasBasemap(owner, basemap, still); }
				catch (error) { report(error, 'The map style could not be saved.'); throw error; }
			},
			place: async (path, focus, primary, firstBasemap) => {
				try {
					const file = this.app.vault.getAbstractFileByPath(path);
					if (!(file instanceof TFile)) throw new Error('This Location note is missing, so it cannot be placed.');
					await this.plugin.geography.eligible(file);
					const saved = await this.plugin.maps.placeOnAtlas(owner, path, focus, primary, () => still() && this.app.vault.getAbstractFileByPath(path) === file, firstBasemap);
					// A map this replaced or set aside is no longer somewhere to go back to.
					if (this.atlasTarget?.primary && current()) { await this.leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { atlas: true, ownerId: owner.id, ownerKind: owner.kind, focus: path } }); return null; }
					if (this.atlasTarget) delete this.atlasTarget.locate;
					return saved.document.locations.find(item => item.lorePath === path) ?? null;
				} catch (error) { report(error, 'The location could not be placed.'); return null; }
			},
			setPrimary: (path, primary) => { const file = this.app.vault.getAbstractFileByPath(path); void (file instanceof TFile ? setAtlasPrimary(this.plugin, file, primary) : this.plugin.maps.setAtlasPrimary(owner, path, primary, still)).catch(error => report(error, 'The primary map could not be changed.')); },
			remove: path => { void removeFromAtlas(this.plugin, path).catch(error => report(error, 'The location could not be removed.')); },
			closeLeaf: () => { const from = this.atlasTarget?.fromMap; if (from) void this.leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { mapId: from, ownerId: owner.id, ownerKind: owner.kind } }); else this.leaf.detach(); },
		};
	}
	private refreshAtlas(owner: MapsOwnerScope): Promise<void> {
		if (!this.visible()) { this.presentationDirty = true; return Promise.resolve(); }
		this.presentationDirty = false;
		const token = this.atlasToken;
		return this.atlasData(owner).then(data => { if (token === this.atlasToken && !this.closed) this.atlasLeaf?.update(data); }).catch(error => { if (token === this.atlasToken && !this.closed) new Notice(error instanceof Error ? error.message : 'The atlas needs repair.'); });
	}
	protected render(): void {
		if (this.atlasTarget) return;
		if (this.imageSnapshot) { this.renderImageMap(); return; }
		const sceneDoc=this.snapshot?.document,sceneView=sceneDoc?.views.find(v=>v.id===this.viewId)??sceneDoc?.views[0];
		if(sceneDoc)this.loadingKind=isVillageMap(sceneDoc)?'village':sceneDoc.scale==='city'?'city':'landscape';
		if(this.citySceneMeasure?.document!==sceneDoc)this.citySceneMeasure=null;
		if(this.sceneFailure!==sceneDoc)this.sceneFailure=null;
		const sceneKey=JSON.stringify([sceneView?.id,sceneView?.visibleLayers,sceneView?.overlays]);
		if(this.scenePreparation&&(this.closed||!this.visible()||this.busy||this.scenePreparation.document!==sceneDoc||this.scenePreparation.key!==sceneKey)) {this.scenePreparation.controller.abort();this.scenePreparation=null;}
		if(!this.closed&&this.visible()&&!this.busy&&!this.diagnostic&&sceneDoc?.scale==='city'&&sceneDoc.layers.some(l=>l.kind==='urban'||l.kind==='village')&&this.sceneFailure!==sceneDoc&&!cityPresentationReady(sceneDoc,sceneView?.visibleLayers,sceneView?.overlays)) {
			if(!this.contentEl.querySelector('[data-city-preparing]')) {
				this.clearListeners();this.contentEl.empty();this.contentEl.addClass('saga-maps-view');this.contentEl.setAttribute('aria-busy','true');
				const preparing=this.contentEl.createDiv({cls:'saga-maps-city-preparing',attr:{'data-city-preparing':''}});
				if (isVillageMap(sceneDoc)) createVillagePreparationProgress(preparing,{text:'Preparing village map…',fraction:null,description:'Reading the accepted Village map for display'});
				else createCityPreparationProgress(preparing,{text:'Preparing city map…',fraction:null,description:'Reading the accepted City map for display'});
			}
			if(!this.scenePreparation) {
				const job={document:sceneDoc,key:sceneKey,controller:new AbortController()};this.scenePreparation=job;
				const started=performance.now();let since=started,longest=0,first=true;
				const check=()=>{if(job.controller.signal.aborted||this.closed||!this.visible()||this.snapshot?.document!==sceneDoc)throw new Error('City scene preparation cancelled');};
				void prepareCityPresentation(sceneDoc,async()=>{
					if(first){first=false;await this.generationPaint(job.controller);since=performance.now();}
					check();const active=performance.now()-since;longest=Math.max(longest,active);if(active<4)return;
					await new Promise<void>(resolve=>{const done=()=>{window.clearTimeout(timer);job.controller.signal.removeEventListener('abort',done);resolve();};const timer=window.setTimeout(done,0);job.controller.signal.addEventListener('abort',done,{once:true});});since=performance.now();check();
				},sceneView?.visibleLayers,sceneView?.overlays,job.controller.signal,(text,completed,total,batches)=>{
					if(this.scenePreparation!==job||job.controller.signal.aborted||this.closed)return;
					const village = isVillageMap(sceneDoc), panel=this.contentEl.querySelector('[data-city-preparing]')?.querySelector<HTMLElement>(village ? '[data-village-preparation-panel]' : '[data-city-preparation-panel]');
					if(panel)(village ? paintVillagePreparationProgress : paintCityPreparationProgress)(panel,{text,fraction:total?(completed+(batches?.total&&completed<total?batches.completed/batches.total:0))/total:null,
						description:village?'Preparing holdings, fields, paths and rural detail':text==='Preparing buildings'?'Drawing roofs, yards and public buildings':'Preparing the accepted City map for display',stages:{completed,total},batches,illustrationFraction:batches?.total?batches.completed/batches.total:0});
				}).then(()=>{if(this.scenePreparation===job){this.citySceneMeasure={document:sceneDoc,elapsedMs:performance.now()-started,longestUnitMs:longest};this.scenePreparation=null;this.render();}}).catch(error=>{if(this.scenePreparation!==job)return;this.scenePreparation=null;if(job.controller.signal.aborted||this.closed||!this.visible()||this.snapshot?.document!==sceneDoc){this.presentationDirty=true;return;}this.error=error instanceof Error?error.message:'City scene could not prepare.';this.sceneFailure=sceneDoc;this.render();});
			}
			return;
		}
		if (this.pendingRoute && !this.busy && !this.plugin.maps.isCurrent(this.pendingRoute.expected)) this.pendingRoute = null;
		if (this.closed) return;
		if (!this.busy && !this.visible()) { this.presentationDirty = true; return; }
		if (this.synchronizedReload && !this.busy) {
			if (this.snapshot && this.plugin.maps.isCurrent(this.snapshot)) this.synchronizedReload = false;
			else { this.requestStorageRefresh(); return; }
		}
		this.presentationDirty = false;
		const el = this.contentEl, active = el.ownerDocument.activeElement;
		const focusKey = active && el.contains(active) ? active.getAttribute('data-maps-focus') : null;
		const inputSelection = active?.tagName === 'INPUT' ? { start: (active as HTMLInputElement).selectionStart, end: (active as HTMLInputElement).selectionEnd } : null;
		const scroll = el.scrollTop, listScroll = el.querySelector('.saga-maps-table-scroll')?.scrollTop ?? 0;
		const detailScroll = el.querySelector('.saga-maps-detail-middle')?.scrollTop ?? 0;
		const toolbarScroll = el.querySelector('.saga-maps-toolbar')?.scrollLeft ?? 0;
		const openPopovers = new Set(Array.from(el.querySelectorAll<HTMLDetailsElement>('.saga-maps-popover')).filter(item => item.open).map(item => item.getAttribute('data-maps-popup')));
		this.clearListeners(undefined,sceneDoc?.scale==='city'&&!this.diagnostic); el.empty(); el.addClass('saga-maps-view');
		this.listen(el, 'keydown', event => { if (event.key === 'Escape' && this.pendingRoute) { event.preventDefault(); this.pendingRoute = null; this.render(); } });
		el.setAttribute('aria-busy', String(this.busy));
		const bar = this.toolbar(), toolbar = bar.el;
		const snapshot = this.snapshot;
		if (!snapshot) {
			this.iconButton(bar.reload, 'Reload map', 'refresh-cw', () => { void this.reload(); });
			if (this.error) el.createDiv({ cls: 'saga-maps-empty', text: this.error, attr: { role: 'alert' } });
			else if(this.loadingKind==='village')createVillagePreparationProgress(el.createDiv({cls:'saga-maps-city-preparing',attr:{'data-city-preparing':''}}),{text:'Preparing village map',description:'Finding and reading the saved Village map',fraction:null});
			else if(this.loadingKind==='city')createCityPreparationProgress(el.createDiv('saga-maps-city-preparing'),{text:'Preparing city map',description:'Finding and reading the saved City map',fraction:null});
			else if(this.loadingKind==='landscape')createTerrainPreparationProgress(el.createDiv('saga-maps-city-preparing'));
			else el.createDiv({cls:'saga-maps-empty',text:'Reading map…',attr:{role:'status'}});
			return;
		}
		const doc = snapshot.document, rows = this.locationRows(doc, true), imported = doc.generator.v2?.imported; this.presentedRows = rows; this.refreshRouteWarnings(doc);
		const selectionGraph = routesLayer(this.pendingRoute?.proposal ?? doc)?.routes;
		if (!selectionGraph?.edges.some(e => e.id === this.selected)) this.selectedRoutes.clear();
		else this.selectedRoutes = new Set([...this.selectedRoutes].filter(id => selectionGraph.edges.some(e => e.id === id)));
		if (this.routeConnectionsOpen) {
			const node = selectionGraph?.nodes.find(n => n.id === this.routeConnectionNode);
			if (this.selected !== this.routeConnectionNode && this.selected !== node?.objectId) this.routeConnectionsOpen = false;
		}
		const onChange = (select: HTMLSelectElement, run: () => void) => this.listen(select, 'change', run);
		// One shared toolbar; each scale contributes only its existing capabilities and controls.
		const identity = bar.identity; setIcon(identity.createSpan('saga-maps-icon'), 'map');
		identity.createSpan({ text: mapLabel(doc.locationPath), attr: { title: doc.locationPath } });
		identity.createSpan({ cls: 'saga-maps-badge', text: mapKindLabel(this.mapKind(doc)), attr: { title: mapKindLabel(this.mapKind(doc)) } });
		this.renderParentNavigation(bar.place, doc);
		// Whether generation uses a drawing is a state of the map, shown beside what the map is; its button only opens the canvas.
		const drawnState = doc.generator.v2?.influence?.state;
		if (drawnState) identity.createSpan({ cls: `saga-maps-badge saga-maps-influence-badge${drawnState === 'dormant' ? ' is-dormant' : ''}`, text: drawnState === 'active' ? 'Influence drawing' : 'Drawing not in use', attr: { 'data-maps-influence-state': drawnState, title: drawnState === 'active' ? 'Generation follows this map’s saved influence drawing.' : 'This map keeps an influence drawing that generation does not use. Open Influence drawing and choose Apply to use it.' } });
		const view = doc.views.find(item => item.id === this.viewId) ?? doc.views[0]!; this.viewId = view.id;
		const views = this.popover(bar.view, 'Views', 'bookmark', 'views');
		const named = mapsSelect(views.body, doc.views.map(item => [item.id, item.name] as const), view.id, { 'aria-label': 'Map view', 'data-maps-focus': 'map-view' }, onChange);
		this.listen(named, 'change', () => { this.viewId = named.value; this.render(); });
		views.body.createDiv({ cls: 'saga-maps-section-label', text: 'Save view' });
		const saveForm = views.body.createDiv('saga-maps-save-form');
		const name = saveForm.createEl('input', { value: this.viewNameDraft, attr: { placeholder: 'View name', 'aria-label': 'New view name', 'data-maps-focus': 'view-name' } });
		name.disabled = this.busy; this.listen(name, 'input', () => { this.viewNameDraft = name.value; });
		this.button(saveForm, 'Save', () => { if (name.value.trim()) void this.save(next => { next.views.push({ id: `view-${crypto.randomUUID()}`, name: name.value.trim(), visibleLayers: [...view.visibleLayers], ...(view.overlays ? { overlays: [...view.overlays] } : {}), ...(view.cartography ? { cartography: view.cartography } : {}) }); }); }, 'check', 'save-named-view');
		// The first control says what the map is made from. On a generated map that is generation, and its menu holds the seed, single layers and other sources.
		const generation = bar.make.createDiv({ cls: `saga-maps-split${imported ? '' : ' saga-maps-generation'}`, attr: { role: 'group', 'aria-label': imported ? 'Map source' : 'Generation' } });
		const generateLabel = doc.layers.length ? 'Regenerate' : 'Generate', layerButtons = new Map<MapLayerKind, HTMLButtonElement>();
		let seedValue = () => doc.generator.seed, generateButton: HTMLButtonElement | null = null;
		if (imported) {
			// Imported geography has no seed, recipe or regeneration to offer, only the one way out.
			const refusal = linkedGeographyRefusal(doc, this.contextParent ? [doc, this.contextParent] : [doc]), convert = this.button(generation, 'Convert to procedural', () => { void this.convertToProcedural(); }, 'wand-sparkles', 'convert-procedural'); convert.addClass('saga-maps-main-action');
			if (refusal) { convert.disabled = true; convert.title = refusal; }
			if (this.mapSources(doc).length) { const others = this.popover(generation, 'Other map sources', 'chevron-down', 'map-sources'); others.disclosure.addClass('saga-maps-split-menu'); this.renderSources(others, doc); }
		} else {
			const button = this.button(generation, generateLabel, () => { void this.regenerate('region', seedValue()); }, 'sparkles', 'Regenerate'); generateButton = button;
			button.addClass('saga-maps-primary-action', 'saga-maps-main-action');
			const reroll = this.popover(generation, `${generateLabel} options`, 'chevron-down', 'regeneration-layers');
			reroll.disclosure.addClass('saga-maps-split-menu');
			const seedGroup = reroll.body.createDiv('saga-maps-seed-controls');
			const seedLabel = seedGroup.createEl('label', { cls: 'saga-maps-seed' }); seedLabel.createSpan({ text: 'Seed' });
			const seed = seedLabel.createEl('input', { value: this.seedDraft ?? doc.generator.seed, attr: { 'aria-label': `${mapKindLabel(this.mapKind(doc))} seed`, 'data-maps-focus': 'region-seed' } });
			seedValue = () => seed.value; seed.disabled = this.busy; this.listen(seed, 'input', () => { this.seedDraft = seed.value; });
			if (doc.generator.v2) {
				seed.readOnly = true; seed.title = 'Select and copy to reproduce this map.';
				const locked = doc.generator.v2.lockSeed;
				const lock = this.iconButton(seedGroup, 'Lock seed', locked ? 'lock' : 'lock-open', () => { void this.save(next => { next.generator.v2!.lockSeed = !next.generator.v2!.lockSeed; }); });
				lock.setAttribute('aria-pressed', String(locked)); lock.toggleClass('is-active', locked); lock.addClass('saga-maps-toggle');
			}
			if (doc.layers.length) {
				const run = (kind: MapLayerKind | 'stale') => { reroll.disclosure.open = false; button.focus({ preventScroll: true }); void this.regenerate(kind, doc.generator.seed); }, waiting = updatableLayers(doc);
				if (waiting.length) this.button(reroll.body, 'Update stale layers', () => run('stale'), 'refresh-cw', 'regenerate:stale').createSpan({ cls: 'saga-maps-chip-badge', text: waiting.map(kind => this.layerLabel(doc, kind)).join(', ') });
				reroll.body.createDiv({ cls: 'saga-maps-menu-heading', text: 'New version of one layer' });
				// A Continent lays the roads its World handed it and generates none, so there is nothing to vary.
				for (const kind of mapLayerKinds(doc).filter(item => item !== 'routes' || doc.scale !== 'continent' || !doc.generator.v2)) layerButtons.set(kind, this.button(reroll.body, this.layerLabel(doc, kind), () => run(kind), 'refresh-cw', `regenerate:${kind}`));
			}
			this.renderSources(reroll, doc);
		}
		const layers = this.popover(bar.view, 'Layers', 'layers', 'layers');
		this.renderLayers(layers.body, doc, view);
		// A City's cartographic style is its own control beside Layers: how the view draws, never what it shows.
		// Village uses the same saved style choice with its own rural inks/Profile.
		const village = isVillageMap(doc);
		if (doc.scale === 'city' && doc.generator.v2) this.renderCartography(this.popover(bar.view, 'Style', 'palette', 'cartography').body, view);
		// What the City is built like, beside how it is drawn. It is part of the accepted profile, so it waits for one.
		if (doc.scale === 'city' && !village && !isEmptySettlementMap(doc) && doc.generator.v2?.settlement) this.renderCityTheme(this.popover(bar.view, 'Theme', 'landmark', 'city-theme').body, doc.generator.v2.settlement);
		this.timelineToggle(bar.view);
		const updateCityCapability = () => { if (!generateButton || doc.scale !== 'city' || village || isEmptySettlementMap(doc)) return;
			const recipe = this.recipeDraft ?? doc.generator.v2!.recipe;
			const proposed = { ...doc, generator: { ...doc.generator, v2: { ...doc.generator.v2!, recipe } } };
			const issue = this.cityGenerationCapability(proposed, true).issues.join(' ');
			generateButton.disabled = this.busy || !!issue; generateButton.title = issue || generateLabel;
			const urban = layerButtons.get('urban');
			if (urban) { const layerIssue = this.cityGenerationCapability(doc, false).issues.join(' '); urban.disabled = this.busy || !!layerIssue; urban.title = layerIssue || this.layerLabel(doc, 'urban'); }
		}; updateCityCapability();
		// One entry to every setting of a procedural map: its recipe, City profile or Village parameters, generation and statistics, in one dialog.
		// The button stays plain; a City profile that needs review colours it and its label says why.
		if (!imported && doc.generator.v2) {
			const review = doc.scale === 'city' && !village && !isEmptySettlementMap(doc) ? this.cityReview(doc) : null, configure = this.iconButton(bar.make, 'Configure', 'sliders-horizontal', () => { void this.openMapConfiguration(); }, 'map-configuration');
			const label = review?.state === 'review' ? 'Map configuration: City statistics need review' : review?.state === 'none' ? 'Map configuration: no City profile accepted yet' : this.recipeWaits(doc) ? 'Map configuration: recipe changes wait for regeneration' : 'Map configuration';
			configure.title = label; configure.setAttribute('aria-label', label); configure.toggleClass('is-review', !!review && review.state !== 'current');
		}
		// A V1 Region shows the recipe its explicit upgrade would start from.
		if (!imported && !doc.generator.v2 && doc.scale === 'region') {
			const recipe = this.popover(bar.make, 'Recipe', 'file-sliders', 'generation-settings');
			recipe.disclosure.addClass('saga-maps-generation-settings');
			const form = recipe.body; form.addClass('saga-maps-save-form');
			regionRecipeControls(form, this.recipeDraft ?? DEFAULT_REGION_RECIPE, this.busy, r => { this.recipeDraft = r; }, (el, event, run) => this.listen(el, event, run));
			// Inside the popover so opening the disclosure never adds a toolbar item.
			this.button(form, 'Generate / upgrade with V2', () => { void this.regenerate('region', seedValue(), true); }, 'wand-sparkles');
		}
		if (!(doc.scale === 'city' && doc.generator.v2 && !village)) this.profileReview = null;
		if (doc.scale !== 'region' && !doc.generator.v2) {
			const recipe = this.popover(bar.make, 'Recipe', 'file-sliders', 'generation-settings');
			recipe.disclosure.addClass('saga-maps-generation-settings');
			const form = recipe.body; form.addClass('saga-maps-save-form');
			const controls: [string, string, number, number, number][] = [['cells', 'Grid cells', 8, 64, 1], ['waterLevel', 'Water level', 0, .8, .05], ['ruggedness', 'Ruggedness', 0, 1, .05]];
			if (doc.scale === 'country') controls.push(['regions', 'Regions', 2, 24, 1]);
			if (doc.scale === 'continent') controls.push(['countries', 'Countries', 2, 24, 1], ['latitudeCenter', 'Latitude center', -75, 75, 1], ['latitudeSpan', 'Latitude span', 10, 150, 1], ['moisture', 'Moisture', 0, 1, .05]);
			if (doc.scale === 'world') controls.push(['continents', 'Continents', 2, 12, 1], ['landCoverage', 'Land extent', .25, .85, .05], ['moisture', 'Moisture', 0, 1, .05]);
			else controls.push(['settlements', 'Major points', 0, 200, 1], ['routes', 'Route density', 0, 2, .1]);
			for (const [key, label, min, max, step] of controls) {
				const control = form.createEl('label', { cls: 'saga-maps-seed', text: label }), settings = this.settingsDraft ?? doc.generator.settings;
				const value: unknown = Object.entries(settings).find(([name]) => name === key)?.[1];
				const input = control.createEl('input', { type: 'number', value: String(value), attr: { min: String(min), max: String(max), step: String(step), 'aria-label': label, 'data-maps-focus': `setting:${key}` } }); input.disabled = this.busy;
				this.listen(input, 'input', () => { this.settingsDraft = { ...(this.settingsDraft ?? doc.generator.settings), [key]: input.value === '' ? NaN : Number(input.value) }; });
			}
			form.createSpan({ cls: 'saga-maps-muted', text: `Applied only by Generate/Regenerate ${doc.scale}, after preserve/reset review.` });
			// The explicit upgrade of an accepted Country V1 map: new geography from the default Country V2 recipe; its Regions' Lore and child maps stay, Unplaced.
			// The same for an accepted Continent V1 map: its Countries' Lore and child maps stay, Unplaced.
			this.button(form, 'Generate / upgrade with V2', () => { void this.regenerate('region', seedValue(), true); }, 'wand-sparkles');
		}
		const messagePopover = this.popover(bar.make, 'Messages', 'triangle-alert', 'messages');
		messagePopover.disclosure.addClass('saga-maps-message-control');
		const messages = messagePopover.body; messages.addClass('saga-maps-messages');
		if (doc.generator.v2 && doc.layers.length && doc.scale !== 'city') {
			// Areas: generated administrative divisions in the recipe's count, and areas the author draws on the map.
			// A City map holds no area topology: its municipal area is its own free geometry (`maps-city.ts`).
			this.newAreaButton(bar.edit, doc);
		}
		if (INFLUENCE_SCALES.includes(doc.scale) && doc.generator.v2 && !doc.generator.v2.imported && !doc.generator.v2.inherited) {
			this.iconButton(bar.edit, 'Influence drawing', 'paintbrush', () => { void this.beginInfluence(); }, 'influence');
		}
		// A map with linked geography has one compact entry to all of it.
		if (doc.generator.v2?.inherited || doc.childMaps.some(binding => binding.continuity && binding.childMapId)) this.iconButton(bar.links, 'Linked geography', 'link-2', () => { void this.openLinks(); }, 'review-links');
		if (this.contextParent && givesRoads(this.contextParent, doc)) {
			this.iconButton(bar.links, 'Sync route crossings', 'signpost', () => { void this.synchronizeRoutes(false); }, 'route-sync');
			if (doc.scale === 'region' && this.contextParent.scale === 'country' && regionRouteCandidates(doc).length) this.iconButton(bar.links, 'Adopt route crossings', 'arrow-up-from-line', () => { void this.synchronizeRoutes(true); }, 'route-adopt');
		}
		this.trashButton(bar.end, doc);
		const parents = parentBindings(this.hierarchyStatuses(), doc.mapId);
		this.iconButton(bar.reload, 'Reload map', 'refresh-cw', () => { void this.reload(); });
		if (this.busy && this.jobLabel !== 'routes') {
			if (!this.job) messages.createDiv({ cls: 'saga-maps-hint', text: 'Loading map…', attr: { role: 'status' } });
		}
		if (this.error) {
			const alert = messages.createDiv({ cls: 'saga-maps-error', attr: { role: 'alert' } }); alert.createSpan({ text: this.error });
			// A refusal that names Detach geography leads to it: on this map's own link, or on the selected linked area.
			if (this.error.includes('Detach geography')) {
				const area = continuityOf(doc, this.selected)?.mode === 'linked' ? this.selected : null;
				if (doc.generator.v2?.inherited || area) this.button(alert, 'Detach geography', () => { void this.detachGeography(doc.generator.v2?.inherited ? null : area); }, 'unlink-2', 'error-detach');
			}
		}
		if (isEmptySettlementMap(doc)) messages.createDiv({ cls: 'saga-maps-hint', attr: { 'data-maps-empty-settlement': '' }, text: `This ${village ? 'Village' : 'City'} has no map yet. Generate it, import an image or use the atlas.` });
		if (this.recipeWaits(doc)) messages.createDiv({ cls: 'saga-maps-hint', attr: { 'data-maps-pending-recipe': '' }, text: 'Recipe changes are waiting for regeneration. Regenerate applies them after its review; Configure shows them.' });
		if (imported) messages.createDiv({ cls: 'saga-maps-hint', attr: { 'data-maps-imported': '' }, text: `Imported from Azgaar: ${imported.sourceName}. Its physical geography is kept as it was approved there and cannot be regenerated.` });
		if (this.hierarchyError) messages.createDiv({ cls: 'saga-maps-error', text: this.hierarchyError });
		for (const issue of this.hierarchy.issues) {
			const warning = messages.createDiv('saga-maps-error'); warning.createSpan({ text: `${issue.path}: ${issue.message} Writes are blocked until repaired; surviving maps remain viewable.` });
			this.button(warning, 'Review map file', () => this.openLore(issue.path), 'file-json');
		}
		for (const parent of parents.filter(binding => binding.status === 'repair')) {
			const warning = messages.createDiv('saga-maps-warning'); warning.createSpan({ text: `Parent binding needs repair: ${parent.reason}` });
			const map = this.hierarchy.maps.find(item => item.mapId === parent.parentMapId);
			if (map) this.button(warning, 'Review parent map', () => { void this.leaf.setViewState({ type: VIEW_TYPE_MAPS, state: { mapId: map.mapId, ownerId: doc.owner.id, ownerKind: doc.owner.kind } }); }, 'map');
		}
		if (!this.plugin.maps.isCurrent(snapshot)) this.message(messages, 'This map may have changed. Reload it before editing.', { label: 'Reload map', icon: 'refresh-cw', key: 'stale-reload', run: () => { void this.reload(); } }, { role: 'alert', 'data-maps-stale': '' });
		const waiting = updatableLayers(doc), stale = waiting.length ? waiting : staleLayers(doc).filter(kind => kind !== 'routes');
		if (stale.length) this.message(messages, `Stale layers: ${stale.map(kind => this.layerLabel(doc, kind)).join(', ')}.${imported ? ' An imported map keeps them as they are.' : ' They were made before something they are built on changed.'}`, imported ? null
			: waiting.length ? { label: 'Update stale layers', icon: 'refresh-cw', key: 'message-stale', run: () => { void this.regenerate('stale', doc.generator.seed); } } : { label: 'Regenerate', icon: 'sparkles', key: 'message-regenerate', run: () => { void this.regenerate('region', doc.generator.seed); } }, { 'data-maps-stale-layers': '' });
		for (const note of this.influenceNotesOf(doc)) messages.createDiv({ cls: 'saga-maps-hint', text: note, attr: { 'data-maps-influence': '' } });
		for (const note of influenceShortfalls(doc)) this.message(messages, note, null, { 'data-maps-influence-shortfall': '' });
		for (const note of cityOutputWarnings(doc, preparedCityFabricSummary(doc))) this.message(messages, note, null, { 'data-city-output-shortfall': '' });
		if (isVillageMap(doc)) {
			const accepted = doc.generator.v2!.village!, population = this.lorePopulation(doc), layer = villageLayer(doc);
			if (population !== undefined && population !== accepted.population.value) this.message(messages, 'Lore Population differs from the accepted Village reading. Regenerate the Village to apply the current population.', { label: 'Regenerate', icon: 'sparkles', key: 'message-village', run: () => { void this.regenerate('village', doc.generator.seed); } });
			if (layer?.shortfalls.length) this.message(messages, `Accepted Village output: ${layer.shortfalls[0]} Statistics shows available accommodation and land; parameters control the requested frame.`);
			if (!doc.generator.v2?.inherited) messages.createDiv({ cls:'saga-maps-hint', text:'Independent Village: accepted geometry is retained. Regeneration reads local ground without Region roads or context; whole-map regeneration replaces the physical landscape.' });
		}
		// A City with an accepted profile and no streets yet (a map made before they existed, or ground that could not hold them) says how to get them.
		if (doc.scale === 'city' && doc.layers.length && urbanised(doc.generator.v2) && !doc.layers.some(layer => layer.kind === 'urban')) messages.createDiv({ cls: 'saga-maps-hint', attr: { 'data-maps-urban': 'none' }, text: 'This City has an accepted profile and no streets yet. Choose Streets and districts in the Regenerate menu to generate them.' });
		const held = doc.generator.v2?.inherited;
		// A City whose accepted profile no longer matches its map says so in one line. Nothing changes until the author regenerates.
		const frameNotice = this.cityFrameNotice(doc);
		if (frameNotice) this.message(messages, frameNotice, held ? { label: 'Regenerate', icon: 'sparkles', key: 'message-frame', run: () => { void this.regenerate('region', doc.generator.seed); } } : { label: 'Configure', icon: 'sliders-horizontal', key: 'message-frame', run: () => { void this.openMapConfiguration(); } }, { 'data-maps-frame': 'review' });
		if (held) {
			const banner = messages.createDiv({ attr: { 'data-maps-continuity': 'child' } });
			this.updateContinuityBanner = () => {
			this.clearListeners(banner); banner.empty();
			// A linked child says what ground it is and whether its parent still agrees.
			const note = this.continuityNote(held.parentMapId, held.parentObjectId, isVillageMap(doc) ? 'Village' : 'City'), review = !!note && (note.includes('needs review') || note.includes('could not'));
			banner.toggleClass('saga-maps-warning', review); banner.toggleClass('saga-maps-hint', !review);
			banner.setText(`This map is ${held.transform.childKm[0].toLocaleString()} × ${held.transform.childKm[1].toLocaleString()} km of its parent map, inside the dashed footprint of its area. ${note ?? 'Checking the link…'}`);
			// Only what the warning asks for stands beside it; every other link action is in the Linked geography dialog.
			const offers = this.linkOffers(held.parentMapId, held.parentObjectId, 'child');
			if (review && worthUpdating(this.pairSteps(this.contextParent, doc, held.parentObjectId, this.continuityStates.get(`${held.parentMapId}|${held.parentObjectId}`)), 'child')) this.button(banner, 'Update both maps', () => this.runLinkAction('update', null), 'refresh-cw', 'link-update');
			else if (offers.includes('fit')) this.button(banner, 'Regenerate border', () => this.runLinkAction('fit', null), 'scan', 'link-fit');
			else if (offers.includes('sync')) this.button(banner, 'Sync from parent', () => this.runLinkAction('sync', null), 'arrow-down-to-line', 'link-sync');
			else if (doc.scale !== 'city' && this.continuityStates.get(`${held.parentMapId}|${held.parentObjectId}`)?.status.allRoads && offers.length && review) this.button(banner, 'Sync from parent', () => { void this.synchronizeRoutes(false); }, 'arrow-down-to-line', 'link-sync');
            else if (this.continuityStates.get(`${held.parentMapId}|${held.parentObjectId}`)?.around && this.continuityStates.get(`${held.parentMapId}|${held.parentObjectId}`)?.status.reasons.some(reason => reason.reason === 'projection-changed')) {
                banner.createSpan({ text: ' Open Linked geography on the parent map and use Take child’s changes to update its protected geography.' });
                this.button(banner, 'Review parent map', () => { void this.leaf.setViewState({ type: VIEW_TYPE_MAPS, state: { mapId: held.parentMapId, ownerId: doc.owner.id, ownerKind: doc.owner.kind } }); }, 'map', 'link-review-parent');
            }
			// A review always leads somewhere: roads between a Country and its Region have their own sync, anything else its dialog.
			else if (review) { if (doc.scale === 'region' && this.contextParent?.scale === 'country' && !!this.continuityStates.get(`${held.parentMapId}|${held.parentObjectId}`)?.status.reasons.every(reason => reason.scope === 'routes')) this.button(banner, 'Sync route crossings', () => { void this.synchronizeRoutes(false); }, 'signpost', 'link-roads'); else this.button(banner, 'Linked geography', () => { void this.openLinks(); }, 'link-2', 'link-review'); }
			this.updateMessageSeverity();
			}; this.updateContinuityBanner();
		}
		if (!areasCurrent(doc)) {
			const warning = messages.createDiv('saga-maps-warning'); warning.createSpan({ text: 'Areas were drawn on an earlier mesh. Their outlines are kept exactly, but they cannot be edited or linked until they are re-fitted to the current map.' });
			this.button(warning, 'Re-fit areas', () => { void this.refit(); }, 'scan');
		}
		// A Country's land is divided completely; land left over after a reset and hand-drawn Regions is said, not hidden.
		const undivided = completeDivision(doc) ? undividedLand(doc) : 0;
		if (undivided) this.message(messages, `${undivided.toLocaleString()} cell${undivided === 1 ? '' : 's'} of this ${DIVIDED[doc.scale]?.self ?? 'Country'}’s land belong${undivided === 1 ? 's' : ''} to no ${DIVIDED[doc.scale]?.part ?? 'Region'}. Paint that land into ${doc.scale === 'continent' ? 'one' : 'a Region'}, or divide what is left.`, { label: DIVIDED[doc.scale]?.generate ?? 'Generate regions', icon: 'layout-grid', key: 'message-divide', run: () => { void this.regenerate('subdivisions', doc.generator.seed); } }, { 'data-maps-undivided': '' });
		this.renderAreaControls(el);
		this.renderInfluenceControls(el);
		if (this.pendingPlacement) {
			const pending = el.createDiv('saga-maps-placement-hint');
			pending.createSpan({ text: `Click on the map to place and pin ${this.pendingPlacement.path ? mapLabel(this.pendingPlacement.path) : 'the selected feature'}.` });
			this.button(pending, 'Cancel placement', () => { this.pendingPlacement = null; this.render(); }, 'x').disabled = false;
		}
		if (this.pendingBoundary) {
			const pending = el.createDiv('saga-maps-placement-hint'), cells = doc.generator.settings.cells;
			const target = rows.find(row => row.key === this.pendingBoundary!.objectId)?.title ?? 'this area';
			pending.createSpan({ text: `Click one neighbouring boundary cell to transfer it to ${target}, or enter its grid column and row (1-based).` });
			const column = pending.createEl('input', { type: 'number', attr: { min: '1', max: String(cells), 'aria-label': 'Boundary cell column', 'data-maps-focus': 'boundary-column' } });
			const row = pending.createEl('input', { type: 'number', attr: { min: '1', max: String(cells), 'aria-label': 'Boundary cell row', 'data-maps-focus': 'boundary-row' } });
			this.button(pending, 'Transfer cell', () => { const x = Number(column.value), y = Number(row.value);
				if (Number.isSafeInteger(x) && Number.isSafeInteger(y) && x >= 1 && y >= 1 && x <= cells && y <= cells) void this.editBoundaryCell((y - 1) * cells + x - 1);
			}, 'check');
			this.button(pending, 'Cancel boundary edit', () => { this.pendingBoundary = null; this.render(); }, 'x').disabled = false;
		}
		this.renderRouteMessages(messages); this.updateMessageSeverity(); if (!this.busy) this.plugin.mapsFollow?.idle();
		const workspace = el.createDiv('saga-maps-workspace');
		const stage = workspace.createDiv('saga-maps-stage');
		const plane = this.renderSurface(stage, bar, doc, rows);
		this.showGenerationProgress();
		const details = this.createDetailsPanel(workspace);
		this.renderDetails(details, rows.find(row => row.key === this.selected));
		const middle = details.querySelector('.saga-maps-detail-middle'); if (middle) middle.scrollTop = detailScroll;
		toolbar.scrollLeft = toolbarScroll;
		for (const popup of Array.from(toolbar.querySelectorAll<HTMLDetailsElement>('.saga-maps-popover'))) if (openPopovers.has(popup.getAttribute('data-maps-popup'))) popup.open = true;
		// The Timeline surface spans the map and inspector; its markers still mount in the map's normalized plane.
		this.timeline.mount(el, plane);
		const locations = el.createEl('section', { cls: 'saga-maps-locations saga-maps-panel' }); this.renderLocations(locations, rows);
		// While the canvas is open only painting, the camera and its own controls answer: no other edit can overtake its snapshot.
		if (this.pendingInfluence) { const settled = (item: Element) => item.setAttribute('inert', ''); for (const part of [...Array.from(toolbar.children).filter(item => item !== bar.navigation), ...Array.from(bar.navigation.children).filter(item => item !== bar.zoom)]) settled(part); settled(details); settled(locations); for (const part of Array.from(el.children)) if (part.classList.contains('saga-maps-timeline')) settled(part); }
		el.scrollTop = scroll; const list = el.querySelector('.saga-maps-table-scroll'); if (list) list.scrollTop = listScroll;
		if (focusKey) {
			const replacement = Array.from(el.querySelectorAll<HTMLElement>('[data-maps-focus]')).find(item => item.getAttribute('data-maps-focus') === focusKey);
			if (replacement) {
				const disclosure = replacement.closest('details'); if (disclosure && replacement.tagName !== 'SUMMARY') disclosure.open = true;
				const restore = () => {
					replacement.focus({ preventScroll: true });
					if (replacement.tagName === 'INPUT' && inputSelection?.start !== null && inputSelection?.start !== undefined)
						(replacement as HTMLInputElement).setSelectionRange(inputSelection.start, inputSelection.end);
				}; restore();
				if (disclosure && replacement.tagName !== 'SUMMARY') {
					// The disclosure toggle positions/exposes its top-layer content before focus can return inside it.
					const afterOpen = () => { disclosure.removeEventListener('toggle', afterOpen); if (disclosure.open) restore(); };
					disclosure.addEventListener('toggle', afterOpen);
					this.cleanup.push({ element: disclosure, remove: () => disclosure.removeEventListener('toggle', afterOpen) });
				}
			}
		}
	}
	/** Region V2 calls its generated points Locations; the other scales keep Settlements. */
	private layerLabel(doc: MapSnapshot['document'], kind: string): string { return doc.generator.v2 && kind === 'settlements' ? 'Locations' : doc.generator.v2 && kind === 'subdivisions' ? 'Areas' : kind === 'urban' ? 'Streets and districts' : kind === 'municipal' ? 'Municipal area' : kind === 'village' ? 'Village' : mapKindLabel(kind); }
	private renderLayers(parent: HTMLElement, doc: MapSnapshot['document'], view: MapSnapshot['document']['views'][number]): void {
		const layers = parent.createDiv({ cls: 'saga-maps-layers', attr: { role: 'group', 'aria-label': 'Map layers' } });
		const icons: Record<string, string> = { boundary: 'scan', elevation: 'mountain', water: 'waves', rivers: 'route', climate: 'cloud-sun', terrain: 'trees', subdivisions: 'layout-grid', settlements: 'map-pin', routes: 'signpost', urban: 'building-2', municipal: 'square-dashed' };
		const stale = staleLayers(doc);
		for (const layer of doc.layers) {
			const visible = view.visibleLayers.includes(layer.id);
			const toggle = this.button(layers, this.layerLabel(doc, layer.kind), () => { void this.save(next => {
				const target = next.views.find(item => item.id === this.viewId)!;
				target.visibleLayers = visible ? target.visibleLayers.filter(id => id !== layer.id) : [...new Set([...target.visibleLayers, layer.id])];
				// A view saved before Cartography areas existed lets them follow Areas; switching Areas first records what they show, so they stay as they are.
				if (layer.kind === 'subdivisions' && forestCartographySupported(next) && !target.overlays?.some(overlay => overlay === 'cartography-areas' || overlay === 'cartography-areas-hidden'))
					target.overlays = [...target.overlays ?? [], visible ? 'cartography-areas' : 'cartography-areas-hidden'];
			}); }, icons[layer.kind], `layer:${layer.id}`);
			if (stale.includes(layer.kind as MapLayerKind)) {
				toggle.title = `${this.layerLabel(doc, layer.kind)} · stale dependencies; regenerate or review`;
				toggle.setAttribute('aria-label', `${this.layerLabel(doc, layer.kind)}, stale`); toggle.createSpan({ cls: 'saga-maps-chip-badge', text: 'Stale' });
			}
			toggle.addClass('saga-maps-layer-toggle'); toggle.toggleClass('is-active', visible); toggle.setAttribute('aria-pressed', String(visible));
			// Region V2 splits what the elevation layer can show: its chip is the shading, contour lines have a chip of their own.
			if (doc.generator.v2 && layer.kind === 'elevation') {
				toggle.title = 'Elevation shading';
				const shown = !!view.overlays?.includes('contours');
				const contours = this.button(layers, 'Contours', () => { void this.save(next => {
					const target = next.views.find(item => item.id === this.viewId)!, rest = (target.overlays ?? []).filter(overlay => overlay !== 'contours');
					if (!shown) target.overlays = [...rest, 'contours']; else if (rest.length) target.overlays = rest; else delete target.overlays;
				}); }, 'spline', 'overlay:contours');
				contours.title = 'Contour lines'; contours.addClass('saga-maps-layer-toggle'); contours.toggleClass('is-active', shown); contours.setAttribute('aria-pressed', String(shown));
			}
			// Forest and Mountain areas are switched apart from the other areas, so administrative and general areas can stay while they are hidden.
			if (layer.kind === 'subdivisions' && forestCartographySupported(doc)) {
				const shown = cartographyAreasShown(view, visible);
				const areas = this.button(layers, 'Cartography areas', () => { void this.save(next => {
					const target = next.views.find(item => item.id === this.viewId)!, rest = (target.overlays ?? []).filter(overlay => overlay !== 'cartography-areas' && overlay !== 'cartography-areas-hidden');
					target.overlays = [...rest, shown ? 'cartography-areas-hidden' : 'cartography-areas'];
				}); }, 'shapes', 'overlay:cartography-areas');
				areas.title = 'Forest and mountain areas: their fills, outlines and names. The illustrations have their own toggles.'; areas.addClass('saga-maps-layer-toggle'); areas.toggleClass('is-active', shown); areas.setAttribute('aria-pressed', String(shown));
			}
			// A City's districts are a tint beneath its buildings, switched like contours: the view's choice, off unless it says so.
			if (doc.generator.v2 && layer.kind === 'urban') {
				const shown = !!view.overlays?.includes('districts');
				const districts = this.button(layers, 'Districts', () => { void this.save(next => {
					const target = next.views.find(item => item.id === this.viewId)!, rest = (target.overlays ?? []).filter(overlay => overlay !== 'districts');
					if (!shown) target.overlays = [...rest, 'districts']; else if (rest.length) target.overlays = rest; else delete target.overlays;
				}); }, 'palette', 'overlay:districts');
				districts.title = 'District tint'; districts.addClass('saga-maps-layer-toggle'); districts.toggleClass('is-active', shown); districts.setAttribute('aria-pressed', String(shown));
			}
			if (doc.generator.v2 && (layer.kind === 'urban' || layer.kind === 'village')) {
				// The ground cartography is drawn unless the view hides it, so the view stores only that exception.
				const drawn = !view.overlays?.includes('ground-cartography-hidden');
				const ground = this.button(layers, 'Ground cartography', () => { void this.save(next => {
					const target = next.views.find(item => item.id === this.viewId)!, rest = (target.overlays ?? []).filter(overlay => overlay !== 'ground-cartography-hidden');
					if (drawn) target.overlays = [...rest, 'ground-cartography-hidden']; else if (rest.length) target.overlays = rest; else delete target.overlays;
				}); }, 'trees', 'overlay:ground-cartography');
				ground.title = layer.kind === 'urban' ? 'Illustrated woods, marsh, grass, rock and sand on the open ground in and around the city' : 'Illustrated woods, marsh, grass, rock and sand on the land around the village'; ground.addClass('saga-maps-layer-toggle'); ground.toggleClass('is-active', drawn); ground.setAttribute('aria-pressed', String(drawn));
			}
		}
		if (forestCartographySupported(doc)) {
			const shown = !!view.overlays?.includes('forest-cartography');
			const forest = this.button(layers, 'Forest cartography', () => { void this.save(next => {
				const target = next.views.find(item => item.id === this.viewId)!, rest = (target.overlays ?? []).filter(overlay => overlay !== 'forest-cartography');
				if (!shown) target.overlays = [...rest, 'forest-cartography']; else if (rest.length) target.overlays = rest; else delete target.overlays;
			}); }, 'trees', 'overlay:forest-cartography');
			forest.title = 'Illustrated canopy inside every placed forest area'; forest.addClass('saga-maps-layer-toggle'); forest.toggleClass('is-active', shown); forest.setAttribute('aria-pressed', String(shown));
			const raised = !!view.overlays?.includes('mountain-cartography');
			const mountain = this.button(layers, 'Mountain cartography', () => { void this.save(next => {
				const target = next.views.find(item => item.id === this.viewId)!, rest = (target.overlays ?? []).filter(overlay => overlay !== 'mountain-cartography');
				if (!raised) target.overlays = [...rest, 'mountain-cartography']; else if (rest.length) target.overlays = rest; else delete target.overlays;
			}); }, 'mountain', 'overlay:mountain-cartography');
			mountain.title = 'Illustrated relief inside every placed mountain area'; mountain.addClass('saga-maps-layer-toggle'); mountain.toggleClass('is-active', raised); mountain.setAttribute('aria-pressed', String(raised));
		}
		// A linked child shows its parent map beyond its footprint unless this view says otherwise. The choice is the view's, like its layers.
		if (doc.generator.v2?.inherited && doc.layers.some(layer => layer.simulation?.kind === 'domain' && layer.simulation.outside?.length)) {
			const empty = !!view.overlays?.includes('empty-outside');
			const context = this.button(layers, 'Parent context', () => { void this.save(next => {
				const target = next.views.find(item => item.id === this.viewId)!, rest = (target.overlays ?? []).filter(overlay => overlay !== 'empty-outside');
				if (!empty) target.overlays = [...rest, 'empty-outside']; else if (rest.length) target.overlays = rest; else delete target.overlays;
			}); }, 'frame', 'overlay:parent-context');
			context.title = empty ? 'Empty outside footprint. Press to show the parent map beyond this map’s footprint.' : 'Parent context: the parent map is shown beyond this map’s footprint, read-only. Press for an empty margin.';
			context.addClass('saga-maps-layer-toggle'); context.toggleClass('is-active', !empty); context.setAttribute('aria-pressed', String(!empty));
		}
		if (!doc.layers.length) layers.createSpan({ cls: 'saga-maps-muted', text: `Generate the ${doc.scale} to create its layers.` });
	}
	/** The cartographic styles of a City view, one pressed. Choosing one saves it with the view (Illustrated is the default and is
	 * stored as no choice); like a layer toggle it is a view-only save, so the derived presentation carries over and only the
	 * tiles are drawn again. */
	/** Saves the theme alone. Every other value stays as it was accepted, one that needs review included, and nothing is regenerated. */
	private renderCityTheme(parent: HTMLElement, settlement: CitySettlement): void {
		const group = parent.createDiv({ cls: 'saga-maps-layers', attr: { role: 'group', 'aria-label': 'City theme' } }), current = themeOf(settlement.profile);
		for (const theme of CITY_CHOICES.theme) {
			const chosen = theme === current, toggle = this.button(group, cityChoiceLabel('theme', theme), () => { if (!chosen) void this.save(next => { const held = next.generator.v2?.settlement; if (held) held.profile = withTheme(held.profile, theme); }); }, 'landmark', `city-theme:${theme}`);
			describeChoice(toggle, CITY_THEME_DESCRIPTIONS[theme]); toggle.addClass('saga-maps-layer-toggle'); toggle.toggleClass('is-active', chosen); toggle.setAttribute('aria-pressed', String(chosen));
		}
	}
	private renderCartography(parent: HTMLElement, view: MapSnapshot['document']['views'][number]): void {
		const group = parent.createDiv({ cls: 'saga-maps-layers', attr: { role: 'group', 'aria-label': 'Cartographic style' } }), current = viewCartography(view);
		for (const id of CITY_CARTOGRAPHY) {
			const style = CITY_CARTOGRAPHY_STYLES[id], chosen = id === current;
			const toggle = this.button(group, style.label, () => { if (chosen) return; void this.save(next => {
				const target = next.views.find(item => item.id === this.viewId)!;
				if (id === DEFAULT_CITY_CARTOGRAPHY) delete target.cartography; else target.cartography = id;
			}); }, style.icon, `cartography:${id}`);
			describeChoice(toggle, style.description); toggle.addClass('saga-maps-layer-toggle'); toggle.toggleClass('is-active', chosen); toggle.setAttribute('aria-pressed', String(chosen));
		}
	}
	private renderSurface(stage: HTMLElement, bar: MapsToolbar, doc: MapSnapshot['document'], rows: readonly MapLocationRow[]): SVGSVGElement {
		const surface = stage.createDiv('saga-maps-surface'), svg = stage.ownerDocument.createElementNS(SVG_NS, 'svg'); surface.appendChild(svg);
		const aspect = worldAtlas(doc) ? 2 : doc.generator.v2 ? doc.generator.v2.recipe.extent.widthKm / doc.generator.v2.recipe.extent.heightKm : 1;
		// The frame follows the atlas shape (bounded by the leaf height) so the map, not letterboxing, fills the stage.
		surface.setCssProps({ '--saga-maps-aspect': String(aspect) });
		// Nested atlas plane keeps all authoring/Timeline coordinates normalized while the outer viewport is 2:1.
		const plane = doc.scale === 'world' || doc.generator.v2 ? stage.ownerDocument.createElementNS(SVG_NS, 'svg') : svg;
		if (plane !== svg) {
			plane.setAttribute('viewBox', '0 0 1 1'); plane.setAttribute('width', String(aspect)); plane.setAttribute('height', '1');
			plane.setAttribute('preserveAspectRatio', 'none'); plane.setAttribute('overflow', 'visible'); plane.setAttribute('data-map-plane', doc.generator.v2 ? 'region-v2' : 'world'); svg.appendChild(plane);
		}
		let refreshDetail: ((resized?: boolean) => void) | undefined;
		let surfaceRect: { width: number; height: number } | undefined;
		const readSurfaceRect = () => surfaceRect = svg.getBoundingClientRect();
		surface.toggleClass('is-placing', !!this.pendingPlacement || !!this.pendingBoundary || !!this.pendingArea || !!this.pendingRoute || !!this.mapTool);
		// Group semantics expose the individually keyboard-selectable markers to assistive technology.
		svg.setAttribute('role', 'group'); svg.setAttribute('tabindex', '0'); svg.setAttribute('aria-label', `${mapKindLabel(this.mapKind(doc))} map of ${mapLabel(doc.locationPath)}`);
		// Obsidian's aria-label tooltip handler assumes an HTMLElement with isShown.
		// SVG retains its accessible names and native titles; HTML pins opt back in.
		if (doc.generator.v2 && doc.scale !== 'city') svg.classList.add('saga-map-landscape-surface');
		const zoomGroup = bar.zoom;
		const zoomOut = this.iconButton(zoomGroup, 'Zoom out', 'minus', () => zoom(1.25));
		const zoomLabel = zoomGroup.createSpan('saga-maps-zoom-label');
		const zoomIn = this.iconButton(zoomGroup, 'Zoom in', 'plus', () => zoom(0.8));
		// A V2 map knows its extent in kilometres: a scale bar follows the zoom, and Measure gives distances along a line.
		const extent = doc.generator.v2?.recipe.extent, scale = extent ? surface.createDiv({ cls: 'saga-maps-scale', attr: { 'data-maps-scale': '' } }) : null;
		const scaleLine = scale?.createDiv('saga-maps-scale-line'), scaleLabel = scale?.createSpan('saga-maps-scale-label');
		// Every map zooms to a twentieth of itself; a City map whose frame is many kilometres high zooms on until its buildings can be read.
		const closest = doc.scale === 'city' && extent ? Math.min(.05, (isVillageMap(doc) ? .12 : .4) / extent.heightKm) : .05;
		const updateScale = () => {
			if (!scale || !extent) return;
			const rect = readSurfaceRect(), fit = Math.min(rect.width / aspect, rect.height), bar = scaleBar(fit / this.viewport.width / extent.heightKm);
			scale.toggleClass('is-hidden', !bar); if (!bar) return;
			scaleLine!.setCssProps({ '--saga-maps-scale-width': `${bar.px.toFixed(1)}px` }); scaleLabel!.setText(worldAtlas(doc) ? `${formatKm(bar.km)} north–south` : formatKm(bar.km));
		};
		let paintedViewport = { ...this.viewport };
		const updateViewport = () => {
			this.pendingZoom?.cancel();
			const scaled = scaleWidth !== this.viewport.width;
			svg.setAttribute('viewBox', `${this.viewport.x * aspect} ${this.viewport.y} ${this.viewport.width * aspect} ${this.viewport.height}`);
			paintedViewport = { ...this.viewport };
			// Translation does not change the scale bar, marker size or LOD. In particular,
			// do not dirty every foreignObject between successive geometry reads on a pan.
			if (scaleWidth !== this.viewport.width) { updateScale(); scaleWidth = this.viewport.width; }
			if (scaled) this.areaEditor?.resize();
			this.timeline.refreshViewport(!scaled);
			const text = `${Math.round(100 / this.viewport.width)}%`; if (zoomLabel.textContent !== text) zoomLabel.setText(text);
			zoomOut.disabled = this.busy || this.viewport.width >= 4; zoomIn.disabled = this.busy || this.viewport.width <= closest;
			refreshDetail?.();
		};
		let scaleWidth = 0;
		const zoomWindow = stage.ownerDocument.defaultView, zoomDocument = stage.ownerDocument;
		const finishLandscapeZoom = () => { if (this.landscapeTiles?.zooming) { this.landscapeTiles.endZoom(); updateViewport(); } };
		const presentZoom = () => {
			if (!doc.generator.v2 || doc.scale === 'city' || !zoomWindow?.requestAnimationFrame) { updateViewport(); return; }
			if (this.pendingZoom) return;
			// Accumulate every input in the camera, but present only its latest state
			// per frame. Intermediate wheel steps need no marker/LOD/tile rebuild.
			const frame = zoomWindow.requestAnimationFrame(() => {
				this.pendingZoom = undefined;
				if (this.closed || svg.ownerDocument !== zoomDocument || !this.visible()) { this.presentationDirty = true; return; }
				updateViewport();
			});
			this.pendingZoom = { cancel: () => { zoomWindow.cancelAnimationFrame(frame); this.pendingZoom = undefined; }, flush: updateViewport };
		};
		const zoom = (factor: number, anchor?: MapPoint | null) => {
			const width = Math.max(closest, Math.min(4, this.viewport.width * factor)), change = 1 - width / this.viewport.width;
			// The normalized map point stays under the cursor; toolbar buttons retain their center anchor.
			const point: MapPoint = anchor ?? [this.viewport.x + this.viewport.width / 2, this.viewport.y + this.viewport.height / 2];
			this.viewport = { x: this.viewport.x + (point[0] - this.viewport.x) * change,
				y: this.viewport.y + (point[1] - this.viewport.y) * change, width, height: width };
			this.landscapeTiles?.beginZoom(); presentZoom();
		};
		this.iconButton(zoomGroup, 'Fit', 'maximize', () => { this.landscapeTiles?.endZoom(); this.viewport = { x: 0, y: 0, width: 1, height: 1 }; updateViewport(); }); updateViewport();
		// The stage is laid out after this render; the bar is measured again once it is.
		const scaleWindow = stage.ownerDocument.defaultView;
		if (scaleWindow?.requestAnimationFrame) {
			const frame = scaleWindow.requestAnimationFrame(() => { this.cancelScale = undefined; updateScale(); refreshDetail?.(true); });
			this.cancelScale = () => scaleWindow.cancelAnimationFrame(frame);
		}
		// The measuring line is mounted above the geography and the markers, once those groups exist (see below).
		this.influenceCanvas?.dispose(); this.influenceCanvas = null;
		const measureShapes: SVGElement[] = [];
		if (extent) {
			const measuring = this.iconButton(bar.measure, 'Measure distance', 'ruler', () => {
				if (this.pendingArea || this.pendingBoundary || this.pendingRoute) { new Notice('Finish or cancel the edit before measuring.'); return; }
				const placing = !!this.pendingPlacement;
				if (!this.measure) this.endTravelPlan();
				this.measure = this.measure ? null : []; this.pendingPlacement = null;
				if (placing) this.render(); else this.drawMeasure?.();
			}, 'measure');
			// Plan travel sits beside Measure, and each turns the other off.
			const planning = this.iconButton(bar.measure, 'Plan travel', 'route', () => { if (this.travelPlan) this.endTravelPlan(); else this.startTravelPlan(); }, 'travel-plan');
			planning.addClass('saga-maps-toggle');
			const preview = stage.ownerDocument.createElementNS(SVG_NS, 'g'); preview.setAttribute('class', 'saga-maps-travel-preview'); preview.setAttribute('aria-hidden', 'true'); measureShapes.push(preview);
			this.drawTravelPlan = () => {
				planning.toggleClass('is-active', !!this.travelPlan); planning.setAttribute('aria-pressed', String(!!this.travelPlan));
				surface.toggleClass('is-placing', !!this.pendingPlacement || !!this.pendingBoundary || !!this.pendingArea || !!this.pendingRoute || this.mapTool);
				if (this.travelPlan) this.travelPlan.draw(preview); else preview.replaceChildren();
			};
			// Escape ends it from the map or the inspector.
			this.listen(this.contentEl, 'keydown', event => { if (event.key === 'Escape' && this.travelPlan) { event.preventDefault(); this.endTravelPlan(); } });
			measuring.addClass('saga-maps-toggle'); measuring.toggleClass('is-active', !!this.measure); measuring.setAttribute('aria-pressed', String(!!this.measure));
			// A dark halo under a dotted accent line keeps it legible on any ground; it exists only while measuring.
			const create = (cls: string) => { const shape = stage.ownerDocument.createElementNS(SVG_NS, 'path'); shape.setAttribute('class', cls); shape.setAttribute('aria-hidden', 'true'); measureShapes.push(shape); return shape; };
			const halo = create('saga-map-measure-halo'), line = create('saga-map-measure'), dots = create('saga-map-measure-points');
			const readout = surface.createDiv({ cls: 'saga-maps-measure-readout', attr: { role: 'status', 'data-maps-measure': '' } });
			this.drawMeasure = () => {
				measuring.toggleClass('is-active', !!this.measure); measuring.setAttribute('aria-pressed', String(!!this.measure));
				surface.toggleClass('is-placing', !!this.pendingPlacement || !!this.pendingBoundary || !!this.pendingArea || !!this.pendingRoute || !!this.mapTool);
				const points = this.measure ?? [], path = points.length > 1 ? `M${points.map(p => p.join(',')).join('L')}` : '';
				halo.setAttribute('d', path); line.setAttribute('d', path); dots.setAttribute('d', points.map(p => `M${p.join(',')}h0`).join(''));
				readout.toggleClass('is-hidden', !this.measure); readout.setText(this.measure ? measurementText(points, extent, worldAtlas(doc)) : '');
			};
			this.drawMeasure();
			this.drawTravelPlan();
		} else { this.drawMeasure = undefined; this.drawTravelPlan = undefined; }
		this.listen(svg, 'wheel', event => {
			event.preventDefault();
			const point = coordinate(event, true);
			if (event.deltaY < 0 && this.viewport.width <= .05) {
				const row = hit(event) ?? rows.find(item => item.object?.geometry?.type === 'point' && this.objectVisible(item.object)
					&& point && Math.hypot(item.object.geometry.point[0] - point[0], item.object.geometry.point[1] - point[1]) <= this.viewport.width * .05);
				const child = row?.object ? this.navigationChildStatus(row.object.id) : undefined;
				if (child?.status === 'valid') {
					this.nudgeCleanup?.(); const nudge = stage.createDiv({ cls: 'saga-maps-hint saga-maps-child-nudge', text: `Detailed map for ${row!.title} available. Double-click the marker or use Open child map.`, attr: { role: 'status' } });
					const ownerWindow = stage.ownerDocument.defaultView ?? window; const timer = ownerWindow.setTimeout(() => { nudge.remove(); this.nudgeCleanup = undefined; }, 3500);
					this.nudgeCleanup = () => { ownerWindow.clearTimeout(timer); nudge.remove(); };
				}
			}
			// Chromium can merge several wheel notches into one delivery under paint
			// pressure. Preserve that distance rather than applying only its sign.
			const ticks = (event as WheelEvent & { readonly wheelDeltaY?: number }).wheelDeltaY;
			const distance = event.isTrusted && typeof ticks === 'number' && Number.isFinite(ticks) && ticks !== 0
				? Math.abs(ticks) * (zoomWindow?.devicePixelRatio || 1) / 120 : event.deltaMode === 0 ? Math.abs(event.deltaY) / 100 : 1;
			const steps = doc.generator.v2 && doc.scale !== 'city' ? distance : 1;
			zoom((event.deltaY > 0 ? 1.15 : .87) ** steps, point);
		});
		const accepted = this.snapshot!;
		const coordinate = (event: MouseEvent, queuedZoom = false): MapPoint | null => {
			if (!queuedZoom) { finishLandscapeZoom(); this.pendingZoom?.flush(); }
			const matrix = plane.getScreenCTM(); if (!matrix) return null;
			const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
			// The DOM still has the last presented camera during a burst. Project its
			// cursor point into the accumulated camera, including a moving cursor.
			return queuedZoom && this.pendingZoom ? [this.viewport.x + (point.x - paintedViewport.x) * this.viewport.width / paintedViewport.width,
				this.viewport.y + (point.y - paintedViewport.y) * this.viewport.height / paintedViewport.height] : [point.x, point.y];
		};
		/** The mounted areas under the pointer, uppermost first; empty away from any area. */
		const stackAt = (event: MouseEvent): string[] => { const point = doc.generator.v2 ? coordinate(event) : null; return point ? areaStack(doc, point).filter(id => mounted.has(id)) : []; };
		// Where areas overlap, a context menu acts on the one already selected there, not on whichever lies on top.
		const hit = (event: MouseEvent) => { const key = (event.target as SVGElement | null)?.getAttribute('data-map-selection'), stack = key ? stackAt(event) : [];
			return rows.find(row => row.key === (key && stack.includes(key) && stack.includes(this.selected) ? this.selected : key)); };
		this.listen(svg, 'contextmenu', event => this.contextMenu(event, hit(event), coordinate(event) ?? undefined));
		let drag: { x: number; y: number; vx: number; vy: number; id: number; moved: boolean; row?: MapLocationRow; pinReady?: boolean; shape: SVGElement; preview?: MapPoint; route?: { points: MapPoint[]; vertex: number }; area?: { points: MapPoint[]; cells: Set<number>; path: string } } | null = null;
		const gestureWindow = stage.ownerDocument.defaultView ?? window;
		let pinHoldTimer: number | undefined;
		let pinEscapeCleanup: (() => void) | undefined;
		const clearPinHold = () => {
			if (pinHoldTimer !== undefined) { gestureWindow.clearTimeout(pinHoldTimer); pinHoldTimer = undefined; }
			pinEscapeCleanup?.(); pinEscapeCleanup = undefined;
			if (drag) { drag.shape.classList.remove('is-drag-ready'); pins.get(drag.shape)?.holder.classList.remove('is-drag-ready'); }
		};
		this.cleanup.push({ element: svg, remove: () => { clearPinHold(); drag = null; } });
		let routeDragLine: SVGElement | undefined;
		let suppressClick = false;
		// Area drawing: gestures resolve to cells of the hidden mesh; what is shown while drawing is a preview of those cells, never geometry.
		const ground = this.pendingArea ? this.areaGround(doc) : null, onMap = (point: MapPoint | null): point is MapPoint => !!point && point.every(value => value >= 0 && value <= 1);
		const cellPath = (cell: number) => ground ? `M${ground.mesh.cells[cell]!.map(point => point.join(',')).join('L')}Z` : '';
		let strokeShape: SVGElement | undefined, lassoShape: SVGElement | undefined, brushRing: SVGEllipseElement | undefined, brushPoint: MapPoint | null = null;
		const refreshBrush = () => { if (!brushRing || !ground || !this.pendingArea) return; const radius = Math.max(.002, areaBrushRadius(this.pendingArea.size, cellSpacing(ground.mesh, ground.aspect))); brushRing.setAttribute('rx', String(radius / ground.aspect)); brushRing.setAttribute('ry', String(radius)); brushRing.setAttribute('visibility', brushPoint && this.pendingArea.tool === 'brush' ? 'visible' : 'hidden'); if (brushPoint) { brushRing.setAttribute('cx', String(brushPoint[0])); brushRing.setAttribute('cy', String(brushPoint[1])); } };
		const clearGesture = () => { strokeShape?.setAttribute('d', ''); lassoShape?.setAttribute('d', ''); };
		const restorePreview = () => {
			if (drag?.row?.object?.geometry?.type === 'point') {
				const point = drag.row.object.geometry.point;
				position(drag.shape, point); drag.shape.classList.remove('is-preview'); pins.get(drag.shape)?.holder.classList.remove('is-preview');
			}
		};
		this.listen(svg, 'pointerdown', event => {
			if (event.button !== 0 || this.busy) return;
			finishLandscapeZoom();
			this.pendingZoom?.flush();
			readSurfaceRect();
			clearPinHold();
			const target = (event.target as SVGElement | null) ?? svg;
			const vertex = target.getAttribute('data-route-vertex'), edgeId = target.getAttribute('data-route-edge');
			let route: { points: MapPoint[]; vertex: number } | undefined;
			if (!event.shiftKey && !event.ctrlKey && !event.metaKey && vertex !== null && edgeId) {
				if (!this.pendingRoute) this.beginRoute(edgeId, undefined, false);
				const session = this.pendingRoute;
				if (session?.mode === 'edit' && session.edgeId === edgeId && session.proposal) {
					session.vertex = Number(vertex); session.force = undefined; session.error = '';
					route = { vertex: session.vertex, points: routesLayer(session.proposal)!.routes!.edges.find(e => e.id === edgeId)!.points };
				}
			}
			// A still-held pin owns movement after 500 ms; an earlier drag commits to panning.
			const row = !this.timeline.isAssigning && !event.shiftKey && !this.pendingPlacement && !this.pendingBoundary && !this.pendingArea && !this.imageRouteDraft && !this.pendingRoute && !this.mapTool ? hit(event) : undefined;
			// Terrain can be replaced as zoom ends. Capture its pan on the stable
			// surface; actionable pins keep their own capture/click-selection target.
			const terrainCapture = doc.generator.v2 && doc.scale !== 'city' && (target.isConnected === false || target.closest('.saga-map-physical'));
			(terrainCapture ? svg : target).setPointerCapture(event.pointerId); suppressClick = false; surface.addClass('is-dragging');
			drag = { x: event.clientX, y: event.clientY, vx: this.viewport.x, vy: this.viewport.y, id: event.pointerId, moved: false,
				// Any part of a pin can start the hold; its circle carries the coordinates.
				row: row?.object?.geometry?.type === 'point' ? row : undefined, shape: row && mounted.get(row.key) || target, route,
				...(this.pendingArea && ground && !event.shiftKey ? { area: { points: [coordinate(event)].filter(onMap), cells: new Set<number>(), path: '' } } : {}) };
			if (drag.row) {
				const gesture = drag;
				// Pin parts need not own keyboard focus. Listen only during this pin gesture,
				// in its own document, so Escape also works with focus on a toolbar control.
				const escape = (event: KeyboardEvent) => {
					if (event.key !== 'Escape') return;
					event.preventDefault(); event.stopPropagation(); cancelDrag();
				};
				stage.ownerDocument.addEventListener('keydown', escape, true);
				pinEscapeCleanup = () => stage.ownerDocument.removeEventListener('keydown', escape, true);
				pinHoldTimer = gestureWindow.setTimeout(() => {
					pinHoldTimer = undefined;
					if (drag !== gesture || gesture.moved || this.busy) return;
					gesture.pinReady = true; gesture.shape.classList.add('is-drag-ready'); pins.get(gesture.shape)?.holder.classList.add('is-drag-ready');
				}, 500);
			}
		});
		// Rivers are drawn in merged paths under the areas, so their names answer to the pointer's position and take no click from anything.
		const riverLayer = doc.generator.v2?.imported ? doc.layers.find(layer => layer.kind === 'rivers') : undefined, riverTip = riverLayer?.features.some(feature => feature.name) ? surface.createDiv({ cls: 'saga-map-river-name', attr: { 'aria-hidden': 'true' } }) : null;
		if (riverTip) { riverTip.hidden = true; this.listen(svg, 'pointerleave', () => { riverTip.hidden = true; }); }
		this.listen(svg, 'pointermove', event => {
			if (riverTip) {
				const point = !drag && view.visibleLayers.includes(riverLayer!.id) ? coordinate(event) : null, name = point && onMap(point) ? riverNameAt(doc, point, unit() * 6) : '';
				riverTip.hidden = !name;
				if (name) { if (riverTip.textContent !== name) riverTip.textContent = name; const box = surface.getBoundingClientRect(); riverTip.setCssProps({ '--saga-map-tip-x': `${event.clientX - box.left}px`, '--saga-map-tip-y': `${event.clientY - box.top}px` }); }
			}
			if (this.pendingRoute?.mode === 'draw' && !drag) { const point = coordinate(event); if (onMap(point)) this.routePreview?.(snapRouteAnchor(this.pendingRoute.expected.document, point, Math.min(.012, unit() * 8))); }
			if (!drag || drag.id !== event.pointerId) return;
			if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 4) drag.moved = true;
			if (!drag.moved) return;
			if (drag.row && !drag.pinReady) { clearPinHold(); drag.row = undefined; }
			if (drag.route) {
				const point = coordinate(event); if (!onMap(point)) return;
				drag.preview = point; drag.shape.setAttribute('d', `M${point.join(',')}h0`);
				routeDragLine ??= stage.ownerDocument.createElementNS(SVG_NS, 'path');
				routeDragLine.setAttribute('class', 'saga-map-route-drag-line'); routeDragLine.setAttribute('vector-effect', 'non-scaling-stroke'); plane.appendChild(routeDragLine);
				const around = [drag.route.points[Math.max(0, drag.route.vertex - 1)]!, point, drag.route.points[Math.min(drag.route.points.length - 1, drag.route.vertex + 1)]!];
				routeDragLine.setAttribute('d', `M${around.map(p => p.join(',')).join('L')}`); return;
			}
			if (drag.area) {
				const session = this.pendingArea, point = coordinate(event), gesture = drag.area; if (!session || session.authored || !ground || session.tool === 'patch' || !onMap(point)) return;
				const from = gesture.points[gesture.points.length - 1]; gesture.points.push(point);
				if (session.tool === 'lasso') { lassoShape?.setAttribute('d', `M${gesture.points.map(p => p.join(',')).join('L')}Z`); return; }
				for (const cell of brushCells(ground.mesh, ground.aspect, from ? [from, point] : [point], areaBrushRadius(session.size,cellSpacing(ground.mesh, ground.aspect)))) if (!gesture.cells.has(cell)) { gesture.cells.add(cell); gesture.path += cellPath(cell); }
				strokeShape?.setAttribute('d', gesture.path); return;
			}
			if (drag.row) {
				const point = coordinate(event); if (!point) return;
				drag.preview = point; position(drag.shape, point); drag.shape.classList.add('is-preview'); pins.get(drag.shape)?.holder.classList.add('is-preview');
			} else {
				const rect = surfaceRect ?? readSurfaceRect(), scale = Math.min(rect.width / aspect, rect.height); if (scale <= 0) return;
				this.viewport.x = drag.vx - (event.clientX - drag.x) / (scale * aspect) * this.viewport.width;
				this.viewport.y = drag.vy - (event.clientY - drag.y) / scale * this.viewport.height; updateViewport();
			}
		});
		this.listen(svg, 'pointerup', event => {
			if (!drag || drag.id !== event.pointerId) return;
			const gesture = drag, pending = this.pendingPlacement, boundary = this.pendingBoundary;
			const moved = gesture.moved || Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= 4;
			suppressClick = moved || !!pending || !!boundary || !!this.pendingArea || this.pendingRoute?.mode === 'draw' || !!gesture.route || !!this.mapTool;
			clearPinHold(); restorePreview(); drag = null; surface.removeClass('is-dragging');
			routeDragLine?.remove(); routeDragLine = undefined;
			if (gesture.route && moved) {
				const point = coordinate(event); if (onMap(point)) this.previewRoutePosition(point, Math.min(.012, unit() * 8));
				else { if (this.pendingRoute) this.pendingRoute.error = 'Keep the route waypoint inside the map.'; this.render(); }
			} else if (this.pendingRoute && !moved && !event.shiftKey) {
				const point = coordinate(event), session = this.pendingRoute; if (!onMap(point)) return;
				if (session.mode === 'draw') this.addRouteWaypoint(snapRouteAnchor(session.expected.document, point, Math.min(.012, unit() * 8)));
				else this.refreshRouteDetails();
			} else if (gesture.area) {
				const session = this.pendingArea, point = coordinate(event); clearGesture(); if (!session || session.authored || !ground) return;
				try {
					if (session.tool === 'patch') { if (!moved && onMap(point)) this.strokeArea(patchCells(doc, cellLocator(ground.mesh, ground.aspect).at(point)).cells); }
					else if (session.tool === 'lasso') this.strokeArea(lassoCells(ground.mesh, gesture.area.points));
					else this.strokeArea([...gesture.area.cells, ...(onMap(point) ? brushCells(ground.mesh, ground.aspect, [point], areaBrushRadius(session.size,cellSpacing(ground.mesh, ground.aspect))) : [])]);
				} catch (error) { new Notice(error instanceof Error ? error.message : 'This selection needs review.'); }
			} else if (this.measure && !moved) {
				const point = coordinate(event); if (onMap(point)) this.addMeasurePoint(point);
			} else if (this.travelPlan && !moved) {
				// A pin is chosen by screen distance, the nearest within 10 px, never by the element under the pointer.
				const point = coordinate(event); if (!onMap(point)) return;
				let near: MapLocationRow | undefined, best = 10;
				for (const row of rows) {
					const geometry = row.object?.geometry; if (geometry?.type !== 'point') continue;
					const px = Math.hypot((geometry.point[0] - point[0]) * aspect, geometry.point[1] - point[1]) / unit();
					if (px <= best) { best = px; near = row; }
				}
				this.travelPlan.pick(this.planEnd(near, point));
			} else if (boundary && !moved) {
				const point = coordinate(event); if (point && point.every(value => value >= 0 && value < 1)) void this.editBoundaryCell(Math.floor(point[1] * doc.generator.settings.cells) * doc.generator.settings.cells + Math.floor(point[0] * doc.generator.settings.cells));
			} else if (gesture.row && moved && gesture.preview) this.commitPoint(accepted, gesture.row, coordinate(event) ?? gesture.preview);
			else if (pending && !moved) {
				const point = coordinate(event); if (!point) return;
				const row = rows.find(item => item.object?.id === pending.objectId || (pending.path && item.path === pending.path));
				if (row) { this.pendingPlacement = null; this.commitPoint(pending.expected, row, point); }
			}
		});
		const cancelDrag = () => { clearPinHold(); restorePreview(); clearGesture(); routeDragLine?.remove(); routeDragLine = undefined; if (drag?.route) this.routeHandles?.(); drag = null; suppressClick = true; surface.removeClass('is-dragging'); };
		this.listen(svg, 'pointercancel', cancelDrag);
		this.listen(svg, 'lostpointercapture', () => { if (drag) cancelDrag(); });
		this.listen(svg, 'keydown', event => { if (event.key === 'Escape') { cancelDrag(); const editing = !!(this.pendingPlacement || this.pendingBoundary || this.pendingArea || this.pendingRoute || this.pendingInfluence); this.pendingInfluence = null; this.pendingPlacement = null; this.pendingBoundary = null; this.pendingArea = null; this.imageRouteDraft=null; this.pendingRoute = null; this.measure = null; if (editing) this.render(); else this.drawMeasure?.(); } });
		this.listen(svg, 'click', event => {
			if (!suppressClick && !this.pendingPlacement && !this.pendingBoundary && !this.pendingArea && this.pendingRoute?.mode !== 'draw' && !this.mapTool
				&& !(event.target as SVGElement | null)?.closest('[data-map-selection]') && !(event.target as SVGElement | null)?.closest('[data-character]')) this.selectLocation('', rows);
		});
		// Point markers are pins in Saga's Timeline manner: a dot on the exact spot, a stem and an icon chip in the kind's colour,
		// with the title beside it. The pin is HTML inside the map, kept at one screen size and unstretched whatever the zoom and
		// atlas shape. The circle beneath stays the marker's identity: coordinates, focus, keyboard and accessible name.
		const pins = new Map<SVGElement, { holder: SVGElement; label?: HTMLElement; point: MapPoint }>();
		const unit = () => this.viewport.height / ((surfaceRect ?? readSurfaceRect()).height || 720);
		const position = (shape: SVGElement, point: MapPoint, size = unit()) => {
			if (shape.getAttribute('cx') !== String(point[0])) shape.setAttribute('cx', String(point[0]));
			if (shape.getAttribute('cy') !== String(point[1])) shape.setAttribute('cy', String(point[1]));
			const pin = pins.get(shape); if (!pin) return;
			pin.point = point; shape.setAttribute('r', String(7 * size));
			pin.holder.setAttribute('transform', `translate(${point[0]} ${point[1]}) scale(${size / aspect} ${size})`);
		};
		const pinFor = (shape: SVGElement, row: MapLocationRow, point: MapPoint, parent: SVGElement, activate: { click: (event: MouseEvent) => void; dblclick: (event: MouseEvent) => void }) => {
			const style = mapMarkerStyle(row), create = (cls: string) => { const el = stage.ownerDocument.createElement('span'); el.setAttribute('class', cls); return el; };
			const holder = stage.ownerDocument.createElementNS(SVG_NS, 'foreignObject'); holder.setAttribute('class', 'saga-map-marker'); holder.setAttribute('width', '1'); holder.setAttribute('height', '1'); holder.setAttribute('aria-hidden', 'true');
			const pin = stage.ownerDocument.createElement('div'); pin.setAttribute('class', `saga-map-pin${style.pin ? '' : ' is-plain'}${style.candidate ? ' is-candidate' : ''}${style.color ? ' has-color' : ''}`);
			if (style.color) pin.setCssProps({ '--saga-map-pin-color': style.color });
			const parts = !style.pin ? ['saga-map-pin-dot'] : ['saga-map-pin-stem', 'saga-map-pin-chip', 'saga-map-pin-dot', ...(style.candidate && !row.named ? [] : ['saga-map-pin-label'])]; let label: HTMLElement | undefined;
			for (const cls of parts) {
				const part = create(`${cls}${this.isMapSelected(row.key) ? ' is-selected' : ''}`); pin.appendChild(part);
				if (cls === 'saga-map-pin-stem') continue;
				// Every visible part answers for its Location, so pressing the chip or the title selects and drags like the dot.
				part.setAttribute('data-map-selection', row.key); part.setAttribute('title', row.title);
				if (cls === 'saga-map-pin-chip') setIcon(part, style.icon);
				if (cls === 'saga-map-pin-label') { part.textContent = row.title; part.hidden = true; label = part; }
			}
			holder.appendChild(pin); parent.appendChild(holder); pins.set(shape, { holder, label, point });
			this.listen(pin, 'click', activate.click); this.listen(pin, 'dblclick', activate.dblclick); position(shape, point);
		};
		const draw = (geometry: MapGeometry, kind: string, parent: SVGElement, row?: MapLocationRow) => {
			const shape = stage.ownerDocument.createElementNS(SVG_NS, geometry.type === 'point' ? 'circle' : geometry.type === 'multipolygon' ? 'path' : geometry.type);
			const role = row?.object && geometry.type === 'multipolygon' ? areaRole(doc, row.object.id) : null;
			shape.setAttribute('class', `saga-map-feature saga-map-${kind.replace(/[^a-z-]/gu, '')}${row && geometry.type === 'point' ? ' saga-map-point' : ''}${role ? ` saga-map-area saga-map-area-${role}` : ''}${row && this.isMapSelected(row.key) ? ' is-selected' : ''}`);
			if (geometry.type === 'point') { shape.setAttribute('cx', String(geometry.point[0])); shape.setAttribute('cy', String(geometry.point[1])); shape.setAttribute('r', '.006'); }
			// A V2 area is drawn with the map's one shaped outline, so it meets its neighbours and the coast on the curves the cover uses.
			else if (geometry.type === 'multipolygon') { shape.setAttribute('d', role && regionV2AreaPath(doc, geometry, row?.object?.id) || geometryPath(geometry)); shape.setAttribute('fill-rule', 'evenodd'); }
			else shape.setAttribute('points', geometry.points.map(point => point.join(',')).join(' '));
			const title = stage.ownerDocument.createElementNS(SVG_NS, 'title'); title.textContent = row?.title ?? mapKindLabel(kind); shape.appendChild(title);
			if (row) {
				shape.setAttribute('data-map-selection', row.key); shape.setAttribute('tabindex', '0'); shape.setAttribute('role', 'button');
				shape.setAttribute('aria-label', `${row.title}, ${row.state}`); shape.setAttribute('aria-pressed', String(this.isMapSelected(row.key)));
				const dblclick = (event: MouseEvent) => {
					event.stopPropagation(); if (suppressClick || this.pendingPlacement || this.pendingBoundary || this.pendingArea || this.pendingRoute || this.busy) return;
					this.openChildMapAt(row.key, role ? stackAt(event) : [], row.object?.id);
				};
				const click = (event: MouseEvent) => {
					event.stopPropagation(); if (suppressClick || this.pendingPlacement || this.pendingBoundary || this.pendingArea || this.pendingRoute) return;
					// Areas overlap: clicking again where the selected area lies takes the one beneath it, and Ctrl-click takes the
					// administrative area at once. The second click of a double-click changes nothing.
					if (role && event.detail > 1) return;
					this.selectLocation(role ? pickArea(doc, stackAt(event), row.key, this.selected, event.ctrlKey || event.metaKey) : row.key, rows);
				};
				this.listen(shape, 'dblclick', dblclick); this.listen(shape, 'click', click);
				parent.appendChild(shape);
				if (geometry.type === 'point') pinFor(shape, row, geometry.point, parent, { click, dblclick });
				this.listen(shape, 'keydown', event => { if (event.key === 'Enter' || event.key === ' ') {
					event.preventDefault(); if (this.pendingBoundary) return; const child = row.object ? this.navigationChildStatus(row.object.id) : undefined;
					if (event.altKey && child?.status === 'valid') void this.navigateMap(child); else this.selectLocation(row.key, rows);
				} });
			}
			if (!pins.has(shape)) parent.appendChild(shape);
			return shape;
		};
		const view = doc.views.find(item => item.id === this.viewId) ?? doc.views[0]!;
		const physical = stage.ownerDocument.createElementNS(SVG_NS, 'g'), objects = stage.ownerDocument.createElementNS(SVG_NS, 'g'), labels = stage.ownerDocument.createElementNS(SVG_NS, 'g');
		physical.setAttribute('class', 'saga-map-physical');
		if(doc.generator.v2?.authoredBoundary){const clip=stage.ownerDocument.createElementNS(SVG_NS,'clipPath'),path=stage.ownerDocument.createElementNS(SVG_NS,'path'),id=`saga-map-authored-${++surfaceIds}`;clip.setAttribute('id',id);path.setAttribute('d',geometryPath({type:'multipolygon',polygons:doc.generator.v2.authoredBoundary.polygons}));path.setAttribute('clip-rule','evenodd');clip.appendChild(path);plane.appendChild(clip);physical.setAttribute('clip-path',`url(#${id})`);} objects.setAttribute('class', 'saga-map-objects'); labels.setAttribute('class', 'saga-map-labels');
		// V2 areas lie beneath every point marker: administrative areas first, semantic overlays above them.
		const areaGroups = { administrative: stage.ownerDocument.createElementNS(SVG_NS, 'g'), semantic: stage.ownerDocument.createElementNS(SVG_NS, 'g') };
		plane.appendChild(physical);
		// The compact child-derived projection sits above Region ground and beneath native areas and markers.
		const closer = stage.ownerDocument.createElementNS(SVG_NS, 'g'); closer.setAttribute('class', 'saga-map-projections'); plane.appendChild(closer);
		const mapExtentKm = doc.generator.v2?.recipe.extent, shape = (parent: SVGElement, tag: string, attributes: Record<string, string>) => { const el = stage.ownerDocument.createElementNS(SVG_NS, tag); for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value); parent.appendChild(el); return el; };

  const stripKm = doc.scale === 'city' && mapExtentKm ? countrysideStripKm(mapExtentKm.widthKm, mapExtentKm.heightKm) : 0; let groundLevel: CountrysideLevel = 1;
  const refreshGround = (): void => {
   if (!stripKm || !mapExtentKm) return;
   const rect = svg.getBoundingClientRect?.(); groundLevel = countrysideLevel(groundLevel, stripKm * 1000 / cityWindow(this.viewport, aspect, mapExtentKm.heightKm, rect ? { width: rect.width, height: rect.height } : undefined).metresPerPixel);
   svg.setAttribute('data-city-countryside', String(groundLevel));
  };
  const tiledCity = doc.scale === 'city' && !!doc.generator.v2 && !this.diagnostic && !!stage.ownerDocument.defaultView?.requestAnimationFrame;
  if (!tiledCity) { this.cityTiles?.dispose(); this.cityTiles=null; this.cityTileScene=null; }
  const refreshCity = (): void => { this.cityTiles?.update(this.viewport); };
		// A City's footprint shows on its Region once it is large enough on screen to read; farther out the City is its marker alone.
		const projected = doc.scale === 'region' && !this.diagnostic ? doc.childMaps.flatMap(binding => binding.projection && !isVillageProjection(binding.projection) && binding.continuity?.mode === 'linked' ? [{ id: binding.objectId, projection: binding.projection, theme: this.hierarchy.maps.find(map => map.mapId === binding.childMapId)?.theme, span: projectionSpan(binding.projection, aspect), grain: binding.projection.farmland ? farmlandGrain(binding.projection.farmland) : 0, cell: fabricGrain(binding.projection, aspect) }] : []) : [], footprints = new Map<string, { group: SVGElement; fields: SVGElement | null; close?: boolean; fabric: SVGElement; near?: boolean; structure?: boolean }>();
		// A Village with a map of its own shows its cleared ground, built ground, lanes and landmarks once large enough on screen.
		const villages = doc.scale === 'region' && !this.diagnostic ? doc.childMaps.flatMap(binding => isVillageProjection(binding.projection) && binding.continuity?.mode === 'linked' ? [{ id: binding.objectId, projection: binding.projection, span: villageProjectionSpan(binding.projection, aspect) }] : []) : [], villageShown = new Map<string, SVGElement>();
		const refreshVillages = (): void => {
			for (const item of villages) {
				const object = doc.objects.find(candidate => candidate.id === item.id), shown = villageShown.get(item.id), show = !!object && this.objectVisible(object) && item.span / this.viewport.width >= (shown ? .02 : .025);
				if (!show) { if (shown) { shown.remove(); villageShown.delete(item.id); } continue; }
				if (shown) continue;
				const group = shape(closer, 'g', { class: 'saga-map-projection saga-map-projection-village', 'data-village-projection': item.id });
				shape(group, 'title', {}).textContent = `${rows.find(row => row.key === item.id)?.title ?? 'Village'} · its fields, built ground and lanes, from its Village map`;
				for (const part of villageProjectionPaths(item.projection)) shape(group, 'path', { class: `saga-map-projection-${part.kind}`, d: part.path, 'fill-rule': 'evenodd', 'vector-effect': 'non-scaling-stroke' });
				villageShown.set(item.id, group);
			}
		};
		const refreshProjections = (): void => {
			for (const item of projected) {
				const object = doc.objects.find(candidate => candidate.id === item.id), shown = footprints.get(item.id), show = !!object && this.objectVisible(object) && item.span / this.viewport.width >= (shown ? .024 : .03);
				if (!show) { if (shown) { shown.group.remove(); footprints.delete(item.id); } continue; }
				const land = item.projection.farmland; let held = shown;
				if (!held) {
					const group = shape(closer, 'g', { class: 'saga-map-projection', 'data-city-projection': item.id, ...(item.theme ? { 'data-city-theme': item.theme } : {}) }); group.setCssProps({ '--saga-projection-roofs': projectionRoofTone(item.projection, aspect, item.theme) }); shape(group, 'title', {}).textContent = `${rows.find(row => row.key === item.id)?.title ?? 'City'} · municipal area, built-up ground${land ? ' and farmland' : ''}, from its City map`;
					let fields: SVGElement | null = null;
					if (land) {
						// The City's farmland lies on the Region's land and beneath the Region's own rivers and lakes, which are drawn again inside the City's frame.
						const clip = `saga-map-${++surfaceIds}-frame`, [x0, y0, x1, y1] = land.frame, coast = regionV2Land(doc);
						if (coast) shape(shape(group, 'clipPath', { id: `${clip}-land` }), 'path', { d: coast, 'clip-rule': 'evenodd' });
						fields = shape(group, 'g', { class: 'saga-map-projection-fields', ...(coast ? { 'clip-path': `url(#${clip}-land)` } : {}) }); shape(shape(group, 'clipPath', { id: clip }), 'path', { d: `M${x0},${y0}L${x1},${y0}L${x1},${y1}L${x0},${y1}Z` });
						const water = shape(group, 'g', { class: 'saga-map-projection-water', 'clip-path': `url(#${clip})`, 'aria-hidden': 'true' });
						for (const part of regionV2Water(largePhysicalPaths(doc, view.visibleLayers, 1 / this.viewport.width, view.overlays))) { const path = shape(water, 'path', { class: `saga-map-feature saga-map-${part.layer} saga-map-${part.kind}`, d: part.shaped || part.path, 'fill-rule': 'evenodd' }); if (part.width) path.setCssProps({ '--saga-map-stroke': String(part.width) }); const ink = cartographyStyle(part); if (ink) path.setAttribute('style', ink); }
					}
					const fabric = mountProjectionStructure(group, item.projection);
					held = { group, fields, fabric }; footprints.set(item.id, held);
				}
				// From afar a blended silhouette; nearer, the held real block groups beneath the principal streets and walls.
				const near = item.span / this.viewport.width >= (held.near ? FABRIC_LOD.spanLeave : FABRIC_LOD.spanEnter)
					&& item.cell / this.viewport.width >= (held.near ? FABRIC_LOD.leave : FABRIC_LOD.enter);
				if (near !== held.near) { if (near && !held.fabric.childElementCount) mountProjectionFabric(held.fabric, item.projection, aspect, projectionPaths(item.projection).find(part => part.kind === 'built')?.path ?? ''); held.group.setAttribute('data-fabric', near ? 'near' : 'far'); held.near = near; }
				const structure = item.span / this.viewport.width >= (held.structure ? .10 : .12);
				if (structure !== held.structure) { held.group.setAttribute('data-structure', structure ? 'near' : 'far'); held.structure = structure; }
				// Furlongs in the tone of their use, and cut into fields once a furlong is wide enough on screen to show them.
				if (land && held.fields) { const close = item.grain / this.viewport.width >= (held.close ? FARMLAND_LOD.leave : FARMLAND_LOD.enter);
					if (close !== held.close) { for (const child of Array.from(held.fields.children)) child.remove(); for (const part of farmlandPaths(land, close)) shape(held.fields, 'path', { class: `saga-map-projection-${part.kind}`, d: part.path, 'vector-effect': 'non-scaling-stroke' }); held.close = close; } }
			}
		};
		if (doc.generator.v2) for (const [role, group] of Object.entries(areaGroups)) { group.setAttribute('class', `saga-map-areas saga-map-areas-${role}`); plane.appendChild(group); }
		plane.appendChild(objects); plane.appendChild(labels); for (const shape of measureShapes) plane.appendChild(shape);
		// Routes consume their authoritative graph, in the same normalized plane as areas and markers.
		// No smoothed SVG or independent renderer geometry is written back to the map.
		const routeLayer = routesLayer(doc), graph = routeLayer?.routes;
		if (graph && view.visibleLayers.includes(routeLayer.id)) {
			const group = stage.ownerDocument.createElementNS(SVG_NS, 'g'); group.setAttribute('class', 'saga-map-routes'); objects.appendChild(group);
			for (const edge of graph.edges) {
				const path = `M${edge.points.map(p => p.join(',')).join('L')}`;
				for (const kind of ['halo', 'ink', 'hit']) {
					const shape = stage.ownerDocument.createElementNS(SVG_NS, 'path'); shape.setAttribute('d', path); shape.setAttribute('class', `saga-map-route-${kind} is-${edge.class}${this.isMapSelected(edge.id) ? ' is-selected' : ''}`);
					shape.setAttribute('vector-effect', 'non-scaling-stroke');
					if (kind !== 'halo') shape.setAttribute('data-map-selection', edge.id);
					if (kind === 'hit') {
						shape.setAttribute('tabindex', '0'); shape.setAttribute('role', 'button'); shape.setAttribute('aria-pressed', String(this.isMapSelected(edge.id)));
						shape.setAttribute('aria-label', `${edge.name ? `${edge.name}, ` : ''}${mapKindLabel(edge.class)} route, ${formatKm(edge.lengthKm)}, ${edge.placementState}`);
						const title = stage.ownerDocument.createElementNS(SVG_NS, 'title'); title.textContent = `${edge.name ? `${edge.name} · ` : ''}${mapKindLabel(edge.class)} · ${formatKm(edge.lengthKm)}`; shape.appendChild(title);
						this.listen(shape, 'click', event => { event.stopPropagation(); if (!suppressClick && !this.busy) this.selectRoute(edge.id, rows, event.ctrlKey || event.metaKey); });
						this.listen(shape, 'keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.selectRoute(edge.id, rows, event.ctrlKey || event.metaKey); } });
					}
					group.appendChild(shape);
				}
			}
			const dots = stage.ownerDocument.createElementNS(SVG_NS, 'path'); dots.setAttribute('class', 'saga-map-route-nodes'); dots.setAttribute('vector-effect', 'non-scaling-stroke');
			dots.setAttribute('d', graph.nodes.filter(n => n.role === 'junction' || n.role === 'border').map(n => `M${n.point.join(',')}h0`).join('')); group.appendChild(dots);
			const pending = new Set(doc.generator.v2?.inherited?.anchors.filter(a => a.attributes?.pending === 'true').map(a => a.ref.id));
			const crossings = stage.ownerDocument.createElementNS(SVG_NS, 'path'); crossings.setAttribute('class', 'saga-map-route-neighbor-crossings'); crossings.setAttribute('vector-effect', 'non-scaling-stroke');
			crossings.setAttribute('d', graph.nodes.filter(n => n.lineage && pending.has(n.lineage.crossingId)).map(n => `M${n.point.join(',')}h0`).join('')); group.appendChild(crossings);
			for (const node of graph.nodes.filter(n => !n.objectId)) {
				const hit = stage.ownerDocument.createElementNS(SVG_NS, 'path'); hit.setAttribute('class', 'saga-map-route-node-hit'); hit.setAttribute('vector-effect', 'non-scaling-stroke'); hit.setAttribute('d', `M${node.point.join(',')}h0`);
				hit.setAttribute('data-map-selection', node.id); hit.setAttribute('tabindex', '0'); hit.setAttribute('role', 'button'); hit.setAttribute('aria-label', this.routeNodeName(node.id)); group.appendChild(hit);
				this.listen(hit, 'click', event => { event.stopPropagation(); if (!suppressClick) this.selectLocation(node.id, rows); });
				this.listen(hit, 'keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.selectLocation(node.id, rows); } });
			}
		}
		if (this.pendingRoute) {
			const session = this.pendingRoute, group = stage.ownerDocument.createElementNS(SVG_NS, 'g'); group.setAttribute('class', 'saga-map-route-draft'); plane.appendChild(group);
			const shape = (cls: string) => { const p = stage.ownerDocument.createElementNS(SVG_NS, 'path'); p.setAttribute('class', cls); p.setAttribute('vector-effect', 'non-scaling-stroke'); group.appendChild(p); return p; };
			const preview = shape('saga-map-route-preview'), rubber = shape('saga-map-route-rubber'), dots = shape('saga-map-route-draft-points'), snap = shape('saga-map-route-snap');
			const acceptedPoints = new Map((graph?.edges ?? []).map(e => [e.id, JSON.stringify(e.points)]));
			const acceptedWalks = new Map((graph?.connections ?? []).map(c => [c.id, c.edgeIds.join(':')]));
			let lastProposal: RouteSession['proposal'] | undefined, lastCount = -1, points: MapPoint[] = [];
			this.routePreview = hover => {
				const count = session.mode === 'draw' ? session.anchors.length : 0;
				// Hover updates only the last rubber segment/cue. Graph paths change on a new proposal.
				if (lastProposal !== session.proposal || lastCount !== count) {
					const candidate = session.proposal && routesLayer(session.proposal)?.routes;
					const previewIds = new Set(candidate?.connections.filter(c => session.mode === 'draw' ? c.id === session.connectionId : c.edgeIds.join(':') !== acceptedWalks.get(c.id)).flatMap(c => c.edgeIds));
					const changed = candidate?.edges.filter(e => previewIds.has(e.id) || JSON.stringify(e.points) !== acceptedPoints.get(e.id)) ?? [];
					preview.setAttribute('d', changed.map(e => `M${e.points.map(p => p.join(',')).join('L')}`).join(''));
					points = session.mode === 'draw' ? session.anchors.map(a => a.point) : candidate?.edges.find(e => e.id === session.edgeId)?.points ?? [];
					dots.setAttribute('d', points.map(p => `M${p.join(',')}h0`).join('')); lastProposal = session.proposal; lastCount = count;
				}
				const line = session.mode === 'draw' && hover && points.length ? [points[points.length - 1]!, hover.point] : session.error && points.length > 1 ? points : [];
				rubber.setAttribute('d', line.length > 1 ? `M${line.map(p => p.join(',')).join('L')}` : '');
				snap.setAttribute('d', hover ? `M${hover.point.join(',')}h0` : ''); snap.setAttribute('data-route-snap', hover?.type ?? '');
				group.setAttribute('aria-label', hover ? `Route preview, ${hover.type}` : 'Route preview');
			}; this.routePreview();
		}
		const handles = stage.ownerDocument.createElementNS(SVG_NS, 'g'); handles.setAttribute('class', 'saga-map-route-handles'); plane.appendChild(handles);
		this.routeHandles = () => {
			this.clearListeners(handles); handles.empty();
			const session = this.pendingRoute, current = session?.proposal ?? doc, currentGraph = routesLayer(current)?.routes;
			if (session?.mode === 'draw' || this.selectedRoutes.size > 1 || !view.visibleLayers.includes(routesLayer(current)?.id ?? '')) return;
			const edge = currentGraph?.edges.find(e => e.id === (session?.mode === 'edit' ? session.edgeId : this.selected)); if (!edge) return;
			const stride = Math.max(1, Math.ceil((edge.points.length - 2) / 62));
			edge.points.forEach((point, i) => {
				if (i !== 0 && i !== edge.points.length - 1 && i % stride !== 0) return;
				const handle = stage.ownerDocument.createElementNS(SVG_NS, 'path'); handle.setAttribute('class', 'saga-map-route-handle'); handle.setAttribute('vector-effect', 'non-scaling-stroke'); handle.setAttribute('d', `M${point.join(',')}h0`);
				handle.setAttribute('data-route-edge', edge.id); handle.setAttribute('data-route-vertex', String(i)); handle.setAttribute('tabindex', '0'); handle.setAttribute('role', 'button'); handle.setAttribute('aria-label', i === 0 ? 'Move route start' : i === edge.points.length - 1 ? 'Move route end' : `Move route waypoint ${i}`); handles.appendChild(handle);
				this.listen(handle, 'keydown', event => {
					if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
					event.preventDefault(); event.stopPropagation(); if (!this.pendingRoute) this.beginRoute(edge.id, undefined, false);
					if (this.pendingRoute?.mode !== 'edit') return; this.pendingRoute.vertex = i;
					const step = unit() * (event.altKey ? 1 : 8), next: MapPoint = [point[0] + (event.key === 'ArrowLeft' ? -step / aspect : event.key === 'ArrowRight' ? step / aspect : 0), point[1] + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0)];
					this.previewRoutePosition(next, 0);
				});
			});
		}; this.routeHandles();
		if (this.pendingArea && ground) {
			const session = this.pendingArea; if (session.authored) return plane; const draft = stage.ownerDocument.createElementNS(SVG_NS, 'g'); draft.setAttribute('class', 'saga-map-area-draft'); draft.setAttribute('aria-hidden', 'true'); plane.appendChild(draft);
			const part = (cls: string) => { const path = stage.ownerDocument.createElementNS(SVG_NS, 'path'); path.setAttribute('class', cls); path.setAttribute('fill-rule', 'evenodd'); draft.appendChild(path); return path; };
			brushRing = stage.ownerDocument.createElementNS(SVG_NS, 'ellipse'); brushRing.setAttribute('class', 'saga-map-area-brush'); brushRing.setAttribute('vector-effect', 'non-scaling-stroke'); draft.appendChild(brushRing);
			this.listen(svg, 'pointermove', event => { const point = coordinate(event); brushPoint = onMap(point) ? point : null; refreshBrush(); });
			this.listen(svg, 'pointerleave', () => { brushPoint = null; refreshBrush(); });
			const outline = part('saga-map-area-draft-shape'), status = this.areaStatus; strokeShape = part('saga-map-area-draft-stroke'); lassoShape = part('saga-map-area-draft-lasso');
			this.areaStatus = () => {
				status?.(); refreshBrush(); const cells = this.areaDraft(session); let path = '';
				try { path = cells.length ? geometryPath({ type: 'multipolygon', polygons: areaPolygons(ground.mesh, cells) }) : ''; } catch { path = cells.map(cellPath).join(''); }
				outline.setAttribute('d', path);
			};
			this.areaStatus();
		}
		if (doc.scale !== 'region' || doc.generator.v2) {
			svg.classList.add('saga-country-surface'); svg.classList.add(`saga-${doc.scale}-surface`);
			if (doc.generator.v2) svg.classList.add('saga-region-v2-surface');
			if (doc.scale === 'city') svg.setAttribute('data-city-cartography', viewCartography(view));
			if (!view.visibleLayers.includes(doc.layers.find(layer => layer.kind === 'terrain')?.id ?? '')) svg.classList.add('is-political');
		} else for (const layer of doc.layers) if (view.visibleLayers.includes(layer.id)) for (const feature of layer.features) draw(feature.geometry, layer.kind, physical);
		let detail = 0, physicalDetail = 0, selection = '', visible: MapLocationRow[] = [];
		let markerWidth = 0, markerHeight = 0;
		const labelNodes = new Map<string, SVGElement>();
		const physicalTiers = doc.generator.v2 && doc.scale !== 'city' ? new Map<number, Element[]>() : null;
		let labelRows: ReturnType<typeof mapLabels> = [], laidOut = '';
		const imported = laidOutByFit(doc), fitNow = () => { const rect = surfaceRect ?? readSurfaceRect(); return Math.min(rect.width / aspect, rect.height) || 720; };
		const mounted = new Map<string, SVGElement>();
		let deferredPhysical = false;
		refreshDetail = (resized = false) => {
			if (resized) updateScale();
			const level = mapDetailLevel(1 / this.viewport.width);
			const layoutKey = imported ? `${importedLayoutLevel(1 / this.viewport.width)}:${Math.round(fitNow())}` : '';
			const changed = detail !== level || selection !== this.selected || laidOut !== layoutKey || deferredPhysical && !this.landscapeTiles?.zooming;
			let importedLabels: typeof labelRows | undefined;
			if (changed) {
				laidOut = layoutKey;
				const ineligible = this.selected === 'route-ineligible:' ? new Set(this.routeReport.map(item => item.objectId)) : new Set<string>();
				const layout = imported ? importedMapLayout(doc, rows.filter(row => row.object?.geometry && this.objectVisible(row.object)), importedLayoutLevel(1 / this.viewport.width), fitNow(), aspect, this.selected) : null;
				importedLabels = layout?.labels;
				visible = layout?.rows ?? mapVisibleRows(doc, rows, 1 / this.viewport.width, this.selected).filter(row => this.objectVisible(row.object!) || ineligible.has(row.key));
				for (const row of rows) if (ineligible.has(row.key) && row.object?.geometry && !visible.some(shown => shown.key === row.key)) visible.push(row);
				const keys = new Set(visible.map(row => row.key));
				for (const [key, shape] of mounted) if (!keys.has(key)) {
					this.selectionElements = null;
					const pin = pins.get(shape); if (pin) { this.clearListeners(pin.holder); pin.holder.remove(); pins.delete(shape); }
					this.clearListeners(shape); shape.remove(); mounted.delete(key);
				}
				for (const row of visible) if (!mounted.has(row.key)) { this.selectionElements = null; const role = row.object!.geometry!.type === 'multipolygon' && doc.generator.v2 ? areaRole(doc, row.object!.id) : null;
					mounted.set(row.key, draw(row.object!.geometry!, row.object!.kind, role ? areaGroups[role] : objects, row)); }
				const physicalLevel = doc.generator.v2 && (doc.scale === 'continent' || doc.scale === 'world') && !view.overlays?.includes('contours') ? 1 : doc.generator.v2 || doc.scale === 'world' ? Math.min(2, level) : 1;
				deferredPhysical = !!this.landscapeTiles?.zooming && physicalDetail !== physicalLevel;
				if ((doc.scale !== 'region' || doc.generator.v2) && physicalDetail !== physicalLevel && !deferredPhysical) {
					if (physicalDetail) physicalTiers?.set(physicalDetail, Array.from(physical.children));
					for (const child of Array.from(physical.children)) child.remove();
					const retained = physicalTiers?.get(physicalLevel);
					if (retained) { for (const node of retained) physical.appendChild(node); }
					else {
					const create = (tag: string, parent: SVGElement, attributes: Record<string, string>) => { const el = stage.ownerDocument.createElementNS(SVG_NS, tag); for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value); parent.appendChild(el); return el; };
					const mount = (parent: SVGElement, group: PhysicalPath, d: string) => {
						const path = create('path', parent, { class: `saga-map-feature saga-map-${group.layer} saga-map-${group.kind}${group.surface ? ` saga-map-surface-${group.surface}` : ''}${group.landscape ? ` saga-map-landscape-${group.landscape}` : ''}`, d, 'fill-rule': group.fillRule ?? 'evenodd' });
						if (group.width) path.setCssProps(group.near ? { '--saga-map-stroke': String(group.width), '--saga-map-near': String(group.near) } : { '--saga-map-stroke': String(group.width) });
						const ink = cartographyStyle(group); if (ink) { path.setAttribute('style', ink); path.setAttribute('aria-hidden', 'true'); }
						return path;
					};
					const sceneStarted = performance.now();
					const paths = this.sceneFailure===doc || this.diagnostic && doc.generator.v2 ? [] : largePhysicalPaths(doc, view.visibleLayers, 1 / this.viewport.width, view.overlays);
					if (tiledCity) {
						surface.setAttribute('data-city-scene-ms', String(performance.now() - sceneStarted));
						const preparation=this.citySceneMeasure?.document===doc?this.citySceneMeasure:null;
						surface.setAttribute('data-city-preparation-ms',String(preparation?.elapsedMs??0));surface.setAttribute('data-city-preparation-unit-ms',String(preparation?.longestUnitMs??0));
					}
					const contextId = `saga-map-${++surfaceIds}`; let contextDefs: SVGElement | null = null;
						// Parent context: the parent map's own derived paths, placed by the link's transform and confined to the ground this map
						// does not own. Read-only by construction: nothing in it is a hit target, an object of this map or stored with it.
						const context = view.overlays?.includes('empty-outside') ? null : regionV2Context(doc, this.contextParent, doc.layers.filter(layer => view.visibleLayers.includes(layer.id)).map(layer => layer.kind));
						const mountContext = (parent: SVGElement, clip: string) => {
							if (!context) return;
							contextDefs ??= create('defs', physical, {});
							create('path', create('clipPath', contextDefs, { id: `${contextId}-context` }), { d: clip, 'clip-rule': 'evenodd' });
							create('path', create('clipPath', contextDefs, { id: `${contextId}-context-land` }), { d: context.land, 'clip-rule': 'evenodd' });
							const halo = create('g', parent, { class: 'saga-map-context', 'clip-path': `url(#${contextId}-context)`, 'aria-hidden': 'true', 'data-map-context': '' }), ground = create('g', halo, { transform: context.matrix }), inks = new Map<string, string>();
							for (const run of regionV2Runs(context.paths)) {
								// A run confined to a shape of the parent's own keeps that confinement, in the parent's coordinates.
								let clipId = run.clip ? `${contextId}-context-land` : '';
								if (run.clipShape) { clipId = `${contextId}-context-ink-${inks.size}`; const known = inks.get(run.clipShape); if (known) clipId = known; else { create('path', create('clipPath', contextDefs, { id: clipId }), { d: run.clipShape, 'clip-rule': 'evenodd' }); inks.set(run.clipShape, clipId); } }
								const held = clipId ? create('g', ground, { 'clip-path': `url(#${clipId})` }) : ground, shaped = run.paths.filter(group => group.shaped);
								for (const group of run.paths) if (group.path) mount(held, group, group.path);
								if (shaped.length) { const above = create('g', held, { class: 'saga-map-shaped' }); for (const group of shaped) mount(above, group, group.shaped!); }
							}
							if (context.areas) create('path', ground, { class: 'saga-map-context-area', d: context.areas, 'fill-rule': 'evenodd' }).setCssProps({ '--saga-map-stroke': String(.0018 * context.stroke) });
						};
					if (this.diagnostic && doc.generator.v2) for (const item of regionV2Diagnostics(doc, this.diagnostic))
						create('title', create('path', physical, { class: 'saga-map-diagnostic', d: item.path, 'fill-rule': 'evenodd', fill: item.fill ?? 'none', stroke: item.stroke ?? 'none', 'stroke-width': String(item.width ?? 0) }), {}).textContent = item.label;
					else if (tiledCity) {
      // District hits and parent context live above/outside the tiles. Their toggles do not change raster inputs.
      const rasterPaths=largePhysicalPaths(doc,view.visibleLayers,1/this.viewport.width,(view.overlays??[]).filter(overlay=>overlay!=='districts'&&overlay!=='empty-outside'));
      const land=regionV2Land(doc),held=this.cityTileScene,style=viewCartography(view);
      if (!(held?.paths===rasterPaths && held.land===land && held.style===style && held.backend===this.cityBackend && held.aspect===aspect && this.cityTiles?.mount(physical,svg))) {
       this.cityTiles?.dispose(); this.cityTiles = new CityTiles(create('g', physical, {}), svg, this.cityBackend, aspect, rasterPaths, land, () => { const shown=this.visible(); if(!shown)this.presentationDirty=true; return shown; }, mapExtentKm ? [mapExtentKm.widthKm, mapExtentKm.heightKm] : undefined);
      }
      this.cityTileScene={paths:rasterPaths,land,style,backend:this.cityBackend,aspect};
      for (const path of paths) if (path.layer === 'boundary' && path.kind === 'outside') mountContext(physical, path.path);
      // Keep public-structure tooltips native and bounded above the inert tiled scene.
      const publicHits=paths.filter(path=>path.layer==='urban'&&path.kind.startsWith('structure-')&&path.label).slice(0,192);
      svg.setAttribute('data-city-interaction-overlays',String(publicHits.length));
      for(const path of publicHits){const hit=create('path',physical,{d:path.path,fill:path.kind==='structure-landmark'?'transparent':'none',stroke:'transparent','stroke-width':'4','vector-effect':'non-scaling-stroke','pointer-events':path.kind==='structure-landmark'?'fill':'stroke'});create('title',hit,{}).textContent=path.label!;}

      for (const path of paths) if (path.kind.startsWith('district-')) { const hit=mount(physical,path,path.path); if(path.label)create('title',hit,{}).textContent=path.label; }
     } else if (doc.generator.v2) {
						// Sharp vector geometry only: each layer's authoritative outlines first, then their shaped copies, which share every edge.
						const id = `saga-map-${++surfaceIds}`;
						const defs = create('defs', physical, {}), clips = new Map<string, string>();
						create('path', create('clipPath', defs, { id: `${id}-land` }), { d: regionV2Land(doc), 'clip-rule': 'evenodd' });
						const labelled = (parent: SVGElement, group: PhysicalPath, d: string) => { const path = mount(parent, group, d); if (group.label) create('title', path, {}).textContent = group.label; };

						for (const run of regionV2Runs(paths)) {
							let clipId = run.clip ? `${id}-land` : '';
							if (run.clipShape) {
								clipId = clips.get(run.clipShape) ?? `${id}-ink-${clips.size}`;
								if (!clips.has(run.clipShape)) { create('path', create('clipPath', defs, { id: clipId }), { d: run.clipShape, 'clip-rule': 'evenodd' }); clips.set(run.clipShape, clipId); }
							}
							const parent = clipId ? create('g', physical, { 'clip-path': `url(#${clipId})` }) : physical, shaped = run.paths.filter(group => group.shaped);
							for (const group of run.paths) if (group.path) { labelled(parent, group, group.path); if (group.layer === 'boundary' && group.kind === 'outside') mountContext(parent, group.path); }
							if (shaped.length) { const above = create('g', parent, { class: 'saga-map-shaped' }); for (const group of shaped) labelled(above, group, group.shaped!); }
						}
					} else for (const group of paths) { const path = mount(physical, group, group.path); if (group.label) create('title', path, {}).textContent = group.label; }
					}
					physicalDetail = physicalLevel;
					if (doc.generator.v2 && doc.scale !== 'city' && !this.diagnostic && stage.ownerDocument.defaultView?.requestAnimationFrame && typeof XMLSerializer !== 'undefined') {
						try {
							if (this.landscapeTiles) this.landscapeTiles.changeScene(physicalLevel);
							else this.landscapeTiles = new LandscapeTiles(physical, plane, () => this.visible(), physicalLevel, () => refreshDetail?.());
						} catch { this.landscapeTiles?.dispose(); this.landscapeTiles = null; /* Unsupported styles retain native SVG. */ }
					}
				}
				detail = level; selection = this.selected;
			}
			// V2 label eligibility/anchors depend on accepted rows, LOD and selection,
			// never translation. Keep the nodes and area representative points in place.
			const atlasLabels = doc.scale === 'region' || !!doc.generator.v2;
			if (changed || !atlasLabels) labelRows = importedLabels ?? mapLabels(doc, visible, this.viewport, this.selected);
			const height = (surfaceRect ?? readSurfaceRect()).height || 720;
			const sized = markerWidth !== this.viewport.width || markerHeight !== height;
			if (!changed && !sized && atlasLabels) { refreshCity(); this.landscapeTiles?.update(this.viewport, resized); return; }
			markerWidth = this.viewport.width; markerHeight = height;
			// Pins keep their screen size: every viewport change re-applies the counter-scale. A point's title is the pin's own label.
			const titled = new Set<string>(), labelled = new Set<string>();
			for (const { row, point } of labelRows) {
				const shape = mounted.get(row.key); if (shape && pins.get(shape)?.label) { titled.add(row.key); continue; }
				labelled.add(row.key);
				const size = doc.scale === 'region' ? 1 : this.viewport.width;
				let label = labelNodes.get(row.key);
				if (!label) { label = stage.ownerDocument.createElementNS(SVG_NS, 'text'); label.setAttribute('class', 'saga-map-label'); label.setAttribute('aria-hidden', 'true'); label.textContent = row.title; labels.appendChild(label); labelNodes.set(row.key, label); }
				// An area's name sits on its representative point at one screen size, undoing the plane's horizontal stretch.
				if (doc.generator.v2 && row.object?.geometry?.type === 'multipolygon') { label.setAttribute('class', 'saga-map-label saga-map-area-label'); label.setAttribute('text-anchor', 'middle'); label.setAttribute('transform', `translate(${point[0]} ${point[1]}) scale(${this.viewport.width / aspect} ${this.viewport.width})`); }
				else { label.setAttribute('x', String(point[0] + .011 * size)); label.setAttribute('y', String(point[1] + .004 * size)); }
				if (doc.scale !== 'region' && !doc.generator.v2) label.setCssProps({ '--saga-map-label-size': `${.014 * size}px` });
			}
			for (const [key, label] of labelNodes) if (!labelled.has(key)) { label.remove(); labelNodes.delete(key); }
			const markerSize = this.viewport.height / height;
			for (const [key, shape] of mounted) { const pin = pins.get(shape); if (!pin) continue; if (sized) position(shape, pin.point, markerSize); if (pin.label && pin.label.hidden === titled.has(key)) pin.label.hidden = !titled.has(key); }
			refreshGround(); refreshCity(); refreshProjections(); refreshVillages();
			this.landscapeTiles?.update(this.viewport, resized);
		};
		this.updateSurfaceDetail = refreshDetail;
		refreshDetail();
		if (!doc.layers.length && !this.pendingInfluence) {
			const empty = surface.createDiv('saga-maps-surface-empty'); setIcon(empty.createDiv('saga-maps-empty-icon'), 'map');
			empty.createEl('h3', { text: `Your ${this.mapKind(doc)} map` }); empty.createEl('p', { text: doc.scale === 'world' ? 'Generate the world to create land, oceans, climate and continent areas, or start from another source.'
				: doc.scale === 'city' ? `Generate the ${this.mapKind(doc)} to create its ground, streets and buildings, or start from another source.` : `Generate the ${this.mapKind(doc)} to create terrain, water and settlements, or start from another source.` });
			// Named here, where a new map starts. They stand aside while a click on the map means something else.
			if (!this.pendingArea && !this.pendingPlacement && !this.mapTool) {
				const actions = empty.createDiv('saga-maps-empty-actions');
				this.button(actions, 'Generate', () => { void this.regenerate('region', this.seedDraft ?? doc.generator.seed); }, 'sparkles', 'empty-generate').addClass('saga-maps-primary-action');
				for (const source of this.mapSources(doc)) this.button(actions, source.label, source.run, source.icon, `empty-${source.key}`);
			}
		}
		const caption = stage.createDiv('saga-maps-surface-caption');
		caption.createSpan({ text: `Hold a pin for 0.5 s, then drag to move (Esc cancels) · Drag background or Shift-drag to pan · Scroll to zoom${areasLayer(doc) ? ' · Click an area again for the one beneath · Ctrl-click for the administrative area' : ''}` });
		caption.createSpan({ text: `${mapKindLabel(this.mapKind(doc))} · Revision ${doc.revision}${this.diagnostic && doc.generator.v2 ? ` · Diagnostics: ${REGION_V2_DIAGNOSTIC_LABELS[this.diagnostic]}` : ''}` });
		// Above the geography, the markers and every other group, so painted ground is never drawn beneath the map.
		const painting = this.pendingInfluence;
		if (painting) { this.influenceCanvas = mountInfluenceCanvas(svg, plane, painting.draft, { aspect, coordinate: event => coordinate(event), lassoTolerance: () => .002 * this.viewport.width, editable: () => !this.busy && this.pendingInfluence === painting, changed: () => this.influenceStatus?.(), blank: !doc.layers.length }); }
		return plane;
	}
}
