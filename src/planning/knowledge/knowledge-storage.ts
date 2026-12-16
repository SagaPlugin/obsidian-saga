import { applyMoveSettings, configurationKey, moveSettingsParticipant, moveSettingsVersions, type KnowledgeMoveSettings } from './knowledge-configuration';
import type { SagaSettings } from '../../core/settings';
import { prepareKnowledgeEvent } from './knowledge-event';
import { KnowledgeReferenceReview, knowledgeHistoryIssue, prepareKnowledgeResolver, type KnowledgeOrderIssue } from './knowledge-resolver';
import { acquireKnowledgeChronology, type KnowledgeChronology, type KnowledgeAxis } from './knowledge-chronology';
import { activeLearnerRules, eligibleKnowledgeLore, saveKnowledgeWithTargets, type KnowledgeTarget, type KnowledgeTargetAnchor } from './knowledge-authority';
import { effectivePlanningRootOf } from '../../core/projects';
import { storylineKnowledgeAssociations } from './knowledge-storylines';
import { TFile, TFolder, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { saveConfigurationSnapshot } from '../planning-file-operations';
import { createFileViaTemporaryRename } from '../../shared/safe-file-create';
import { trashVaultEntry } from '../../shared/vault-trash';
import { validateTimelineEventPublication } from '../../timeline/events/timeline-event';
import { newHistoryId } from '../../lore/history/lore-history-model';
import { HistoryVaultIO, type HistoryJournal, type HistoryParticipant } from '../../lore/history/storage/lore-history-transaction';
import { KnowledgeRecovery, type KnowledgePending } from './knowledge-recovery';
import { knowledgeScope, ledgerName, type KnowledgeScope } from './knowledge-owner';
import { relationshipClaims } from '../../lore/relationships/relationship-model';
import { knowledgeClaims, ledgerBytes, validateLedger, newKnowledgeId, parseLedger, requireKnowledge, sameOwner, type Acquisition, type KnowledgeItem, type KnowledgeOwner } from './knowledge-model';

export interface KnowledgeSnapshot { projectId: string; scope: KnowledgeScope; items: readonly KnowledgeItem[] }

/** Learner histories of two or more records that a proposal adds or changes, to prove their order before saving. */
function changedHistories(previous: readonly KnowledgeItem[], items: readonly KnowledgeItem[]) {
	const histories = (item: KnowledgeItem | undefined) => {
		const map = new Map<string, { path: string; records: Acquisition[] }>();
		for (const group of item?.acquisitions ?? []) for (const ref of group.characters) {
			const key = ref.path.toLowerCase(), entry = map.get(key) ?? { path: ref.path, records: [] };
			entry.records.push(group); map.set(key, entry);
		}
		return map;
	};
	const shape = (records: readonly Acquisition[]) => JSON.stringify([...records].sort((a, b) => a.id.localeCompare(b.id)).map(r => [r.id, r.change, r.anchor]));
	const byId = new Map(previous.map(item => [item.id, item]));
	return items.flatMap(item => {
		const before = histories(byId.get(item.id));
		return [...histories(item)].filter(([key, entry]) => entry.records.length > 1 && shape(entry.records) !== shape(before.get(key)?.records ?? []))
			.map(([, entry]) => ({ item, path: entry.path, records: entry.records }));
	});
}
/** A refusal that names the item, the learner and both records' anchors. */
function historyIssueText(source: KnowledgeChronology, item: KnowledgeItem, path: string, issue: KnowledgeOrderIssue) {
	const learner = path.split('/').pop()!.replace(/\.md$/iu, '');
	const at = (record: Acquisition) => {
		const anchor = record.anchor;
		if (anchor.kind === 'initial') return 'Initial';
		if (anchor.kind !== 'event') return anchor.kind === 'scene' ? 'a Scene' : 'Unassigned';
		const file = source.parts.find(part => part.project.id === anchor.projectId)?.eventIds.get(anchor.eventId);
		return file ? 'Event ' + file.split('/').pop()!.replace(/\.md$/iu, '') : 'an Event';
	};
	const what = issue.reason === 'forgets-first' ? 'forgets “' + item.title + '” before learning it'
		: issue.first.change === 'learns' ? 'learns “' + item.title + '” again without forgetting it between'
			: 'forgets “' + item.title + '” again without learning it between';
	return learner + ' ' + what + ' (' + at(issue.first) + ', then ' + at(issue.second) + '). Review the order of their records.';
}
type FileParticipant = Extract<HistoryParticipant, { kind: 'file' }>;
export interface KnowledgeEventParticipants {
	operationId: string; eventId: string; stateIds: string[]; participants: HistoryParticipant[];
	publish: (p: FileParticipant, guard: () => boolean) => Promise<void>;
}
export class KnowledgeStorage {
	readonly recovery: KnowledgeRecovery;
	private proofs = new WeakMap<KnowledgeSnapshot, { file: TFile | null; bytes: string | null; scope: string; generation: number; configuration: string; ledgerId: string }>();
	private generation = 0;
	private configurationEpoch = 0;
	private observedConfiguration?: string;
	configurationChanged() {
		if (this.observedConfiguration === undefined) return;
		const now = this.configuration();
		if (now !== this.observedConfiguration) { this.observedConfiguration = now; this.invalidate(); }
	}
	ledgerChanged(path: string) {
		if (this.observedConfiguration !== undefined && path.toLowerCase().endsWith('/' + ledgerName)
			&& this.plugin.settings.knowledgeClaims?.some(c => c.folder + '/' + ledgerName === path)) { this.generation++; this.changed(path); }
	}
	private readonly listeners = new Set<(path?: string) => void>();
	subscribe(listener: (path?: string) => void) {
		this.listeners.add(listener);
		return () => {this.listeners.delete(listener); if (!this.listeners.size) this.plugin.planning.releaseKnowledgeNotes();};
	}
	private changed(path?: string) { for (const listener of this.listeners) listener(path); }
	private readonly reviews = new Map<string, KnowledgeReferenceReview>();
	private readonly openSources = new Set<() => void>();
	private disposed = false;
	constructor(private plugin: SagaPlugin, private barrier: (action: () => Promise<void>) => Promise<void>) {
		this.recovery = new KnowledgeRecovery(plugin.app, {
			pending: () => plugin.settings.knowledgePending ?? [],
			configurationRecovery: (journal, action) => this.plugin.recoverKnowledgeConfiguration(journal, action),
			setPending: value => this.setPending(value), configuration: () => this.configuration()
		});
	}
	private get app(): App { return this.plugin.app; }
	configuration() { const s = this.plugin.settings; return JSON.stringify([s.projects, s.series, s.activeProjectId]); }
	invalidate() { this.generation++; this.configurationEpoch++; this.changed(); }
	dispose() { this.disposed = true; this.reviews.clear(); this.invalidate(); for (const close of this.openSources) close(); }
	private setPending(pending: KnowledgePending[]) {
		return this.plugin.withSettingsWrite(async write => {
			const stored = await this.plugin.loadData() as Record<string, unknown>;
			requireKnowledge(JSON.stringify(stored.knowledgePending) === JSON.stringify(this.plugin.settings.knowledgePending), 'Knowledge recovery locators changed on disk.');
			const next = { ...stored };
			if (pending.length) next.knowledgePending = pending; else delete next.knowledgePending;
			await saveConfigurationSnapshot(next, () => this.plugin.loadData(), write);
			if (pending.length) this.plugin.settings.knowledgePending = pending; else delete this.plugin.settings.knowledgePending;
			const verified = await this.plugin.loadData() as Record<string, unknown>;
			requireKnowledge(JSON.stringify(verified.knowledgePending) === JSON.stringify(next.knowledgePending), 'Knowledge recovery reservation did not verify.');
		});
	}
	/** First publication owns just the claims field. */
	private claimProjection(stored: Record<string, unknown>) {
		return stored.knowledgeClaims === undefined ? {} : { knowledgeClaims: stored.knowledgeClaims };
	}
	private settingsParticipant(stored: Record<string, unknown>, expected?: string) {
		if (expected) {
			const shape = JSON.parse(expected) as KnowledgeMoveSettings;
			if (Array.isArray(shape.commentChanges))
				return JSON.parse(configurationKey(JSON.stringify(moveSettingsParticipant(stored as unknown as SagaSettings, shape.commentChanges)))) as Record<string, unknown>;
			if (Object.keys(shape).every(key => key === 'knowledgeClaims')) return this.claimProjection(stored);
		}
		const data = { ...stored }; delete data.knowledgePending; delete data.relationshipPending; return data;
	}
	async readConfiguration(expected?: string) {
		return this.settingsParticipant(await this.plugin.loadData() as Record<string, unknown>, expected);
	}
	writeConfiguration(data: Record<string, unknown>, expected?: string) {
		return this.plugin.withSettingsWrite(async write => {
			const stored = await this.plugin.loadData() as Record<string, unknown>;
			requireKnowledge(!expected || JSON.stringify(this.settingsParticipant(stored, expected)) === expected, 'Knowledge configuration changed before writing.');
			if (Array.isArray(data.commentChanges)) {
				const move = data as unknown as KnowledgeMoveSettings;
				knowledgeClaims(move.knowledgeClaims); relationshipClaims(move.relationshipClaims);
				const liveMatches = () => !expected || configurationKey(JSON.stringify(moveSettingsParticipant(this.plugin.settings, move.commentChanges))) === expected;
				requireKnowledge(liveMatches(), 'Review the current Knowledge owner and affected comments before applying the move.');
				const next = { ...stored } as unknown as SagaSettings;
				applyMoveSettings(next, move);
				this.plugin.invalidateChangedLinkScope(move);
				await saveConfigurationSnapshot(next, () => this.plugin.loadData(), write);
				requireKnowledge(liveMatches(), 'The Knowledge owner or an affected comment changed while saving. Review the retained move.');
				applyMoveSettings(this.plugin.settings, move);
				return;
			}
			const claimsOnly = Object.keys(data).every(key => key === 'knowledgeClaims');
			const next = claimsOnly ? { ...stored } : { ...data };
			if (stored.knowledgePending !== undefined) next.knowledgePending = stored.knowledgePending;
			if (stored.relationshipPending !== undefined) next.relationshipPending = stored.relationshipPending; else delete next.relationshipPending;
			const claims = data.knowledgeClaims === undefined ? undefined : knowledgeClaims(data.knowledgeClaims);
			if (claims) next.knowledgeClaims = claims; else delete next.knowledgeClaims;
			await saveConfigurationSnapshot(next, () => this.plugin.loadData(), write);
			if (claims) this.plugin.settings.knowledgeClaims = claims; else delete this.plugin.settings.knowledgeClaims;
		});
	}
	/** Explicit restoration to a claimed, otherwise empty file slot. Existing bytes always require review in place. */
	restoreMissingLedger(projectId: string, backup: string, current: () => boolean) {
		return this.serialized(async () => {
			const scope = this.scope(projectId), claim = scope.claim;
			requireKnowledge(current() && this.plugin.settings.activeProjectId === projectId && claim, 'Select the original Knowledge owner to restore its ledger.');
			this.recovery.assertAvailable(scope.owner); parseLedger(backup, claim);
			const path = scope.folder + '/' + ledgerName, folder = this.app.vault.getAbstractFileByPath(scope.folder);
			const guard = () => !this.disposed && current() && this.plugin.settings.activeProjectId === projectId && folder instanceof TFolder
				&& this.app.vault.getAbstractFileByPath(scope.folder) === folder && !folder.children.some(file => file.name.toLowerCase() === ledgerName)
				&& JSON.stringify(this.scope(projectId).claim) === JSON.stringify(claim);
			requireKnowledge(guard(), 'The claimed ledger path is occupied. Inspect its existing bytes.');
			const file = await createFileViaTemporaryRename(this.app, {
				destinationPath: scope.folder, finalPath: path, content: backup, pendingPrefix: 'saga_knowledge_restore',
				publicationGuard: guard, validateBeforeRename: () => requireKnowledge(guard(), 'Knowledge restore destination changed.')
			});
			requireKnowledge(await this.app.vault.read(file) === backup && this.app.vault.getAbstractFileByPath(path) === file, 'Knowledge restoration needs review.');
		});
	}
	private io(publishEvent?: KnowledgeEventParticipants['publish'], ownerMove = false) {
		return new HistoryVaultIO(this.app.vault, this.plugin.lorePreparation, {
			versions: ownerMove ? moveSettingsVersions : undefined,
			read: expected => this.readConfiguration(expected),
			write: (data, expected) => this.writeConfiguration(data as Record<string, unknown>, expected)
		}, file => trashVaultEntry(this.app, file), () => this.plugin.loreLinker.documents,
			async (p, guard) => {
				if (p.role === 'event' && publishEvent) return publishEvent(p, guard);
				requireKnowledge(p.role === 'knowledge' || p.role === 'event', 'Unexpected Knowledge publication target.');
				const folder = p.path.slice(0, p.path.lastIndexOf('/'));
				await createFileViaTemporaryRename(this.app, {
					destinationPath: folder, finalPath: p.path, content: p.after,
					pendingPrefix: p.role === 'event' ? 'saga_timeline_event_pending' : 'saga_knowledge_pending', journalPendingPath: p.temporaryPath, publicationGuard: guard,
					validateBeforeRename: () => {
						if (p.role === 'event') validateTimelineEventPublication(this.app, p.path);
						const parent = this.app.vault.getAbstractFileByPath(folder);
						requireKnowledge(parent instanceof TFolder && !parent.children.some(f => f.name.toLowerCase() === p.path.split('/').pop()!.toLowerCase()), 'Publication destination became occupied.');
					}
				});
			});
	}
	scope(projectId: string) {
		const entry = (p: string) => p === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(p);
		return knowledgeScope(this.plugin.settings, projectId, p => entry(p) instanceof TFolder ? 'folder' : entry(p) ? 'file' : 'missing',
			p => { const folder = entry(p); return folder instanceof TFolder ? folder.children.map(f => f.name) : []; });
	}
	async read(projectId: string): Promise<KnowledgeSnapshot> {
		const project = this.plugin.settings.projects.find(p => p.id === projectId);
		if (project) this.recovery.assertAvailable(project.seriesId ? { kind: 'series', id: project.seriesId } : { kind: 'project', id: projectId });
		const scope = this.scope(projectId), identity = this.configuration(), generation = this.generation;
		this.observedConfiguration = identity;
		const path = scope.folder + '/' + ledgerName, file = this.app.vault.getAbstractFileByPath(path);
		requireKnowledge(!scope.claim || file instanceof TFile && file.path === path && file.parent?.children.filter(f => f.name.toLowerCase() === ledgerName).length === 1,
			'Claimed Knowledge ledger is missing or ambiguous: ' + path + '. Restore its original ledger.');
		const bytes = file instanceof TFile ? await this.app.vault.read(file) : null;
		const items = bytes !== null && scope.claim ? parseLedger(bytes, scope.claim).items : [];
		requireKnowledge(!this.disposed && identity === this.configuration() && this.generation === generation && this.app.vault.getAbstractFileByPath(path) === file, 'Knowledge changed while opening.');
		const result = { projectId, scope, items };
		this.proofs.set(result, { file: file instanceof TFile ? file : null, bytes, scope: JSON.stringify(scope), generation, configuration: identity, ledgerId: scope.claim?.ledgerId ?? newKnowledgeId('ledger') });
		return result;
	}
	/** Timeline alone may have claimed this project's previously proposed folder during submission. */
	async afterEventFolderClaim(prior: KnowledgeSnapshot) {
		const proof = this.proofs.get(prior);
		requireKnowledge(proof, 'Review the Knowledge ledger before creating an Event.');
		if (proof.generation === this.generation) return prior;
		const [projects, series, active] = JSON.parse(proof.configuration) as [SagaPlugin['settings']['projects'], SagaPlugin['settings']['series'], string];
		const now = this.plugin.settings.projects.find(p => p.id === prior.projectId);
		const old = projects.find(p => p.id === prior.projectId);
		requireKnowledge(old && !old.planningFolderName && now?.planningFolderName, 'Project changed after reviewing Knowledge.');
		old.planningFolderName = now.planningFolderName;
		requireKnowledge(JSON.stringify([projects, series, active]) === this.configuration(), 'Knowledge owner changed during Timeline folder allocation.');
		return this.recheckEventLedger(prior);
	}
	async recheckEventLedger(prior: KnowledgeSnapshot) {
		const proof = this.proofs.get(prior);
		requireKnowledge(proof, 'Review the original Knowledge ledger.');
		const refreshed = await this.read(prior.projectId), next = this.proofs.get(refreshed)!;
		requireKnowledge(next.scope === proof.scope && next.file === proof.file && next.bytes === proof.bytes, 'The reviewed Knowledge ledger changed.');
		next.ledgerId = proof.ledgerId; return refreshed;
	}
	prepareEvent(...args: Parameters<typeof prepareKnowledgeEvent> extends [SagaPlugin, ...infer Rest] ? Rest : never) {
		return prepareKnowledgeEvent(this.plugin, ...args);
	}
	saveWithTarget(snapshot: KnowledgeSnapshot, target: KnowledgeTarget,
		build: (anchor: KnowledgeTargetAnchor) => readonly KnowledgeItem[], current: () => boolean) {
		return this.saveWithTargets(snapshot, [target], ([anchor]) => build(anchor!), current);
	}
	saveWithTargets(...args: Parameters<typeof saveKnowledgeWithTargets> extends [SagaPlugin, ...infer Rest] ? Rest : never) {
		return saveKnowledgeWithTargets(this.plugin, ...args);
	}
	async chronology(projectId: string, axis: KnowledgeAxis, current: () => boolean, eventContext = axis !== 'manuscript') {
		const scope = this.scope(projectId), generation = this.configurationEpoch, calendar = this.plugin.chronologyCalendar(scope.owner);
		this.observedConfiguration = this.configuration();
		const { projects, series, activeProjectId } = this.plugin.settings;
		const source = await acquireKnowledgeChronology(this.app, this.plugin, scope.owner, axis, this.plugin.loreLinker.documents,
			() => !this.disposed && this.configurationEpoch === generation && current() && projects === this.plugin.settings.projects && series === this.plugin.settings.series
				&& activeProjectId === this.plugin.settings.activeProjectId && (axis === 'manuscript' || this.plugin.chronologyCalendar(scope.owner)?.choice === calendar?.choice), calendar, eventContext);
		const dispose = () => { source.dispose(); this.openSources.delete(dispose); };
		this.openSources.add(dispose); return { ...source, dispose };
	}
	resolve(snapshot: KnowledgeSnapshot, source: KnowledgeChronology) {
		const proof = this.proofs.get(snapshot);
		requireKnowledge(proof && proof.generation === this.generation && source.fresh() && sameOwner(snapshot.scope.owner, source.owner), 'Knowledge source and ledger owners differ.');
		const review = this.reviews.get(proof.ledgerId) ?? new KnowledgeReferenceReview();
		if (snapshot.scope.claim) this.reviews.set(proof.ledgerId, review);
		// Recorded learners keep resolving after their Lore type stops being a learner type (owner decision).
		const rules = activeLearnerRules(this.plugin);
		return prepareKnowledgeResolver(snapshot.items, source, (ref, projectId) => eligibleKnowledgeLore(this.plugin, source.owner, ref, 'recorded', projectId, rules),
			() => proof.generation === this.generation && !this.disposed, review, path => !(this.app.vault.getAbstractFileByPath(path) instanceof TFile));
	}
	storylines(snapshot: KnowledgeSnapshot) {
		const project = this.plugin.getActiveProject(), root = effectivePlanningRootOf(this.plugin.settings, snapshot.projectId);
		requireKnowledge(project?.id === snapshot.projectId && root && this.proofs.get(snapshot)?.generation === this.generation, 'Activate this project to inspect its storylines.');
		const source = this.plugin.planning.knowledgeStorylineNotes(project, root);
		const associations = storylineKnowledgeAssociations(source.notes, source.entries, snapshot.items);
		return { ...associations, notes:source.notes, entries:source.entries, issues: [...associations.issues, ...source.issues.map(i => i.message)] };
	}
	editStoryline(snapshot: KnowledgeSnapshot, kind: 'plotline' | 'thread', id: string, path: string, expected: unknown, itemId: string, attach: boolean, current: () => boolean) {
		return this.serialized(async () => {
			const project = this.plugin.getActiveProject(), root = effectivePlanningRootOf(this.plugin.settings, snapshot.projectId);
			const proof = this.proofs.get(snapshot);
			requireKnowledge(project?.id === snapshot.projectId && root && proof?.file && proof.bytes !== null && proof.generation === this.generation && current(), 'Review the Knowledge storyline assignment.');
			const claim = this.scope(project.id).claim; this.recovery.assertAvailable(snapshot.scope.owner);
			requireKnowledge(claim && await this.app.vault.read(proof.file) === proof.bytes && (!attach || parseLedger(proof.bytes, claim).items.some(item => item.id === itemId)), 'Review the current Knowledge item.');
			const generation = this.generation;
			await this.plugin.planning.editKnowledgeAssociation(project, root, kind, id, path, expected, itemId, attach,
				() => current() && generation === this.generation && !this.disposed && this.plugin.getActiveProject()?.id === project.id);
			this.changed(snapshot.scope.folder + '/' + ledgerName);
		});
	}
	validateProposal(snapshot: KnowledgeSnapshot, items: readonly KnowledgeItem[]) {
		const proof = this.proofs.get(snapshot);
		requireKnowledge(proof, 'Review the Knowledge ledger before editing.');
		validateLedger({ kind: 'saga-knowledge', version: 2, owner: snapshot.scope.owner, ledgerId: proof.ledgerId, revision: 1, items });
	}
	async assertReviewed(snapshot: KnowledgeSnapshot, current: () => boolean) {
		const proof = this.proofs.get(snapshot);
		requireKnowledge(current() && !this.disposed && this.plugin.settings.activeProjectId === snapshot.projectId && proof && proof.generation === this.generation
			&& proof.scope === JSON.stringify(this.scope(snapshot.projectId)), 'Review the current Knowledge owner and ledger.');
		this.recovery.assertAvailable(snapshot.scope.owner);
		requireKnowledge(!proof.file || this.app.vault.getAbstractFileByPath(snapshot.scope.folder + '/' + ledgerName) === proof.file
			&& await this.app.vault.read(proof.file) === proof.bytes, 'The Knowledge ledger changed since review.');
		requireKnowledge(current() && proof.generation === this.generation, 'Knowledge changed during review.');
	}
	async serialized<T>(action: () => Promise<T>): Promise<T> {
		let done = false, result!: T;
		await this.barrier(async () => { requireKnowledge(!this.disposed, 'Knowledge closed.'); result = await action(); done = true; });
		requireKnowledge(done, 'Knowledge operation was cancelled by unload.'); return result;
	}
	save(snapshot: KnowledgeSnapshot, items: readonly KnowledgeItem[], current: () => boolean) {
		const revision = structuredClone(items);
		return this.serialized(() => this.publish(snapshot, revision, current));
	}
	/** Already under the project barrier. A History+Knowledge Event enters through History's owner lock. */
	async publish(snapshot: KnowledgeSnapshot, items: readonly KnowledgeItem[], current: () => boolean, event?: KnowledgeEventParticipants, verified?: KnowledgeChronology) {
		const proof = this.proofs.get(snapshot);
		requireKnowledge(proof && proof.generation === this.generation, 'Review the current Knowledge ledger.');
		const previous = proof.bytes === null ? [] : parseLedger(proof.bytes).items;
		const byId = new Map(previous.map(item => [item.id, item]));
		const loreChecks: (() => boolean)[] = [], targets = [];
		for (const item of items) {
			const old = byId.get(item.id);
			for (const ref of item.relatedLore) if (!old?.relatedLore.some(r => r.path === ref.path && r.needsRepair === ref.needsRepair))
				loreChecks.push(() => eligibleKnowledgeLore(this.plugin, snapshot.scope.owner, ref, 'lore'));
			for (const acquisition of item.acquisitions) {
				const prior = old?.acquisitions.find(a => a.id === acquisition.id);
				const anchor = acquisition.anchor;
				const changed = JSON.stringify(anchor) !== JSON.stringify(prior?.anchor);
				if (changed && (anchor.kind === 'scene' || anchor.kind === 'event') && !(anchor.kind === 'event' && anchor.eventId === event?.eventId)) targets.push(anchor);
				// A learner the item already records keeps its acquisition editable after its type stops being a learner type;
				// only a newly named learner needs an enabled type.
				for (const ref of acquisition.characters) if (changed || !prior?.characters.some(r => r.path === ref.path && r.needsRepair === ref.needsRepair)) {
					const role = old?.acquisitions.some(group => group.characters.some(r => r.path === ref.path)) ? 'recorded' : 'learner';
					loreChecks.push(() => eligibleKnowledgeLore(this.plugin, snapshot.scope.owner, ref, role, 'projectId' in anchor ? anchor.projectId : undefined));
				}
			}
			if (item.revelation && JSON.stringify(item.revelation) !== JSON.stringify(old?.revelation)
				&& !event?.participants.some(p => p.kind === 'file' && p.role === 'scene' && p.identity === item.revelation?.sceneId)) targets.push(item.revelation);
		}
		if (loreChecks.length) await this.plugin.loreIndex.whenIdle();
		const check = () => current() && loreChecks.every(test => test());
		requireKnowledge(check(), 'A selected Lore note is unavailable, has the wrong type or does not apply to the intended project.');
		const hasEvent = targets.some(t => t.kind === 'event'), hasScene = targets.some(t => t.kind === 'scene');
		const useVerified = verified && sameOwner(verified.owner, snapshot.scope.owner) && targets.every(t => {
			const p = verified.parts.find(p => p.project.id === t.projectId);
			return t.kind === 'event' ? p?.eventsComplete : p?.scenesComplete;
		});
		const source = useVerified ? verified : targets.length ? await this.chronology(snapshot.projectId, hasEvent && hasScene ? 'both' : hasEvent ? 'world' : 'manuscript', check) : null;
		let ordered: KnowledgeChronology | null = null;
		try {
			for (const anchor of targets) {
				const part = source?.parts.find(p => p.project.id === anchor.projectId);
				requireKnowledge(anchor.kind === 'event' ? part?.eventsComplete && part.eventIds.get(anchor.eventId) : part?.scenesComplete && part.sceneIds.get(anchor.sceneId),
					'Knowledge anchor is missing, contested or outside its original project.');
			}
			// A changed history the World chronology proves out of order is refused; an unproved order is allowed.
			const histories = changedHistories(previous, items);
			if (histories.length) {
				ordered = source?.worldComplete ? null : await this.chronology(snapshot.projectId, 'world', check);
				const world = ordered ?? source!;
				for (const { item, path, records } of histories) {
					const issue = knowledgeHistoryIssue(world, records);
					if (issue) throw new Error(historyIssueText(world, item, path, issue));
				}
			}
			await this.writeLedger(snapshot, items, () => check() && (!source || source.valid()) && (!ordered || ordered.valid()), event);
			this.changed(snapshot.scope.folder + '/' + ledgerName);
		} finally { if (!useVerified) source?.dispose(); ordered?.dispose(); }
	}
	private async writeLedger(snapshot: KnowledgeSnapshot, items: readonly KnowledgeItem[], current: () => boolean, event?: KnowledgeEventParticipants) {
		const scope = this.scope(snapshot.projectId), proof = this.proofs.get(snapshot);
		requireKnowledge(proof && proof.generation === this.generation && proof.scope === JSON.stringify(scope)
			&& this.plugin.settings.activeProjectId === snapshot.projectId && current(), 'Knowledge owner, ledger or draft changed. Reopen it before saving.');
		this.recovery.assertAvailable(scope.owner);
		const identity = this.configuration(), guard = () => !this.disposed && identity === this.configuration() && current();
		const path = scope.folder + '/' + ledgerName;
		const claim = scope.claim ?? { folder: scope.folder, owner: scope.owner, ledgerId: proof.ledgerId };
		const old = proof.bytes !== null ? parseLedger(proof.bytes, claim) : null;
		const after = ledgerBytes({ kind: 'saga-knowledge', version: 2, owner: scope.owner, ledgerId: claim.ledgerId, revision: (old?.revision ?? 0) + 1, items: [...items] });
		const file = this.app.vault.getAbstractFileByPath(path);
		requireKnowledge((file ?? null) === proof.file && (!proof.file || await this.app.vault.read(proof.file) === proof.bytes) && guard(), 'Ledger changed since review.');
		if (file instanceof TFile && !event) {
			await this.app.vault.process(file, bytes => {
				requireKnowledge(bytes === proof.bytes && guard() && this.app.vault.getAbstractFileByPath(path) === file, 'Knowledge save conflict.'); return after;
			});
			requireKnowledge(await this.app.vault.read(file) === after && this.app.vault.getAbstractFileByPath(path) === file, 'Knowledge write requires review.'); return;
		}
		const operationId = event?.operationId ?? newHistoryId('operation');
		const participants: HistoryParticipant[] = [];
		if (!scope.claim) {
			const stored = this.claimProjection(await this.readConfiguration());
			requireKnowledge(JSON.stringify(stored.knowledgeClaims) === JSON.stringify(this.plugin.settings.knowledgeClaims) && guard(), 'Knowledge configuration changed.');
			const claims = knowledgeClaims([...knowledgeClaims(stored.knowledgeClaims), claim]);
			participants.push({ kind: 'configuration', path: 'data.json', before: JSON.stringify(stored), after: JSON.stringify({ ...stored, knowledgeClaims: claims }), attempted: false, outcome: 'unobserved' });
		}
		if (event) participants.push(...event.participants.slice(0, -1));
		participants.push({
			kind: 'file', role: 'knowledge', path, before: proof.bytes, after, identity: claim.ledgerId, nativeBefore: null, attempted: false, outcome: 'unobserved',
			...!scope.claim ? { temporaryPath: scope.folder + '/__saga_knowledge_pending_' + operationId + '.tmp' } : {}
		});
		if (event) participants.push(event.participants.at(-1)!);
		const journal: HistoryJournal = {
			kind: 'saga-lore-history-transaction', schemaVersion: 1, owner: scope.owner, configurationIdentity: identity, operationId,
			action: event ? 'knowledge-event' : 'knowledge-create', eventId: event?.eventId ?? null, stateIds: event?.stateIds ?? [], status: 'prepared', revision: 1, participants
		};
		await this.recovery.execute(scope.folder, journal, this.io(event?.publish), guard, !scope.claim);
	}
	recover(id: string, choice: 'rollback' | 'complete') {
		return this.serialized(async () => {
			const movesOwner = this.plugin.settings.knowledgePending?.find(p => p.operationId === id)?.ownerTransition;
			await this.recovery.recover(id, choice, this.io(undefined, movesOwner), () => !this.disposed);
			this.invalidate();
			if (movesOwner) this.plugin.notifyProjectConfigurationSaved();
			else { this.plugin.planning.refresh(); await this.plugin.loreIndex.configure(this.plugin.settings); }
		});
	}
	eventAvailable(path: string, operationId?: string) {
		requireKnowledge(!this.plugin.settings.knowledgePending?.some(p => p.operationId !== operationId && p.eventPath?.toLowerCase() === path.toLowerCase()), 'A pending Knowledge operation reserves this Event. Review its recovery record.');
	}
	pendingFor(owner: KnowledgeOwner) { return this.plugin.settings.knowledgePending?.some(p => sameOwner(p.owner, owner) || sameOwner(p.resultOwner, owner)) ?? false; }
}
