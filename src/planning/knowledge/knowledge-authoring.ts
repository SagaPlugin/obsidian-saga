import { Setting } from 'obsidian';
import { sessionDrafts } from '../../core/store';
import { DRAFT_DISCARD_LABEL, DRAFT_SAVE_LABEL } from '../../core/session-drafts';
import { activeLearnerRules, eligibleKnowledgeLore, type KnowledgeLoreRole } from './knowledge-authority';
import { KnowledgeForm, command, entityPill, issue, pillControl, replaceItem, targetChoices, textLink, titleOf, type KnowledgeContext } from './knowledge-controls';
import { newKnowledgeId, requireKnowledge, validateLearnerHistories, type Acquisition, type KnowledgeAnchor, type KnowledgeChange, type KnowledgeItem, type LoreReference } from './knowledge-model';
import { parseTimelineLink } from '../../timeline/timeline-view-model';
import { timelineEventValue } from '../../timeline/events/timeline-event-edit';
import type { KnowledgeTarget } from './knowledge-authority';
import type { EventAcquisition } from './knowledge-event';

function emptyItem(title = ''): KnowledgeItem {
	return { id: newKnowledgeId('knowledge'), title, relatedLore: [], acquisitions: [], revelation: null };
}
export function editItem(ctx: KnowledgeContext, original?: KnowledgeItem, saved?: (id: string) => void) {
	const form = new KnowledgeForm(ctx, original ? 'Edit knowledge item' : 'New knowledge item');
	const item = structuredClone(original ?? emptyItem());
	// Keyed by item ID, or the owner for a new item; ':' keeps both apart from vault paths, which session drafts follow on rename.
	const owner = ctx.snapshot.scope.owner;
	const target = {projectId:ctx.snapshot.projectId, kind:'knowledge' as const, id:original?.id ?? 'new:' + owner.kind + ':' + owner.id, field:'item'};
	const draft = sessionDrafts.get(target);
	const base = JSON.stringify([item.title, item.description ?? '']);
	if (draft) [item.title, item.description] = JSON.parse(draft.value) as [string,string];
	new Setting(form.contentEl).setName('Title').addText(t => t.setValue(item.title).onChange(v => { item.title = v; }));
	new Setting(form.contentEl).setName('Description').addTextArea(t => t.setValue(item.description ?? '').onChange(v => { item.description = v; }));
	form.lore(new Setting(form.contentEl).setName('Related Lore').controlEl, item.relatedLore, false, () => undefined);
	if (draft) {
		form.contentEl.createDiv({text:draft.message, cls:'saga-knowledge-issue'});
		command(form.contentEl, DRAFT_DISCARD_LABEL, () => { sessionDrafts.discard(target); form.close(); editItem(ctx, original, saved); });
	}
	form.footer(draft ? DRAFT_SAVE_LABEL : 'Save item', async () => {
		try {
			requireKnowledge(item.title.trim(), 'Enter an item title.');
			await ctx.plugin.knowledge.save(ctx.snapshot, replaceItem(ctx.snapshot, item), form.current);
		} catch (error) {
			sessionDrafts.refuse(target, JSON.stringify([item.title, item.description ?? '']), base, issue(error)); throw error;
		}
		sessionDrafts.discard(target); saved?.(item.id);
	});
	form.open();
}
/** An acquisition staged in Add timeline event. Reader disclosure belongs to the item and is set apart from it. */
export interface StagedKnowledge { group: EventAcquisition }
export interface EventKnowledgeEntry { reviewed: KnowledgeContext['snapshot']; staged: StagedKnowledge; current: () => boolean; committed: () => void }
interface AcquisitionOptions {
	item?: KnowledgeItem; group?: Acquisition; learner?: string; staged?: StagedKnowledge;
	stage?: (entry: StagedKnowledge) => void; saved?: (id: string) => void;
	/** Opened from an Event's own panel: the acquisition is at that Event (`ctx.target`). */
	atEvent?: boolean;
	/** A new record forgets instead of learning (**Record forgetting**). */
	change?: KnowledgeChange;
}
/** A learner's learning records minus forgetting records for the item: 1 while they know it, 0 once they forgot it. */
export function learnerBalance(item: KnowledgeItem, path: string, except?: string) {
	const key = path.toLowerCase();
	return item.acquisitions.reduce((balance, group) => group.id !== except && group.characters.some(ref => ref.path.toLowerCase() === key)
		? balance + (group.change === 'learns' ? 1 : -1) : balance, 0);
}
/** The learner's last record of a change in ledger order: the one a marker or conflict names. */
export function latestRecord(item: KnowledgeItem, path: string, change: KnowledgeChange) {
	const key = path.toLowerCase();
	return [...item.acquisitions].reverse().find(group => group.change === change && group.characters.some(ref => ref.path.toLowerCase() === key));
}
/**
 * The item with one record added or one learner's record changed. A learner's history stays alternating: learning needs
 * them not to know the item, forgetting needs them to know it.
 */
export function updateAcquisition(item: KnowledgeItem, group: Acquisition | undefined, learner: string | undefined, characters: LoreReference[], anchor: KnowledgeAnchor,
	change: KnowledgeChange = group?.change ?? 'learns') {
	requireKnowledge(characters.length, 'Choose at least one learner.');
	const editable = group?.characters.filter(ref => !learner || ref.path === learner) ?? [];
	for (const ref of characters) {
		const editing = editable.some(own => own.path.toLowerCase() === ref.path.toLowerCase());
		const balance = learnerBalance(item, ref.path, editing ? group?.id : undefined) + (change === 'learns' ? 1 : -1);
		requireKnowledge(balance <= 1, ref.path + ' already has an acquisition. Open its existing record to reassign it, or record forgetting before learning it again.');
		requireKnowledge(balance >= 0, ref.path + ' does not currently know this item, so there is nothing to forget.');
	}
	const remaining = group?.characters.filter(ref => !editable.includes(ref)) ?? [];
	const next: Acquisition = { id: group && !remaining.length ? group.id : newKnowledgeId('acquisition'), change, characters, anchor };
	const result = {...item, acquisitions: [...item.acquisitions.flatMap(a => a.id !== group?.id ? [a] : remaining.length ? [{...a, characters:remaining}] : []), next]};
	validateLearnerHistories(result);
	return result;
}
function referenceText(ctx: KnowledgeContext, item: KnowledgeItem, group?: Acquisition) {
	const anchor = group ? group.anchor : item.revelation;
	if (!anchor) return 'Unassigned';
	if (anchor.kind === 'event' || anchor.kind === 'scene') return ctx.anchorPath?.(item, group?.id) ?? (anchor.kind === 'scene' ? anchor.sceneId : anchor.eventId);
	return anchor.kind === 'initial' ? 'Initial' : 'Unassigned';
}
/** The muted line naming what a dialog edits, in place of a field the author cannot change there. */
function scopeLine(form: KnowledgeForm, text: string) { form.contentEl.createEl('p', { cls: 'saga-knowledge-scope', text }); }
/** A choice's title for its single-select field: a note's Binder title, or the stored ID when unresolved. */
function choiceTitle(reference: string) { return reference.includes('/') ? titleOf(reference) : reference; }
/**
 * The item's reader disclosure: the Scene where the reader first learns it, independent of every character's
 * acquisition. Opened without an item (Plot's reader action), it chooses the item and starts at `ctx.scene`.
 */
export function editRevelation(ctx: KnowledgeContext, original?: KnowledgeItem) {
	const form = new KnowledgeForm(ctx, 'Reader disclosure');
	let item = original, selected: KnowledgeTarget | null = original ? null : ctx.scene ?? null, cleared = false;
	if (original) scopeLine(form, original.title);
	else {
		const itemField = new Setting(form.contentEl).setName('Knowledge item');
		form.single(itemField.controlEl, 'Search knowledge items', () => ctx.snapshot.items.map(i => ({path:i.id, title:i.title, item:i})), '',
			choice => { item = choice.item; show(); }, () => { item = undefined; show(); });
	}
	const current = new Setting(form.contentEl).setName('Current disclosure');
	const field = new Setting(form.contentEl).setName('First disclosure').setDesc('The Scene where the reader first learns it.');
	const show = () => current.setDesc(cleared ? 'Cleared when you save' : item ? referenceText(ctx, item) : '—');
	const scene = form.single(field.controlEl, 'Search manuscript scenes', () => targetChoices(ctx.plugin, ctx.snapshot.scope.owner, 'scene'), selected ? titleOf(selected.file.path) : '',
		choice => { selected = choice; cleared = false; show(); }, () => { selected = null; show(); });
	if (ctx.scene && original) command(field.controlEl, 'Use ' + ctx.scene.file.basename, () => { selected = ctx.scene!; cleared = false; scene.set(titleOf(ctx.scene!.file.path)); show(); });
	if (original?.revelation) command(field.controlEl, 'Clear assignment', () => { selected = null; cleared = true; scene.set(''); show(); });
	show();
	form.footer('Save disclosure', async () => {
		const chosen = item;
		requireKnowledge(chosen, 'Choose a knowledge item.');
		if (selected) await ctx.plugin.knowledge.saveWithTarget(ctx.snapshot, selected, anchor => {
			requireKnowledge(anchor.kind === 'scene', 'Select a reader Scene.'); return replaceItem(ctx.snapshot, {...chosen, revelation:anchor});
		}, form.current);
		else if (cleared) await ctx.plugin.knowledge.save(ctx.snapshot, replaceItem(ctx.snapshot, {...chosen, revelation:null}), form.current);
	});
	form.open();
}
/**
 * Record or edit learner records: acquisitions, or forgetting (`change: 'forgets'`, **Record forgetting**). The item is
 * chosen only when the dialog opens from a context without one (Plot, Event Details, a new staged entry); from an item
 * it is fixed. Editing a learner's record changes only that learner's anchor. Opened from an Event (`atEvent`, Event
 * Details) or staging for a new Event, the anchor is that Event and is named, not chosen; staging chooses whether the
 * learners learn or forget there. Forgetting offers only learners who know the item and is never Initial. Reader
 * disclosure is the item's own, edited apart (`editRevelation`).
 */
export function recordAcquisition(ctx: KnowledgeContext, options: AcquisitionOptions = {}) {
	const { snapshot, plugin } = ctx, {group, learner, staged} = options;
	let change: KnowledgeChange = group?.change ?? staged?.group.change ?? options.change ?? 'learns';
	const forgets = () => change === 'forgets';
	const form = new KnowledgeForm(ctx, group || staged ? (forgets() ? 'Edit forgetting' : 'Edit acquisition') : forgets() ? 'Record forgetting' : 'Record acquisition');
	const initialItem = staged?.group.item;
	let item = options.item ?? (initialItem && 'id' in initialItem ? snapshot.items.find(i => i.id === initialItem.id) : undefined);
	let inline = !!initialItem && 'title' in initialItem, newTitle = inline && initialItem && 'title' in initialItem ? initialItem.title : '';
	const characters = structuredClone(group?.characters.filter(ref => !learner || ref.path === learner) ?? staged?.group.learners.map(path => ({path})) ?? []);
	const atEvent = !group && options.atEvent && ctx.target?.kind === 'event' ? ctx.target : undefined;
	let kind: KnowledgeAnchor['kind'] = group?.anchor.kind ?? ctx.target?.kind ?? 'unassigned';
	let target = !group ? ctx.target : undefined;
	let keepAnchor = !!group;
	const name = (path: string) => plugin.loreIndex.get(path)?.title ?? titleOf(path);
	if (group) scopeLine(form, characters.map(ref => name(ref.path)).join(', ') + ' · ' + (item?.title ?? ''));
	else if (options.item || staged) scopeLine(form, item?.title ?? newTitle);
	if (atEvent) scopeLine(form, 'Event: ' + atEvent.file.basename);
	else if (options.stage) scopeLine(form, 'Event: the new Event');
	if (!group && !options.item && !staged) {
		const itemField = new Setting(form.contentEl).setName('Knowledge item').setDesc(forgets() ? 'Choose the item they forget.' : 'Choose an item, or create a new one.');
		const titleField = new Setting(form.contentEl).setName('New item title').addText(t => t.setValue(newTitle).onChange(v => {newTitle = v;}));
		const showItem = () => { titleField.settingEl.hidden = !inline; };
		const picker = form.single(itemField.controlEl, 'Search knowledge items', () => snapshot.items.map(i => ({path:i.id, title:i.title, item:i})), item?.title ?? '',
			choice => { item = choice.item; inline = false; showItem(); showConflicts(); }, () => { item = undefined; showItem(); showConflicts(); });
		// Forgetting needs an item someone already knows: no new item is named inline.
		if (!forgets() || options.stage) command(itemField.controlEl, 'New item', () => {item = undefined; inline = true; picker.set(''); showItem(); showConflicts(); titleField.controlEl.querySelector('input')?.focus();});
		showItem();
	}
	// Staging for a new Event: the record learns or forgets there.
	let relabel: (label: string) => void = () => {};
	if (options.stage && !group) new Setting(form.contentEl).setName('Change').addDropdown(d => d.addOptions({learns:'Learns', forgets:'Forgets'}).setValue(change)
		.onChange(value => { change = value as KnowledgeChange; relabel(forgets() ? 'Stage forgetting' : 'Stage acquisition'); showConflicts(); }));
	// A learner's own record keeps its learner; choosing learners belongs to recording.
	const learnerField = group ? null : new Setting(form.contentEl).setName('Learners');
	const step = () => forgets() ? -1 : 1;
	const showConflicts = () => {
		if (!learnerField) return;
		const conflicts = learnerField.descEl; conflicts.empty();
		if (!item) return;
		const known = item;
		for (const ref of characters) {
			const balance = learnerBalance(known, ref.path) + step();
			if (balance > 1) {
				const existing = latestRecord(known, ref.path, 'learns')!;
				conflicts.createDiv({text:name(ref.path)+' already learns this at '+referenceText(ctx,known,existing)+'.'});
				command(conflicts,'Edit '+name(ref.path)+'’s acquisition',()=>recordAcquisition(ctx,{item:known,group:existing,learner:ref.path}));
			} else if (balance < 0) conflicts.createDiv({text:name(ref.path)+' does not currently know this item.'});
		}
	};
	// Learners who know the chosen item, or forgot it, carry a marker naming the record; the order is unchanged.
	const marker = (path: string) => {
		if (!item) return undefined;
		const balance = learnerBalance(item, path), record = latestRecord(item, path, balance === 1 ? 'learns' : 'forgets');
		if (!record) return undefined;
		const anchor = record.anchor.kind, at = referenceText(ctx, item, record), where = anchor === 'event' ? 'Event: ' + choiceTitle(at) : anchor === 'scene' ? 'Scene: ' + choiceTitle(at) : at;
		return (balance === 1 ? (forgets() ? 'Knows this item · ' : 'Already knows this item · ') : 'Forgot this item · ') + where;
	};
	// Forgetting offers only learners who currently know the item; learning again keeps a recorded learner whose type was turned off.
	const accept = (path: string): KnowledgeLoreRole | false => {
		const recorded = !!item?.acquisitions.some(g => g.characters.some(ref => ref.path.toLowerCase() === path.toLowerCase()));
		if (forgets()) return item && learnerBalance(item, path) === 1 ? 'recorded' : false;
		return recorded ? 'recorded' : 'learner';
	};
	if (learnerField) form.lore(learnerField.controlEl, characters, true, () => options.stage ? ctx.snapshot.projectId : target?.projectId,showConflicts,()=>target,marker,accept);
	const stageEntry = (): StagedKnowledge => {
		requireKnowledge(item || inline && newTitle.trim(), 'Choose an item or enter its title.');
		updateAcquisition(item ?? emptyItem(newTitle), group, learner, characters, {kind:'unassigned'}, change);
		return {group:{ item:item ? {id:item.id} : {title:newTitle.trim()}, learners:characters.map(ref => ref.path), ...change === 'forgets' ? {change:'forgets' as const} : {} }};
	};
	// A fixed Event (Event Details, a new staged Event) has no Anchor or Target to choose.
	if (!atEvent && !options.stage) {
		const anchorField = new Setting(form.contentEl).setName('Anchor');
		const targetField = new Setting(form.contentEl).setName('Target');
		let targetBinding: ReturnType<typeof form.bindings.pop>;
		const showAnchor = () => {
			targetBinding?.dispose(); targetField.controlEl.empty();
			targetField.settingEl.hidden = kind === 'initial' || kind === 'unassigned';
			if (targetField.settingEl.hidden) return;
			const targetKind = kind === 'event' ? 'event' : 'scene';
			const chosen = target ? titleOf(target.file.path) : keepAnchor && item ? choiceTitle(referenceText(ctx,item,group)) : '';
			form.single(targetField.controlEl, targetKind === 'event' ? 'Search events' : 'Search scenes', () => {
				const choices = targetChoices(plugin, snapshot.scope.owner, targetKind);
				if (targetKind !== 'event' || !ctx.scene) return choices;
				const scenePath = ctx.scene.file.path;
				const linked = (choice: typeof choices[number]) => {
					const fm = plugin.app.metadataCache.getFileCache(choice.file)?.frontmatter;
					const link = parseTimelineLink(timelineEventValue(fm ?? {},'scene'));
					return link && plugin.app.metadataCache.getFirstLinkpathDest(link.target, choice.path)?.path === scenePath;
				};
				return choices.map(c => ({...c, linked: linked(c)})).sort((a,b) => Number(b.linked)-Number(a.linked))
					.map(c => c.linked ? {...c,detail:'Linked to this Scene · '+c.detail} : c);
			}, chosen, choice => { target = choice; keepAnchor = false; }, () => { target = undefined; keepAnchor = false; });
			targetBinding = form.bindings.at(-1);
			if (kind === 'event' && !group) command(targetField.controlEl, 'New event', () => {
				const entry = stageEntry();
				plugin.openNewTimelineEvent({ reviewed:snapshot, staged:entry, current:form.current, committed:() => form.close() });
			});
		};
		// Forgetting is never Initial: knowledge known from the start is learned, not forgotten.
		const kinds: Record<string, string> = forgets() ? {event:'Event',scene:'Scene',unassigned:'Unassigned'} : {initial:'Initial',event:'Event',scene:'Scene',unassigned:'Unassigned'};
		if (!(kind in kinds)) kind = 'unassigned';
		anchorField.addDropdown(d => {
			d.addOptions(kinds).setValue(kind).onChange(value => {
				kind = value as KnowledgeAnchor['kind']; keepAnchor = false; target = ctx.target?.kind === kind ? ctx.target : undefined; showAnchor();
			});
		});
		showAnchor();
	}
	relabel = form.footer(options.stage ? (forgets() ? 'Stage forgetting' : 'Stage acquisition') : forgets() ? 'Save forgetting' : 'Save acquisition', async () => {
		const entry = stageEntry();
		if (options.stage) {options.stage(entry); return;}
		const original = item ?? emptyItem(newTitle.trim());
		const targets: KnowledgeTarget[] = [];
		if ((kind === 'scene' || kind === 'event') && !keepAnchor) {requireKnowledge(target && target.kind === kind, 'Select an anchor.'); targets.push(target);}
		await plugin.knowledge.saveWithTargets(snapshot, targets, anchors => {
			const anchor = keepAnchor && group ? group.anchor : kind === 'initial' || kind === 'unassigned' ? {kind} : anchors[0]!;
			return replaceItem(snapshot, updateAcquisition(original,group,learner,characters,anchor,change));
		}, form.current);
		options.saved?.(original.id);
	});
	form.open();
}
/** How a grouped anchor is introduced: `Event:` + a linked Event, `Scene:` + a linked Scene, or plain text (Initial). */
export interface AnchorHeading { prefix?: string; label: string; path?: string | null }
function anchorKey(group: Acquisition) {
	const anchor = group.anchor;
	return anchor.kind === 'event' ? 'event:' + anchor.projectId + ':' + anchor.eventId : anchor.kind === 'scene' ? 'scene:' + anchor.projectId + ':' + anchor.sceneId : anchor.kind;
}
/** The item without one learner's acquisition; a record goes with its last learner. */
export function withoutLearner(item: KnowledgeItem, group: Acquisition, path: string): KnowledgeItem {
	const characters = group.characters.filter(ref => ref.path !== path);
	return { ...item, acquisitions: item.acquisitions.flatMap(a => a.id !== group.id ? [a] : characters.length ? [{ ...a, characters }] : []) };
}
/**
 * An item's acquisitions grouped by anchor: one heading per anchor (Initial first; a null heading omits it), then one
 * entity pill per learner across that anchor's records. A learner's pencil edits that learner's acquisition and its
 * quiet `x` removes the learner from it: the Character and the item stay.
 */
export function acquisitionGroups(parent: HTMLElement, ctx: KnowledgeContext, item: KnowledgeItem, groups: readonly Acquisition[],
	heading: (group: Acquisition) => AnchorHeading | null) {
	const { plugin } = ctx, sections = new Map<string, { head: AnchorHeading | null; groups: Acquisition[] }>();
	for (const group of groups) {
		// Forgetting at an anchor is its own heading: `Forgets ·` before the anchor, or alone where the anchor is implied.
		const key = group.change + ':' + anchorKey(group), base = heading(group);
		const head = group.change === 'learns' ? base : base ? { ...base, prefix: ['Forgets ·', base.prefix].filter(Boolean).join(' ') } : { label: 'Forgets' };
		const entry = sections.get(key) ?? { head, groups: [] };
		entry.groups.push(group); sections.set(key, entry);
	}
	const ordered = [...sections.values()].sort((a, b) => Number(b.groups[0]!.anchor.kind === 'initial') - Number(a.groups[0]!.anchor.kind === 'initial'));
	const rules = activeLearnerRules(plugin);
	for (const { head, groups: records } of ordered) {
		const block = parent.createDiv('saga-knowledge-anchor');
		if (head) {
			const line = block.createDiv('saga-knowledge-anchor-heading'), path = head.path;
			if (head.prefix) line.createSpan({ cls: 'saga-knowledge-anchor-prefix', text: head.prefix + ' ' });
			if (path) textLink(line, head.label, () => plugin.app.workspace.openLinkText(path, '', false), path);
			else line.createSpan({ text: head.label });
		}
		const pills = block.createDiv('saga-knowledge-pills');
		for (const group of records) for (const ref of group.characters) {
			const note = plugin.loreIndex.get(ref.path), name = note?.title ?? titleOf(ref.path);
			const applicable = eligibleKnowledgeLore(plugin, ctx.snapshot.scope.owner, ref, 'recorded', 'projectId' in group.anchor ? group.anchor.projectId : undefined, rules);
			// A recorded learner whose type is no longer a learner type keeps working; its tooltip says why it is not offered anew.
			const retired = applicable && !rules.canLearn(note?.loreType) ? rules.typeOf(note?.loreType)?.label : undefined;
			const pill = entityPill(pills, name, { title: !applicable ? 'Needs attention · ' + ref.path : retired ? ref.path + ' · ' + retired + ' is not a learner type' : ref.path, unresolved: !applicable,
				open: () => plugin.app.workspace.openLinkText(ref.path, '', false) });
			// A pill edits or removes its own record. Forgetting and learning again are new records, made with Record forgetting
			// and Record acquisition, never from a pill: a pill at an anchor is that record, not a shortcut to another.
			const record = group.change === 'learns' ? 'acquisition' : 'forgetting';
			pillControl(pill, 'pencil', 'Edit ' + name + '’s ' + record, () => recordAcquisition(ctx, { item, group, learner: ref.path }));
			pillControl(pill, 'x', 'Remove ' + name + ' from this ' + record,
				() => plugin.knowledge.save(ctx.snapshot, replaceItem(ctx.snapshot, withoutLearner(item, group, ref.path)), ctx.current));
		}
	}
}
