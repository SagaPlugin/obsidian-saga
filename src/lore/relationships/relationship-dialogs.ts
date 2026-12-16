import { FuzzySuggestModal, Modal, Notice, Setting, setIcon, TFile, type DropdownComponent } from 'obsidian';
import type SagaPlugin from '../../main';
import { sessionDrafts } from '../../core/store';
import { DRAFT_DISCARD_LABEL, DRAFT_SAVE_LABEL, type DraftTarget } from '../../core/session-drafts';
import { actionButton } from '../../shared/action-button';
import { bindSearchDropdown, type SearchDropdownBinding, type SearchDropdownIndicator } from '../../shared/search-dropdown';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { type KnowledgeTarget } from '../../planning/knowledge/knowledge-authority';
import { targetChoices } from '../../planning/knowledge/knowledge-controls';
import { anchorKey } from '../../planning/knowledge/knowledge-model';
import { confirmAction } from '../../shared/confirm-action';
import { LORE_SCOPE_LABELS, loreScopeClass } from '../explorer/lore-explorer';
import type { KnowledgePending } from '../../planning/knowledge/knowledge-recovery';
import {
	RELATIONSHIP_ROLES, changeCount, isFormerRelationship, newRelationshipId, normalizeRelationshipNote, planReassignment, presentedLabel, relationshipChain,
	relationshipKey, relationshipPathKey, requireRelationships, typeFromDraft, typeInUse, usesType, withType,
	type LoreRelationship, type RelationshipAnchor, type RelationshipChange, type RelationshipCollection, type RelationshipDecision, type RelationshipDirectionality,
	type RelationshipRole, type RelationshipSide, type RelationshipType, type RelationshipTypeDraft
} from './relationship-model';
import { appendRelationshipChange, newRelationshipChange, withChain } from './relationship-history';
import {
	ENDED_CHOICE, anchorPhrase, becomesOfChoice, choiceOfPeriod, noteSide, periodLabel, relationshipAnchorTitles, sceneEvents, type AnchorTitle
} from './relationship-history-ui';
import type { RelationshipSnapshot } from './relationship-storage';

export function relationshipIssue(error: unknown) { return error instanceof Error ? error.message : String(error); }
/** A note's display name: its Lore index title, else its file name. */
export function loreTitle(plugin: SagaPlugin, path: string) { return plugin.loreIndex.get(path)?.title ?? path.split('/').pop()!.replace(/\.md$/iu, ''); }
/** The Lore file explorer's applicability cue for a note that does not apply to the active book, or null. */
export function applicabilityCue(plugin: SagaPlugin, path: string): { glyph: string; label: string; cls: string } | null {
	const candidate = plugin.loreIndex.get(path);
	if (!candidate) return null;
	const scope = loreScopeClass(candidate.applicability);
	if (scope === 'applies') return null;
	const glyph = scope === 'unclassified' ? '?' : scope === 'other' ? '○' : '!';
	return { glyph, label: candidate.applicability.message ?? LORE_SCOPE_LABELS[scope], cls: 'is-' + scope };
}
/** What a dialog edits against: the snapshot it opened with, the note it was opened from and its host's guard. */
export interface RelationshipContext { plugin: SagaPlugin; snapshot: RelationshipSnapshot; path: string; current: () => boolean }

/** A relationship authoring dialog. Composes a native `Modal`, as Knowledge's dialogs do, and keeps its input when a save is refused. */
class RelationshipForm {
	readonly bindings: SearchDropdownBinding[] = [];
	readonly contentEl: HTMLElement;
	private readonly modal: Modal;
	private alive = true;
	private saving = false;
	private run: (() => void) | null = null;
	constructor(readonly ctx: RelationshipContext, title: string, onClose?: () => void) {
		this.modal = new Modal(ctx.plugin.app);
		this.modal.titleEl.setText(title); this.modal.modalEl.addClass('saga-knowledge-form', 'saga-relationship-form');
		this.contentEl = this.modal.contentEl;
		this.modal.onClose = () => { this.alive = false; this.bindings.splice(0).forEach(binding => binding.dispose()); this.contentEl.empty(); onClose?.(); };
	}
	open() { this.modal.open(); }
	close() { this.modal.close(); }
	current = () => this.alive && this.ctx.current() && this.ctx.plugin.settings.activeProjectId === this.ctx.snapshot.projectId;
	muted(text: string, parent: HTMLElement = this.contentEl) { return parent.createDiv({ cls: 'saga-relationship-muted', text }); }
	/** Runs the labelled save, as its button does. */
	submit() { this.run?.(); }
	/** Cancel and the labelled save; a refusal stays in the dialog with its reason. */
	footer(label: string, save: () => Promise<unknown>, extra?: (setting: Setting) => void): HTMLElement {
		const status = this.contentEl.createDiv({ cls: 'saga-knowledge-issue', attr: { role: 'status' } });
		const setting = new Setting(this.contentEl);
		extra?.(setting);
		this.run = () => {
			if (this.saving) return;
			this.saving = true; this.contentEl.inert = true; status.setText('');
			void (async () => {
				try { requireRelationships(this.current(), 'The active project or the note changed. Reopen this dialog from the note.'); await save(); this.close(); }
				catch (error) { status.setText(relationshipIssue(error)); }
				finally { this.saving = false; this.contentEl.inert = false; }
			})();
		};
		setting.addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(b => b.setCta().setButtonText(label).onClick(() => this.run?.()));
		return status;
	}
}

interface ChooserCandidate { title: string; path: string; detail?: string; indicator?: SearchDropdownIndicator }
/** A searchable single choice: the choice fills the field, a quiet `x` clears it, and editing the text away clears it too. */
function singleChooser<T extends ChooserCandidate>(form: RelationshipForm, parent: HTMLElement, label: string, chosen: string,
	candidates: () => readonly T[], choose: (candidate: T | null) => void): SearchDropdownBinding {
	const control = parent.createDiv('saga-timeline-event-lore-control saga-timeline-event-single');
	const field = control.createDiv('saga-timeline-event-single-field');
	const input = field.createEl('input', { cls: 'saga-timeline-event-search', type: 'search', attr: { placeholder: label, 'aria-label': label, autocomplete: 'off' } });
	const reset = field.createEl('button', { cls: 'clickable-icon saga-timeline-event-icon', attr: { type: 'button', 'aria-label': 'Clear', title: 'Clear' } });
	setIcon(reset, 'x');
	let current = '';
	const show = (title: string) => { current = title; input.value = title; reset.hidden = !title; };
	show(chosen);
	reset.addEventListener('click', () => { show(''); choose(null); input.focus(); });
	input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation(); });
	input.addEventListener('input', () => { if (current && input.value !== current) { current = ''; reset.hidden = true; choose(null); } });
	const binding = bindSearchDropdown(control, input, 'relationship-' + crypto.randomUUID(), candidates, candidate => { show(candidate.title); choose(candidate); }, undefined, true, false);
	form.bindings.push(binding);
	return binding;
}
/** A Lore note chooser: the shared search dropdown over the owner's Lore index, notes applying to the active book first. */
function loreChooser(form: RelationshipForm, parent: HTMLElement, exclude: string, chosen: string | null, choose: (path: string | null) => void) {
	const { plugin } = form.ctx;
	const excluded = relationshipPathKey(exclude);
	singleChooser(form, parent, 'Search Lore', chosen ? loreTitle(plugin, chosen) : '', () => loreCandidates(plugin, excluded), candidate => choose(candidate?.path ?? null));
}
function loreCandidates(plugin: SagaPlugin, excluded = '', first: readonly string[] = []) {
	const preferred = new Set(first.map(relationshipPathKey));
	return plugin.loreIndex.all()
		.filter(note => relationshipPathKey(note.path) !== excluded)
		.sort((a, b) => Number(preferred.has(relationshipPathKey(b.path))) - Number(preferred.has(relationshipPathKey(a.path)))
			|| Number(b.applicability.applicable) - Number(a.applicability.applicable) || a.title.localeCompare(b.title) || a.path.localeCompare(b.path))
		.map(note => {
			const cue = applicabilityCue(plugin, note.path);
			return { title: note.title, path: note.path, detail: note.loreType ?? 'Unclassified', ...cue ? { indicator: { icon: cue.glyph === '?' ? 'circle-help' : cue.glyph === '!' ? 'circle-alert' : 'circle-dashed', label: cue.label } } : {} };
		});
}

/** An anchor in a dialog draft: one already stored, or an Event or Scene note chosen now (its ID is read or assigned on save). */
type DraftAnchor = { kind: 'stored'; anchor: RelationshipAnchor } | { kind: 'target'; target: KnowledgeTarget['kind']; projectId: string; path: string };
/** When a period starts: From the start (Initial), or at an Event or a Scene, chosen or not yet. */
interface DraftWhen { kind: 'initial' | 'event' | 'scene'; anchor: DraftAnchor | null }
/** An Event fixed by the dialog's opener (Event Details); named in a muted line, never changeable there. */
/** `target` null is the Event being created (Add timeline event): the change is staged and saved once the Event exists. */
export interface FixedAnchor { target: KnowledgeTarget | null; title: string }
const INITIAL: DraftWhen = { kind: 'initial', anchor: null };
const fixedWhen = (fixed: FixedAnchor): DraftWhen => !fixed.target ? { kind: 'event', anchor: null }
	: { kind: fixed.target.kind, anchor: { kind: 'target', target: fixed.target.kind, projectId: fixed.target.projectId, path: fixed.target.file.path } };
const storedWhen = (change: RelationshipChange | null): DraftWhen => change ? { kind: change.anchor.kind, anchor: { kind: 'stored', anchor: change.anchor } } : INITIAL;
/** A draft anchor's identity for the duplicate check before save: stored anchors by ID, chosen notes by path. */
const whenKey = (when: DraftWhen) => !when.anchor ? 'initial' : when.anchor.kind === 'stored' ? anchorKey(when.anchor.anchor) : 'path:' + when.anchor.path.toLowerCase();
function whenTitle(when: DraftWhen, titles: ReadonlyMap<string, AnchorTitle>): string {
	if (!when.anchor) return '';
	if (when.anchor.kind === 'stored') return titles.get(anchorKey(when.anchor.anchor))?.title ?? '';
	const name = when.anchor.path.split('/').pop()!.replace(/\.md$/iu, '');
	return when.anchor.target === 'scene' ? stripBinderOrderPrefix(name) : name;
}
function whenPhrase(when: DraftWhen, titles: ReadonlyMap<string, AnchorTitle>): string {
	if (!when.anchor) return when.kind === 'initial' ? 'the start' : when.kind === 'event' ? 'an Event' : 'a Scene';
	if (when.anchor.kind === 'stored') return anchorPhrase(when.anchor.anchor, titles);
	return (when.anchor.target === 'scene' ? 'Scene ' : '') + whenTitle(when, titles);
}
/**
 * Resolves a draft anchor for saving. A chosen note becomes a target whose ID the guarded identity path reads or assigns;
 * the returned function picks its anchor from the assigned anchors, in target order.
 */
function resolveWhen(plugin: SagaPlugin, when: DraftWhen, targets: KnowledgeTarget[], what: string): (anchors: readonly RelationshipAnchor[]) => RelationshipAnchor | null {
	if (when.kind === 'initial') return () => null;
	requireRelationships(when.anchor, `Choose an Event or a Scene for ${what}.`);
	const anchor = when.anchor;
	if (anchor.kind === 'stored') return () => anchor.anchor;
	const file = plugin.app.vault.getAbstractFileByPath(anchor.path);
	requireRelationships(file instanceof TFile, `The ${anchor.target === 'event' ? 'Event' : 'Scene'} chosen for ${what} is no longer available. Choose it again.`);
	const index = targets.findIndex(target => target.file === file);
	if (index >= 0) return anchors => anchors[index]!;
	targets.push({ kind: anchor.target, projectId: anchor.projectId, file });
	const at = targets.length - 1;
	return anchors => anchors[at]!;
}
/**
 * **Starts** or **At**: From the start (only where allowed), an Event or a Scene through the shared search over the owner's
 * Events and manuscript Scenes. Choosing a Scene says that it places the change in Manuscript order only and offers the
 * Scene's Event when it has one.
 */
function whenRow(form: RelationshipForm, parent: HTMLElement, name: string, initial: DraftWhen, allowInitial: boolean,
	titles: ReadonlyMap<string, AnchorTitle>, set: (when: DraftWhen) => void, fixed?: FixedAnchor) {
	if (fixed) { form.muted(`${name === 'At' ? 'At' : name + ' at'} ${fixed.title}`, parent).addClass('saga-relationship-fixed-anchor'); return; }
	const { plugin, snapshot } = form.ctx;
	const setting = new Setting(parent).setName(name);
	let when: DraftWhen = !allowInitial && initial.kind === 'initial' ? { kind: 'event', anchor: null } : initial;
	const select = setting.controlEl.createEl('select', { cls: 'dropdown', attr: { 'aria-label': name } });
	if (allowInitial) select.createEl('option', { value: 'initial', text: 'From the start', attr: { title: 'Holds from the start of the chronology.' } });
	select.createEl('option', { value: 'event', text: 'At an Event' });
	select.createEl('option', { value: 'scene', text: 'At a Scene' });
	select.value = when.kind;
	if (allowInitial) select.title = 'From the start: holds from the start of the chronology.';
	const field = parent.createDiv('saga-relationship-anchor-field');
	const hint = parent.createDiv('saga-relationship-anchor-hint');
	let binding: SearchDropdownBinding | null = null;
	const update = () => { set(when); renderHint(); };
	const renderHint = () => {
		hint.empty();
		if (when.kind !== 'scene') return;
		form.muted('A Scene places this change in Manuscript order only. In World time, the relationship shows as “may have changed” around it.', hint);
		const scenePath = when.anchor?.kind === 'target' ? when.anchor.path : when.anchor?.kind === 'stored' ? titles.get(anchorKey(when.anchor.anchor))?.path ?? null : null;
		const projectId = when.anchor?.kind === 'target' ? when.anchor.projectId : when.anchor?.kind === 'stored' ? when.anchor.anchor.projectId : null;
		const event = scenePath && projectId ? sceneEvents(plugin, projectId, scenePath)[0] : undefined;
		if (event) actionButton(hint, { text: 'Use its Event: ' + event.basename, icon: 'calendar-range' }).addEventListener('click', () => {
			when = { kind: 'event', anchor: { kind: 'target', target: 'event', projectId: projectId!, path: event.path } };
			select.value = 'event'; renderField(); update();
		});
	};
	const renderField = () => {
		if (binding) { binding.dispose(); form.bindings.splice(form.bindings.indexOf(binding), 1); binding = null; }
		field.empty();
		field.hidden = when.kind === 'initial';
		if (when.kind === 'initial') return;
		const kind = when.kind;
		binding = singleChooser(form, field, kind === 'event' ? 'Search Events' : 'Search Scenes', whenTitle(when, titles),
			() => targetChoices(plugin, snapshot.owner, kind), candidate => {
				when = { kind, anchor: candidate ? { kind: 'target', target: kind, projectId: candidate.projectId, path: candidate.path } : null };
				update();
			});
	};
	select.addEventListener('change', () => {
		const kind = select.value as DraftWhen['kind'];
		when = { kind, anchor: kind === when.kind ? when.anchor : null };
		renderField(); update();
	});
	renderField(); renderHint();
}

interface DraftPeriod { choice: string; when: DraftWhen; note: string; changeId: string | null }
interface RelationshipDraft {
	choice: string; counterpart: string | null; description: string; type: RelationshipTypeDraft;
	/** Add relationship: when the relationship starts. */
	starts?: DraftWhen;
	/** Edit relationship with history: its periods in chain order. The Latest typed period's choice is `choice`. */
	chain?: DraftPeriod[];
}
const NEW_TYPE = 'new';
/** The choices a note offers: every type read from its source side, and each directional type read from its target side. */
function choices(collection: RelationshipCollection) {
	return collection.types.flatMap(type => (['source', 'target'] as const).filter(side => side === 'source' || type.directionality === 'directional')
		.map(side => ({ value: type.id + '|' + side, label: presentedLabel(type, side), type, side })));
}
/** The label of a dialog choice, or Ended. */
function choiceLabel(collection: RelationshipCollection, choice: string) {
	return choice === ENDED_CHOICE ? 'Ended' : choices(collection).find(entry => entry.value === choice)?.label ?? 'a removed type';
}
/** Refuses a record that would duplicate another current relationship; former relationships never block (Latest only). */
function assertNoCurrentDuplicate(plugin: SagaPlugin, collection: RelationshipCollection, record: LoreRelationship, path: string) {
	if (isFormerRelationship(record)) return;
	const typeOf = (id: string) => collection.types.find(type => type.id === id)!;
	const key = relationshipKey(record, typeOf(record.typeId));
	const duplicate = collection.relationships.find(r => r.id !== record.id && !isFormerRelationship(r) && relationshipKey(r, typeOf(r.typeId)) === key);
	const side = noteSide(record, path), other = side === 'source' ? record.target : record.source;
	requireRelationships(!duplicate, `${loreTitle(plugin, path)} already has this “${presentedLabel(typeOf(record.typeId), side)}” relationship with ${loreTitle(plugin, other.path)}.`);
}
/**
 * A relationship change staged in **Add timeline event**, at the Event being created
 * (docs/lore-relationships.md#add-timeline-event): a change of an existing relationship, or a new relationship starting
 * there. Choices are read from `path`, as the dialog offered them. Applied by ID once the Event exists.
 */
export type StagedRelationshipChange =
	| { kind: 'change'; relationshipId: string; path: string; becomes: string; note: string; label: string }
	| { kind: 'start'; path: string; choice: string; counterpart: string; description: string; type: RelationshipTypeDraft; label: string };
/** A stand-in for the Event being created, for checking staged changes before it exists. Never saved. */
export const PENDING_EVENT_ID = 'event-00000000-0000-4000-8000-000000000000';
/** A new relationship as Add builds it (with any inline type and an optional start), checked against current relationships. */
function addRelationshipTo(plugin: SagaPlugin, collection: RelationshipCollection,
	input: { path: string; choice: string; counterpart: string; description: string; type: RelationshipTypeDraft }, start: RelationshipAnchor | null) {
	let next = collection, typeId: string, mine: RelationshipSide;
	if (input.choice === NEW_TYPE) {
		const type = typeFromDraft(input.type);
		next = withType(next, type); typeId = type.id; mine = 'source';
	} else {
		const [id, chosenSide] = input.choice.split('|') as [string, RelationshipSide];
		requireRelationships(next.types.some(type => type.id === id), 'That relationship type was removed. Choose another.');
		typeId = id; mine = chosenSide;
	}
	const self = { path: input.path }, other = { path: input.counterpart }, description = input.description.trim();
	let record: LoreRelationship = { id: newRelationshipId('relationship'), typeId,
		source: mine === 'source' ? self : other, target: mine === 'source' ? other : self, ...description ? { description } : {} };
	if (start) record = withChain(record, [{ typeId: record.typeId, reversed: false, from: newRelationshipChange(start) }], next.types);
	assertNoCurrentDuplicate(plugin, next, record, input.path);
	requireRelationships(relationshipPathKey(record.source.path) !== relationshipPathKey(record.target.path), 'A Lore note cannot have a relationship with itself.');
	return { collection: { ...next, relationships: [...next.relationships, record] }, record };
}
/** A change appended as the newest, read from the note it was chosen from, checked against current relationships. */
function changeRelationshipIn(plugin: SagaPlugin, collection: RelationshipCollection, relationshipId: string, path: string, becomes: string, note: string, anchor: RelationshipAnchor) {
	const old = collection.relationships.find(r => r.id === relationshipId);
	requireRelationships(old, 'This relationship was deleted. Close this dialog.');
	const next = appendRelationshipChange(old, becomesOfChoice(becomes, noteSide(old, path), collection.types), newRelationshipChange(anchor, note), collection.types);
	assertNoCurrentDuplicate(plugin, collection, next, path);
	return { ...collection, relationships: collection.relationships.map(r => r.id === next.id ? next : r) };
}
/** Applies staged changes at the Event's anchor, in order; any refusal refuses them all (one guarded revision). */
export function applyStagedRelationshipChanges(plugin: SagaPlugin, collection: RelationshipCollection, staged: readonly StagedRelationshipChange[], anchor: RelationshipAnchor) {
	return staged.reduce((next, entry) => entry.kind === 'change'
		? changeRelationshipIn(plugin, next, entry.relationshipId, entry.path, entry.becomes, entry.note, anchor)
		: addRelationshipTo(plugin, next, entry, anchor).collection, collection);
}
const pendingAnchor = (projectId: string): RelationshipAnchor => ({ kind: 'event', projectId, eventId: PENDING_EVENT_ID });

export interface RelationshipDialogOptions {
	relationship?: LoreRelationship; label?: string; reconnect?: boolean;
	/** After a successful save, with the relationship as saved. */
	saved?: (relationship: LoreRelationship) => void;
	/** A new relationship's other note, chosen beforehand (drawing a connection in the workspace); still changeable. */
	counterpart?: string;
	/** A new relationship starting at this Event (Event Details); the Starts choice is fixed and named. */
	fixedStart?: FixedAnchor;
	/** Add timeline event: the relationship is checked and staged for the Event being created, not saved. */
	stage?: (entry: StagedRelationshipChange) => void;
}
/**
 * **Add relationship** / **Edit relationship**: the relationship as this note reads it (a type, from this note's side),
 * the other note, and an optional plain-text description. Orientation is the choice itself: a directional type is
 * offered from both sides. A new type can be created inline. **Reconnect** chooses a replacement for an unresolved note.
 * Add has one optional **Starts** choice, From the start by default. Edit corrects what was recorded: on a relationship
 * with history it adds the **History** list, says that changing the type corrects the Latest period, and offers
 * **Change relationship…** to record that it changed in the story.
 */
export function openRelationshipDialog(ctx: RelationshipContext, options: RelationshipDialogOptions = {}) {
	const { plugin, snapshot, path } = ctx, existing = options.relationship;
	const catalogue = plugin.relationships.catalogue(snapshot);
	const form = new RelationshipForm(ctx, options.reconnect ? 'Reconnect relationship' : existing ? 'Edit relationship' : 'Add relationship');
	const owner = snapshot.owner;
	const target: DraftTarget = { projectId: snapshot.projectId, kind: 'relationship',
		id: existing?.id ?? 'new:' + owner.kind + ':' + owner.id + ':' + path + (options.fixedStart ? ':' + (options.fixedStart.target?.file.path ?? 'new-event') : ''), field: 'relationship' };
	const side: RelationshipSide | null = existing ? noteSide(existing, path) : null;
	const offered = choices(catalogue);
	// A mutual type is one choice whichever side the note is on.
	const existingType = existing && catalogue.types.find(type => type.id === existing.typeId);
	const initialChoice = existing && side ? existing.typeId + '|' + (existingType?.directionality === 'mutual' ? 'source' : side)
		: offered.find(choice => choice.label === options.label)?.value ?? '';
	const chain = existing?.history ? relationshipChain(existing) : null;
	const titles = existing?.history ? relationshipAnchorTitles(plugin, owner, [existing]) : new Map<string, AnchorTitle>();
	const initial: RelationshipDraft = {
		choice: initialChoice, counterpart: existing && side ? (side === 'source' ? existing.target : existing.source).path : null,
		description: existing?.description ?? '', type: { label: '', directionality: 'mutual', role: 'general' },
		...!existing ? { starts: options.fixedStart ? fixedWhen(options.fixedStart) : INITIAL } : {},
		...chain && side ? { chain: chain.map(period => ({ choice: choiceOfPeriod(period, side, catalogue.types), when: storedWhen(period.from), note: period.from?.note ?? '', changeId: period.from?.id ?? null })) } : {},
	};
	const base = JSON.stringify(initial), kept = options.stage ? undefined : sessionDrafts.get(target);
	const state: RelationshipDraft = kept ? JSON.parse(kept.value) as RelationshipDraft : structuredClone(initial);
	/** The Latest typed period of the History draft: the last, or the one before a final Ended. Its choice is `state.choice`. */
	const latestOf = () => state.chain ? state.chain.length - (state.chain[state.chain.length - 1]!.choice === ENDED_CHOICE ? 2 : 1) : -1;
	const effective = () => (state.chain ?? []).map((period, j) => j === latestOf() ? { ...period, choice: state.choice } : period);
	if (options.reconnect) state.counterpart = null;
	else if (!existing && options.counterpart && !kept) state.counterpart = options.counterpart;
	if (options.fixedStart) state.starts = fixedWhen(options.fixedStart);
	form.muted((existing ? 'Between ' : 'From ') + loreTitle(plugin, path) + (existing && initial.counterpart && !options.reconnect ? ' and ' + loreTitle(plugin, initial.counterpart) : ''));
	const relationship = new Setting(form.contentEl).setName('Relationship');
	const typeFields = form.contentEl.createDiv('saga-relationship-new-type');
	// Edit versus Change (contract §7.6): a changed type on a relationship with history corrects the Latest period.
	const notice = form.contentEl.createDiv('saga-relationship-notice');
	const renderNotice = () => {
		notice.empty();
		notice.hidden = !chain || state.choice === initialChoice || options.reconnect === true;
		if (notice.hidden || !chain) return;
		const since = state.chain?.[latestOf()]?.when ?? INITIAL;
		form.muted(`This corrects what the relationship is ${since.kind === 'initial' ? 'from the start' : 'since ' + whenPhrase(since, titles)}. If it changed in the story, record the change instead.`, notice);
		actionButton(notice, { text: 'Change relationship…', icon: 'git-commit-horizontal' }).addEventListener('click', () => openChange());
	};
	let relationshipSelect: DropdownComponent | null = null;
	relationship.addDropdown(dropdown => {
		relationshipSelect = dropdown;
		dropdown.addOption('', 'Choose a relationship');
		for (const choice of offered) dropdown.addOption(choice.value, choice.label);
		dropdown.addOption(NEW_TYPE, 'New relationship type…');
		dropdown.setValue(offered.some(choice => choice.value === state.choice) || state.choice === NEW_TYPE ? state.choice : '');
		dropdown.onChange(value => { state.choice = value; typeFields.hidden = value !== NEW_TYPE; renderNotice(); renderHistory(); });
	});
	typeFields.hidden = state.choice !== NEW_TYPE;
	renderTypeFields(typeFields, state.type, 0);
	renderNotice();
	if (!existing || options.reconnect) loreChooser(form, new Setting(form.contentEl).setName(options.reconnect ? 'Replacement Lore note' : 'Lore note').controlEl, path, state.counterpart, value => { state.counterpart = value; });
	if (!existing) whenRow(form, form.contentEl, 'Starts', state.starts ?? INITIAL, true, titles, when => { state.starts = when; }, options.fixedStart);
	new Setting(form.contentEl).setName('Description').setDesc('Optional plain text. Links typed here are not kept up to date.')
		.addTextArea(text => { text.setValue(state.description).onChange(value => { state.description = value; }); text.inputEl.rows = 3; });
	// History (Edit, when changes exist): the periods in chain order, each editable or removable, and earlier insertion.
	const historyEl = form.contentEl.createDiv('saga-relationship-history');
	const historyIssue = form.contentEl.createDiv({ cls: 'saga-knowledge-issue', attr: { role: 'status' } });
	const renderHistory = () => {
		historyEl.empty(); historyIssue.setText('');
		if (!state.chain || options.reconnect) { historyEl.hidden = true; return; }
		historyEl.hidden = false;
		historyEl.createDiv({ cls: 'saga-relationship-history-heading', text: 'History' });
		const list = historyEl.createDiv({ cls: 'saga-relationship-history-list', attr: { role: 'list' } });
		const latestChoice = state.choice === NEW_TYPE ? '' : state.choice, latestIndex = latestOf();
		state.chain.forEach((period, i) => {
			const row = list.createDiv({ cls: 'saga-relationship-history-row', attr: { role: 'listitem' } });
			const text = row.createDiv('saga-relationship-history-text');
			const label = i === latestIndex ? latestChoice ? choiceLabel(catalogue, latestChoice) : state.type.label || 'A new type' : choiceLabel(catalogue, period.choice);
			text.createSpan({ cls: 'saga-relationship-history-label', text: label });
			text.createSpan({ cls: 'saga-relationship-muted', text: ' · ' + (period.when.kind === 'initial' ? 'from the start' : (i ? 'at ' : 'from ') + whenPhrase(period.when, titles)) });
			if (period.note) text.createSpan({ cls: 'saga-relationship-muted', text: ' — ' + period.note });
			const actions = row.createDiv('saga-relationship-type-actions');
			if (i > 0) actionIcon(actions, 'list-plus', 'Insert an earlier change before this one', () => editPeriod(i, true));
			actionIcon(actions, 'pencil', i ? 'Edit change' : 'Edit start', () => editPeriod(i, false));
			if (period.when.kind !== 'initial') actionIcon(actions, 'trash-2', i ? 'Remove change' : 'Start from the start', () => removePeriod(i)).addClass('saga-relationship-danger');
		});
	};
	/** Applies an edited History draft, checking the chain's rules in the writer's terms before anything is saved. */
	const applyChain = (next: DraftPeriod[]) => {
		const choicesNow = next.map(period => period.choice);
		requireRelationships(choicesNow[0] !== ENDED_CHOICE, 'A relationship cannot begin as Ended.');
		for (let j = 1; j < next.length; j++) requireRelationships(choicesNow[j] !== choicesNow[j - 1], choicesNow[j] === ENDED_CHOICE
			? 'The relationship is already Ended at that point.' : 'The relationship is already that at that point. Choose what it becomes.');
		const keys = next.filter(period => period.when.kind !== 'initial').map(period => whenKey(period.when));
		requireRelationships(new Set(keys).size === keys.length, 'This relationship already has a change at that Event or Scene. Choose another, or edit that change.');
		state.chain = next;
		// The Latest typed period may have moved (a removed or inserted change): the Relationship field follows it.
		state.choice = next[latestOf()]!.choice;
		relationshipSelect?.setValue(state.choice); typeFields.hidden = state.choice !== NEW_TYPE;
		renderNotice(); renderHistory();
	};
	const removePeriod = (i: number) => {
		const current = effective();
		try {
			if (i === 0) applyChain([{ ...current[0]!, when: INITIAL, note: '', changeId: null }, ...current.slice(1)]);
			else {
				const next = current.filter((_period, j) => j !== i);
				requireRelationships(i >= next.length || next[i]!.choice !== next[i - 1]!.choice,
					'Removing this change would leave the same period twice in a row. Remove the change after it first, or edit it.');
				applyChain(next);
			}
		} catch (error) { historyIssue.setText(relationshipIssue(error)); }
	};
	const editPeriod = (i: number, insert: boolean) => {
		const current = effective(), period = insert ? null : current[i]!;
		openPeriodEditor(ctx, {
			title: insert ? 'Insert an earlier change' : i ? 'Edit change' : 'Edit start', catalogue, titles,
			choice: period?.choice ?? '', when: period?.when ?? { kind: 'event', anchor: null }, note: period?.note ?? '',
			first: !insert && i === 0, latest: !insert && i === latestOf(),
			apply: (choice, when, note) => {
				// A change keeps its ID while it stays at the same Event or Scene.
				const draft: DraftPeriod = { choice, when, note: normalizeRelationshipNote(note), changeId: period && whenKey(period.when) === whenKey(when) ? period.changeId : null };
				applyChain(insert ? [...current.slice(0, i), draft, ...current.slice(i)] : current.map((entry, j) => j === i ? draft : entry));
			},
		});
	};
	renderHistory();
	if (kept) {
		form.contentEl.createDiv({ text: 'Not saved: ' + kept.message, cls: 'saga-knowledge-issue' });
		const discard = actionButton(form.contentEl.createDiv('saga-relationship-actions'), { text: DRAFT_DISCARD_LABEL, icon: 'x' });
		discard.addEventListener('click', () => { sessionDrafts.discard(target); form.close(); openRelationshipDialog(ctx, options); });
	}
	// Resume guidance (Add): a matching former relationship is offered for resumption rather than duplicated silently.
	const guidance = form.contentEl.createDiv('saga-relationship-notice');
	guidance.hidden = true;
	let addAnyway = false;
	const former = () => {
		if (existing || !state.choice || state.choice === NEW_TYPE || !state.counterpart || !snapshot.collection) return null;
		const [typeId, chosenSide] = state.choice.split('|') as [string, RelationshipSide];
		const type = catalogue.types.find(entry => entry.id === typeId);
		if (!type) return null;
		const probe = { typeId, source: { path: chosenSide === 'source' ? path : state.counterpart }, target: { path: chosenSide === 'source' ? state.counterpart : path } };
		return snapshot.collection.relationships.find(r => isFormerRelationship(r) && r.typeId === typeId && relationshipKey(r, type) === relationshipKey(probe, type)) ?? null;
	};
	const openChange = () => {
		// Change is a separate action: it carries a changed type over as what the relationship becomes, never other edits.
		const others = { ...state, choice: initial.choice }, baseline = { ...initial };
		if (JSON.stringify(others) !== JSON.stringify(baseline)) { historyIssue.setText('Save or cancel your other edits first, then record the change.'); return; }
		const becomes = state.choice !== initialChoice && state.choice !== NEW_TYPE ? state.choice : undefined;
		form.close();
		openRelationshipChangeDialog(ctx, existing!, { ...becomes ? { becomes } : {} });
	};
	form.footer(kept ? DRAFT_SAVE_LABEL : existing ? 'Save relationship' : 'Add relationship', async () => {
		let saved: LoreRelationship | null = null;
		const match = !addAnyway ? former() : null;
		if (match) {
			guidance.empty(); guidance.hidden = false;
			const ended = match.history?.ended, endTitles = relationshipAnchorTitles(plugin, owner, [match]);
			form.muted(`${loreTitle(plugin, match.source.path)} and ${loreTitle(plugin, match.target.path)} had this relationship before${ended ? '; it ended at ' + anchorPhrase(ended.anchor, endTitles) : ''}. Resume it to keep its history, or add a new one.`, guidance);
			const actions = guidance.createDiv('saga-relationship-actions');
			actionButton(actions, { text: 'Resume relationship…', icon: 'rotate-ccw', accent: true }).addEventListener('click', () => {
				form.close(); openRelationshipChangeDialog(ctx, match, { becomes: state.choice, ...options.fixedStart ? { fixed: options.fixedStart } : {}, ...options.stage ? { stage: options.stage } : {} });
			});
			actionButton(actions, { text: 'Add a new one', icon: 'plus' }).addEventListener('click', () => { addAnyway = true; guidance.hidden = true; form.submit(); });
			throw new Error('Choose how to continue.');
		}
		if (options.stage && !existing) {
			// Staged for the Event being created: checked now against the current relationships, saved with the Event.
			requireRelationships(state.choice, 'Choose a relationship.');
			requireRelationships(state.counterpart, 'Choose the other Lore note.');
			const input = { path, choice: state.choice, counterpart: state.counterpart, description: state.description, type: { ...state.type } };
			addRelationshipTo(plugin, structuredClone(catalogue), input, pendingAnchor(snapshot.projectId));
			const label = state.choice === NEW_TYPE ? normalizeRelationshipNote(state.type.label) : choiceLabel(catalogue, state.choice);
			options.stage({ kind: 'start', ...input, label: `${loreTitle(plugin, path)} — ${label} — ${loreTitle(plugin, state.counterpart)} · starts` });
			return;
		}
		try {
			requireRelationships(state.choice, 'Choose a relationship.');
			requireRelationships(state.counterpart, 'Choose the other Lore note.');
			const counterpart = state.counterpart;
			const targets: KnowledgeTarget[] = [];
			const startAt = !existing && state.starts ? resolveWhen(plugin, state.starts, targets, 'the start') : null;
			const periods = state.chain?.map((period, i) => ({ period, at: resolveWhen(plugin, period.when, targets, i ? 'a change' : 'the start') })) ?? null;
			await plugin.relationships.saveWithTargets(snapshot, targets, (collection, anchors) => {
				if (!existing) {
					const added = addRelationshipTo(plugin, collection, { path, choice: state.choice, counterpart, description: state.description, type: state.type }, startAt?.(anchors) ?? null);
					saved = added.record;
					return added.collection;
				}
				let next = collection, typeId: string, mine: RelationshipSide;
				if (state.choice === NEW_TYPE) {
					const type = typeFromDraft(state.type);
					next = withType(next, type); typeId = type.id; mine = 'source';
				} else {
					const [id, chosenSide] = state.choice.split('|') as [string, RelationshipSide];
					requireRelationships(next.types.some(type => type.id === id), 'That relationship type was removed. Choose another.');
					typeId = id; mine = chosenSide;
					// A mutual record keeps the orientation it was stored with.
					if (side && next.types.find(type => type.id === id)?.directionality === 'mutual') mine = side;
				}
				const old = existing && next.relationships.find(r => r.id === existing.id);
				requireRelationships(!existing || old, 'This relationship was deleted. Close this dialog.');
				const self = old && side ? old[side] : { path }, other = old && side && !options.reconnect ? old[side === 'source' ? 'target' : 'source'] : { path: counterpart };
				const description = state.description.trim();
				let record: LoreRelationship = { id: existing?.id ?? newRelationshipId('relationship'), typeId,
					source: mine === 'source' ? self : other, target: mine === 'source' ? other : self, ...description ? { description } : {} };
				if (old?.history && side) {
					// The history as edited, read against the record's current orientation; the Latest typed period is the
					// Relationship choice. `withChain` keeps Latest the unreversed reading.
					const draftChain = periods ?? [];
					const oriented: LoreRelationship = { ...record, typeId: old.typeId, source: side === 'source' ? self : other, target: side === 'source' ? other : self, history: old.history };
					const latestChoice = typeId + '|' + (next.types.find(type => type.id === typeId)?.directionality === 'mutual' ? 'source' : mine);
					const latest = draftChain.length - (draftChain[draftChain.length - 1]?.period.choice === ENDED_CHOICE ? 2 : 1);
					const rebuilt = draftChain.map(({ period, at }, i) => {
						const anchor = at(anchors);
						const becomes = becomesOfChoice(i === latest ? latestChoice : period.choice, side, next.types);
						const from: RelationshipChange | null = anchor ? { id: period.changeId ?? newRelationshipId('relationship-change'), anchor, ...period.note ? { note: normalizeRelationshipNote(period.note) } : {} } : null;
						return 'ended' in becomes ? { typeId: null, reversed: false, from } : { typeId: becomes.typeId, reversed: becomes.reversed, from };
					});
					record = withChain(oriented, rebuilt, next.types);
				}
				assertNoCurrentDuplicate(plugin, next, record, path);
				requireRelationships(relationshipPathKey(record.source.path) !== relationshipPathKey(record.target.path), 'A Lore note cannot have a relationship with itself.');
				saved = record;
				return { ...next, relationships: next.relationships.map(r => r.id === record.id ? record : r) };
			}, form.current);
		} catch (error) {
			sessionDrafts.refuse(target, JSON.stringify(state), base, relationshipIssue(error), { context: { note: path } }); throw error;
		}
		sessionDrafts.discard(target);
		if (saved) options.saved?.(saved);
	}, setting => {
		if (existing && !options.reconnect) setting.addButton(b => b.setButtonText('Change relationship…').onClick(() => openChange()));
	});
	form.open();
}

/** The period editor of Edit's History list: what the period is, when it starts and its note. Applies to the Edit draft. */
function openPeriodEditor(ctx: RelationshipContext, options: {
	title: string; catalogue: RelationshipCollection; titles: ReadonlyMap<string, AnchorTitle>;
	choice: string; when: DraftWhen; note: string; first: boolean; latest: boolean;
	apply: (choice: string, when: DraftWhen, note: string) => void;
}) {
	const form = new RelationshipForm(ctx, options.title);
	let choice = options.choice, when = options.when, note = options.note;
	const becomes = new Setting(form.contentEl).setName(options.first ? 'Is' : 'Becomes');
	becomes.addDropdown(dropdown => {
		dropdown.addOption('', 'Choose a relationship');
		for (const entry of choices(options.catalogue)) dropdown.addOption(entry.value, entry.label);
		if (!options.first) dropdown.addOption(ENDED_CHOICE, 'Ended');
		dropdown.setValue(choice).onChange(value => { choice = value; });
		dropdown.setDisabled(options.latest);
	});
	if (options.latest) becomes.setDesc('Correct it with Relationship in Edit relationship.');
	whenRow(form, form.contentEl, options.first ? 'Starts' : 'At', when, options.first, options.titles, value => { when = value; });
	new Setting(form.contentEl).setName('Note').setDesc('Optional plain text, such as “after the scandal”. Not kept up to date.')
		.addText(text => text.setValue(note).onChange(value => { note = value; }));
	form.footer(options.title.startsWith('Insert') ? 'Insert change' : 'Apply', async () => {
		requireRelationships(choice, 'Choose what the relationship is.');
		requireRelationships(when.kind === 'initial' || when.anchor, 'Choose an Event or a Scene.');
		options.apply(choice, when, when.kind === 'initial' ? '' : note);
	});
	form.open();
}

export interface RelationshipChangeOptions {
	/** The Event the change is recorded at (Event Details); named in a muted line. */
	fixed?: FixedAnchor;
	/** A dialog choice preselected as what the relationship becomes. */
	becomes?: string;
	/** Add timeline event: the change is checked and staged for the Event being created, not saved. */
	stage?: (entry: StagedRelationshipChange) => void;
}
/**
 * **Change relationship…**: records that the relationship changed in the story, at an Event or a Scene: it becomes another
 * type, the same type read the other way, or Ended; an Ended relationship resumes the same way. The change is appended as
 * the newest and Latest follows, in one guarded revision; an Event or Scene without an ID gets one through the guarded
 * identity path. Refused saves keep the input as a session draft keyed by the relationship.
 */
export function openRelationshipChangeDialog(ctx: RelationshipContext, relationship: LoreRelationship, options: RelationshipChangeOptions = {}) {
	const { plugin, snapshot, path } = ctx, catalogue = plugin.relationships.catalogue(snapshot), side = noteSide(relationship, path);
	const form = new RelationshipForm(ctx, isFormerRelationship(relationship) ? 'Resume relationship' : 'Change relationship');
	const target: DraftTarget = { projectId: snapshot.projectId, kind: 'relationship', id: relationship.id, field: 'change' };
	interface ChangeDraft { becomes: string; when: DraftWhen; note: string }
	const initial: ChangeDraft = { becomes: options.becomes ?? '', when: options.fixed ? fixedWhen(options.fixed) : { kind: 'event', anchor: null }, note: '' };
	const base = JSON.stringify(initial), kept = options.stage ? undefined : sessionDrafts.get(target);
	const state: ChangeDraft = kept ? JSON.parse(kept.value) as ChangeDraft : structuredClone(initial);
	if (options.fixed) state.when = fixedWhen(options.fixed);
	const chain = relationshipChain(relationship), latest = chain[chain.length - 1]!;
	const other = side === 'source' ? relationship.target : relationship.source;
	form.muted(`${loreTitle(plugin, path)} and ${loreTitle(plugin, other.path)} · ${latest.typeId === null ? 'Ended' : 'now ' + periodLabel(latest, side, catalogue.types)}`);
	new Setting(form.contentEl).setName('Becomes').addDropdown(dropdown => {
		dropdown.addOption('', 'Choose what it becomes');
		for (const choice of choices(catalogue)) dropdown.addOption(choice.value, choice.label);
		if (latest.typeId !== null) dropdown.addOption(ENDED_CHOICE, 'Ended');
		dropdown.setValue(state.becomes).onChange(value => { state.becomes = value; });
	});
	whenRow(form, form.contentEl, 'At', state.when, false, new Map(), when => { state.when = when; }, options.fixed);
	new Setting(form.contentEl).setName('Note').setDesc('Optional plain text, such as “after the scandal”. Not kept up to date.')
		.addText(text => text.setValue(state.note).onChange(value => { state.note = value; }));
	if (kept) {
		form.contentEl.createDiv({ text: 'Not saved: ' + kept.message, cls: 'saga-knowledge-issue' });
		const discard = actionButton(form.contentEl.createDiv('saga-relationship-actions'), { text: DRAFT_DISCARD_LABEL, icon: 'x' });
		discard.addEventListener('click', () => { sessionDrafts.discard(target); form.close(); openRelationshipChangeDialog(ctx, relationship, options); });
	}
	form.footer(options.stage ? 'Add change' : kept ? DRAFT_SAVE_LABEL : 'Record change', async () => {
		if (options.stage) {
			// Staged for the Event being created: checked now against the current relationships, saved with the Event.
			requireRelationships(state.becomes, 'Choose what the relationship becomes.');
			changeRelationshipIn(plugin, structuredClone(catalogue), relationship.id, path, state.becomes, state.note, pendingAnchor(snapshot.projectId));
			const now = latest.typeId === null ? null : periodLabel(latest, side, catalogue.types);
			const reading = state.becomes === ENDED_CHOICE ? `${now ?? ''} — ${loreTitle(plugin, other.path)} · ended`
				: now ? `${now} → ${choiceLabel(catalogue, state.becomes)} — ${loreTitle(plugin, other.path)}` : `${choiceLabel(catalogue, state.becomes)} — ${loreTitle(plugin, other.path)} · resumes`;
			options.stage({ kind: 'change', relationshipId: relationship.id, path, becomes: state.becomes, note: state.note, label: `${loreTitle(plugin, path)} — ${reading}` });
			return;
		}
		try {
			requireRelationships(state.becomes, 'Choose what the relationship becomes.');
			const targets: KnowledgeTarget[] = [], at = resolveWhen(plugin, state.when, targets, 'the change');
			await plugin.relationships.saveWithTargets(snapshot, targets, (collection, anchors) =>
				changeRelationshipIn(plugin, collection, relationship.id, path, state.becomes, state.note, at(anchors)!), form.current);
		} catch (error) {
			sessionDrafts.refuse(target, JSON.stringify(state), base, relationshipIssue(error), { context: { note: path } }); throw error;
		}
		sessionDrafts.discard(target);
	});
	form.open();
}

/** Event Details' **Change a relationship at this Event**: choose the relationship (the Event's participants' first), then record the change there. */
export function chooseRelationshipToChange(ctx: Omit<RelationshipContext, 'path'>, fixed: FixedAnchor, suggested: readonly string[], stage?: (entry: StagedRelationshipChange) => void) {
	const { plugin, snapshot } = ctx, collection = snapshot.collection;
	requireRelationships(collection?.relationships.length, 'This project has no relationships yet. Add one with New relationship starting at this Event.');
	const preferred = new Set(suggested.map(relationshipPathKey));
	const types = new Map(collection.types.map(type => [type.id, type]));
	const score = (r: LoreRelationship) => Number(preferred.has(relationshipPathKey(r.source.path))) + Number(preferred.has(relationshipPathKey(r.target.path)));
	const items = [...collection.relationships].sort((a, b) => score(b) - score(a));
	const label = (r: LoreRelationship) => `${loreTitle(plugin, r.source.path)} — ${types.get(r.typeId)?.label ?? 'Unknown type'} — ${loreTitle(plugin, r.target.path)}${isFormerRelationship(r) ? ' · ended' : ''}`;
	const chooser = new (class extends FuzzySuggestModal<LoreRelationship> {
		getItems() { return items; }
		getItemText(item: LoreRelationship) { return label(item); }
		onChooseItem(item: LoreRelationship) { openRelationshipChangeDialog({ ...ctx, path: item.source.path }, item, { fixed, ...stage ? { stage } : {} }); }
	})(plugin.app);
	chooser.setPlaceholder('Choose the relationship that changes at ' + fixed.title); chooser.open();
}
/** Event Details' **New relationship starting at this Event**: choose the first note (the Event's participants first), then Add with the start fixed. */
export function chooseRelationshipStartNote(ctx: Omit<RelationshipContext, 'path'>, fixed: FixedAnchor, suggested: readonly string[], stage?: (entry: StagedRelationshipChange) => void) {
	const { plugin } = ctx, notes = loreCandidates(plugin, '', suggested);
	const chooser = new (class extends FuzzySuggestModal<ChooserCandidate> {
		getItems() { return notes; }
		getItemText(item: ChooserCandidate) { return item.title; }
		onChooseItem(item: ChooserCandidate) { openRelationshipDialog({ ...ctx, path: item.path }, { fixedStart: fixed, ...stage ? { stage } : {} }); }
	})(plugin.app);
	chooser.setPlaceholder('Choose the first Lore note of the new relationship'); chooser.open();
}

/** Label, directionality, reverse label and role of a type; colour only in the type editor. */
function renderTypeFields(parent: HTMLElement, draft: RelationshipTypeDraft, inUse: number, withColor = false) {
	new Setting(parent).setName('Label').addText(text => text.setPlaceholder('Mentor of').setValue(draft.label).onChange(value => { draft.label = value; }));
	const direction = new Setting(parent).setName('Directionality');
	const reverse = new Setting(parent).setName('Reverse label').setDesc('How the other note reads it, such as “Student of”. Optional.');
	const role = new Setting(parent).setName('Structural role');
	let roleSelect: HTMLSelectElement | null = null;
	const sync = () => {
		reverse.settingEl.hidden = draft.directionality !== 'directional';
		if (roleSelect) for (const option of Array.from(roleSelect.options)) {
			const fixed = RELATIONSHIP_ROLES[option.value as RelationshipRole].directionality;
			option.disabled = !!fixed && fixed !== draft.directionality;
		}
	};
	// Short choices keep the native select compact; the explanation is the description.
	direction.setDesc(inUse ? `Fixed while ${inUse} relationship${inUse === 1 ? ' uses' : 's use'} this type. To change it, reassign them to a type with the intended directionality.`
		: 'Mutual reads the same from both notes; directional has a source and a target.');
	direction.addDropdown(dropdown => {
		dropdown.addOption('mutual', 'Mutual').addOption('directional', 'Directional');
		dropdown.setValue(draft.directionality).onChange(value => { draft.directionality = value as RelationshipDirectionality; sync(); });
		dropdown.setDisabled(inUse > 0);
	});
	reverse.addText(text => text.setValue(draft.reverseLabel ?? '').onChange(value => { draft.reverseLabel = value; }));
	role.addDropdown(dropdown => {
		for (const [value, entry] of Object.entries(RELATIONSHIP_ROLES)) dropdown.addOption(value, entry.label);
		dropdown.setValue(draft.role).onChange(value => {
			draft.role = value as RelationshipRole;
			role.setDesc(RELATIONSHIP_ROLES[draft.role].orientation || 'Informs structured layouts only; any Lore types can take part.');
		});
		roleSelect = dropdown.selectEl;
	});
	role.setDesc(RELATIONSHIP_ROLES[draft.role].orientation || 'Informs structured layouts only; any Lore types can take part.');
	if (withColor) {
		const color = new Setting(parent).setName('Colour').setDesc(draft.color ?? 'None');
		color.addColorPicker(picker => { if (draft.color) picker.setValue(draft.color); picker.onChange(value => { draft.color = value; color.setDesc(value); }); });
		color.addExtraButton(button => button.setIcon('x').setTooltip('Clear colour').onClick(() => { draft.color = undefined; color.setDesc('None'); }));
	}
	sync();
}

/** **Relationship types**: the owner's catalogue, with create, edit, reassign and remove. Reads its owner's snapshot again after each save. */
export function openRelationshipTypes(ctx: RelationshipContext) {
	const { plugin } = ctx;
	let snapshot = ctx.snapshot, alive = true;
	const modal = new Modal(plugin.app);
	modal.titleEl.setText('Relationship types'); modal.modalEl.addClass('saga-knowledge-form', 'saga-relationship-form');
	const list = modal.contentEl.createDiv('saga-relationship-types');
	const status = modal.contentEl.createDiv({ cls: 'saga-knowledge-issue', attr: { role: 'status' } });
	const reread = () => {
		void plugin.relationships.snapshot(snapshot.projectId).then(next => { if (alive) { snapshot = next; draw(); } })
			.catch(error => { if (alive) status.setText(relationshipIssue(error)); });
	};
	const unsubscribe = plugin.relationships.subscribe(reread);
	const context = (): RelationshipContext => ({ ...ctx, snapshot, current: () => alive && ctx.current() });
	const draw = () => {
		list.empty(); status.setText('');
		const collection = plugin.relationships.catalogue(snapshot);
		if (!snapshot.collection) list.createDiv({ cls: 'saga-relationship-muted', text: 'The starter types are saved with your first relationship or type change.' });
		for (const type of collection.types) {
			const used = typeInUse(collection, type.id);
			const row = list.createDiv('saga-relationship-type-row');
			const dot = row.createSpan({ cls: 'saga-relationship-dot' + (type.color ? '' : ' is-uncolored'), attr: { 'aria-hidden': 'true' } });
			if (type.color) dot.setCssProps({ '--saga-relationship-color': type.color });
			const text = row.createDiv('saga-relationship-type-text');
			text.createSpan({ cls: 'saga-relationship-type-label', text: type.label + (type.reverseLabel ? ' / ' + type.reverseLabel : '') });
			text.createSpan({ cls: 'saga-relationship-muted', text: [type.directionality === 'mutual' ? 'Mutual' : 'Directional', RELATIONSHIP_ROLES[type.role].label,
				used ? used + (used === 1 ? ' relationship' : ' relationships') : 'Unused'].join(' · ') });
			const actions = row.createDiv('saga-relationship-type-actions');
			actionIcon(actions, 'pencil', 'Edit ' + type.label, () => openTypeEditor(context(), type));
			if (used) actionIcon(actions, 'arrow-left-right', 'Reassign relationships of ' + type.label, () => openReassignment(context(), type, false));
			actionIcon(actions, 'trash-2', 'Remove ' + type.label, async () => {
				if (used) { openReassignment(context(), type, true); return; }
				if (!await confirmAction(plugin.app, 'Remove relationship type', `Remove “${type.label}”? No relationship uses it.`, 'Remove type', { destructive: true })) return;
				await plugin.relationships.save(snapshot, c => {
					requireRelationships(!typeInUse(c, type.id), `“${type.label}” is now in use. Reassign or delete its relationships first.`);
					return { ...c, types: c.types.filter(entry => entry.id !== type.id) };
				}, context().current);
			}).addClass('saga-relationship-danger');
		}
	};
	const footer = new Setting(modal.contentEl);
	footer.addButton(b => b.setButtonText('New type').setIcon('plus').onClick(() => openTypeEditor(context())));
	footer.addButton(b => b.setButtonText('Close').onClick(() => modal.close()));
	modal.onClose = () => { alive = false; unsubscribe(); modal.contentEl.empty(); };
	draw();
	modal.open();
}
function actionIcon(parent: HTMLElement, icon: string, label: string, run: () => void | Promise<unknown>) {
	const button = parent.createEl('button', { cls: 'clickable-icon saga-relationship-icon', attr: { type: 'button', 'aria-label': label, title: label } });
	setIcon(button, icon);
	button.addEventListener('click', event => { event.stopPropagation(); void Promise.resolve().then(run).catch(error => new Notice(relationshipIssue(error))); });
	return button;
}

/** **New relationship type** / **Edit relationship type**. Directionality is fixed while the type is in use (O1). */
function openTypeEditor(ctx: RelationshipContext, type?: RelationshipType) {
	const collection = ctx.plugin.relationships.catalogue(ctx.snapshot), inUse = type ? typeInUse(collection, type.id) : 0;
	const form = new RelationshipForm(ctx, type ? 'Edit relationship type' : 'New relationship type');
	const draft: RelationshipTypeDraft = type ? { label: type.label, directionality: type.directionality, role: type.role, reverseLabel: type.reverseLabel, color: type.color }
		: { label: '', directionality: 'mutual', role: 'general' };
	renderTypeFields(form.contentEl, draft, inUse, true);
	form.footer(type ? 'Save type' : 'Create type', () => ctx.plugin.relationships.save(ctx.snapshot, c => withType(c, typeFromDraft(draft, type?.id)), form.current));
	form.open();
}

/**
 * Explicit reassignment or deletion of every relationship of a type, before removing it or to change directionality.
 * Nothing is chosen by default. Between mutual and directional types each record's orientation is confirmed, and a
 * reassignment that would duplicate another relationship is refused for that record, never merged.
 */
function openReassignment(ctx: RelationshipContext, type: RelationshipType, remove: boolean) {
	const { plugin } = ctx, collection = plugin.relationships.catalogue(ctx.snapshot);
	const form = new RelationshipForm(ctx, remove ? 'Remove “' + type.label + '”' : 'Reassign “' + type.label + '”');
	form.muted(remove ? 'Choose what happens to each relationship of this type. The type is removed after all are reassigned or deleted.'
		: 'Choose a type for each relationship. Records you leave unchosen block the change.');
	form.muted('Reassigning keeps every recorded change; deleting removes the relationship with its history.');
	const decisions = new Map<string, RelationshipDecision>(), problems = new Map<string, HTMLElement>();
	const others = collection.types.filter(other => other.id !== type.id);
	for (const relationship of collection.relationships.filter(r => usesType(r, type.id))) {
		const a = loreTitle(plugin, relationship.source.path), b = loreTitle(plugin, relationship.target.path);
		const row = new Setting(form.contentEl).setName(type.directionality === 'mutual' ? `${a} · ${type.label} · ${b}` : `${a} ${type.label} ${b}`);
		const earlier = relationship.typeId !== type.id ? 'In an earlier period of its history.' : '';
		if (relationship.description || earlier) row.setDesc([earlier, relationship.description].filter(Boolean).join(' '));
		let orientation: HTMLSelectElement | null = null;
		const update = (value: string) => {
			if (!value || value === 'delete') { if (orientation) orientation.hidden = true; }
			if (!value) decisions.delete(relationship.id);
			else if (value === 'delete') decisions.set(relationship.id, { kind: 'delete' });
			else {
				const to = others.find(other => other.id === value)!;
				const needs = to.directionality === 'directional';
				if (orientation) {
					orientation.hidden = !needs;
					orientation.options[1]!.text = `${a} ${to.label} ${b}`; orientation.options[2]!.text = `${b} ${to.label} ${a}`;
					// A directional record keeps its orientation unless the author swaps it; a mutual one must be confirmed.
					if (needs && type.directionality === 'directional' && !orientation.value) orientation.value = 'keep';
				}
				decisions.set(relationship.id, { kind: 'reassign', typeId: to.id, ...needs && orientation?.value ? { orientation: orientation.value as 'keep' | 'swap' } : {} });
			}
			problems.get(relationship.id)?.setText('');
		};
		row.addDropdown(dropdown => {
			dropdown.addOption('', 'Choose…').addOption('delete', 'Delete relationship');
			for (const other of others) dropdown.addOption(other.id, 'Reassign to ' + other.label);
			dropdown.onChange(update);
			orientation = row.controlEl.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Orientation' } });
			orientation.createEl('option', { value: '', text: 'Confirm orientation' });
			orientation.createEl('option', { value: 'keep', text: '' }); orientation.createEl('option', { value: 'swap', text: '' });
			orientation.hidden = true;
			orientation.addEventListener('change', () => update(dropdown.getValue()));
		});
		problems.set(relationship.id, row.descEl.createDiv({ cls: 'saga-knowledge-issue' }));
	}
	form.footer(remove ? 'Remove type' : 'Reassign', () => plugin.relationships.save(ctx.snapshot, c => {
		const plan = planReassignment(c, type.id, decisions, remove);
		for (const [id, message] of plan.problems) problems.get(id)?.setText(message);
		requireRelationships(plan.collection, 'Some relationships need attention. Nothing was changed.');
		return plan.collection;
	}, form.current));
	form.open();
}

/** Deleting removes the shared record and its whole history from every presentation, so it is confirmed, naming both notes,
 * the label and the recorded changes that go with it (O5); it is meant for mistakes and points to Change → Ended. */
export async function deleteRelationship(ctx: RelationshipContext, relationship: LoreRelationship, type: RelationshipType) {
	const { plugin } = ctx, a = loreTitle(plugin, relationship.source.path), b = loreTitle(plugin, relationship.target.path);
	const reads = type.directionality === 'mutual' ? `${a} and ${b} (“${type.label}”)` : `${a} ${type.label} ${b}`;
	const changes = changeCount(relationship);
	const removed = changes ? `The relationship and its ${changes} recorded change${changes === 1 ? '' : 's'} are removed wherever they are shown` : 'The relationship is removed wherever it is shown';
	const instead = isFormerRelationship(relationship) ? 'Delete is for mistakes.' : 'Delete is for mistakes: if it ended in the story, use Change relationship… → Ended to keep it as a former relationship.';
	if (!await confirmAction(plugin.app, 'Delete relationship', `Delete the relationship ${reads}?`, 'Delete relationship',
		{ destructive: true, detail: `Both Lore notes are kept. ${removed}; there is no Undo. ${instead}` })) return;
	await plugin.relationships.save(ctx.snapshot, collection => {
		requireRelationships(collection.relationships.some(r => r.id === relationship.id), 'This relationship was already deleted.');
		return { ...collection, relationships: collection.relationships.filter(r => r.id !== relationship.id) };
	}, ctx.current);
}

/** **Review interrupted Relationships operation**: explicit rollback or completion of a retained journal. */
export function reviewRelationshipRecovery(plugin: SagaPlugin) {
	const pending = plugin.settings.relationshipPending ?? [];
	type Choice = { operation: KnowledgePending; action: 'rollback' | 'complete' };
	const chooser = new (class extends FuzzySuggestModal<Choice> {
		getItems(): Choice[] { return pending.flatMap(operation => [{ operation, action: 'rollback' as const }, { operation, action: 'complete' as const }]); }
		getItemText({ operation, action }: Choice) { return (action === 'rollback' ? 'Roll back' : 'Finish') + ' · ' + operation.folders[0]; }
		onChooseItem({ operation, action }: Choice) {
			void (async () => {
				const detail = await plugin.relationships.recovery.describe(operation);
				const label = action === 'rollback' ? 'Roll back operation' : 'Finish operation';
				if (!await confirmAction(plugin.app, label, detail, label, { detail: 'Saga checks the recorded files and preserves conflicting changes.' })) return;
				await plugin.relationships.recover(operation.operationId, action);
				new Notice('Relationships recovery finished.');
			})().catch(error => new Notice(relationshipIssue(error)));
		}
	})(plugin.app);
	chooser.setPlaceholder('Choose a Relationships recovery operation'); chooser.open();
}

/** Opens a resolved Lore note in the main area, as a link would. */
export async function openRelationshipNote(plugin: SagaPlugin, path: string, newTab = false) {
	const file = plugin.app.vault.getAbstractFileByPath(path);
	requireRelationships(file instanceof TFile, 'This note is unavailable. Reconnect or delete the relationship.');
	await plugin.app.workspace.getLeaf(newTab ? 'tab' : false).openFile(file);
}
