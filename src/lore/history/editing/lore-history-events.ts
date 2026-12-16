import { TFile, TFolder } from 'obsidian';
import type SagaPlugin from '../../../main';
import { configuredPathContains } from '../../../core/projects';
import { resolveHistoryOwner, type HistoryOwnerScope } from '../storage/lore-history-owner';
import { acquireHistoryChronology } from '../lore-history-chronology';
import { HISTORY_EVENT_PROPERTY, HISTORY_PROPERTY, newHistoryId, parseHistory, requireHistory, type HistoryAnchor } from '../lore-history-model';
import { buildHistoryAssociation, inspectHistoryAssociation, type HistoryEventWrite } from '../storage/lore-history-storage';
import { prepareEventHistoryState } from './lore-history-operations';
import { readObsidianPropertyTypes } from '../../types/lore-property-types';
import { buildSceneIdEdit, inspectSceneId, newSceneId } from '../../../planning/scenes/planning-scene-identity';
import { filterPlotLoreCandidates } from '../../../planning/plot-panel-model';
import { isManuscriptInvocation, prepareTimelineEvent, provisionTimelineEventBases, timelineEventSceneCurrent, type PreparedTimelineEvent, type TimelineEventSource, type TimelineEventValues, type TimelineEventCurrent, type TimelineEventCreateOptions } from '../../../timeline/events/timeline-event';
import { readTimelineEventNote, timelineEventCharacters, timelineEventValue } from '../../../timeline/events/timeline-event-edit';
import { parseTimelineLink } from '../../../timeline/timeline-view-model';
import type { FullDocumentSnapshot } from '../../linking/lore-link-documents';
import type { HistoryJournal, HistoryParticipant } from '../storage/lore-history-transaction';

export function eventHistoryOwner(plugin: SagaPlugin): HistoryOwnerScope {
	return resolveHistoryOwner(plugin.settings, plugin.settings.activeProjectId, path => { const entry = path === '/' ? plugin.app.vault.getRoot() : plugin.app.vault.getAbstractFileByPath(path); return entry instanceof TFolder ? 'folder' : entry instanceof TFile ? 'file' : 'missing'; });
}

/** The same effective-index/type authority as Timeline's participant selectors. */
export function eventHistoryChoices(plugin: SagaPlugin, characters: readonly string[], location: string): { path: string; title: string }[] {
	const notes = plugin.loreIndex.all(), catalog = plugin.getActiveLoreCatalog?.();
	const eligibleCharacters = new Map(filterPlotLoreCandidates(notes, 'character', catalog).map(note => [note.path, note]));
	const eligibleLocations = new Map(filterPlotLoreCandidates(notes, 'location', catalog).map(note => [note.path, note]));
	return [...new Set([...characters, ...(location ? [location] : [])])].flatMap(path => {
		const note = characters.includes(path) ? eligibleCharacters.get(path) : eligibleLocations.get(path);
		return note ? [{ path, title: note.title }] : [];
	});
}

export function eventLinkedLore(plugin: SagaPlugin, path: string, source: string): { characters: string[]; location: string; scene: string } {
	const note = readTimelineEventNote(source);
	const resolve = (value: unknown): string => { if (value === null || value === undefined || value === '') return ''; requireHistory(typeof value === 'string', 'Event links need repair.'); const link = parseTimelineLink(value); const file = link && plugin.app.metadataCache.getFirstLinkpathDest(link.target, path); requireHistory(file instanceof TFile, 'An Event participant or Scene link is unresolved.'); return file.path; };
	return { characters: timelineEventCharacters(note.values).map(resolve), location: resolve(timelineEventValue(note.values, 'location')), scene: resolve(timelineEventValue(note.values, 'scene')) };
}

export type EventHistoryRequest = { kind: 'create'; invocation: TimelineEventSource; values: TimelineEventValues; timeline: TimelineEventCurrent; options: TimelineEventCreateOptions }
	| { kind: 'existing'; file: TFile; projectId: string; source: string };
export interface EventHistoryDraft { readonly operationId: string; commit(): Promise<TFile>; }

export interface JointEventPreparation {
	creation: PreparedTimelineEvent; ownedPaths: string[]; operationId: string; eventId: string;
	compose: (journal: HistoryJournal, guard: () => boolean) => Promise<void>;
	receipt(): Promise<boolean>;
}
/** Prepare once; retries inspect the recorded operation rather than creating new IDs. */
export async function prepareEventLoreStates(plugin: SagaPlugin, request: EventHistoryRequest, selected: readonly string[], current: () => boolean, joint?: JointEventPreparation): Promise<EventHistoryDraft> {
	const { app } = plugin, owner = eventHistoryOwner(plugin), operationId = joint?.operationId ?? newHistoryId('operation');
	const config = JSON.stringify([plugin.settings.activeProjectId, plugin.settings.projects, plugin.settings.series]);
	const projectId = request.kind === 'create' ? request.invocation.projectId : request.projectId;
	const authority = () => current() && config === JSON.stringify([plugin.settings.activeProjectId, plugin.settings.projects, plugin.settings.series]) && plugin.getActiveProject()?.id === projectId;
	requireHistory(authority(), 'Switch to this Event’s project before creating Lore states.');
	await plugin.loreIndex.whenIdle(); await plugin.loreHistory.transactions.assertAvailable(owner.folder, owner);
	const creation = request.kind === 'create' ? joint?.creation ?? await prepareTimelineEvent(app, request.invocation, request.values, request.timeline) : null;
	const path = creation?.path ?? (request.kind === 'existing' ? request.file.path : '');
	const documents = plugin.loreLinker.documents;
	const flush = async (file: TFile) => { let snapshot = await documents.snapshot(file); if (snapshot.scene) { await snapshot.scene.flush(); requireHistory(!snapshot.scene.hasUnsavedChanges, 'Scene remains unsaved.'); } else await plugin.lorePreparation.captureForHistory(file, authority, false); snapshot = await documents.snapshot(file); requireHistory(snapshot.content === snapshot.stored && authority(), 'Event/Scene buffers changed while saving.'); return snapshot; };
	const eventSnapshot = request.kind === 'existing' ? await flush(request.file) : null;
	if (request.kind === 'existing') requireHistory(eventSnapshot?.content === request.source, 'The Event changed. Review its linked Lore again.');
	const source = creation?.content ?? eventSnapshot!.content;
	const links = request.kind === 'create' ? { characters: request.values.characters, location: request.values.location, scene: request.values.scene } : eventLinkedLore(plugin, path, source);
	const linked = [...new Set([...links.characters, ...(links.location ? [links.location] : [])])].map(path => {
		const file = app.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile, 'Linked Lore disappeared.');
		const note = plugin.loreIndex.get(path);
		return { path, file, metadata: JSON.stringify([note?.loreType, note?.applicability]) };
	});
	const linksCurrent = () => linked.every(entry => { const note = plugin.loreIndex.get(entry.path); return app.vault.getAbstractFileByPath(entry.path) === entry.file && JSON.stringify([note?.loreType, note?.applicability]) === entry.metadata; });
	const paths = [...new Set(selected)].sort();
	const eligible = eventHistoryChoices(plugin, links.characters, links.location);
	requireHistory(paths.length > 0 && paths.every(path => eligible.some(note => note.path === path)), 'Choose selected eligible Character/Location Lore notes.');
	const catalog = plugin.getActiveLoreCatalog(); requireHistory(catalog, 'Lore catalog unavailable.');
	const registry = await readObsidianPropertyTypes(app), registryKey = JSON.stringify([...registry].sort());
	const eventId = joint?.eventId ?? inspectHistoryAssociation(source, HISTORY_EVENT_PROPERTY) ?? newHistoryId('event');
	const after = buildHistoryAssociation(source, eventId, HISTORY_EVENT_PROPERTY)?.content ?? source;
	const anchor: Extract<HistoryAnchor, { kind: 'event' }> = { kind: 'event', projectId, eventId, pathHint: path, side: 'after' };
	let sceneSnapshot: FullDocumentSnapshot | null = null, sceneAfter = '', sceneId = '';
	if (links.scene) {
		const scene = app.vault.getAbstractFileByPath(links.scene); requireHistory(scene instanceof TFile, 'Invoking Scene disappeared.'); sceneSnapshot = await flush(scene);
		const identity = inspectSceneId(sceneSnapshot.content); requireHistory(identity.kind !== 'malformed', 'Scene identity needs repair.');
		sceneId = identity.id ?? newSceneId(); sceneAfter = buildSceneIdEdit(sceneSnapshot.content, sceneId)?.content ?? sceneSnapshot.content;
	}
	// Only the manuscript entry has a highlighted selection; a Timeline's New event has none to guard.
	const invoking = request.kind === 'create' && isManuscriptInvocation(request.invocation) ? request.invocation : null;
	const selection = invoking ? invoking.selectionTarget.read() : null;
	if (invoking) requireHistory(selection?.text === invoking.selection, 'The highlighted manuscript text changed. Reopen Add timeline event.');
	const captures = [];
	for (const path of paths) {
		const file = app.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile, 'Selected Lore disappeared.');
		const capture = await plugin.lorePreparation.captureForHistory(file, authority, false);
		captures.push({ file, path, capture });
	}
	// Native flushes can advance storage epochs. Acquire every companion proof
	// only after all captures are flushed and the effective index has settled.
	await plugin.loreIndex.whenIdle();
	const writes: HistoryEventWrite[] = [];
	for (const { file, path, capture } of captures) {
		const id = inspectHistoryAssociation(capture.content), snapshot = id ? await plugin.loreHistory.read(owner, id) : null;
		const proposal = await prepareEventHistoryState({ owner, path, source: capture.content, document: snapshot?.document ?? null,
			chronology: { owner, projects: [], events: [] }, catalog, registry, operationId, now: new Date().toISOString() }, anchor);
		requireHistory(capture.valid() && authority(), 'Lore changed while preparing Event states.');
		writes.push({ file, source: capture.content, snapshot, proposal, current: capture.valid });
	}
	let inFlight: Promise<TFile> | null = null;
	return { operationId, commit: () => {
		if (inFlight) return inFlight;
		inFlight = (async () => {
			const record = (await plugin.loreHistory.transactions.records(owner.folder, owner)).find(entry => entry.record.operationId === operationId)?.record;
			if (record || await joint?.receipt()) { requireHistory(!record || 'receipt' in record && record.status === 'committed', 'This Event operation has retained recovery or rollback. Use Repair before reopening the action.'); const file = app.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile && inspectHistoryAssociation(await app.vault.read(file), HISTORY_EVENT_PROPERTY) === eventId, 'Committed Event is missing or changed; inspect retained history.'); return file; }
			let changed = false;
			const temporary = path.slice(0, path.lastIndexOf('/') + 1) + '__saga_timeline_event_pending_' + operationId + '.tmp';
			const owned = new Set([...joint?.ownedPaths ?? [], ...writes.map(write => write.file.path), ...writes.map(write => owner.folder + '/' + write.proposal.document.historyId + '.json'), path, temporary, ...(sceneSnapshot ? [sceneSnapshot.path] : [])]);
			const relevant = (entry: { path: string }, old?: string) => {
				if (owned.has(entry.path) && (!old || old === temporary && entry.path === path)) return;
				const projects = plugin.settings.projects.filter(project => owner.kind === 'project' ? project.id === owner.id : project.seriesId === owner.id);
				if ([entry.path, old].some(path => path && projects.some(project => !!project.manuscriptRoot && configuredPathContains(project.manuscriptRoot, path) || !!plugin.getEffectiveTimelineScope(project.id).folder && configuredPathContains(plugin.getEffectiveTimelineScope(project.id).folder!, path)))) changed = true;
			};
			// MetadataCache.changed supplies full note content as its second argument;
			// only Vault.rename supplies an old path. Keep that payload out of the
			// rename guard so indexing our exact Event/Scene writes cannot stale them.
			const changedFile = (entry: { path: string }) => relevant(entry);
			const refs = [app.vault.on('create', changedFile), app.vault.on('modify', changedFile), app.vault.on('delete', changedFile), app.vault.on('rename', relevant)];
			const metadata = app.metadataCache.on('changed', changedFile), editor = app.workspace.on('editor-change', (_editor, view) => { if (view.file) changedFile(view.file); });
			const guard = () => authority() && linksCurrent() && !changed;
			try {
				const chronology = await acquireHistoryChronology(app, plugin, owner, async sourcePath => { const file = app.vault.getAbstractFileByPath(sourcePath); requireHistory(file instanceof TFile, 'Chronology source disappeared.'); return (await documents.snapshot(file)).content; }, guard);
				const project = chronology.projects.find(project => project.id === projectId); requireHistory(project, 'Event chronology project disappeared.');
				requireHistory(!project.eventIds.has(eventId) || project.eventIds.get(eventId) === path, 'Copied Event identity needs repair.');
				if (sceneSnapshot) requireHistory(project.manuscript.sceneIndex.has(sceneSnapshot.path) && (!project.sceneIds.has(sceneId) || project.sceneIds.get(sceneId) === sceneSnapshot.path) && await documents.validate(sceneSnapshot, guard), 'Scene identity or manuscript context changed.');
				if (eventSnapshot) requireHistory(await documents.validate(eventSnapshot, guard), 'Event changed before application.');
				if (request.kind === 'create') {
					if (invoking) { const now = invoking.selectionTarget.read(); requireHistory(JSON.stringify(now) === JSON.stringify(selection), 'The highlighted manuscript selection changed.'); }
					requireHistory(timelineEventSceneCurrent(app, request.invocation, request.values, request.timeline().manuscriptRoot), 'Invoking Scene/Chapter changed. Reopen Add timeline event.');
					creation!.validate();
				}
				requireHistory(registryKey === JSON.stringify([...(await readObsidianPropertyTypes(app))].sort()) && guard(), 'Property types or Event authority changed.');
				const extra: HistoryParticipant[] = [];
				if (sceneSnapshot) extra.push({ kind: 'file', role: 'scene', path: sceneSnapshot.path, before: sceneSnapshot.stored, nativeBefore: sceneSnapshot.content, after: sceneAfter, identity: sceneId, attempted: false, outcome: 'unobserved' });
				extra.push({ kind: 'file', role: 'event', path, before: eventSnapshot?.stored ?? null, nativeBefore: eventSnapshot?.content ?? null, after, identity: eventId, attempted: false, outcome: 'unobserved', ...(creation ? { temporaryPath: path.slice(0, path.lastIndexOf('/') + 1) + '__saga_timeline_event_pending_' + operationId + '.tmp' } : {}) });
				await plugin.loreHistory.writeEvent(owner, operationId, eventId, writes, extra, guard, creation ? async (p, publicationGuard) => { await creation.publish(p.after, p.temporaryPath, publicationGuard); } : undefined, joint?.compose);
				const file = app.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile, 'Committed Event is unavailable. Inspect Repair.');
				if (request.kind === 'create') await provisionTimelineEventBases(app, request.timeline, request.options);
				return file;
			} finally { for (const ref of refs) app.vault.offref(ref); app.metadataCache.offref(metadata); app.workspace.offref(editor); }
		})().finally(() => { inFlight = null; }); return inFlight;
	} };
}

/** Recovery grants only exact owner Lore pairs and this project's Event/Scene metadata. Identity edits are recomputed
 * unchecked, as a journal written before the frontmatter parse-back check holds them. */
export function authorizeEventHistoryRecovery(plugin: SagaPlugin, owner: HistoryOwnerScope, journal: HistoryJournal): boolean {
	if (journal.action !== 'event-states' || !journal.eventId) return false;
	const events = journal.participants.filter(p => p.kind === 'file' && p.role === 'event');
	if (events.length !== 1 || events[0]!.kind !== 'file') return false;
	const event = events[0]!;
	const project = plugin.settings.projects.find(project => (owner.kind === 'project' ? project.id === owner.id && !project.seriesId : project.seriesId === owner.id)
		&& plugin.getEffectiveTimelineScope(project.id).status === 'ready' && event.path.slice(0, event.path.lastIndexOf('/')) === plugin.getEffectiveTimelineScope(project.id).folder + '/Events');
	if (!project || plugin.getActiveProject()?.id !== project.id || inspectHistoryAssociation(event.after, HISTORY_EVENT_PROPERTY) !== journal.eventId || event.identity !== journal.eventId) return false;
	if (event.before !== null && (event.nativeBefore !== event.before || (buildHistoryAssociation(event.before, event.identity, HISTORY_EVENT_PROPERTY, false)?.content ?? event.before) !== event.after)) return false;
	const histories = journal.participants.filter(p => p.kind === 'file' && p.role === 'history');
	if (!histories.length) return false;
	const links = eventLinkedLore(plugin, event.path, event.after);
	for (const p of histories) {
		if (p.kind !== 'file') return false;
		const doc = parseHistory(p.after, owner), lore = journal.participants.find(lore => lore.kind === 'file' && lore.role === 'lore' && lore.identity === p.identity);
		if (lore?.kind !== 'file' || lore.before === null || lore.path !== (owner.loreRoot === '/' ? '' : owner.loreRoot + '/') + doc.loreLocator.relativePath || doc.lastOperationId !== journal.operationId || doc.historyId !== p.identity) return false;
		if ((buildHistoryAssociation(lore.before, p.identity, HISTORY_PROPERTY, false)?.content ?? lore.before) !== lore.after) return false;
		if (!links.characters.includes(lore.path) && links.location !== lore.path) return false;
		const state = doc.states.find(state => state.id === doc.livePhase.stateId);
		if (!state || state.operationId !== journal.operationId || state.kind !== 'transition' || state.anchor.kind !== 'event' || state.anchor.eventId !== journal.eventId || state.anchor.projectId !== project.id || state.anchor.pathHint !== event.path || state.anchor.side !== 'after') return false;
		if (p.before !== null) {
			const old = parseHistory(p.before, owner);
			if (doc.revision !== old.revision + 1 || JSON.stringify(doc.items) !== JSON.stringify(old.items) || old.values.some(value => !doc.values.some(next => JSON.stringify(next) === JSON.stringify(value))) || old.recoveryCaptures.some(capture => !doc.recoveryCaptures.some(next => JSON.stringify(next) === JSON.stringify(capture))) || doc.states.length !== old.states.length + 1 || old.states.some(state => !doc.states.some(next => next.id === state.id))) return false;
		} else if (doc.revision !== 1 || doc.states.length !== 2 || !doc.recoveryCaptures.some(capture => capture.purpose === 'initial' && capture.exactFullMarkdown === lore.before)) return false;
	}
	return journal.participants.every(p => p.kind === 'file' && (p.role === 'event' ? p === event : p.role === 'scene' ? p.path === links.scene && !!project.manuscriptRoot && configuredPathContains(project.manuscriptRoot, p.path) && p.before !== null && p.nativeBefore === p.before && (buildSceneIdEdit(p.before, p.identity, false, false)?.content ?? p.before) === p.after
		: p.role === 'history' ? p.path === owner.folder + '/' + p.identity + '.json'
		: p.role === 'lore' && configuredPathContains(owner.loreRoot, p.path) && p.before !== null && p.nativeBefore === p.before && inspectHistoryAssociation(p.after) === p.identity && histories.some(h => h.kind === 'file' && h.identity === p.identity)));
}
