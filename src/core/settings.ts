import { AbstractInputSuggest, App, FuzzySuggestModal, Modal, Notice, PluginSettingTab, Setting, TFile, TFolder, Vault, prepareFuzzySearch, setIcon, type SettingDefinitionItem, type SettingDefinitionRender, type SliderComponent, type TAbstractFile } from 'obsidian';
import { atlasConnectionAllowed, requestAtlasConnection, setAtlasConnection, setAtlasLocal } from '../maps/atlas/maps-atlas-consent';
import { confirmAction } from '../shared/confirm-action';
import { loreTypeFromFrontmatter } from '../lore/types/lore-type';
import { renderAtlasLocalSettings } from '../maps/atlas/maps-atlas-local-ui';
import SagaPlugin from '../main';
import { exactTemplates, normalizeTemplateAssignments, type LoreTemplateAssignment } from '../lore/creation/lore-template-assignments';
import { LoreTemplateAccess } from '../lore/creation/lore-template-access';
import { projectCardExpansionAfterActivation, seriesContainsActiveProject } from './project-settings-state';
import { loreTypePropertiesFor } from '../lore/types/lore-type-properties';
import { inspectTypeIdentities, migrateTypeIdentities } from '../lore/types/lore-type-identity';
import { LoreTypeSettingsModal } from '../lore/types/lore-type-settings-modal';
import { IconPickerModal } from '../shared/icon-picker-modal';
import { LOCAL_IMAGE_MAX_BYTES, LOCAL_IMAGE_TOO_LARGE } from '../shared/image-source-picker';
import { browseNameFolder } from '../name-generator/name-generator-data';
import { addFolderPathInput, displayFolderPath, loadedFolders } from '../shared/folder-path-suggest';
import { openTimelineCategoryDeleteModal, renderTimelineCategoryIcon, TimelineCategoryModal } from '../timeline/timeline-category-modal';
import { normalizeTimelineCategories } from '../timeline/timeline-categories';
import { renderCalendarConversions, renderCalendarSettings, type CalendarOwnerRef, type CalendarSettingsHost } from '../timeline/calendar/calendar-settings-ui';
import { PROJECT_COVER_FORMATS, projectCoverCandidates, type ProjectCoverSource } from './project-cover';
import type { ManuscriptExclusions } from '../manuscript/manuscript-exclusion';
import type { CutChapterEvents } from '../manuscript/manuscript-cut';
import type { PendingEventChapters } from '../manuscript/event-chapters';
import {
	DEFAULT_HEMINGWAY_ANCHOR,
	HEMINGWAY_ANCHOR_MAX,
	HEMINGWAY_ANCHOR_MIN,
	hemingwayAnchorLabel,
} from '../manuscript/editor/hemingway-mode';
import {
	LEGACY_PROJECT_MIGRATION_VERSION,
	PROJECT_CONFIGURATION_CHANGED_EVENT,
	PROJECT_COVER_EXTENSIONS,
	PROJECT_SCHEMA_VERSION,
	configuredPathContains,
	derivedProjectImagesFolder,
	normalizeConfiguredRoot,
	orderedSeriesProjects,
	resolveEffectiveLoreScope,
	seriesOrderPositions,
	type ProjectRootKind,
	type SagaProject,
	type SagaSeries,
	type SeriesFolderKind,
} from './projects';
import type { WritingGoal } from '../writing-history/writing-history-statistics';
import type { LoreExplorerSavedView } from '../lore/explorer/lore-explorer-presets';
import type { NarrativeLensPreset } from '../binder/narrative-lens-presets';
import type { StyleSheetRecord } from '../analysis/style-sheet';
import type { RevisionBookRecord, RevisionPassRecord } from '../scene-overview/revision';
import { isDomInstance } from '../shared/dom-instance';
import { setSettingInfo } from '../shared/setting-info';
import { LINK_FORMAT_LOCATION, linkFormatState, requestFullPathLinkFormat } from '../lore/linking/obsidian-links';
import { EDITORIAL_NUMBER_SETTINGS, PACING_WORD_RANGE, settingWholeNumber, type EditorialNumberSetting } from '../analysis/editorial-settings';
import { DEFAULT_COMPILE_SETTINGS, type CompileSettings } from '../manuscript/compile/compile-options';

/**
 * Persisted manuscript-root key of pre-Stage 8 settings. Early Saga kept the plugin
 * template's key name in `data.json`; it is legacy data, not sample code, and must
 * keep this spelling for the one-way migration to find it.
 */
export const LEGACY_MANUSCRIPT_ROOT_KEY = 'mySetting' as const;

export interface SagaSettings {
	knowledgeClaims?: import('../planning/knowledge/knowledge-model').KnowledgeClaim[];
	knowledgePending?: import('../planning/knowledge/knowledge-recovery').KnowledgePending[];
	/** Lore relationship collection locators (`relationship-owner.ts`), as `knowledgeClaims` binds Knowledge. */
	relationshipClaims?: import('../lore/relationships/relationship-model').RelationshipClaim[];
	/** Recovery locators of interrupted relationship journals; the journal bytes stay in the vault. */
	relationshipPending?: import('../planning/knowledge/knowledge-recovery').KnowledgePending[];
	storyStructureLibrary?: import('../planning/structure/custom-story-structures').CustomStructure[];
	/** Explicit presentation presets, scoped to their project or Series; no Lore content. */
	loreExplorerSavedViews?: LoreExplorerSavedView[];
	/** Saved criteria only, stored independently of active Binder and Scene overview filters. */
	narrativeLensPresets?: NarrativeLensPreset[];
	/** Editorial style sheets: author conventions, terminology and exceptions per project or Series owner (D10). No prose or findings. */
	editorialStyleSheets?: StyleSheetRecord[];
	/** Revision pass definitions per project or Series owner (D14). */
	revisionPasses?: RevisionPassRecord[];
	/** Revision completion per book, keyed by Saga scene ID and pass ID, with each scene's ownership locator (D14, R16). No prose. */
	revisionCompletion?: RevisionBookRecord[];
	nameGeneratorCsvFolderPath: string;
	/** Read only by the one-way Stage 8 migration, then removed from persisted settings. */
	[LEGACY_MANUSCRIPT_ROOT_KEY]?: string;
	projectSchemaVersion: number;
	legacyProjectMigrationVersion: number;
	legacyProjectId: string | null;
	projects: SagaProject[];
	series: SagaSeries[];
	activeProjectId: string | null;
	/** Inert definitions of removed calendar owners, kept so existing Event dates stay readable (`calendar-settings.ts`). */
	calendarArchive?: unknown;
	hemingwayMode: boolean;
	hemingwayAnchor: number;
	manuscriptWidth: number;
	paragraphIndents: boolean;
	/** Three user-selected Maps journey colors. No chronology or positions live in settings. */
	/** The Atlas's external connections. Both are off until turned on through their disclosure: see maps-atlas-consent.ts. */
	atlasOnlineMap?: boolean;
	atlasRoadRouting?: boolean;
	/** Where the Atlas's basemap comes from. Local reads OpenFreeMap's files from a folder and makes no connection. */
	atlasBasemapSource?: 'online' | 'local';
	atlasLocalFolder?: string;
	mapsTravelColors?: string[];
	/** Map-local Character color preferences; no narrative or spatial facts. */
	mapsTravelCharacterColors?: Record<string, Record<string, string>>;
	/** Lore metadata remains on notes; this records the read-only index contract version. */
	loreSettingsVersion: number;
	/** Explicit vault folder used for supported Vault reads; core Templates configuration is not public API. */
	loreTemplateFolder: string | null;
	loreTemplateAssignments: LoreTemplateAssignment[];
	forbiddenWords: string[];
	adverbExceptions: string[];
	dictionaryUrlTemplate: string;
	thesaurusUrlTemplate: string;
	lookupDefaultsVersion: number;
	sentenceShortMax: number;
	sentenceMedMax: number;
	paragraphShortMax: number;
	paragraphMedMax: number;
	filterWords: string[];
	showVsTellNouns: string[];
	showVsTellVerbs: string[];
	showVsTellEmotions: string[];
	showVsTellLinkingVerbs: string[];
	/** Editorial reading time: words per minute (optional; absent on older data). */
	editorialReadingSpeed?: number;
	/** Editorial vocabulary diversity (MATTR) window in words. */
	editorialMattrWindow?: number;
	/** Echo Finder phrase length range and Nearby distance in words. */
	echoPhraseMinWords?: number;
	echoPhraseMaxWords?: number;
	echoPhraseDistance?: number;
	comments: StoredComment[];
	/** Whether comment highlights are drawn in the manuscript; presentation only. */
	commentHighlights: boolean;
	statusDefinitions: StatusDefinition[];
	folderWordGoals: Record<string, number>;
	itemStatuses: Record<string, string[]>;
	/** Binder items cut from the manuscript in place (direct marks only; see `manuscript/manuscript-exclusion.ts`). */
	excludedManuscriptPaths: ManuscriptExclusions;
	/** Timeline Events whose Chapter has no number: Event note path → Chapter folder (see `manuscript/manuscript-cut.ts`). */
	cutChapterEvents: CutChapterEvents;
	/** Chapter numbers still to be written into Event notes after a structure change (see `manuscript/event-chapters.ts`). */
	pendingEventChapters: PendingEventChapters;
	collapsedFolders: Record<string, boolean>;
	/** Writing History goals per scope (all projects, a project or a Series); recorded activity lives in `writing-history/`. */
	writingGoals: WritingGoal[];
	/** Last folder chosen for Binder HTML export (`/` is the vault root); kept even while the folder is missing. */
	htmlExportFolder: string;
	/** Export (advanced): custom presets, the last preset and Save-dialog folder, and the last author used. */
	compile: CompileSettings;
}

/** Settings keys whose value has exactly type T, for the generic text/list controls. */
type SettingKeyOf<T> = { [K in keyof SagaSettings]-?: SagaSettings[K] extends T ? (T extends SagaSettings[K] ? K : never) : never }[keyof SagaSettings];

export interface StatusDefinition {
	id: string;
	name: string;
	icon: string;
	color: string;
}

export interface StoredComment {
	id: string;
	path: string;
	from: number;
	to: number;
	text: string;
	body: string;
	createdAt: number;
	/** User-resized comment-body height in the Comments panel, in CSS pixels. */
	bodyHeight?: number;
	/** Resolved comments stay stored and anchored; they are not highlighted unless selected. */
	resolved?: true;
	/** One of `COMMENT_COLORS`; absent for the default accent appearance. */
	color?: string;
	/** The card is expanded in the Comments panel; cards are collapsed unless this is set. */
	expanded?: true;
	/** An edit removed the anchored text; `text` keeps the original quote until the comment is reattached. */
	detached?: true;
	/** The project whose manuscript held the note when the comment was made or imported; absent outside any manuscript. */
	projectId?: string;
}

export const LEGACY_DICTIONARY_URL_TEMPLATE = 'https://en.wiktionary.org/wiki/{query}';
export const DEFAULT_DICTIONARY_URL_TEMPLATE = 'https://simple.m.wiktionary.org/wiki/{query}?useformat=mobile';
export const DEFAULT_THESAURUS_URL_TEMPLATE = 'https://www.wordhippo.com/what-is/another-word-for/{query}.html';
export const LORE_SETTINGS_VERSION = 2;

export const DEFAULT_SETTINGS: SagaSettings = {
	nameGeneratorCsvFolderPath: '',
	projectSchemaVersion: PROJECT_SCHEMA_VERSION,
	legacyProjectMigrationVersion: LEGACY_PROJECT_MIGRATION_VERSION,
	legacyProjectId: null,
	projects: [],
	series: [],
	activeProjectId: null,
	hemingwayMode: false,
	hemingwayAnchor: DEFAULT_HEMINGWAY_ANCHOR,
	manuscriptWidth: 1050,
	paragraphIndents: true,
	loreSettingsVersion: LORE_SETTINGS_VERSION,
	loreTemplateFolder: null,
	loreTemplateAssignments: [],
	forbiddenWords: ['very', 'just', 'really', 'suddenly', 'amazing'],
	adverbExceptions: ['only', 'ally', 'ugly', 'holy', 'silly', 'apply', 'reply', 'family', 'early', 'belly'],
	dictionaryUrlTemplate: DEFAULT_DICTIONARY_URL_TEMPLATE,
	thesaurusUrlTemplate: DEFAULT_THESAURUS_URL_TEMPLATE,
	lookupDefaultsVersion: 1,
	htmlExportFolder: '/',
	compile: DEFAULT_COMPILE_SETTINGS,
	sentenceShortMax: 10,
	sentenceMedMax: 25,
	paragraphShortMax: 49,
	paragraphMedMax: 120,
	filterWords: [
		'saw', 'heard', 'noticed', 'realized', 'felt', 'knew', 'understood',
		'wondered', 'thought', 'decided', 'remembered', 'forgot', 'recognized',
		'perceived', 'sensed', 'detected', 'observed', 'watched', 'listened',
		'looked', 'glanced', 'stared', 'examined', 'inspected', 'studied',
		'seemed', 'appeared', 'looked like', 'sounded like', 'felt like'
	],
	showVsTellNouns: [
		'fear', 'anger', 'rage', 'jealousy', 'envy', 'panic', 'terror', 'dread',
		'horror', 'anxiety', 'worry', 'guilt', 'shame', 'embarrassment', 'pride',
		'joy', 'happiness', 'sadness', 'grief', 'sorrow', 'despair', 'hope',
		'love', 'hate', 'loathing', 'disgust', 'contempt', 'resentment', 'bitterness',
		'frustration', 'irritation', 'annoyance', 'exasperation', 'impatience',
		'nervousness', 'unease', 'apprehension', 'foreboding', 'trepidation',
		'excitement', 'thrill', 'elation', 'euphoria', 'relief', 'satisfaction',
		'disappointment', 'regret', 'remorse', 'loneliness', 'isolation', 'longing',
		'yearning', 'craving', 'desire', 'lust', 'passion', 'obsession', 'infatuation'
	],
	showVsTellVerbs: [
		'fear:gripped,clutched,seized,paralyzed,strangled,choked',
		'anger:surged,boiled,exploded,erupted,flared,ignited,simmered,festered',
		'rage:consumed,engulfed,overtook,blinded,clouded',
		'jealousy:flared,bit,stung,gnawed,poisoned',
		'envy:gnawed,ate,corroded',
		'panic:set in,rose,surged,gripped,seized',
		'terror:gripped,paralyzed,froze,seized',
		'dread:settled,loomed,crept,weighed',
		'horror:struck,welled,rose',
		'anxiety:spiked,surged,rose,gnawed,churned',
		'worry:gnawed,plagued,haunted,nagged',
		'guilt:weighed,haunted,plagued,gnawed,ate',
		'shame:burned,flushed,flooded,washed',
		'pride:swelled,blossomed,bloomed',
		'joy:bubbled,surged,welled,overflowed',
		'sadness:weighed,settled,descended,blanketed,smothered',
		'grief:crushed,overwhelmed,engulfed,drowned,waves',
		'despair:set in,deepened,settled,crushed',
		'hope:rose,blossomed,flickered,sparked',
		'love:blossomed,bloomed,swelled,overflowed',
		'hate:burned,festered,simmered,boiled',
		'frustration:mounted,built,simmered,boiled',
		'nervousness:spiked,fluttered,churned',
		'excitement:built,rose,surged,bubbled',
		'relief:flooded,washed,rushed',
		'disappointment:set in,settled,weighed',
		'loneliness:set in,crept,settled,weighed',
		'longing:ached,pulsed,burned',
		'desire:burned,smoldered,flared',
		'obsession:consumed,drove,haunted'
	],
	showVsTellEmotions: [
		'sad', 'angry', 'furious', 'happy', 'glad', 'afraid', 'scared', 'terrified',
		'frightened', 'anxious', 'worried', 'nervous', 'excited', 'thrilled', 'elated',
		'joyful', 'proud', 'ashamed', 'embarrassed', 'guilty', 'jealous', 'envious',
		'lonely', 'isolated', 'hopeful', 'hopeless', 'desperate', 'relieved', 'disappointed',
		'frustrated', 'annoyed', 'irritated', 'exasperated', 'impatient', 'bored',
		'confused', 'bewildered', 'perplexed', 'surprised', 'shocked', 'stunned',
		'disgusted', 'repulsed', 'contemptuous', 'resentful', 'bitter', 'grateful',
		'thankful', 'content', 'satisfied', 'fulfilled', 'peaceful', 'calm', 'relaxed',
		'tense', 'stressed', 'overwhelmed', 'exhausted', 'weary', 'drained', 'numb',
		'hollow', 'empty', 'devastated', 'heartbroken', 'crushed', 'shattered'
	],
	showVsTellLinkingVerbs: [
		'was', 'were', 'is', 'are', 'am', 'been', 'being',
		'became', 'become', 'felt', 'feel', 'feels',
		'seemed', 'seem', 'seems', 'appeared', 'appear', 'appears',
		'looked', 'look', 'looks', 'sounded', 'sound', 'sounds'
	],
	comments: [],
	commentHighlights: true,
	statusDefinitions: [
		{ id: 'draft', name: 'Draft', icon: 'pencil', color: '#94a3b8' },
		{ id: 'edited', name: 'Edited', icon: 'check-check', color: '#38bdf8' },
		{ id: 'preview', name: 'Preview', icon: 'eye', color: '#f59e0b' },
		{ id: 'published', name: 'Published', icon: 'globe-2', color: '#22c55e' }
	],
	folderWordGoals: {},
	itemStatuses: {},
	excludedManuscriptPaths: {},
	cutChapterEvents: {},
	pendingEventChapters: {},
	collapsedFolders: {},
	writingGoals: []
};

interface SettingsFocusTarget {
	kind: 'project' | 'series';
	id: string;
}

interface SettingsSectionInfo {
	/** The section heading; also the declarative definition's name, shown as the settings-search result. */
	name: string;
	desc: string;
	/** Names of the controls inside the section, so settings search finds them. */
	aliases: readonly string[];
}

/**
 * Settings sections in display order. Each becomes one declarative render definition: Obsidian's settings
 * search indexes the name, description and aliases, while the section body keeps its approved imperative UI.
 */
const SETTINGS_SECTIONS = {
	projects: {
		name: 'Book projects',
		desc: 'One project is active across the vault. Folder paths are configuration only; removing a project never removes vault content.',
		aliases: [
			'Active project', 'Add project', 'Project name', 'Cover image', 'Import Scrivener project', 'Automatic lore linking', 'Use full link paths', 'Series membership',
			'Series order', 'Manuscript root', 'Standalone lore root', 'Planning root', 'Effective lore root',
			'Effective planning root', 'Primary planning canvas', 'New series', 'Lore types', 'Add lore type',
			'Timeline categories', 'Add category', 'Custom calendar', 'Use for new events', 'Add calendar',
			'Use shared Series calendar', 'Share with members', 'Calendar conversions', 'Add conversion', 'Remove project',
			'Series', 'Add series', 'Series name', 'Series lore root', 'Series Planning root', 'Member projects', 'Shared calendar', 'Remove series',
		],
	},
	loreTemplates: {
		name: 'Add lore templates',
		desc: 'Choose the template source, then assign one or more templates to exact lore folders. Obsidian does not expose its built-in template plugin configuration through the public API.',
		aliases: ['Template source', 'Templates folder', 'Configure history defaults', 'Exact-folder assignments', 'Add assignment'],
	},
	hemingway: {
		name: 'Typewriter Scrolling',
		desc: 'Keep the active line at your chosen writing position.',
		// The section's former names, so searches for them still find it.
		aliases: ['Hemingway mode', 'Hemmingway mode', 'Enable/disable', 'Vertical anchor'],
	},
	manuscriptPresentation: {
		name: 'Manuscript presentation',
		desc: 'Adjust the writing surface without changing your notes.',
		aliases: ['Manuscript width', 'Paragraph indents'],
	},
	pacing: {
		name: 'Sentence & Paragraph pacing',
		desc: 'Set the length ranges used by Editorial analysis and highlighting, and Editorial’s measurement options.',
		aliases: ['Sentence Short Max', 'Sentence Medium Max', 'Paragraph Short Max', 'Paragraph Medium Max',
			'Reading speed', 'Words per minute', 'Vocabulary diversity window', 'MATTR', 'Shortest echo phrase', 'Longest echo phrase',
			'Nearby phrase distance', 'Editorial'],
	},
	lexicon: {
		name: 'Lexicon Lists',
		desc: 'Define word lists used for analysis and suggestions.',
		aliases: ['Forbidden Words', 'Adverb Exceptions', 'Filter Words'],
	},
	atlas: {
		name: 'Geographical Atlas',
		desc: 'The Atlas’s map and online connections. Connections are off until you turn them on, and everything else in Saga’s maps works without them.',
		aliases: ['Online map', 'Online road routing', 'Map source', 'Local map', 'Local map folder', 'In this folder', 'Styles and fonts', 'Relief shading', 'Whole planet', 'A region'],
	},
	lookup: {
		name: 'Dictionary and thesaurus',
		desc: 'Configure online dictionary and thesaurus lookups.',
		aliases: ['Dictionary URL template', 'Thesaurus URL template'],
	},
	statuses: {
		name: 'Binder statuses',
		desc: 'Each status can be used together with any other status. Choose an icon from Obsidian’s icon library.',
		aliases: ['Add status', 'Status name', 'Status icon', 'Status color'],
	},
	nameGenerator: {
		name: 'Name generator',
		desc: 'CSV files remain in an external directory on your computer. External lists require desktop; paste the folder path if Browse is unavailable.',
		aliases: ['Name lists folder'],
	},
} as const satisfies Record<string, SettingsSectionInfo>;

export class SagaSettingTab extends PluginSettingTab {
	plugin: SagaPlugin;
	private expandedProjectIds = new Set<string>();
	private expandedSeriesIds = new Set<string>();
	private projectExpansionInitialized = false;
	private observedActiveProjectId: string | null;
	private folderSnapshot: TFolder[] = [];
	private vaultSnapshot: TAbstractFile[] = [];
	private historyDefaultsTemplatePath = '';
	/** Rendered custom calendar sections, refreshed in place after a calendar change. */
	private readonly calendarPanels = new Set<{ panel: HTMLElement; render: () => void }>();

	constructor(app: App, plugin: SagaPlugin) {
		super(app, plugin);
		this.plugin = plugin;
		this.observedActiveProjectId = plugin.settings.activeProjectId;
		const handleProjectConfigurationChanged = () => this.handleProjectConfigurationChanged();
		window.addEventListener(PROJECT_CONFIGURATION_CHANGED_EVENT, handleProjectConfigurationChanged);
		this.plugin.register(() => window.removeEventListener(PROJECT_CONFIGURATION_CHANGED_EVENT, handleProjectConfigurationChanged));
		this.plugin.register(() => {
			this.nameGeneratorSettingsDisposed = true;
			this.flushNameGeneratorSave();
		});
	}

	private handleProjectConfigurationChanged(): void {
		const activeProjectId = this.plugin.settings.activeProjectId;
		const expansion = projectCardExpansionAfterActivation(this.observedActiveProjectId, activeProjectId);
		if (!expansion) return;
		this.observedActiveProjectId = activeProjectId;
		this.expandedProjectIds = expansion;
		this.projectExpansionInitialized = true;
		if (this.containerEl.isConnected && this.containerEl.childElementCount) {
			this.redisplayPreservingScroll(activeProjectId ? { kind: 'project', id: activeProjectId } : undefined);
		}
	}

	/**
	 * Declarative definitions (Obsidian 1.13+), which make Saga's settings searchable. Each section is one render
	 * definition built by its existing imperative code, so the approved cards, lazy project/Series bodies and
	 * in-place refreshes are unchanged. Definitions are static and cheap: Obsidian also calls this at plugin load
	 * for search indexing, and every body reads live state only when rendered.
	 */
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [{
			type: 'group',
			cls: 'saga-settings-sections',
			items: [
				this.sectionDefinition(SETTINGS_SECTIONS.projects, body => {
					this.refreshVaultSnapshot();
					this.addProjectSettings(body);
				}, () => this.calendarPanels.clear()),
				this.sectionDefinition(SETTINGS_SECTIONS.loreTemplates, body => {
					this.refreshVaultSnapshot();
					this.addLoreTemplateSettings(body);
				}),
				this.sectionDefinition(SETTINGS_SECTIONS.hemingway, body => this.addHemingwaySettings(body)),
				this.sectionDefinition(SETTINGS_SECTIONS.manuscriptPresentation, body => this.addManuscriptPresentationSettings(body)),
				this.sectionDefinition(SETTINGS_SECTIONS.pacing, body => {
					const pacing = this.createSettingsSection(body, SETTINGS_SECTIONS.pacing, 'list-ordered', 'saga-pacing-settings');
					this.addTextSetting('Sentence Short Max', 'sentenceShortMax', pacing);
					this.addTextSetting('Sentence Medium Max', 'sentenceMedMax', pacing);
					this.addTextSetting('Paragraph Short Max', 'paragraphShortMax', pacing);
					this.addTextSetting('Paragraph Medium Max', 'paragraphMedMax', pacing);
					this.addEditorialNumberSettings(pacing);
				}),
				this.sectionDefinition(SETTINGS_SECTIONS.lexicon, body => {
					const lexicon = this.createSettingsSection(body, SETTINGS_SECTIONS.lexicon, 'file-text', 'saga-lexicon-settings');
					this.addTextAreaSetting('Forbidden Words', 'forbiddenWords', lexicon, 'Words to avoid in your writing.');
					this.addTextAreaSetting('Adverb Exceptions', 'adverbExceptions', lexicon, 'Adverbs that are allowed despite being normally filtered.');
					this.addTextAreaSetting('Filter Words', 'filterWords', lexicon, 'Words to de-emphasize in analysis.');
				}),
				this.sectionDefinition(SETTINGS_SECTIONS.atlas, body => this.renderAtlasConnections(body)),
				this.sectionDefinition(SETTINGS_SECTIONS.lookup, body => {
					const lookup = this.createSettingsSection(body, SETTINGS_SECTIONS.lookup, 'link', 'saga-lookup-settings');
					this.addUrlTemplateSetting('Dictionary URL template', 'dictionaryUrlTemplate', lookup);
					this.addUrlTemplateSetting('Thesaurus URL template', 'thesaurusUrlTemplate', lookup);
				}),
				this.sectionDefinition(SETTINGS_SECTIONS.statuses, body => this.addStatusSettings(body)),
				this.sectionDefinition(SETTINGS_SECTIONS.nameGenerator, body => this.addNameGeneratorSettings(body)),
			],
		}];
	}

	/**
	 * Required by the installed 1.12.3 typings, which declare `display()` abstract. Obsidian renders this tab from
	 * its definitions and never calls it; if anything does, it re-renders the same way.
	 */
	display(): void {
		this.update();
	}

	/**
	 * One section as a render definition. The body is a host element in the definition's row; the cleanup removes
	 * it, because Obsidian tears rows down (cleanup, then `Setting.clear()`, which empties only the control) before
	 * every re-render and when the tab closes.
	 */
	private sectionDefinition(section: SettingsSectionInfo, build: (body: HTMLElement) => void, cleanup?: () => void): SettingDefinitionRender {
		return {
			name: section.name,
			desc: section.desc,
			aliases: [...section.aliases],
			render: setting => {
				const body = setting.settingEl.createDiv('saga-settings-section-host');
				build(body);
				return () => {
					cleanup?.();
					body.remove();
				};
			},
		};
	}

	/** Whether this render pass already took the vault snapshot; render callbacks of one pass run synchronously. */
	private vaultSnapshotCurrent = false;

	/** One loaded-files snapshot per render pass, shared by the sections that offer folder and template pickers. */
	private refreshVaultSnapshot(): void {
		if (this.vaultSnapshotCurrent) return;
		this.vaultSnapshotCurrent = true;
		queueMicrotask(() => { this.vaultSnapshotCurrent = false; });
		this.vaultSnapshot = this.app.vault.getAllLoadedFiles();
		this.folderSnapshot = loadedFolders(this.app, this.vaultSnapshot);
	}

	private addNameGeneratorSettings(container: HTMLElement): void {
		const group = this.createSettingsSection(container, SETTINGS_SECTIONS.nameGenerator, 'user', 'saga-name-generator-settings');
		let input: HTMLInputElement;
		const changePath = (value: string) => {
			this.plugin.settings.nameGeneratorCsvFolderPath = value;
			this.plugin.nameGenerator.setPath(value);
			this.scheduleNameGeneratorSave();
		};
		new Setting(group).setName('Name lists folder').then(row => setSettingInfo(row, 'External filesystem path, not a vault folder.'))
			.addText(text => {
				input = text.inputEl;
				text.setPlaceholder('No external folder selected').setValue(this.plugin.settings.nameGeneratorCsvFolderPath).onChange(changePath);
			})
			.addButton(button => button.setButtonText('Browse…').onClick(async () => {
				const initialValue = input.value;
				try {
					const path = await browseNameFolder();
					if (path === null || this.nameGeneratorSettingsDisposed || !input.isConnected || input.value !== initialValue) return;
					input.value = path;
					changePath(path);
				} catch (error) {
					new Notice(error instanceof Error ? error.message : 'Folder picker unavailable. Paste the path manually.');
				}
			}));
	}

	private nameGeneratorSaveTimer?: number;
	private nameGeneratorSettingsDisposed = false;
	hide(): void { this.flushNameGeneratorSave(); }
	private flushNameGeneratorSave(): void {
		if (this.nameGeneratorSaveTimer === undefined) return;
		window.clearTimeout(this.nameGeneratorSaveTimer);
		this.nameGeneratorSaveTimer = undefined;
		void this.plugin.saveNameGeneratorSettings().catch(() => { new Notice('Unable to save the name generator folder.'); });
	}
	private scheduleNameGeneratorSave(): void {
		if (this.nameGeneratorSettingsDisposed) return;
		if (this.nameGeneratorSaveTimer !== undefined) window.clearTimeout(this.nameGeneratorSaveTimer);
		this.nameGeneratorSaveTimer = window.setTimeout(() => {
			this.flushNameGeneratorSave();
		}, 300);
	}

	/** Turning one on goes through the same disclosure as choosing the Atlas on a map. Saying no leaves the toggle off. */
	private renderAtlasConnections(container: HTMLElement): void {
		const group = this.createSettingsSection(container, SETTINGS_SECTIONS.atlas, 'globe', 'saga-atlas-settings');
		for (const [kind, name, description] of [
			['map', 'Online map', 'Loads the Atlas’s background map from OpenFreeMap while an Atlas tab is visible.'],
			['roads', 'Online road routing', 'Lets Follow roads ask FOSSGIS’s road router for a course, only when you use it.'],
		] as const) {
			new Setting(group).setName(name).then(row => setSettingInfo(row, description)).addToggle(toggle => {
				let reverting = false;
				toggle.setValue(atlasConnectionAllowed(this.plugin.settings, kind)).onChange(on => {
					if (reverting) return;
					void (on ? requestAtlasConnection(this.plugin, kind) : setAtlasConnection(this.plugin, kind, false).then(() => false)).catch((error: unknown) => { new Notice(error instanceof Error ? error.message : 'The setting could not be saved.'); return atlasConnectionAllowed(this.plugin.settings, kind); }).then(value => { if (value !== on) { reverting = true; toggle.setValue(value); reverting = false; } });
				});
			});
		}
		renderAtlasLocalSettings(group, this.plugin, patch => setAtlasLocal(this.plugin, patch), browseNameFolder);
	}

	private createSettingsSection(container: HTMLElement, section: SettingsSectionInfo, icon: string, groupClass: string): HTMLElement {
		const sectionEl = container.createDiv('saga-settings-section');
		const heading = new Setting(sectionEl).setName(section.name).then(row => setSettingInfo(row, section.desc)).setHeading();
		heading.settingEl.addClass('saga-settings-section-heading');
		const iconHolder = heading.settingEl.createDiv('saga-settings-section-icon');
		iconHolder.setAttribute('aria-hidden', 'true');
		setIcon(iconHolder, icon);
		heading.settingEl.prepend(iconHolder);
		return sectionEl.createDiv(`saga-settings-group ${groupClass}`);
	}

	private addSettingsRowIcon(setting: Setting, icon: string): void {
		setting.settingEl.addClass('saga-settings-icon-row');
		const holder = setting.settingEl.createDiv({ cls: 'saga-settings-row-icon' });
		holder.setAttribute('aria-hidden', 'true');
		setIcon(holder, icon);
		setting.settingEl.prepend(holder);
	}

	private decorateProjectRow(setting: Setting, icon: string): void {
		setting.settingEl.addClass('saga-project-row-card');
		this.addSettingsRowIcon(setting, icon);
	}

	private addHemingwaySettings(container: HTMLElement): void {
		const group = this.createSettingsSection(container, SETTINGS_SECTIONS.hemingway, 'align-center-vertical', 'saga-hemingway-settings');
		let anchorSlider: SliderComponent | undefined;
		new Setting(group)
			.setName('Enable/disable')
			.then(row => setSettingInfo(row, 'Keep the active caret line near the chosen viewport position in manuscript notes and the manuscript stack.'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.hemingwayMode).onChange(async value => {
				this.plugin.settings.hemingwayMode = value;
				anchorSlider?.setDisabled(!value);
				await this.plugin.saveHemingwaySettings();
			}));
		const anchorSetting = new Setting(group)
			.setName('Vertical anchor')
			.setDesc(hemingwayAnchorLabel(this.plugin.settings.hemingwayAnchor));
		anchorSetting.addSlider(slider => {
			anchorSlider = slider;
			slider.sliderEl.ariaValueText = hemingwayAnchorLabel(this.plugin.settings.hemingwayAnchor);
			slider
				.setLimits(HEMINGWAY_ANCHOR_MIN, HEMINGWAY_ANCHOR_MAX, 1)
				.setValue(this.plugin.settings.hemingwayAnchor)
				.setDynamicTooltip()
				.setDisabled(!this.plugin.settings.hemingwayMode)
				.onChange(value => {
					this.plugin.settings.hemingwayAnchor = value;
					anchorSetting.setDesc(hemingwayAnchorLabel(value));
					slider.sliderEl.ariaValueText = hemingwayAnchorLabel(value);
					void this.plugin.saveHemingwaySettings();
				});
		});
	}

	private addManuscriptPresentationSettings(container: HTMLElement): void {
		const group = this.createSettingsSection(container, SETTINGS_SECTIONS.manuscriptPresentation, 'book-open', 'saga-manuscript-presentation-settings');
		const widthSetting = new Setting(group)
			.setName('Manuscript width')
			.setDesc(`${this.plugin.settings.manuscriptWidth}px`);
		widthSetting.addSlider(slider => slider
			.setLimits(600, 1400, 25)
			.setValue(this.plugin.settings.manuscriptWidth)
			.setDynamicTooltip()
			.onChange(value => {
				this.plugin.settings.manuscriptWidth = value;
				widthSetting.setDesc(`${value}px`);
				void this.plugin.saveManuscriptPresentationSettings();
			}));
		new Setting(group)
			.setName('Paragraph indents')
			.then(row => setSettingInfo(row, 'Indent paragraphs visually in manuscript notes and the manuscript stack.'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.paragraphIndents).onChange(async value => {
				this.plugin.settings.paragraphIndents = value;
				await this.plugin.saveManuscriptPresentationSettings();
			}));
	}

	private addLoreTemplateSettings(container: HTMLElement): void {
		new Setting(container).setName(SETTINGS_SECTIONS.loreTemplates.name).then(row => setSettingInfo(row, SETTINGS_SECTIONS.loreTemplates.desc)).setHeading();
		const panel = container.createDiv('saga-template-settings');
		this.renderLoreTemplateSettings(panel);
	}

	private renderLoreTemplateSettings(panel: HTMLElement): void {
		panel.empty();
		const folders = this.folderSnapshot;
		const pathKind = (path: string): 'folder' | 'file' | 'missing' => {
			const item = path === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(path);
			return item instanceof TFolder ? 'folder' : item ? 'file' : 'missing';
		};
		const source = panel.createDiv('saga-template-settings-group');
		new Setting(source).setName('Template source').setHeading();
		const sourceSetting = new Setting(source).setName('Templates folder')
			.then(row => setSettingInfo(row, 'Markdown files below this folder are available to add lore.'));
		addFolderPathInput(sourceSetting, this.app, this.plugin.settings.loreTemplateFolder ?? '', async path => {
			this.plugin.settings.loreTemplateFolder = path;
			await this.plugin.saveLoreTemplateSettings();
			this.renderLoreTemplateSettings(panel);
		}, folders);
		sourceSetting.addExtraButton(button => button.setIcon('x').setTooltip('Clear templates folder')
			.setDisabled(!this.plugin.settings.loreTemplateFolder).onClick(async () => {
				this.plugin.settings.loreTemplateFolder = null;
				await this.plugin.saveLoreTemplateSettings();
				this.renderLoreTemplateSettings(panel);
			}));
		const access = new LoreTemplateAccess(this.app, () => this.plugin.settings.loreTemplateFolder);
		const templates = access.list(this.vaultSnapshot);
		this.addHistoryTemplateDefaultsSettings(panel, access, templates);
		const loreRoots = [...new Set(this.plugin.settings.projects.flatMap(project => {
			const scope = resolveEffectiveLoreScope(this.plugin.settings, project.id, pathKind);
			return scope.status === 'ready' && scope.root ? [scope.root] : [];
		}))];
		const isLoreFolder = (path: string): boolean => pathKind(path) === 'folder'
			&& loreRoots.some(root => configuredPathContains(root, path));
		const loreFolders = folders.filter(folder => isLoreFolder(folder.path || '/'));
		const assignments = panel.createDiv('saga-template-settings-group');
		new Setting(assignments).setName('Exact-folder assignments').then(row => setSettingInfo(row, 'Assignments apply only to the named lore folder, not its descendants.')).setHeading();
		for (const item of this.plugin.settings.loreTemplateAssignments) {
			const card = assignments.createDiv('saga-template-assignment-card');
			const heading = card.createDiv('saga-template-assignment-heading');
			heading.createEl('strong', { text: item.folder });
			if (!isLoreFolder(item.folder)) {
				heading.createSpan({ text: 'Lore folder unavailable', cls: 'saga-template-assignment-warning' });
			}
			const list = card.createDiv('saga-template-assignment-list');
			for (const template of item.templates) {
				const row = list.createDiv('saga-template-assignment-row');
				row.createSpan({ text: template, attr: { title: template } });
				const remove = row.createEl('button', { text: 'Remove', cls: 'mod-muted',
					attr: { type: 'button', 'aria-label': `Remove ${template} from ${item.folder}` } });
				remove.addEventListener('click', () => {
					void (async () => {
						this.plugin.settings.loreTemplateAssignments = normalizeTemplateAssignments(
							this.plugin.settings.loreTemplateAssignments.map(entry => entry.folder === item.folder
								? { ...entry, templates: entry.templates.filter(path => path !== template) } : entry));
						await this.plugin.saveLoreTemplateSettings();
						this.renderLoreTemplateSettings(panel);
					})();
				});
			}
		}
		if (!templates.length || !loreFolders.length) {
			assignments.createEl('p', { text: access.availability().message ?? 'Choose a configured lore root and add Markdown templates to the Templates folder.', cls: 'saga-template-empty' });
			return;
		}
		let chosenFolder = loreFolders[0]!.path || '/';
		let chosenTemplate = templates[0]!.path;
		const add = new Setting(assignments).setName('Add assignment').then(row => setSettingInfo(row, 'Lore folder → template'));
		add.settingEl.addClass('saga-template-assignment-add');
		addFolderPathInput(add, this.app, chosenFolder, async path => { chosenFolder = path; }, loreFolders);
		addTemplatePathInput(add, this.app, chosenTemplate, path => { chosenTemplate = path; }, templates);
		add.addButton(button => button.setButtonText('Assign').onClick(async () => {
			if (!isLoreFolder(chosenFolder) || !access.valid(chosenTemplate)) {
				new Notice('The lore folder or template is unavailable.'); return;
			}
			const existing = exactTemplates(this.plugin.settings.loreTemplateAssignments, chosenFolder);
			this.plugin.settings.loreTemplateAssignments = normalizeTemplateAssignments([
				...this.plugin.settings.loreTemplateAssignments.filter(item => item.folder !== chosenFolder),
				{ folder: chosenFolder, templates: [...existing, chosenTemplate] },
			]);
			await this.plugin.saveLoreTemplateSettings();
			this.renderLoreTemplateSettings(panel);
		}));
	}

	private addHistoryTemplateDefaultsSettings(panel: HTMLElement, access: LoreTemplateAccess, templates: readonly TFile[]): void {
		const card = panel.createDiv('saga-template-settings-group');
		const setting = new Setting(card).setName('Configure history defaults')
			.then(row => setSettingInfo(row, templates.length ? 'Choose a template, then open its history defaults.' : 'Choose a Templates folder containing Markdown templates.'));
		if (!templates.some(template => template.path === this.historyDefaultsTemplatePath)) this.historyDefaultsTemplatePath = '';
		let updateButton = () => {};
		addTemplatePathInput(setting, this.app, this.historyDefaultsTemplatePath, path => {
			this.historyDefaultsTemplatePath = path; updateButton();
		}, templates);
		setting.addExtraButton(button => {
			button.setIcon('settings-2').setTooltip('Configure history defaults');
			updateButton = () => { button.setDisabled(!access.valid(this.historyDefaultsTemplatePath)); };
			updateButton();
			button.onClick(() => {
				const template = access.valid(this.historyDefaultsTemplatePath);
				if (!template) { updateButton(); new Notice('The selected template is no longer available in the templates folder.'); return; }
				try { this.plugin.historyUI.configureTemplate(template); }
				catch (error) { new Notice(error instanceof Error ? error.message : 'Could not configure history defaults.'); }
			});
		});
	}

	private redisplayPreservingScroll(target?: SettingsFocusTarget): void {
		const scrollContainer = this.containerEl.closest<HTMLElement>('.vertical-tab-content') ?? this.containerEl;
		const scrollTop = scrollContainer.scrollTop;
		// Re-renders the open tab from its definitions (each section's cleanup runs first); a closed tab only re-indexes.
		this.update();
		window.requestAnimationFrame(() => {
			scrollContainer.scrollTop = scrollTop;
			if (!target) return;
			const key = target.kind === 'project' ? 'sagaProjectId' : 'sagaSeriesId';
			const card = Array.from(this.containerEl.querySelectorAll<HTMLElement>('.saga-project-settings-card'))
				.find(candidate => candidate.dataset[key] === target.id);
			const summary = card?.querySelector<HTMLElement>('.saga-project-settings-summary');
			summary?.focus({ preventScroll: true });
			card?.scrollIntoView({ block: 'nearest' });
		});
	}

	private addProjectSettings(container: HTMLElement): void {
		new Setting(container).setName(SETTINGS_SECTIONS.projects.name).then(row => setSettingInfo(row, SETTINGS_SECTIONS.projects.desc)).setHeading();
		const management = container.createDiv('saga-project-management');
		if (!this.projectExpansionInitialized) {
			if (this.plugin.settings.activeProjectId) this.expandedProjectIds.add(this.plugin.settings.activeProjectId);
			this.projectExpansionInitialized = true;
		}
		const activeOptions: Record<string, string> = { '': 'None' };
		for (const project of this.plugin.settings.projects) activeOptions[project.id] = project.name;
		new Setting(management)
			.setName('Active project')
			.then(row => setSettingInfo(row, 'Activate any project here. The sidebar can also switch between members of the active group.'))
			.addDropdown(dropdown => dropdown.addOptions(activeOptions).setValue(this.plugin.settings.activeProjectId ?? '').onChange(async value => {
				try {
					await this.plugin.activateProject(value || null);
				}
				catch (error) {
					new Notice(this.message(error, 'Could not activate project.'));
					this.redisplayPreservingScroll(this.plugin.settings.activeProjectId
						? { kind: 'project', id: this.plugin.settings.activeProjectId }
						: undefined);
				}
			}));

		const projects = management.createDiv('saga-project-settings-list');
		for (const project of this.plugin.settings.projects) this.addProjectCard(projects, project);
		const addProjectSetting = new Setting(management);
		addProjectSetting.settingEl.addClass('saga-project-add-setting');
		addProjectSetting.addButton(button => {
			button.setIcon('plus');
			button.buttonEl.createSpan({ text: 'Add project' });
			button.onClick(async () => {
				const existingIds = new Set(this.plugin.settings.projects.map(project => project.id));
				let addedId: string | undefined;
				try {
					await this.plugin.addProject();
					const added = this.plugin.settings.projects.find(project => !existingIds.has(project.id));
					if (added) { this.expandedProjectIds.add(added.id); addedId = added.id; }
				}
				catch (error) { new Notice(this.message(error, 'Could not add project.')); }
				this.redisplayPreservingScroll(addedId ? { kind: 'project', id: addedId } : undefined);
			});
		});

		new Setting(management).setName('Series').then(row => setSettingInfo(row, 'A series owns shared lore and an optional planning root, which also holds the combined series timeline. Membership is stored on projects, and series removal is blocked while members remain.')).setHeading();
		const seriesList = management.createDiv('saga-project-settings-list');
		for (const record of this.plugin.settings.series) this.addSeriesCard(seriesList, record);
		const addSeriesSetting = new Setting(management);
		addSeriesSetting.settingEl.addClass('saga-project-add-setting');
		addSeriesSetting.addButton(button => {
			button.setIcon('plus');
			button.buttonEl.createSpan({ text: 'Add series' });
			button.onClick(async () => {
				const existingIds = new Set(this.plugin.settings.series.map(record => record.id));
				let addedId: string | undefined;
				try {
					await this.plugin.addSeries();
					const added = this.plugin.settings.series.find(record => !existingIds.has(record.id));
					if (added) { this.expandedSeriesIds.add(added.id); addedId = added.id; }
				}
				catch (error) { new Notice(this.message(error, 'Could not add Series.')); }
				this.redisplayPreservingScroll(addedId ? { kind: 'series', id: addedId } : undefined);
			});
		});
	}

	private addProjectCard(container: HTMLElement, project: SagaProject): void {
		const card = container.createEl('details', { cls: 'saga-project-settings-card' });
		card.dataset.sagaProjectId = project.id;
		card.open = this.expandedProjectIds.has(project.id);
		const summary = card.createEl('summary', { cls: 'saga-project-settings-summary' });
		const nameLabel = summary.createSpan({ cls: 'saga-project-settings-name', text: project.name });
		const isActive = this.plugin.settings.activeProjectId === project.id;
		summary.createSpan({
			cls: `saga-project-settings-state${isActive ? ' is-active' : project.needsAttention ? ' is-attention' : ''}`,
			text: isActive ? 'Active' : project.needsAttention ? 'Needs attention' : 'Ready',
		});
		let rendered = false;
		const renderBody = () => {
			if (rendered) return;
			rendered = true;
			const body = card.createDiv('saga-project-settings-body');
			let displayedName = project.name;
		const projectName = new Setting(body)
			.setName('Project name')
			.then(row => setSettingInfo(row, 'Used in settings and snapshot/trash folder names.'))
			.addText(text => text.setPlaceholder('Project name').setValue(project.name).onChange(async value => {
				const name = value.trim();
				if (!name || name === displayedName) return;
				displayedName = name;
				nameLabel.setText(name);
				try { await this.plugin.updateProject(project.id, { name }); }
				catch (error) { new Notice(this.message(error, 'Could not rename project.')); this.redisplayPreservingScroll({ kind: 'project', id: project.id }); }
			}));
		this.decorateProjectRow(projectName, 'pencil');
		this.addCoverImageSetting(body, project);
		this.addScrivenerImportSetting(body, project);
		const automaticLinking = new Setting(body)
			.setName('Automatic lore linking')
			.then(row => setSettingInfo(row, 'Link lore titles and aliases after editing pauses. Progress and pause/cancel controls appear in the status bar.'))
			.addToggle(toggle => toggle.setValue(project.automaticLoreLinking === true).onChange(async value => {
				try { await this.plugin.updateProject(project.id, { automaticLoreLinking: value }); }
				catch (error) { new Notice(this.message(error, 'Could not update automatic lore linking.')); this.redisplayPreservingScroll({ kind: 'project', id: project.id }); }
			}));
		this.decorateProjectRow(automaticLinking, 'link');
		this.addLinkFormatAttention(automaticLinking, project);
		const membershipOptions: Record<string, string> = { '': 'Standalone' };
		for (const record of this.plugin.settings.series) membershipOptions[record.id] = record.name;
		if (project.seriesId && !membershipOptions[project.seriesId]) membershipOptions[project.seriesId] = `${project.seriesId} (missing)`;
		const membership = new Setting(body)
			.setName('Series membership')
			.then(row => setSettingInfo(row, project.seriesId ? 'This Series owns the effective lore and Planning roots. The project’s Timeline stays in its own project folder.' : 'This project owns its standalone lore and Planning roots, including its Timeline.'))
			.addDropdown(dropdown => dropdown.addOptions(membershipOptions).setValue(project.seriesId ?? '').onChange(async value => {
				if (value === (project.seriesId ?? '')) return;
				if (!value) {
					new LeaveSeriesModal(this.app, this.plugin, project.id, () => this.redisplayPreservingScroll({ kind: 'project', id: project.id })).open();
					this.redisplayPreservingScroll({ kind: 'project', id: project.id });
					return;
				}
				try { await this.plugin.joinProjectSeries(project.id, value); }
				catch (error) { new Notice(this.message(error, 'Could not change Series membership.')); }
				this.redisplayPreservingScroll({ kind: 'project', id: project.id });
			}));
		this.decorateProjectRow(membership, 'library');
		if (project.seriesId) {
			const record = this.plugin.settings.series.find(candidate => candidate.id === project.seriesId);
			if (record) {
				const members = orderedSeriesProjects(this.plugin.settings.projects, record.id);
				const currentPosition = members.findIndex(member => member.id === project.id) + 1;
				const positions = Object.fromEntries(seriesOrderPositions(this.plugin.settings.projects, record.id).map(value => {
					const position = String(value);
					return [position, position];
				}));
				const order = new Setting(body)
					.setName('Series order')
					.then(row => setSettingInfo(row, `Position in ${record.name}. Changing it resequences members.`))
					.addDropdown(dropdown => dropdown.addOptions(positions).setValue(String(currentPosition)).onChange(async value => {
						try { await this.plugin.updateProjectSeriesOrder(project.id, Number(value)); }
						catch (error) { new Notice(this.message(error, 'Could not change Series order.')); }
						this.redisplayPreservingScroll({ kind: 'project', id: project.id });
					}));
				this.decorateProjectRow(order, 'list-ordered');
			}
			this.addRootSetting(body, project, 'manuscriptRoot', 'Manuscript root');
			const effectiveLore = new Setting(body)
				.setName('Effective lore root')
				.setDesc(record?.loreRoot ? `${record.loreRoot} (owned by ${record.name})` : 'The owning Series lore root needs attention.');
			this.decorateProjectRow(effectiveLore, 'folder');
			effectiveLore.settingEl.addClass('saga-readonly-row');
			const effectivePlanning = new Setting(body)
				.setName('Effective planning root')
				.setDesc(record?.planningRoot ? `${record.planningRoot} (owned by ${record.name})` : 'The owning Series has no Planning root configured.');
			this.decorateProjectRow(effectivePlanning, 'folder');
			effectivePlanning.settingEl.addClass('saga-readonly-row');
			this.addRootSetting(body, project, 'standalonePlanningRoot', 'Standalone Planning root for leaving Series');
			this.addPlanningCanvasSetting(body, project);
		} else {
			this.addRootSetting(body, project, 'manuscriptRoot', 'Manuscript root');
			this.addRootSetting(body, project, 'standaloneLoreRoot', 'Standalone lore root');
			this.addRootSetting(body, project, 'standalonePlanningRoot', 'Planning root');
			this.addPlanningCanvasSetting(body, project);
			const newSeries = new Setting(body)
				.setName('New series')
				.then(row => setSettingInfo(row, 'Creates an unconfigured series by default. Transferring this project’s standalone lore is an explicit optional conversion.'));
			newSeries.settingEl.addClass('saga-new-series-setting');
			this.decorateProjectRow(newSeries, 'library');
			newSeries.addButton(button => button.setButtonText('').setIcon('library').setTooltip('Create series').onClick(() => {
					new CreateSeriesFromProjectModal(this.app, this.plugin, project.id, seriesId => {
						this.expandedSeriesIds.add(seriesId);
						this.redisplayPreservingScroll({ kind: 'series', id: seriesId });
					}).open();
				}));
			body.createDiv('saga-project-settings-divider');
			const loreTypes = body.createDiv('saga-lore-type-settings');
			this.renderLoreTypes(loreTypes, { kind: 'project', id: project.id });
			const categories = body.createDiv('saga-lore-type-settings saga-timeline-category-settings');
			this.renderTimelineCategories(categories, { kind: 'project', id: project.id });
		}
		const calendars = body.createDiv('saga-lore-type-settings saga-timeline-category-settings saga-calendar-settings');
		this.mountCalendarPanel(calendars, () => renderCalendarSettings(calendars, this.calendarHost(), { kind: 'project', id: project.id }));
		// Shown only for a standalone project with a custom calendar besides Standard dates; refreshed in place.
		const projectConversions = body.createDiv('saga-lore-type-settings saga-timeline-category-settings saga-calendar-settings');
		this.mountCalendarPanel(projectConversions, () => renderCalendarConversions(projectConversions, this.calendarHost(), { kind: 'project', id: project.id }));
		const removeProject = new Setting(body)
			.setName('Remove project')
			.then(row => setSettingInfo(row, 'Removes only this configuration. Vault folders and files are left untouched.'));
		removeProject.settingEl.addClass('saga-destructive-setting');
		this.decorateProjectRow(removeProject, 'trash');
		removeProject.addButton(button => button.setWarning().setButtonText('').setIcon('trash').setTooltip('Remove project').onClick(async () => {
				// Removal discards the whole project configuration, so it always needs an explicit confirmation.
				const current = this.plugin.settings.projects.find(record => record.id === project.id) ?? project;
				const comments = this.plugin.comments.projectCommentCount(project.id);
				const reviews = this.plugin.revision.bookUseCount(project.id);
				const ownPasses = this.plugin.revision.passes({ projectId: project.id, seriesId: null }).project?.passes.length ?? 0;
				if (!await confirmAction(this.app, 'Remove project', `Remove “${current.name}” from Saga?`, 'Remove project', { destructive: true,
					detail: 'Saga forgets this book’s settings: its name, folder roots, registered Planning Canvas, Series membership, Lore types, Timeline categories and other project options.'
						+ (comments ? ` Its ${comments === 1 ? 'comment is' : `${comments} comments are`} deleted with it.` : '')
						+ (reviews || ownPasses ? ` Its ${[ownPasses ? (ownPasses === 1 ? 'revision pass' : `${ownPasses} revision passes`) : '', reviews ? (reviews === 1 ? 'recorded scene review' : `${reviews} recorded scene reviews`) : ''].filter(Boolean).join(' and ')} ${ownPasses + reviews === 1 ? 'is' : 'are'} deleted with it.` : '')
						+ (this.plugin.settings.activeProjectId === project.id ? ' It is the active project, so no project will be active afterwards.' : '')
						+ ' No vault folder or file is deleted. This cannot be undone; adding the book again means configuring it anew.' })) return;
				try {
					await this.plugin.removeProject(project.id);
					this.expandedProjectIds.delete(project.id);
				}
				catch (error) { new Notice(this.message(error, 'Could not remove project.')); }
				this.redisplayPreservingScroll();
			}));
		};
		card.addEventListener('toggle', () => {
			if (card.open) { this.expandedProjectIds.add(project.id); renderBody(); }
			else this.expandedProjectIds.delete(project.id);
		});
		if (card.open) renderBody();
	}

	/** Lore notes in the owner's Lore root whose `saga-type` is this type, compared without case. Read only on a removal click. */
	private loreTypeUseCount(owner: SettingsFocusTarget, loreType: string): number {
		const root = normalizeConfiguredRoot(owner.kind === 'project'
			? this.plugin.settings.projects.find(item => item.id === owner.id)?.standaloneLoreRoot
			: this.plugin.settings.series.find(item => item.id === owner.id)?.loreRoot);
		const folder = !root ? null : root === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(root);
		if (!(folder instanceof TFolder)) return 0;
		const key = loreType.toLocaleLowerCase();
		let count = 0;
		Vault.recurseChildren(folder, file => {
			if (file instanceof TFile && file.extension === 'md'
				&& loreTypeFromFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter)?.toLocaleLowerCase() === key) count++;
		});
		return count;
	}

	private renderLoreTypes(panel: HTMLElement, owner: SettingsFocusTarget): void {
		panel.empty();
		const record = owner.kind === 'project'
			? this.plugin.settings.projects.find(item => item.id === owner.id)
			: this.plugin.settings.series.find(item => item.id === owner.id);
		if (!record) return;
		const heading = new Setting(panel).setName('Lore types')
			.then(row => setSettingInfo(row, `Optional classifications for this ${owner.kind}. Removing one does not change existing lore notes.`));
		try { inspectTypeIdentities({ ...record, loreTypeIdentities: migrateTypeIdentities(record) }); }
		catch (error) { heading.setDesc(`Catalog needs repair: ${error instanceof Error ? error.message : 'Invalid identities.'} Preserved catalog data is in this plugin’s data.json; semantic writes are blocked.`); }
		heading.settingEl.addClass('saga-lore-type-heading');
		this.addSettingsRowIcon(heading, 'layers');
		const list = panel.createDiv('saga-lore-type-list');
		const properties = new Map(loreTypePropertiesFor(record.loreTypes, record.loreTypeProperties).map(entry => [entry.type, entry.property]));
		for (const loreType of record.loreTypes) {
			const item = list.createDiv('saga-lore-type-item');
			const property = properties.get(loreType);
			item.createSpan({ text: loreType, attr: { title: property ? `${loreType} · scene property ${property}` : loreType } });
			const configure = item.createEl('button', { cls: 'saga-lore-type-configure clickable-icon',
				attr: { type: 'button', title: `${loreType} settings`, 'aria-label': `Lore type settings for ${loreType}` } });
			setIcon(configure, 'settings');
			configure.addEventListener('click', () => { new LoreTypeSettingsModal(this.app, this.plugin, owner, loreType).open(); });
			const remove = item.createEl('button', { cls: 'saga-lore-type-remove clickable-icon',
				attr: { type: 'button', title: `Remove ${loreType}`, 'aria-label': `Remove lore type ${loreType}` } });
			setIcon(remove, 'x');
			remove.addEventListener('click', () => {
				void (async () => {
					// Only a type that notes carry needs a decision; an unused one is removed at once.
					const used = this.loreTypeUseCount(owner, loreType);
					if (used && !await confirmAction(this.app, 'Remove lore type', `“${loreType}” is the type of ${used} Lore note${used === 1 ? '' : 's'}. Remove it from this ${owner.kind}’s Lore types?`,
						'Remove lore type', { destructive: true, detail: `Those notes are not changed: they keep their type and you can still change it in Lore Details, but “${loreType}” is no longer offered as a choice. Its Lore type settings are removed with it.` })) return;
					try {
						const next = record.loreTypes.filter(value => value !== loreType);
						if (owner.kind === 'project') await this.plugin.updateProjectLoreTypes(owner.id, next);
						else await this.plugin.updateSeriesLoreTypes(owner.id, next);
						this.renderLoreTypes(panel, owner);
					} catch (error) { new Notice(this.message(error, 'Could not remove lore type.')); }
				})();
			});
		}
		let entered = '';
		const add = new Setting(panel).setName('Add lore type');
		add.settingEl.addClass('saga-lore-type-add');
		const submit = async () => {
			const value = entered.normalize('NFKC').trim().replace(/\s+/gu, ' ');
			if (!value) { new Notice('Lore type cannot be empty.'); return; }
			if (record.loreTypes.some(existing => existing.toLocaleLowerCase() === value.toLocaleLowerCase())) {
				new Notice('That lore type is already configured.'); return;
			}
			try {
				const next = [...record.loreTypes, value];
				if (owner.kind === 'project') await this.plugin.updateProjectLoreTypes(owner.id, next);
				else await this.plugin.updateSeriesLoreTypes(owner.id, next);
				this.renderLoreTypes(panel, owner);
			} catch (error) { new Notice(this.message(error, 'Could not add lore type.')); }
		};
		add.addText(text => {
			text.inputEl.autocomplete = 'off';
			text.setPlaceholder('Custom type').onChange(value => { entered = value; });
			text.inputEl.addEventListener('keydown', event => {
				if (event.key !== 'Enter') return;
				event.preventDefault(); void submit();
			});
		}).addButton(button => button.setButtonText('').setIcon('plus').setTooltip('Add lore type').onClick(submit));
	}

	/** Custom calendar sections: saves go through the plugin's queued settings methods. */
	private calendarHost(): CalendarSettingsHost {
		return {
			app: this.app,
			state: () => this.plugin.settings,
			updateCalendarConfiguration: (owner, configuration) => this.plugin.updateCalendarConfiguration(owner, configuration),
			removeCalendar: (owner: CalendarOwnerRef, calendarId) => this.plugin.removeCalendar(owner, calendarId),
			setProjectUsesSeriesCalendar: (projectId, use) => this.plugin.setProjectUsesSeriesCalendar(projectId, use),
			updateCalendarConversions: (owner, conversions) => owner.kind === 'project'
				? this.plugin.updateProjectCalendarConversions(owner.id, conversions) : this.plugin.updateSeriesCalendarConversions(owner.id, conversions),
			calendarRevisionUsage: (owner, ref) => this.plugin.calendarRevisionUsage(owner, ref),
			rowIcon: (setting, icon) => this.addSettingsRowIcon(setting, icon),
			refresh: () => this.refreshCalendarPanels(),
		};
	}

	private mountCalendarPanel(panel: HTMLElement, render: () => void): void {
		this.calendarPanels.add({ panel, render });
		render();
	}

	/**
	 * Re-renders every open calendar section in place: a calendar change can affect other cards (a Series shared
	 * calendar changes its members' rows), but never needs a Settings rebuild. Scroll position and the focused
	 * control (by its `data-calendar-focus` key) are kept.
	 */
	private refreshCalendarPanels(): void {
		const scrollContainer = this.containerEl.closest<HTMLElement>('.vertical-tab-content') ?? this.containerEl;
		const scrollTop = scrollContainer.scrollTop;
		const active = isDomInstance(activeDocument.activeElement, HTMLElement) ? activeDocument.activeElement.getAttribute('data-calendar-focus') : null;
		for (const entry of [...this.calendarPanels]) {
			if (!entry.panel.isConnected) { this.calendarPanels.delete(entry); continue; }
			entry.render();
		}
		scrollContainer.scrollTop = scrollTop;
		if (active) this.containerEl.querySelector<HTMLElement>(`[data-calendar-focus="${CSS.escape(active)}"]`)?.focus({ preventScroll: true });
	}

	/**
	 * The owner's Timeline category catalog: icon + name rows with edit and remove, then an add row. Events store
	 * each category's stable ID, so edits never touch event notes; removing a used category asks first.
	 */
	private renderTimelineCategories(panel: HTMLElement, owner: SettingsFocusTarget): void {
		panel.empty();
		const record = owner.kind === 'project'
			? this.plugin.settings.projects.find(item => item.id === owner.id)
			: this.plugin.settings.series.find(item => item.id === owner.id);
		if (!record) return;
		const rerender = () => this.renderTimelineCategories(panel, owner);
		const heading = new Setting(panel).setName('Timeline categories')
			.then(row => setSettingInfo(row, owner.kind === 'series' ? 'Shared by every project in this Series. Renaming or restyling never changes event notes.'
				: 'Event categories for this project. Renaming or restyling never changes event notes.'));
		heading.settingEl.addClass('saga-lore-type-heading');
		this.addSettingsRowIcon(heading, 'tags');
		const list = panel.createDiv('saga-lore-type-list');
		const categories = normalizeTimelineCategories(record.timelineCategories);
		for (const category of categories) {
			const item = list.createDiv('saga-lore-type-item saga-timeline-category-item');
			const label = item.createDiv({ cls: 'saga-timeline-category-label', attr: { title: category.color ? `${category.name} · ${category.color}` : category.name } });
			renderTimelineCategoryIcon(label, category);
			label.createSpan({ cls: 'saga-timeline-category-name', text: category.name });
			const edit = item.createEl('button', { cls: 'saga-lore-type-configure clickable-icon',
				attr: { type: 'button', title: `Edit ${category.name}`, 'aria-label': `Edit timeline category ${category.name}` } });
			setIcon(edit, 'pencil');
			edit.addEventListener('click', () => {
				new TimelineCategoryModal(this.app, 'edit', category, async input => {
					await this.plugin.editTimelineCategory(owner, category.id, input);
					rerender();
				}).open();
			});
			const remove = item.createEl('button', { cls: 'saga-lore-type-remove clickable-icon',
				attr: { type: 'button', title: `Remove ${category.name}`, 'aria-label': `Remove timeline category ${category.name}` } });
			setIcon(remove, 'x');
			remove.addEventListener('click', () => {
				const removeCategory = async () => { await this.plugin.removeTimelineCategory(owner, category.id); rerender(); };
				const used = this.plugin.timelineCategoryUsage(owner, category.id);
				if (used) { openTimelineCategoryDeleteModal(this.app, category.name, used, removeCategory); return; }
				removeCategory().catch(error => new Notice(this.message(error, 'Could not remove Timeline category.')));
			});
		}
		if (!categories.length) list.createEl('p', { cls: 'setting-item-description', text: 'No timeline categories.' });
		let entered = '';
		const add = new Setting(panel).setName('Add category');
		add.settingEl.addClass('saga-lore-type-add');
		const open = () => {
			new TimelineCategoryModal(this.app, 'create', { name: entered }, async input => {
				await this.plugin.addTimelineCategory(owner, input);
				rerender();
			}).open();
		};
		add.addText(text => {
			text.inputEl.autocomplete = 'off';
			text.setPlaceholder('Category name').onChange(value => { entered = value; });
			text.inputEl.addEventListener('keydown', event => {
				if (event.key !== 'Enter') return;
				event.preventDefault(); open();
			});
		}).addButton(button => button.setButtonText('').setIcon('plus').setTooltip('Add timeline category').onClick(open));
	}

	private addSeriesCard(container: HTMLElement, record: SagaSeries): void {
		const members = this.plugin.settings.projects.filter(project => project.seriesId === record.id);
		const card = container.createEl('details', { cls: 'saga-project-settings-card' });
		card.dataset.sagaSeriesId = record.id;
		card.open = this.expandedSeriesIds.has(record.id);
		const summary = card.createEl('summary', { cls: 'saga-project-settings-summary' });
		const nameLabel = summary.createSpan({ cls: 'saga-project-settings-name', text: record.name });
		const isActive = seriesContainsActiveProject(this.plugin.settings, record.id);
		summary.createSpan({
			cls: `saga-project-settings-state${isActive ? ' is-active' : record.needsAttention ? ' is-attention' : ''}`,
			text: isActive ? 'Active' : record.needsAttention ? 'Needs attention' : 'Ready',
		});
		let rendered = false;
		const renderBody = () => {
			if (rendered) return;
			rendered = true;
			const body = card.createDiv('saga-project-settings-body');
			let displayedName = record.name;
		const seriesName = new Setting(body).setName('Series name').addText(text => text.setValue(record.name).onChange(async value => {
			const name = value.trim();
			if (!name || name === displayedName) return;
			displayedName = name;
			nameLabel.setText(name);
			try { await this.plugin.updateSeries(record.id, { name }); }
			catch (error) { new Notice(this.message(error, 'Could not rename Series.')); this.redisplayPreservingScroll({ kind: 'series', id: record.id }); }
		}));
		this.decorateProjectRow(seriesName, 'pencil');
		this.addSeriesFolderSetting(body, record, 'loreRoot', 'Series lore root');
		this.addSeriesFolderSetting(body, record, 'planningRoot', 'Series Planning root');
		const membership = new Setting(body)
			.setName('Member projects')
			.setDesc(members.length ? members.map(project => project.name).join(', ') : 'No member projects.');
		membership.settingEl.addClass('saga-member-setting');
		this.decorateProjectRow(membership, 'user-plus');
		membership.addButton(button => button
			.setButtonText('')
			.setIcon('user-plus')
			.setDisabled(record.needsAttention)
			.setTooltip(record.needsAttention ? 'Configure a valid Series lore root before adding members.' : 'Add or reassign a project to this Series.')
			.onClick(() => {
				new AssignSeriesMemberModal(this.app, this.plugin, record.id, () => this.redisplayPreservingScroll({ kind: 'series', id: record.id })).open();
			}));
		const loreTypes = body.createDiv('saga-lore-type-settings');
		this.renderLoreTypes(loreTypes, { kind: 'series', id: record.id });
		const categories = body.createDiv('saga-lore-type-settings saga-timeline-category-settings');
		this.renderTimelineCategories(categories, { kind: 'series', id: record.id });
		const shared = body.createDiv('saga-lore-type-settings saga-timeline-category-settings saga-calendar-settings');
		this.mountCalendarPanel(shared, () => renderCalendarSettings(shared, this.calendarHost(), { kind: 'series', id: record.id }));
		const conversions = body.createDiv('saga-lore-type-settings saga-timeline-category-settings saga-calendar-settings');
		this.mountCalendarPanel(conversions, () => renderCalendarConversions(conversions, this.calendarHost(), { kind: 'series', id: record.id }));
		const removeSeries = new Setting(body)
			.setName('Remove series')
			.then(row => setSettingInfo(row, members.length ? 'Detach or reassign every member first.' : 'Removes configuration only. The lore folder and files remain untouched.'));
		removeSeries.settingEl.addClass('saga-destructive-setting');
		this.decorateProjectRow(removeSeries, 'trash');
		removeSeries.addButton(button => button.setWarning().setDisabled(members.length > 0).setButtonText('').setIcon('trash').setTooltip('Remove series').onClick(async () => {
				const current = this.plugin.settings.series.find(item => item.id === record.id) ?? record;
				if (!await confirmAction(this.app, 'Remove series', `Remove the Series “${current.name}” from Saga?`, 'Remove series', { destructive: true,
					detail: 'Saga forgets this Series’ settings: its name, Lore and Planning roots, Lore types, shared calendar and other Series options.'
						+ ' No vault folder or file is deleted. This cannot be undone; adding the Series again means configuring it anew.' })) return;
				try { await this.plugin.removeSeries(record.id); this.expandedSeriesIds.delete(record.id); }
				catch (error) { new Notice(this.message(error, 'Could not remove Series.')); }
				this.redisplayPreservingScroll();
			}));
		};
		card.addEventListener('toggle', () => {
			if (card.open) { this.expandedSeriesIds.add(record.id); renderBody(); }
			else this.expandedSeriesIds.delete(record.id);
		});
		if (card.open) renderBody();
	}

	private addSeriesFolderSetting(container: HTMLElement, record: SagaSeries, kind: SeriesFolderKind, name: string): void {
		const current = normalizeConfiguredRoot(record[kind]);
		const currentFile = current === '/' ? this.app.vault.getRoot() : current ? this.app.vault.getAbstractFileByPath(current) : null;
		const currentExists = currentFile instanceof TFolder;
		const setting = new Setting(container).setName(name);
		// A missing folder needs action, so it stays visible; the configured/unset state is behind the info icon.
		if (current && !currentExists) setting.setDesc(kind === 'planningRoot' ? `${current} is missing. Search for a replacement.`
			: `${current} is missing. Search for a replacement; Saga will not follow native renames automatically.`);
		else setSettingInfo(setting, current ? 'Configured folder.' : 'Not configured.');
		setting.settingEl.addClass('saga-root-setting');
		this.decorateProjectRow(setting, 'folder');
		addFolderPathInput(setting, this.app, current ?? '', async path => {
			try { await this.plugin.updateSeries(record.id, { [kind]: path }); }
			catch (error) { new Notice(this.message(error, 'That folder cannot be used.')); }
			this.redisplayPreservingScroll({ kind: 'series', id: record.id });
		}, this.folderSnapshot);
		setting.addExtraButton(button => button
			.setIcon('x')
			.setTooltip(`Clear ${name.toLocaleLowerCase()}`)
			.setDisabled(!current)
			.onClick(async () => {
				try { await this.plugin.updateSeries(record.id, { [kind]: undefined }); }
				catch (error) { new Notice(this.message(error, 'That folder cannot be used.')); }
				this.redisplayPreservingScroll({ kind: 'series', id: record.id });
			}));
		setting.addButton(button => button.setButtonText('').setIcon('folder-plus').setTooltip(`Create ${name.toLocaleLowerCase()}`).onClick(() => {
			new CreateSeriesFolderModal(this.app, this.plugin, record.id, kind, () => this.redisplayPreservingScroll({ kind: 'series', id: record.id })).open();
		}));
	}

	/**
	 * Optional cover: a small preview, then choose from the vault or import from the computer (either copies the
	 * image into `<project folder>/Images/`), and remove (clears the setting; the file stays). A missing or
	 * unsupported file shows as no cover.
	 */
	private addCoverImageSetting(container: HTMLElement, project: SagaProject): void {
		const scope = this.plugin.getEffectiveProjectFolder(project.id);
		const cover = this.plugin.getProjectCoverFile(project.id);
		const images = scope.projectFolder ? derivedProjectImagesFolder(scope.projectFolder) : null;
		const ready = scope.status === 'ready' && !!images;
		const setting = new Setting(container).setName('Cover image');
		setting.settingEl.addClass('saga-cover-setting');
		this.decorateProjectRow(setting, 'image');
		// The chosen path and problems stay visible; guidance for an optional, unset cover is behind the info icon.
		if (cover) setting.setDesc(cover.path);
		else if (project.coverImage) setting.setDesc(`${project.coverImage} is missing or not a supported image. Choose another or remove it.`);
		else if (ready) setSettingInfo(setting, `Optional. Copied into ${images}.`);
		else if (scope.status === 'unset') setSettingInfo(setting, 'Optional. Choose a Planning root first; covers are stored in the project folder.');
		else setting.setDesc(scope.message ?? 'The project folder is unavailable.');
		if (cover) {
			const preview = setting.controlEl.createEl('img', { cls: 'saga-cover-preview', attr: { src: this.app.vault.getResourcePath(cover), alt: `${project.name} cover`, draggable: 'false' } });
			// An unreadable image degrades to no preview rather than a broken-image icon.
			preview.addEventListener('error', () => preview.remove(), { once: true });
		}
		const done = () => this.redisplayPreservingScroll({ kind: 'project', id: project.id });
		const apply = (source: ProjectCoverSource) => {
			this.plugin.setProjectCoverImage(project.id, source)
				.catch(error => new Notice(this.message(error, 'Could not set the cover image.')))
				.finally(done);
		};
		setting.addButton(button => button.setButtonText('').setIcon('image').setDisabled(!ready)
			.setTooltip(cover ? 'Replace cover from vault' : 'Choose cover from vault')
			.onClick(() => new ProjectCoverModal(this.app, file => apply({ kind: 'vault', path: file.path })).open()));
		setting.addButton(button => button.setButtonText('').setIcon('upload').setDisabled(!ready)
			.setTooltip(cover ? 'Replace cover with an image file' : 'Import cover image file')
			.onClick(() => {
				const input = setting.controlEl.createEl('input', { attr: { type: 'file', accept: PROJECT_COVER_EXTENSIONS.map(extension => `.${extension}`).join(',') } });
				input.hide();
				input.addEventListener('change', () => {
					const file = input.files?.[0];
					input.remove();
					if (!file) return;
					if (file.size > LOCAL_IMAGE_MAX_BYTES) { new Notice(LOCAL_IMAGE_TOO_LARGE); return; }
					file.arrayBuffer().then(data => apply({ kind: 'data', name: file.name, data }))
						.catch(() => new Notice(`Could not read ${file.name}.`));
				}, { once: true });
				input.click();
			}));
		if (project.coverImage) {
			setting.addExtraButton(button => button.setIcon('x').setTooltip('Remove cover (keeps the image file)').onClick(() => {
				this.plugin.removeProjectCoverImage(project.id)
					.catch(error => new Notice(this.message(error, 'Could not remove the cover image.')))
					.finally(done);
			}));
		}
	}

	private addPlanningCanvasSetting(container: HTMLElement, project: SagaProject): void {
		const series = project.seriesId ? this.plugin.settings.series.find(record => record.id === project.seriesId) : undefined;
		const root = normalizeConfiguredRoot(series ? series.planningRoot : project.standalonePlanningRoot);
		const folder = root === '/' ? this.app.vault.getRoot() : root ? this.app.vault.getAbstractFileByPath(root) : null;
		const files = folder instanceof TFolder
			? this.vaultSnapshot.filter((file): file is TFile => file instanceof TFile && file.extension === 'canvas' && file.parent?.path === folder.path)
			: [];
		const registered = project.planningCanvas;
		const registeredFile = registered ? this.app.vault.getAbstractFileByPath(registered) : null;
		const validRegistration = registeredFile instanceof TFile && files.some(file => file.path === registeredFile.path);
		const description = !root ? 'Optional. Choose a Planning root first.'
			: !(folder instanceof TFolder) ? `${root} is missing. Choose a valid Planning root first.`
			: registered && !validRegistration ? `${registered} is missing or outside the effective Planning root.`
			: registered ? `Registered native Canvas: ${registered}`
			: 'Needs attention: choose an existing native Canvas, create one, or reselect the Planning root to finish automatic setup.';
		const setting = new Setting(container).setName('Primary planning canvas');
		// Only the optional, unset state is guidance; the registered path and problems stay visible.
		if (root) setting.setDesc(description);
		else setSettingInfo(setting, description);
		setting.settingEl.addClass('saga-canvas-setting');
		this.decorateProjectRow(setting, 'file');
		const options: Record<string, string> = { '': 'Not registered' };
		for (const file of files) options[file.path] = file.name;
		if (registered && !options[registered]) options[registered] = `${registered} (needs attention)`;
		setting.addDropdown(dropdown => dropdown.addOptions(options).setValue(registered ?? '').onChange(async value => {
			try { await this.plugin.registerPlanningCanvas(project.id, value || null); }
			catch (error) { new Notice(this.message(error, 'Could not register Planning Canvas.')); }
			this.redisplayPreservingScroll({ kind: 'project', id: project.id });
		}));
		setting.addButton(button => button.setButtonText('').setIcon('file-plus').setTooltip('Create planning canvas').setDisabled(!(folder instanceof TFolder)).onClick(() => {
			new CreatePlanningCanvasModal(this.app, this.plugin, project.id, project.name, () =>
				this.redisplayPreservingScroll({ kind: 'project', id: project.id })).open();
		}));
		if (validRegistration && registeredFile instanceof TFile) {
			setting.addExtraButton(button => button.setIcon('external-link').setTooltip('Open planning canvas').onClick(() => {
				void this.app.workspace.getLeaf(false).openFile(registeredFile);
			}));
		}
	}

	private addRootSetting(container: HTMLElement, project: SagaProject, kind: ProjectRootKind, name: string): void {
		const current = normalizeConfiguredRoot(project[kind]);
		const currentFile = current === '/' ? this.app.vault.getRoot() : current ? this.app.vault.getAbstractFileByPath(current) : null;
		const currentExists = currentFile instanceof TFolder;
		const setting = new Setting(container).setName(name);
		// A missing folder needs action, so it stays visible; the configured/unset state is behind the info icon.
		if (current && !currentExists) setting.setDesc(`${current} is missing. Search for a replacement; Saga will not recreate it automatically.`);
		else setSettingInfo(setting, current ? 'Configured folder.' : 'Not configured.');
		setting.settingEl.addClass('saga-root-setting');
		this.decorateProjectRow(setting, 'folder');
		addFolderPathInput(setting, this.app, current ?? '', async path => {
			try { await this.plugin.updateProject(project.id, { [kind]: path }); }
			catch (error) { new Notice(this.message(error, 'That root cannot be used.')); }
			this.redisplayPreservingScroll({ kind: 'project', id: project.id });
		}, this.folderSnapshot);
		setting.addExtraButton(button => button
			.setIcon('x')
			.setTooltip(`Clear ${name.toLocaleLowerCase()}`)
			.setDisabled(!current)
			.onClick(async () => {
				try { await this.plugin.updateProject(project.id, { [kind]: undefined }); }
				catch (error) { new Notice(this.message(error, 'That root cannot be used.')); }
				this.redisplayPreservingScroll({ kind: 'project', id: project.id });
			}));
		setting.addButton(button => button.setButtonText('').setIcon('folder-plus').setTooltip(`Create ${name.toLocaleLowerCase()}`).onClick(() => {
			new CreateProjectFolderModal(this.app, this.plugin, project.id, kind, () => this.redisplayPreservingScroll({ kind: 'project', id: project.id })).open();
		}));
	}

	/** Below Cover image, apart from the root rows: one text button opening the Scrivener import dialog. */
	private addScrivenerImportSetting(container: HTMLElement, project: SagaProject): void {
		const row = new Setting(container).setName('Import Scrivener project')
			.then(item => setSettingInfo(item, 'Review a Scrivener 3 manuscript, its comments and its Writing History before importing them into this book’s empty Manuscript root.'))
			.addButton(button => {
				button.setButtonText('Import…').onClick(async () => {
					try { const { openScrivenerImport } = await import('../scrivener/scrivener-import-modal'); openScrivenerImport(this.plugin, project.id); }
					catch (error) { new Notice(this.message(error, 'Could not open Scrivener import.')); }
				});
				button.buttonEl.addClass('saga-settings-text-button');
			});
		this.decorateProjectRow(row, 'book-open');
	}

	/**
	 * A Needs attention add-on inside the Automatic lore linking card, shown only while Obsidian shortens link paths:
	 * its native rename updates then drop the full paths of Lore links. It is a warning about Obsidian's vault-wide
	 * setting, not a project setting, and changes it only on the button (owner decision: suggest, never force).
	 */
	private addLinkFormatAttention(row: Setting, project: SagaProject): void {
		if (linkFormatState(this.app) !== 'shortened') return;
		row.settingEl.addClass('has-attention');
		const attention = row.settingEl.createDiv('saga-setting-attention');
		attention.createSpan({ cls: 'saga-setting-attention-label', text: 'Needs attention' });
		attention.createSpan({ cls: 'saga-setting-attention-message',
			text: 'Obsidian shortens link paths when it updates links after a rename, so Lore links lose their full paths.' });
		const button = attention.createEl('button', { cls: 'saga-setting-attention-action', text: 'Use full link paths',
			attr: { type: 'button', title: `Sets ${LINK_FORMAT_LOCATION}, which also applies to links Obsidian inserts. Saga keeps the visible wording of links either way.` } });
		button.addEventListener('click', () => {
			if (requestFullPathLinkFormat(this.app)) this.redisplayPreservingScroll({ kind: 'project', id: project.id });
		});
	}

	private message(error: unknown, fallback: string): string {
		return error instanceof Error ? error.message : fallback;
	}

	private addUrlTemplateSetting(
		name: string,
		key: 'dictionaryUrlTemplate' | 'thesaurusUrlTemplate',
		container: HTMLElement,
	): void {
		let input: HTMLInputElement | undefined;
		new Setting(container)
			.setName(name)
			.then(row => setSettingInfo(row, 'Enter a full HTTP or HTTPS URL. Use {query} where the selected word or phrase should appear.'))
			.addText(text => {
				input = text.inputEl;
				text.inputEl.addClass('saga-url-template');
				text.setValue(this.plugin.settings[key]).onChange(async value => {
					this.plugin.settings[key] = value.trim();
					await this.plugin.saveSettings();
				});
			})
			.addExtraButton(button => {
				button.setIcon('rotate-ccw').setTooltip('Reset to default').onClick(() => {
					const defaultValue = DEFAULT_SETTINGS[key];
					this.plugin.settings[key] = defaultValue;
					if (input) input.value = defaultValue;
					void this.plugin.saveSettings();
				});
			});
	}

	private addStatusSettings(container: HTMLElement): void {
		const group = this.createSettingsSection(container, SETTINGS_SECTIONS.statuses, 'database', 'saga-status-settings');
		const list = group.createDiv('scene-status-settings-list');
		for (const status of this.plugin.settings.statusDefinitions) {
			const row = list.createDiv('scene-status-setting-row');
			const name = row.createEl('input', { cls: 'scene-status-name-input', attr: { type: 'text', placeholder: 'Status name', 'aria-label': 'Status name' } });
			name.value = status.name;
			name.addEventListener('change', () => {
				status.name = name.value.trim() || 'Untitled status';
				this.persistStatuses();
			});
			const iconButton = row.createEl('button', { cls: 'scene-status-icon-picker clickable-icon', attr: { title: 'Choose status icon', 'aria-label': 'Choose status icon' } });
			setIcon(iconButton, status.icon);
			iconButton.addEventListener('click', () => new IconPickerModal(this.app, status.icon, async icon => {
				status.icon = icon;
				await this.plugin.saveStatusData();
				this.plugin.notifyStatusesChanged();
				iconButton.empty();
				setIcon(iconButton, icon);
			}).open());
			const color = row.createEl('input', { cls: 'scene-status-color-picker', attr: { type: 'color', title: 'Choose status color', 'aria-label': 'Choose status color' } });
			color.value = status.color || '#94a3b8';
			color.addEventListener('input', () => {
				status.color = color.value;
				this.persistStatuses();
			});
			const remove = row.createEl('button', { cls: 'scene-status-remove clickable-icon', attr: { title: 'Remove status', 'aria-label': 'Remove status' } });
			setIcon(remove, 'trash');
			remove.addEventListener('click', () => { void (async () => {
				// A status set on items is cleared from all of them, so that removal needs a confirmation; an unused one does not.
				const used = Object.values(this.plugin.settings.itemStatuses).filter(ids => ids.includes(status.id)).length;
				if (used && !await confirmAction(this.app, 'Remove status', `“${status.name}” is set on ${used} Binder item${used === 1 ? '' : 's'}. Remove the status?`,
					'Remove status', { destructive: true, detail: 'It is cleared from every item that has it, in all projects. No note or folder is changed. This cannot be undone.' })) return;
				if (!this.plugin.settings.statusDefinitions.some(item => item.id === status.id)) return;
				this.plugin.settings.statusDefinitions = this.plugin.settings.statusDefinitions.filter(item => item.id !== status.id);
				for (const [path, statusIds] of Object.entries(this.plugin.settings.itemStatuses)) {
					const remaining = statusIds.filter(id => id !== status.id);
					if (remaining.length) this.plugin.settings.itemStatuses[path] = remaining;
					else delete this.plugin.settings.itemStatuses[path];
				}
				this.persistStatuses(() => this.refreshStatusSettings());
			})(); });
		}
		const addStatus = new Setting(group);
		addStatus.settingEl.addClass('saga-status-add-setting');
		addStatus.addButton(button => {
			button.setIcon('plus');
			button.buttonEl.createSpan({ text: 'Add status' });
			button.onClick(async () => {
				this.plugin.settings.statusDefinitions.push({ id: `status-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: 'New status', icon: 'tag', color: '#94a3b8' });
				await this.plugin.saveStatusData();
				this.plugin.notifyStatusesChanged();
				this.refreshStatusSettings();
			});
		});
	}

	private refreshStatusSettings(): void {
		this.redisplayPreservingScroll();
	}

	/** DOM listeners cannot await; status edits save, then notify (and optionally refresh) in order. */
	private persistStatuses(after?: () => void): void {
		void this.plugin.saveStatusData().then(() => {
			this.plugin.notifyStatusesChanged();
			after?.();
		});
	}

	/** A Pacing threshold in words: a whole number in range is saved; other input is refused beside the field and the saved value is kept. */
	private addTextSetting(name: string, key: SettingKeyOf<number>, container: HTMLElement) {
		const { min, max } = PACING_WORD_RANGE;
		const setting = new Setting(container).setName(name);
		setting.addText(text => text
			.setValue(String(this.plugin.settings[key]))
			.onChange(async (val) => {
				const num = settingWholeNumber(val, min, max);
				if (num === null) {
					showSettingRefusal(setting, text.inputEl, `Enter a whole number from ${min.toLocaleString()} to ${max.toLocaleString()}. ${this.plugin.settings[key].toLocaleString()} is kept.`);
					return;
				}
				showSettingRefusal(setting, text.inputEl, null);
				this.plugin.settings[key] = num;
				await this.plugin.saveSettings();
			}));
	}

	/**
	 * Editorial and Echo Finder options: optional whole numbers; empty input restores the default. Other input is
	 * refused beside the field and the saved value (or default) is kept.
	 */
	private addEditorialNumberSettings(container: HTMLElement) {
		for (const key of Object.keys(EDITORIAL_NUMBER_SETTINGS) as EditorialNumberSetting[]) this.addEditorialNumberSetting(key, container);
	}

	private addEditorialNumberSetting(key: EditorialNumberSetting, container: HTMLElement) {
		const { name, desc, fallback, min, max } = EDITORIAL_NUMBER_SETTINGS[key];
		const setting = new Setting(container).setName(name).then(row => setSettingInfo(row, `${desc} Default ${fallback}.`));
		setting.addText(text => text
			.setPlaceholder(String(fallback))
			.setValue(this.plugin.settings[key] === undefined ? '' : String(this.plugin.settings[key]))
			.onChange(async (val) => {
				const trimmed = val.trim();
				if (!trimmed) { showSettingRefusal(setting, text.inputEl, null); delete this.plugin.settings[key]; await this.plugin.saveSettings(); return; }
				const num = settingWholeNumber(trimmed, min, max);
				if (num === null) {
					const saved = this.plugin.settings[key];
					showSettingRefusal(setting, text.inputEl, `Enter a whole number from ${min.toLocaleString()} to ${max.toLocaleString()}, or leave it empty for the default. ${saved === undefined ? `The default ${fallback.toLocaleString()}` : saved.toLocaleString()} is kept.`);
					return;
				}
				showSettingRefusal(setting, text.inputEl, null);
				this.plugin.settings[key] = num;
				await this.plugin.saveSettings();
			}));
	}

	private addTextAreaSetting(name: string, key: SettingKeyOf<string[]>, container: HTMLElement, description: string) {
		new Setting(container).setName(name).then(row => setSettingInfo(row, description)).addTextArea(text => text
			.setValue(this.plugin.settings[key].join(', '))
			.onChange(async (val) => {
				this.plugin.settings[key] = val.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
				await this.plugin.saveSettings();
			}));
	}
}

/** Shows (or, with null, clears) why typed input was not saved, as the row's visible description beside the field. */
function showSettingRefusal(setting: Setting, input: HTMLInputElement, message: string | null): void {
	setting.setDesc(message ?? '');
	setting.descEl.toggleClass('saga-setting-refusal', !!message);
	if (message) input.setAttribute('aria-invalid', 'true');
	else input.removeAttribute('aria-invalid');
}

function addTemplatePathInput(setting: Setting, app: App, value: string,
	onPick: (path: string) => void, templates: readonly TFile[]): void {
	setting.addText(text => {
		text.setValue(value).setPlaceholder('Search templates…');
		text.inputEl.addClass('saga-folder-path-input');
		new TemplatePathSuggest(app, text.inputEl, value, templates, onPick);
	});
}

class TemplatePathSuggest extends AbstractInputSuggest<TFile> {
	private committedValue: string;

	constructor(app: App, input: HTMLInputElement, value: string, private templates: readonly TFile[],
		private onPick: (path: string) => void) {
		super(app, input);
		this.committedValue = value;
		input.addEventListener('blur', () => {
			input.ownerDocument.defaultView?.setTimeout(() => {
				if (input.isConnected) this.setValue(this.committedValue);
			}, 0);
		});
	}

	protected getSuggestions(query: string): TFile[] {
		const normalized = query.trim();
		if (!normalized) return [...this.templates];
		const search = prepareFuzzySearch(normalized);
		return this.templates.filter(template => search(template.path));
	}

	renderSuggestion(template: TFile, el: HTMLElement): void { el.setText(template.path); }

	selectSuggestion(template: TFile): void {
		this.committedValue = template.path;
		this.setValue(template.path);
		this.close();
		this.onPick(template.path);
	}
}

/** Pick a vault image for a project cover; the choice is then copied into the project's `Images/`. */
class ProjectCoverModal extends FuzzySuggestModal<TFile> {
	private files: TFile[];

	constructor(app: App, private onChoose: (file: TFile) => void) {
		super(app);
		this.files = projectCoverCandidates(app);
		this.setPlaceholder('Search images…');
		this.emptyStateText = this.files.length ? 'No matching image found.' : `No ${PROJECT_COVER_FORMATS} images in this vault.`;
	}

	getItems(): TFile[] { return this.files; }
	getItemText(file: TFile): string { return file.path; }
	onChooseItem(file: TFile): void { this.onChoose(file); }
}

class AssignSeriesMemberModal extends FuzzySuggestModal<SagaProject> {
	private projects: SagaProject[];

	constructor(
		app: App,
		private plugin: SagaPlugin,
		private seriesId: string,
		private onChanged: () => void,
	) {
		super(app);
		this.projects = plugin.settings.projects.filter(project => project.seriesId !== seriesId);
		this.setTitle('Add project to series');
		this.setPlaceholder(this.projects.length ? 'Search projects…' : 'Every project already belongs to this Series');
		this.emptyStateText = this.projects.length ? 'No matching project found.' : 'Every project already belongs to this Series.';
	}

	getItems(): SagaProject[] { return this.projects; }
	getItemText(project: SagaProject): string {
		if (!project.seriesId) return `${project.name} — Standalone`;
		const currentSeries = this.plugin.settings.series.find(record => record.id === project.seriesId);
		return `${project.name} — ${currentSeries?.name ?? 'Missing Series'}`;
	}

	onChooseItem(project: SagaProject): void {
		void this.plugin.joinProjectSeries(project.id, this.seriesId)
			.then(() => this.onChanged())
			.catch(error => new Notice(error instanceof Error ? error.message : 'Could not change Series membership.'));
	}
}

class CreateProjectFolderModal extends Modal {
	private folderName = '';
	private parentPath = '/';
	constructor(
		app: App,
		private plugin: SagaPlugin,
		private projectId: string,
		private kind: ProjectRootKind,
		private onCreated: () => void,
	) { super(app); }

	onOpen(): void {
		this.titleEl.setText(this.kind === 'manuscriptRoot' ? 'Create manuscript folder'
			: this.kind === 'standaloneLoreRoot' ? 'Create standalone lore folder'
			: 'Create Planning folder');
		new Setting(this.contentEl).setName('Folder name').addText(text => text.setPlaceholder('Folder name').onChange(value => { this.folderName = value; }));
		const location = new Setting(this.contentEl).setName('Location').setDesc(displayFolderPath(this.parentPath));
		addFolderPathInput(location, this.app, this.parentPath, async path => {
			this.parentPath = path;
			location.setDesc(displayFolderPath(path));
		});
		new Setting(this.contentEl)
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => button.setCta().setButtonText('Create folder').onClick(async () => {
				button.setDisabled(true);
				try {
					await this.plugin.createProjectFolder(this.projectId, this.kind, this.parentPath, this.folderName);
					this.close();
					this.onCreated();
				} catch (error) {
					new Notice(error instanceof Error ? error.message : 'Could not create folder.');
					button.setDisabled(false);
				}
			}));
	}

	onClose(): void { this.contentEl.empty(); }
}

class CreateSeriesFolderModal extends Modal {
	private folderName = '';
	private parentPath = '/';
	constructor(app: App, private plugin: SagaPlugin, private seriesId: string, private kind: SeriesFolderKind, private onCreated: () => void) { super(app); }
	onOpen(): void {
		this.titleEl.setText(this.kind === 'loreRoot' ? 'Create series lore folder'
			: 'Create Series Planning folder');
		new Setting(this.contentEl).setName('Folder name').addText(text => text.setPlaceholder('Folder name').onChange(value => { this.folderName = value; }));
		const location = new Setting(this.contentEl).setName('Location').setDesc(displayFolderPath(this.parentPath));
		addFolderPathInput(location, this.app, this.parentPath, async path => {
			this.parentPath = path;
			location.setDesc(displayFolderPath(path));
		});
		new Setting(this.contentEl)
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => button.setCta().setButtonText('Create folder').onClick(async () => {
				button.setDisabled(true);
				try { await this.plugin.createSeriesFolder(this.seriesId, this.kind, this.parentPath, this.folderName); this.close(); this.onCreated(); }
				catch (error) { new Notice(error instanceof Error ? error.message : 'Could not create folder.'); button.setDisabled(false); }
			}));
	}
	onClose(): void { this.contentEl.empty(); }
}

class CreatePlanningCanvasModal extends Modal {
	private name: string;
	constructor(app: App, private plugin: SagaPlugin, private projectId: string, projectName: string,
		private onCreated: () => void) {
		super(app);
		this.name = projectName;
	}
	onOpen(): void {
		this.titleEl.setText('Create planning canvas');
		this.contentEl.createEl('p', { text: 'Creates a native .canvas file directly in the effective planning root and registers it for this project.' });
		new Setting(this.contentEl).setName('Canvas name').addText(text => text.setValue(this.name).onChange(value => { this.name = value; }));
		new Setting(this.contentEl)
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => button.setCta().setButtonText('Create canvas').onClick(async () => {
				button.setDisabled(true);
				try {
					await this.plugin.createPlanningCanvas(this.projectId, this.name);
					this.close();
					this.onCreated();
				} catch (error) {
					new Notice(error instanceof Error ? error.message : 'Could not create Planning Canvas.');
					button.setDisabled(false);
				}
			}));
	}
	onClose(): void { this.contentEl.empty(); }
}

class CreateSeriesFromProjectModal extends Modal {
	private name = '';
	private transferStandaloneLore = false;
	constructor(app: App, private plugin: SagaPlugin, private projectId: string, private onCreated: (seriesId: string) => void) { super(app); }
	onOpen(): void {
		this.titleEl.setText('Create series');
		this.contentEl.createEl('p', { text: 'The new series starts with no lore folder and does not change this project unless you explicitly transfer its standalone lore.' });
		new Setting(this.contentEl).setName('Series name').addText(text => text.setPlaceholder('Series name').onChange(value => { this.name = value; }));
		new Setting(this.contentEl)
			.setName('Transfer standalone lore')
			.setDesc('Optional: preflight every Markdown note, initialize only missing saga-books properties, use that folder as series lore, and make this project a member. The folder itself will not move.')
			.addToggle(toggle => toggle.setValue(false).onChange(value => { this.transferStandaloneLore = value; }));
		new Setting(this.contentEl)
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => button.setCta().setButtonText('Create series').onClick(async () => {
				button.setDisabled(true);
				const existingIds = new Set(this.plugin.settings.series.map(record => record.id));
				try {
					if (this.transferStandaloneLore) await this.plugin.createSeriesFromProject(this.projectId, this.name);
					else await this.plugin.createSeries(this.name);
					const created = this.plugin.settings.series.find(record => !existingIds.has(record.id));
					if (!created) throw new Error('The Series was created, but its new record could not be selected.');
					this.close();
					this.onCreated(created.id);
				}
				catch (error) { new Notice(error instanceof Error ? error.message : 'Could not create Series.'); button.setDisabled(false); }
			}));
	}
	onClose(): void { this.contentEl.empty(); }
}

class LeaveSeriesModal extends Modal {
	private existingRoot = '';
	private folderName = '';
	private parentPath = '/';
	constructor(app: App, private plugin: SagaPlugin, private projectId: string, private onChanged: () => void) { super(app); }
	onOpen(): void {
		this.titleEl.setText('Leave series');
		this.contentEl.createEl('p', { text: 'Choose an existing standalone lore folder or create a new one. Series lore content will not be copied or moved. If this project has a registered planning canvas, first choose its standalone planning root on the project card; Saga will move only that canvas when leaving.' });
		const existing = new Setting(this.contentEl).setName('Existing folder').setDesc('Not selected; create a new folder below.');
		addFolderPathInput(existing, this.app, '', async path => {
			this.existingRoot = path;
			existing.setDesc(displayFolderPath(path));
		});
		existing.addExtraButton(button => button.setIcon('x').setTooltip('Create a new folder instead').onClick(() => {
			this.existingRoot = '';
			const input = existing.controlEl.querySelector<HTMLInputElement>('.saga-folder-path-input');
			if (input) input.value = '';
			existing.setDesc('Not selected; create a new folder below.');
		}));
		new Setting(this.contentEl).setName('New folder name').addText(text => text.setPlaceholder('Used when no existing folder is selected').onChange(value => { this.folderName = value; }));
		const location = new Setting(this.contentEl).setName('New folder location').setDesc(displayFolderPath(this.parentPath));
		addFolderPathInput(location, this.app, this.parentPath, async path => {
			this.parentPath = path;
			location.setDesc(displayFolderPath(path));
		});
		new Setting(this.contentEl)
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => button.setCta().setButtonText('Leave series').onClick(async () => {
				button.setDisabled(true);
				try {
					if (this.existingRoot) await this.plugin.leaveProjectSeries(this.projectId, this.existingRoot);
					else await this.plugin.createStandaloneFolderAndLeaveSeries(this.projectId, this.parentPath, this.folderName);
					this.close();
					this.onChanged();
				} catch (error) {
					new Notice(error instanceof Error ? error.message : 'Could not leave Series.');
					button.setDisabled(false);
				}
			}));
	}
	onClose(): void { this.contentEl.empty(); }
}
