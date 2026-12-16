import { TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { newHistoryId } from '../../lore/history/lore-history-model';
import { prepareEventLoreStates, type EventHistoryRequest } from '../../lore/history/editing/lore-history-events';
import { parseHistoryTransaction, type HistoryJournal, type HistoryParticipant } from '../../lore/history/storage/lore-history-transaction';
import { timelineSourceMembers } from '../../timeline/timeline-chronology-source';
import { manuscriptScenePaths, prepareTimelineEvent, provisionTimelineEventBases, isManuscriptInvocation } from '../../timeline/events/timeline-event';
import { buildEventIdEdit, inspectEventId } from '../../timeline/events/timeline-event-identity';
import { buildSceneIdEdit, newSceneId } from '../scenes/planning-scene-identity';
import { assertTarget, eligibleKnowledgeLore, flushedKnowledgeTarget, type KnowledgeTarget } from './knowledge-authority';
import { acquireKnowledgeChronology, scopedAnchorId } from './knowledge-chronology';
import { newKnowledgeId, requireKnowledge, type KnowledgeItem, type KnowledgeScene } from './knowledge-model';
import type { KnowledgeSnapshot } from './knowledge-storage';

export interface EventAcquisition {
	item: { id: string } | { title: string; description?: string }; learners: readonly string[];
	/** Absent: the learners learn the item at the new Event. `forgets`: they forget it there. */
	change?: 'forgets';
	disclose?: boolean; replaceRevelation?: KnowledgeScene;
}
/** Called on explicit submission. Staging and cancellation require no Event, ledger or note identity. */
export async function prepareKnowledgeEvent(plugin: SagaPlugin, request: Extract<EventHistoryRequest, { kind: 'create' }>, reviewed: KnowledgeSnapshot,
	groups: readonly EventAcquisition[], reader: (KnowledgeTarget & { kind: 'scene' }) | null, states: readonly string[], current: () => boolean) {
	const projectId = request.invocation.projectId, owner = reviewed.scope.owner;
	requireKnowledge(current() && projectId === reviewed.projectId && groups.length, 'Review the Knowledge acquisitions for this Event.');
	const operationId = newHistoryId('operation'), eventId = newHistoryId('event');
	const signature = () => JSON.stringify([request.values, groups, states, reader?.projectId, reader?.file.path]);
	const original = signature(), invoked = isManuscriptInvocation(request.invocation) ? request.invocation : null;
	const selection = invoked?.selectionTarget.read();
	const draftCurrent = () => current() && signature() === original && plugin.settings.activeProjectId === projectId
		&& (!invoked || selection?.text === invoked.selection && JSON.stringify(invoked.selectionTarget.read()) === JSON.stringify(selection));
	requireKnowledge(draftCurrent(), 'The invoking selection or Event draft changed.');
	const learners = new Map(groups.flatMap(group => group.learners.map(path => [path, plugin.app.vault.getAbstractFileByPath(path)] as const)));
	// A learner the item already records (forgetting, learning again) keeps working after their type is turned off.
	const recorded = (group: EventAcquisition, path: string) => 'id' in group.item && reviewed.items.some(i => 'id' in group.item && i.id === group.item.id
		&& i.acquisitions.some(a => a.characters.some(ref => ref.path.toLowerCase() === path.toLowerCase())));
	const eligible = () => [...learners].every(([path, file]) => file instanceof TFile && plugin.app.vault.getAbstractFileByPath(path) === file)
		&& groups.every(group => group.learners.length && group.learners.every(path => eligibleKnowledgeLore(plugin, owner, { path }, recorded(group, path) ? 'recorded' : 'learner', projectId)));
	await plugin.loreIndex.whenIdle();
	requireKnowledge(eligible(), 'Choose Lore of a Knowledge learner type for each acquisition.');
	const items = structuredClone(reviewed.items) as KnowledgeItem[], disclosures = new Set<string>();
	for (const group of groups) {
		let item: KnowledgeItem | undefined;
		if ('id' in group.item) { const id = group.item.id; item = items.find(i => i.id === id); }
		else {
			item = { id: newKnowledgeId('knowledge'), title: group.item.title, description: group.item.description, relatedLore: [], acquisitions: [], revelation: null };
			items.push(item);
		}
		requireKnowledge(item && item.title.trim(), 'Choose or name the Knowledge item.');
		// Learning needs a learner who does not know the item; forgetting, one who does. Earlier staged groups count too.
		const change = group.change ?? 'learns';
		for (const path of group.learners) {
			const key = path.toLowerCase(), balance = item.acquisitions.reduce((n, a) => a.characters.some(c => c.path.toLowerCase() === key) ? n + (a.change === 'learns' ? 1 : -1) : n, 0);
			requireKnowledge(change === 'learns' ? balance === 0 : balance === 1, change === 'learns' ? 'This learner already has an acquisition for ' + item.title
				: 'This learner does not currently know ' + item.title + ', so there is nothing to forget.');
		}
		item.acquisitions.push({ id: newKnowledgeId('acquisition'), change, characters: group.learners.map(path => ({ path })), anchor: { kind: 'event', projectId, eventId } });
		if (group.disclose) {
			requireKnowledge(reader && (!item.revelation || JSON.stringify(item.revelation) === JSON.stringify(group.replaceRevelation)), 'Review the existing reader revelation before replacing it.');
			disclosures.add(item.id);
		}
	}
	const creation = await prepareTimelineEvent(plugin.app, request.invocation, request.values, request.timeline, operationId);
	let ledger = await plugin.knowledge.afterEventFolderClaim(reviewed), attempted = false;
	const config = plugin.knowledge.configuration();
	const authority = () => draftCurrent() && config === plugin.knowledge.configuration() && eligible();
	const after = buildEventIdEdit(creation.content, eventId)!.content, path = creation.path;
	const temporaryPath = path.slice(0, path.lastIndexOf('/') + 1) + '__saga_timeline_event_pending_' + operationId + '.tmp';
	const event: HistoryParticipant = { kind: 'file', role: 'event', path, temporaryPath, before: null, nativeBefore: null, after, identity: eventId, attempted: false, outcome: 'unobserved' };
	if (disclosures.size && reader) {
		const member = timelineSourceMembers(plugin.settings,owner).find(project => project.id === reader.projectId);
		requireKnowledge(member?.manuscriptRoot && manuscriptScenePaths(plugin.app,member.manuscriptRoot).includes(reader.file.path)
			&& plugin.app.vault.getAbstractFileByPath(reader.file.path) === reader.file, 'The reader Scene is outside its original manuscript.');
	}
	const scene = disclosures.size && reader ? await flushedKnowledgeTarget(plugin, reader.file, authority) : null;
	const sceneId = scene ? scopedAnchorId('scene', scene.content) ?? newSceneId() : null;
	const commit = async (participants: HistoryParticipant[], stateIds: string[], guard: () => boolean) => {
		if (attempted) ledger = await plugin.knowledge.recheckEventLedger(ledger);
		const last = participants.at(-1);
		requireKnowledge(last?.kind === 'file' && last.role === 'event' && last.identity === eventId && last.after === after, 'Event identity or publication changed.');
		const shared = scene ? participants.find(p => p.kind === 'file' && p.role === 'scene' && p.path === scene.path) : null;
		const id = shared?.kind === 'file' ? shared.identity : sceneId;
		let writing = false;
		const owned = new Set(participants.map(p => p.path));
		if (scene) owned.add(scene.path); owned.add(temporaryPath);
		const source = await acquireKnowledgeChronology(plugin.app, plugin, owner, scene ? 'both' : 'world', plugin.loreLinker.documents, guard, null, true,
			(p, old) => writing && owned.has(p) && (!old || old === temporaryPath && p === path));
		try {
			const part = source.parts.find(part => part.project.id === projectId);
			requireKnowledge(part?.eventsComplete && !part.eventIds.has(eventId) && authority(), 'Event identity or scoped Timeline source changed.');
			if (scene && reader && id) {
				assertTarget(source, reader, id, !!scopedAnchorId('scene', scene.content));
				requireKnowledge(await plugin.loreLinker.documents.validate(scene, source.valid), 'Reader Scene changed before publication.');
				if (!shared) {
					const bytes = buildSceneIdEdit(scene.content, id)?.content ?? scene.content;
					participants.splice(-1, 0, { kind: 'file', role: 'scene', path: scene.path, before: scene.stored, nativeBefore: scene.content, after: bytes, identity: id, attempted: false, outcome: 'unobserved' });
				}
				for (const item of items) if (disclosures.has(item.id)) item.revelation = { kind: 'scene', projectId: reader.projectId, sceneId: id };
			}
			creation.validate(); writing = true; attempted = true;
			await plugin.knowledge.publish(ledger, items, () => authority() && source.valid(), {
				operationId, eventId, participants, stateIds,
				publish: async (p, valid) => { await creation.publish(p.after, p.temporaryPath, valid); }
			// This source ignores the operation's own writes, so the ledger's order proof reuses it rather than acquiring another.
			}, source);
		} finally { source.dispose(); }
	};
	const receipt = async () => {
		const file = plugin.app.vault.getAbstractFileByPath(ledger.scope.folder + '/transactions/' + operationId + '.json');
		if (!file) return false;
		requireKnowledge(file instanceof TFile, 'Invalid Knowledge Event receipt.');
		const record = parseHistoryTransaction(await plugin.app.vault.read(file));
		requireKnowledge('receipt' in record && record.eventId === eventId && record.operationId === operationId, 'Review the previous Event operation before retrying.');
		return record.status === 'committed';
	};
	const joint = states.length ? await prepareEventLoreStates(plugin, request, states, authority, {
		creation, eventId, operationId, receipt, ownedPaths: scene ? [scene.path] : [],
		compose: (journal: HistoryJournal, guard) => commit(journal.participants, journal.stateIds, guard)
	}) : null;
	let flight: Promise<TFile> | undefined;
	return {
		operationId, eventId,
		/** False until the first write of this operation: an unattempted proposal can be discarded with nothing to repair. */
		get attempted() { return attempted; },
		async canRevise() {
			plugin.knowledge.recovery.assertAvailable(owner);
			return !attempted || !await receipt() && !plugin.app.vault.getAbstractFileByPath(path);
		},
		commit: () => {
			if (joint) return joint.commit();
			flight ??= plugin.knowledge.serialized(async () => {
				const committed = await receipt();
				if (!committed) await commit([event], [], authority);
				const file = plugin.app.vault.getAbstractFileByPath(path);
				requireKnowledge(file instanceof TFile && inspectEventId(await plugin.app.vault.read(file)) === eventId, 'Committed Knowledge Event is missing or changed.');
				if (!committed) await provisionTimelineEventBases(plugin.app, request.timeline, request.options);
				return file;
			}).finally(() => { flight = undefined; });
			return flight;
		}
	};
}
