import { Modal, Setting } from 'obsidian';
import type SagaPlugin from '../../main';
import { chooser, entityPill, issue, pillControl, type KnowledgeContext } from './knowledge-controls';
import { requireKnowledge, type KnowledgeItem } from './knowledge-model';
import type { StorylineInventory } from './knowledge-consumer';
import type { StorylineKind } from '../storylines/planning-series-storylines';
import type { SearchDropdownBinding } from '../../shared/search-dropdown';

/** Every storyline note of the owner. The dropdown's muted detail line names the type and, given `book`, the book. */
export function storylineChoices(stories: StorylineInventory, book?: (projectId: string) => string | undefined) {
	return [...stories.notes].flatMap(([projectId,member]) => (['plotline','thread'] as const).flatMap(kind =>
		(kind === 'plotline' ? member.plotlines : member.threads).map(record => ({
			projectId, kind, record, title:record.name, path:record.path,
			detail:(kind === 'plotline' ? 'Plotline' : 'Thread') + ' · ' + (book?.(projectId) ?? record.path),
			icon:{dot:true as const, color:record.color ?? undefined}
		}))));
}
export function storylineItems(stories:StorylineInventory, path:string) {
	const entry = stories.entries.find(e => e.segments.some(segment => segment.record.path === path));
	if (entry) return stories.chains.get(entry.key) ?? new Set<string>();
	return new Set([...stories.reverse].filter(([,refs]) => refs.some(ref => ref.path === path)).map(([id]) => id));
}
type AssociationTarget = {kind:StorylineKind; path:string; id:string} | {item:KnowledgeItem};
/**
 * Related storylines of an item, or related knowledge of a storyline: pills with a quiet detach and a searchable
 * attach. Each attach/detach is one guarded edit of the storyline note's `saga-knowledge` list and takes effect at
 * once. Only the active project's notes are editable; other Series members' are listed with their book.
 * Returns the disposer for the floating search dropdown.
 */
export function associationControl(host:HTMLElement, ctx:KnowledgeContext, target:AssociationTarget): () => void {
	const {plugin,snapshot} = ctx;
	let busy = false, binding:SearchDropdownBinding | undefined;
	const current = () => ctx.current() && plugin.settings.activeProjectId === snapshot.projectId;
	const draw = () => {
		binding?.dispose(); binding = undefined; host.empty();
		const rows = host.createDiv('saga-knowledge-pills'), pick = host.createDiv();
		const status = host.createDiv({cls:'saga-knowledge-issue',attr:{role:'status'}});
		try {
			const book = (id: string) => plugin.settings.projects.find(p => p.id === id)?.name;
			const stories = plugin.knowledge.storylines(snapshot), choices = storylineChoices(stories, book);
			const change = async (choice:typeof choices[number], id:string, attach:boolean) => {
				if (busy) return;busy=true;host.inert=true;
				try {await plugin.knowledge.editStoryline(snapshot,choice.kind,choice.record.id,choice.path,choice.record.knowledge?.raw,id,attach,current);if (current()) draw();}
				catch (error) {status.setText(issue(error));}
				finally {busy=false;host.inert=false;}
			};
			if ('item' in target) {
				const id = target.item.id;
				for (const c of choices.filter(c => c.record.knowledge?.ids.includes(id))) {
					const local = c.projectId === snapshot.projectId;
					// Another Series member's note is listed with its book and is edited from that book.
					const pill = entityPill(rows, local ? c.title : c.title + ' · ' + (book(c.projectId) ?? c.projectId), { title:c.path, dot:true, color:c.record.color });
					if (local) pillControl(pill,'x','Detach '+c.title,() => change(c,id,false));
				}
				binding = chooser(pick,'Attach to a local storyline',() => choices.filter(c => c.projectId===snapshot.projectId && !c.record.knowledge?.ids.includes(id)),c => {void change(c,id,true);});
			} else {
				const c = choices.find(c => c.projectId === snapshot.projectId && c.kind === target.kind && c.record.id === target.id && c.path === target.path);
				requireKnowledge(c, 'Switch to the storyline’s project and reopen its editor.');
				for (const id of c.record.knowledge?.ids ?? []) {
					const item = snapshot.items.find(i => i.id === id);
					const pill = entityPill(rows, item?.title ?? 'Unresolved · '+id, { title:item?.description ?? id, unresolved:!item });
					pillControl(pill,'x','Detach '+(item?.title ?? id),() => change(c,id,false));
				}
				binding = chooser(pick,'Attach knowledge item',() => snapshot.items.filter(i => !c.record.knowledge?.ids.includes(i.id)).map(i => ({title:i.title,path:i.id,detail:i.description?.split('\n')[0]})),
					i => {void change(c,i.path,true);});
			}
			if (stories.issues.length) status.setText(stories.issues.join('\n'));
		} catch (error) {status.setText(issue(error));}
	};
	draw();
	return () => {binding?.dispose(); binding = undefined; host.empty();};
}
/** Workspace: an item's related storylines in a small dialog. */
export function editAssociations(ctx: KnowledgeContext, target:{item:KnowledgeItem}) {
	const modal = new Modal(ctx.plugin.app);
	modal.modalEl.addClass('saga-knowledge-form'); modal.titleEl.setText('Related storylines');
	let open = true;
	const release = associationControl(modal.contentEl.createDiv(), {...ctx, current:() => open && ctx.current()}, target);
	new Setting(modal.contentEl).addButton(b => b.setButtonText('Close').onClick(() => modal.close()));
	modal.onClose = () => {open=false;release();modal.contentEl.empty();};
	modal.open();
}
/** Edit plotline / Edit thread: an inline Related knowledge row. Returns the editor's cleanup. */
export function storylineEditorKnowledge(plugin:SagaPlugin, kind:StorylineKind, record:{id:string;path:string}) {
	const projectId = plugin.settings.activeProjectId;
	return (parent:HTMLElement) => {
		const setting = new Setting(parent).setName('Related knowledge').setDesc('Saved as you attach or detach.');
		setting.settingEl.addClass('saga-knowledge-related');
		const host = setting.controlEl.createDiv('saga-knowledge-association');
		let open = true, release: (() => void) | undefined;
		const current = () => open && host.isConnected && plugin.settings.activeProjectId === projectId;
		void (async () => {
			try {
				requireKnowledge(projectId, 'Activate the storyline’s project to edit its knowledge.');
				const snapshot = await plugin.knowledge.read(projectId);
				if (current()) release = associationControl(host,{plugin,snapshot,current},{kind,id:record.id,path:record.path});
			} catch (error) { if (open) host.createDiv({cls:'saga-knowledge-issue',text:issue(error)}); }
		})();
		return () => {open = false; release?.();};
	};
}
