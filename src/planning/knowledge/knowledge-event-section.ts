import type SagaPlugin from '../../main';
import { Setting, TFile, setIcon } from 'obsidian';
import { recordAcquisition, type EventKnowledgeEntry, type StagedKnowledge } from './knowledge-authoring';
import { command, entityPill, issue, pillControl } from './knowledge-controls';
import { eligibleKnowledgeLore } from './knowledge-authority';
import { requireKnowledge } from './knowledge-model';
import type { KnowledgeSnapshot } from './knowledge-storage';
import { reviewKnowledgeRecovery } from './knowledge-repair';

/**
 * Add timeline event's **Knowledge** row: an ordinary dialog row like New lore states, its name and live summary at the
 * left, the staged acquisitions as pills and a dashed **Stage acquisition** slot at the right. The ledger is read when
 * the author first stages, or at once for an acquisition staged from a Knowledge dialog, which brings its snapshot.
 */
export class KnowledgeEventSection {
	readonly entries: StagedKnowledge[] = [];
	reviewed?: KnowledgeSnapshot;
	private body?: HTMLElement;
	private summary?: HTMLElement;
	private problem?: string;
	private reading?: Promise<KnowledgeSnapshot>;
	constructor(private plugin: SagaPlugin, private projectId: string, private current: () => boolean, private suggestions: () => {scene:string; characters:readonly string[]}, readonly incoming?: EventKnowledgeEntry) {
		if (incoming) { this.entries.push(incoming.staged); this.reviewed = incoming.reviewed; }
	}
	mount(parent: HTMLElement) {
		const row = new Setting(parent).setName('Knowledge');
		row.settingEl.addClass('saga-event-optional'); row.settingEl.addClass('saga-knowledge-event');
		this.summary = row.descEl;
		this.body = row.controlEl.createDiv('saga-knowledge-staged');
		this.render();
	}
	/** Reads the ledger once; a refusal stays in the row with Retry, and the staged entries stay. */
	private async load(): Promise<boolean> {
		try {
			this.reading ??= this.reviewed ? Promise.resolve(this.reviewed) : this.plugin.knowledge.read(this.projectId);
			this.reviewed = await this.reading; this.problem = undefined;
			return true;
		} catch (error) {
			this.reading = undefined; this.problem = issue(error);
			return false;
		} finally { if (this.current()) this.render(); }
	}
	private title(entry: StagedKnowledge) {
		const item = entry.group.item;
		return 'title' in item ? item.title : this.reviewed?.items.find(i => i.id === item.id)?.title ?? 'Knowledge item';
	}
	private edit(index?: number) {
		const reviewed = this.reviewed;
		if (!reviewed) return;
		const suggested = this.suggestions(), file = this.plugin.app.vault.getAbstractFileByPath(suggested.scene);
		recordAcquisition({plugin:this.plugin,snapshot:reviewed,current:this.current, suggested:suggested.characters,
			scene:file instanceof TFile ? {kind:'scene',projectId:this.projectId,file} : undefined}, {
			staged:index === undefined ? undefined : this.entries[index], stage:next => {
				const others = this.entries.filter((_,i) => i !== index);
				const item = next.group.item, known = 'id' in item ? reviewed.items.find(i => i.id === item.id) : undefined;
				const role = (path: string) => known?.acquisitions.some(a => a.characters.some(ref => ref.path.toLowerCase() === path.toLowerCase())) ? 'recorded' : 'learner';
				requireKnowledge(next.group.learners.every(path => eligibleKnowledgeLore(this.plugin,reviewed.scope.owner,{path},role(path),this.projectId)), 'Review the learners for this project.');
				requireKnowledge(!others.some(e => 'id' in item && 'id' in e.group.item && item.id === e.group.item.id && e.group.learners.some(path => next.group.learners.includes(path))), 'A staged group already assigns this learner to the item.');
				if (index === undefined) this.entries.push(next); else this.entries[index] = next;
				this.render();
			}
		});
	}
	private render() {
		const body = this.body;
		if (!body) return;
		body.empty();
		const n = this.entries.length;
		this.summary?.setText(n ? n + ' staged ' + (n === 1 ? 'record' : 'records') + ', saved when the Event is created.' : 'What learners learn or forget at this Event. Optional.');
		const pills = body.createDiv('saga-knowledge-pills');
		for (const [index, entry] of this.entries.entries()) {
			const names = entry.group.learners.map(p => this.plugin.loreIndex.get(p)?.title ?? p).join(', ');
			const forgets = entry.group.change === 'forgets', record = forgets ? 'forgetting' : 'acquisition';
			const pill = entityPill(pills, this.title(entry) + ': ' + names + (forgets ? ' · forget' : ''));
			pillControl(pill, 'pencil', 'Edit staged ' + record, () => this.edit(index));
			pillControl(pill, 'x', 'Remove staged ' + record, () => { this.entries.splice(index, 1); this.render(); });
		}
		if (this.problem) {
			const problem = body.createDiv('saga-knowledge-line');
			problem.createSpan({cls:'saga-knowledge-issue',text:this.problem});
			command(problem,'Retry',() => this.load());
			if (this.plugin.settings.knowledgePending?.length) command(problem,'Review interrupted operation',() => reviewKnowledgeRecovery(this.plugin));
		}
		// A collection's addition is a dashed end slot (style guide §6), as Event details' Add character.
		const add = pills.createEl('button', {cls:'saga-ted-add', attr:{type:'button'}});
		setIcon(add.createSpan({attr:{'aria-hidden':'true'}}), 'plus'); add.createSpan({text:'Stage acquisition'});
		add.addEventListener('click', () => { void (this.reviewed ? Promise.resolve(true) : this.load()).then(ready => { if (ready) this.edit(); }); });
	}
	/** After a refused submission: review the staged entries against the current ledger. The entries stay. */
	reload() {
		this.reading = undefined; this.reviewed = undefined;
		return this.load();
	}
	signature() { return this.entries.map(e => e.group); }
}
