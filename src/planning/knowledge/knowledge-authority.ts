import { TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { knowledgeLearnerRules, type KnowledgeLearnerRules } from './knowledge-learners';
import { buildSceneIdEdit, newSceneId } from '../scenes/planning-scene-identity';
import { timelineSourceMembers } from '../../timeline/timeline-chronology-source';
import { manuscriptScenePaths } from '../../timeline/events/timeline-event';
import { buildEventIdEdit } from '../../timeline/events/timeline-event-identity';
import { acquireKnowledgeChronology, scopedAnchorId, type KnowledgeChronology } from './knowledge-chronology';
import { requireKnowledge, type KnowledgeEvent, type KnowledgeScene, type KnowledgeOwner, type LoreReference, type KnowledgeItem } from './knowledge-model';
import type { KnowledgeSnapshot } from './knowledge-storage';

/**
 * `lore`: related Lore (applicability only). `learner`: a note a new acquisition may name (an enabled learner type).
 * `recorded`: a learner an existing acquisition already names, which keeps working after its type is turned off.
 */
export type KnowledgeLoreRole = 'lore' | 'learner' | 'recorded';
/** The active project's catalog is the Knowledge owner's: eligibility below requires the effective Lore scope to be that owner. */
export function activeLearnerRules(plugin: SagaPlugin): KnowledgeLearnerRules {
	return knowledgeLearnerRules(plugin.getActiveLoreCatalog());
}
export function eligibleKnowledgeLore(plugin: SagaPlugin, owner: KnowledgeOwner, ref: LoreReference, role: KnowledgeLoreRole, projectId?: string,
	rules?: KnowledgeLearnerRules) {
	const index = plugin.loreIndex, scope = index.effectiveScope, note = index.get(ref.path);
	if (ref.needsRepair || !note || scope.status !== 'ready' || (owner.kind === 'series' ? scope.seriesId !== owner.id : scope.seriesId || scope.projectId !== owner.id)) return false;
	const a = note.applicability;
	if (!(a.kind === 'series-wide' || (projectId ? a.validIds.includes(projectId) : a.validIds.length > 0))) return false;
	if (role === 'lore') return true;
	const learners = rules ?? activeLearnerRules(plugin);
	return role === 'learner' ? learners.canLearn(note.loreType) : learners.isRecorded(note.loreType);
}
/** Lore notes a new acquisition may name for the owner, from one set of rules. */
export function knowledgeLearnerCandidates(plugin: SagaPlugin, owner: KnowledgeOwner, projectId?: string): string[] {
	const rules = activeLearnerRules(plugin);
	return plugin.loreIndex.all().filter(note => eligibleKnowledgeLore(plugin, owner, { path: note.path }, 'learner', projectId, rules)).map(note => note.path);
}
export interface KnowledgeTarget { kind: 'event' | 'scene'; projectId: string; file: TFile }
export function assertTarget(source: KnowledgeChronology, target: KnowledgeTarget, id: string, mustExist: boolean) {
	const part = source.parts.find(p => p.project.id === target.projectId);
	const event = target.kind === 'event', inventory = event ? part?.eventIds : part?.sceneIds;
	requireKnowledge(source.valid() && part && (event ? part.eventsComplete && part.inputs.some(i => i.path === target.file.path)
		: part.scenesComplete && part.manuscript.sceneIndex.has(target.file.path)) && inventory && (inventory.has(id) ? inventory.get(id) === target.file.path : !mustExist),
		'The selected target is missing, copied or outside its original project.');
}
export async function flushedKnowledgeTarget(plugin: SagaPlugin, file: TFile, guard: () => boolean) {
	const documents = plugin.loreLinker.documents;
	let snapshot = await documents.snapshot(file);
	if (snapshot.scene) { await snapshot.scene.flush(); requireKnowledge(!snapshot.scene.hasUnsavedChanges, 'Save the Scene before assigning an identity.'); }
	else if (snapshot.views.length) await plugin.lorePreparation.captureForHistory(file, guard, false);
	snapshot = await documents.snapshot(file);
	requireKnowledge(guard() && snapshot.stored === snapshot.content && await documents.validate(snapshot, guard), 'Save conflicting document buffers before continuing.');
	return snapshot;
}

export type KnowledgeTargetAnchor = KnowledgeEvent | KnowledgeScene;

async function prepareTarget(plugin: SagaPlugin, owner: KnowledgeOwner, target: KnowledgeTarget, guard: () => boolean) {
	const member = timelineSourceMembers(plugin.settings, owner).find(project => project.id === target.projectId);
	const timeline = member && target.kind === 'event' ? plugin.getEffectiveTimelineScope(member.id) : null;
	const path = target.file.path;
	requireKnowledge(member && target.file.extension === 'md' && (target.kind === 'scene' ? member.manuscriptRoot && manuscriptScenePaths(plugin.app, member.manuscriptRoot).includes(path)
		: timeline?.status === 'ready' && target.file.parent?.path === timeline.folder + '/Events'), 'Target is outside its original project.');
	const snapshot = await flushedKnowledgeTarget(plugin, target.file, guard);
	const existing = scopedAnchorId(target.kind, snapshot.content);
	const id = existing ?? (target.kind === 'event' ? 'event-' + crypto.randomUUID() : newSceneId());
	const anchor: KnowledgeTargetAnchor = target.kind === 'event' ? { kind: 'event', projectId: target.projectId, eventId: id } : { kind: 'scene', projectId: target.projectId, sceneId: id };
	return { target, snapshot, id, existing, anchor };
}

/**
 * What a store supplies to save a proposal that anchors to Events or Scenes (docs/planning-module.md#knowledge-ledger):
 * its serialization, guard identity and review, the proposal built from the anchors (validated, throwing the store's own
 * messages), and its guarded publication. Shared by Knowledge and Lore relationships.
 */
export interface TargetSaveStore<T> {
	serialized: <R>(action: () => Promise<R>) => Promise<R>;
	/** Changes whenever the store's configuration does; the guard refuses when it differs. */
	configuration: () => string;
	assertReviewed: (guard: () => boolean) => Promise<void>;
	/** The validated proposal; also checks that every prepared anchor is used. */
	build: (anchors: readonly KnowledgeTargetAnchor[], prepared: readonly KnowledgeTargetAnchor[]) => T;
	publish: (proposal: T, valid: () => boolean, source: KnowledgeChronology) => Promise<void>;
	/** Ends the message after IDs were assigned: what to review and the fallback failure. */
	review: string; failure: string;
}
/**
 * Review every selected target, read or assign its Event or Scene ID through the guarded identity path, then publish.
 * Browsing never assigns an ID. ID assignment and publication are two guarded steps: a failure after an ID is written
 * leaves an inert ID, and the error names it so a retry reuses it.
 */
export function saveWithTargets<T>(plugin: SagaPlugin, owner: KnowledgeOwner, targets: readonly KnowledgeTarget[], store: TargetSaveStore<T>, current: () => boolean) {
	const reviewed = targets.map(target => ({ target: { ...target }, path: target.file.path }));
	return store.serialized(async () => {
		const config = store.configuration();
		const guard = () => current() && store.configuration() === config && reviewed.every(({ target, path }) =>
			target.file.path === path && plugin.app.vault.getAbstractFileByPath(path) === target.file);
		await store.assertReviewed(guard);
		const prepared = new Map<TFile, Awaited<ReturnType<typeof prepareTarget>>>();
		const anchors: KnowledgeTargetAnchor[] = [];
		for (const { target } of reviewed) {
			const record = prepared.get(target.file) ?? await prepareTarget(plugin, owner, target, guard);
			requireKnowledge(record.target.kind === target.kind && record.target.projectId === target.projectId, 'Review the project and type of the selected note.');
			prepared.set(target.file, record);
			anchors.push(record.anchor);
		}
		const records = [...prepared.values()];
		const proposal = store.build(anchors, records.map(record => record.anchor));
		const event = records.some(record => record.target.kind === 'event'), scene = records.some(record => record.target.kind === 'scene');
		// Obsidian indexes an identity write after it returns. The re-acquired source therefore ignores its own written
		// notes (not renames); publication instead revalidates each against the exact bytes verified after its write.
		const written = new Map<string, Awaited<ReturnType<typeof plugin.loreLinker.documents.snapshot>>>();
		const acquire = () => acquireKnowledgeChronology(plugin.app, plugin, owner, event && scene ? 'both' : event ? 'world' : 'manuscript', plugin.loreLinker.documents, guard,
			null, undefined, (path, old) => !old && written.has(path));
		const assigned: string[] = [];
		let source = await acquire();
		try {
			for (const record of records) assertTarget(source, record.target, record.id, !!record.existing);
			for (const { target, snapshot, id, existing } of records) {
				if (existing) continue;
				assertTarget(source, target, id, false);
				const edit = target.kind === 'event' ? buildEventIdEdit(snapshot.content, id) : buildSceneIdEdit(snapshot.content, id);
				requireKnowledge(edit && source.valid(), 'Identity assignment changed.');
				await plugin.loreLinker.documents.applyMetadata(snapshot, edit.content, source.valid);
				const verified = await plugin.loreLinker.documents.snapshot(target.file);
				requireKnowledge(verified.stored === edit.content && verified.content === edit.content, 'Identity write requires review for ' + snapshot.path);
				assigned.push(id + ' to ' + snapshot.path);
				written.set(verified.path, verified);
				source.dispose();
				source = await acquire();
			}
			for (const record of records) assertTarget(source, record.target, record.id, true);
			for (const verified of written.values())
				requireKnowledge(await plugin.loreLinker.documents.validate(verified, source.valid), 'Identity write changed before publication for ' + verified.path);
			await store.publish(proposal, source.valid, source);
		} catch (error) {
			if (assigned.length) throw new Error('Assigned ' + assigned.join(', ') + '. ' + store.review + ' ' + (error instanceof Error ? error.message : store.failure));
			throw error;
		} finally { source.dispose(); }
	});
}

/** Review every selected target before assigning an identity. A failed ledger save keeps verified IDs available for retry. */
export function saveKnowledgeWithTargets(plugin: SagaPlugin, ledger: KnowledgeSnapshot, targets: readonly KnowledgeTarget[],
	build: (anchors: readonly KnowledgeTargetAnchor[]) => readonly KnowledgeItem[], current: () => boolean) {
	if (!targets.length) return plugin.knowledge.save(ledger, build([]), current);
	return saveWithTargets(plugin, ledger.scope.owner, targets, {
		serialized: action => plugin.knowledge.serialized(action),
		configuration: () => plugin.knowledge.configuration(),
		assertReviewed: guard => plugin.knowledge.assertReviewed(ledger, guard),
		build: (anchors, prepared) => {
			const items = structuredClone(build(anchors));
			plugin.knowledge.validateProposal(ledger, items);
			const references = items.flatMap(item => [item.revelation, ...item.acquisitions.map(group => group.anchor)]);
			for (const anchor of prepared) requireKnowledge(references.some(ref => ref && 'projectId' in ref && ref.projectId === anchor.projectId
				&& (ref.kind === 'event' && anchor.kind === 'event' ? ref.eventId === anchor.eventId : ref.kind === 'scene' && anchor.kind === 'scene' && ref.sceneId === anchor.sceneId)),
				'Choose an acquisition or revelation for this target.');
			return items;
		},
		publish: (items, valid, source) => plugin.knowledge.publish(ledger, items, valid, undefined, source),
		review: 'Review the ledger before retrying.', failure: 'Knowledge save failed.',
	}, current);
}
