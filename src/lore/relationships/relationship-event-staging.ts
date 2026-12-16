import { Menu, Setting, setIcon, type TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { entityPill, issue, pillControl } from '../../planning/knowledge/knowledge-controls';
import {
	PENDING_EVENT_ID, applyStagedRelationshipChanges, chooseRelationshipStartNote, chooseRelationshipToChange, reviewRelationshipRecovery,
	type FixedAnchor, type StagedRelationshipChange
} from './relationship-dialogs';
import { collectionBytes, minimalVersion, requireRelationships } from './relationship-model';
import type { RelationshipSnapshot } from './relationship-storage';

/**
 * **Relationship changes** in Add timeline event (docs/lore-relationships.md#add-timeline-event): the dialog's ordinary
 * optional row, under New lore states, in Knowledge's staged form. Changes of existing relationships and new relationships
 * starting at the Event being created are staged as pills, checked against the current collection when staged and again
 * before the Event is created, and saved once it exists, in one guarded revision whose identity path reads or assigns the
 * Event's ID. The collection is read only when the author stages something.
 */
export class RelationshipEventStaging {
	readonly entries: StagedRelationshipChange[] = [];
	private summary?: HTMLElement;
	private body?: HTMLElement;
	private problem = '';
	constructor(private plugin: SagaPlugin, private projectId: string, private current: () => boolean, private suggested: () => readonly string[]) {}

	mount(parent: HTMLElement) {
		const row = new Setting(parent).setName('Relationship changes');
		row.settingEl.addClass('saga-event-optional'); row.settingEl.addClass('saga-relationship-event');
		this.summary = row.descEl;
		this.body = row.controlEl.createDiv('saga-knowledge-staged');
		this.render();
	}
	signature() { return this.entries.map(entry => ({ ...entry, label: undefined })); }

	private snapshot(): Promise<RelationshipSnapshot> { return this.plugin.relationships.snapshot(this.projectId); }
	private fixed: FixedAnchor = { target: null, title: 'the new event' };
	private stage = (entry: StagedRelationshipChange) => {
		requireRelationships(entry.kind !== 'change' || !this.entries.some(other => other.kind === 'change' && other.relationshipId === entry.relationshipId),
			'A change of this relationship is already staged for this event. Remove it first.');
		this.entries.push(entry); this.render();
	};
	private async choose(event: MouseEvent, button: HTMLElement) {
		const menu = new Menu();
		const run = (open: (ctx: { plugin: SagaPlugin; snapshot: RelationshipSnapshot; current: () => boolean }) => void) => {
			void this.snapshot().then(snapshot => {
				requireRelationships(!snapshot.unavailable, snapshot.unavailable ?? '');
				this.problem = ''; open({ plugin: this.plugin, snapshot, current: this.current });
			}).catch(error => { this.problem = issue(error); this.render(); });
		};
		menu.addItem(item => item.setTitle('Change a relationship at this event').setIcon('git-commit-horizontal')
			.onClick(() => run(ctx => { try { chooseRelationshipToChange(ctx, this.fixed, this.suggested(), this.stage); } catch (error) { this.problem = issue(error); this.render(); } })));
		menu.addItem(item => item.setTitle('New relationship starting at this event').setIcon('plus')
			.onClick(() => run(ctx => chooseRelationshipStartNote(ctx, this.fixed, this.suggested(), this.stage))));
		if (event.detail === 0) { const rect = button.getBoundingClientRect(); menu.showAtPosition({ x: rect.left, y: rect.bottom }); }
		else menu.showAtMouseEvent(event);
	}
	private render() {
		const body = this.body;
		if (!body) return;
		body.empty();
		const n = this.entries.length;
		this.summary?.setText(n ? `${n} staged ${n === 1 ? 'change' : 'changes'}, saved when the event is created.`
			: 'Relationships created or changed at this event. Optional.');
		const pills = body.createDiv('saga-knowledge-pills');
		for (const [index, entry] of this.entries.entries()) {
			const pill = entityPill(pills, entry.label, { title: entry.kind === 'change' && entry.note ? entry.label + '\n' + entry.note : entry.label });
			pillControl(pill, 'x', 'Remove staged change: ' + entry.label, () => { this.entries.splice(index, 1); this.render(); });
		}
		if (this.problem) {
			const line = body.createDiv('saga-knowledge-line');
			line.createSpan({ cls: 'saga-knowledge-issue', text: this.problem });
			if (this.plugin.settings.relationshipPending?.length) {
				const review = line.createEl('button', { text: 'Review interrupted Relationships operation', attr: { type: 'button' } });
				review.addEventListener('click', () => reviewRelationshipRecovery(this.plugin));
			}
		}
		// A collection's addition is a dashed end slot (style guide §6), as the Knowledge row's.
		const add = pills.createEl('button', { cls: 'saga-ted-add', attr: { type: 'button', 'aria-haspopup': 'menu' } });
		setIcon(add.createSpan({ attr: { 'aria-hidden': 'true' } }), 'plus'); add.createSpan({ text: 'Stage relationship change' });
		add.addEventListener('click', event => { void this.choose(event, add); });
	}

	/** Before the Event is created: every staged change still applies to the current collection. Writes nothing. */
	async check(): Promise<void> {
		if (!this.entries.length) return;
		const snapshot = await this.snapshot();
		requireRelationships(!snapshot.unavailable, snapshot.unavailable ?? '');
		try {
			const base = structuredClone(this.plugin.relationships.catalogue(snapshot));
			const next = applyStagedRelationshipChanges(this.plugin, base, this.entries, { kind: 'event', projectId: this.projectId, eventId: PENDING_EVENT_ID });
			collectionBytes({ ...next, version: minimalVersion(next.relationships) });
		} catch (error) { throw new Error('The staged relationship changes no longer apply: ' + issue(error) + ' Remove or stage them again.'); }
	}
	/** After the Event exists: one guarded revision; the identity path reads or assigns the Event's ID. */
	async save(file: TFile): Promise<void> {
		if (!this.entries.length) return;
		const snapshot = await this.snapshot();
		await this.plugin.relationships.saveWithTargets(snapshot, [{ kind: 'event', projectId: this.projectId, file }],
			(collection, anchors) => applyStagedRelationshipChanges(this.plugin, collection, this.entries, anchors[0]!), this.current);
	}
}
