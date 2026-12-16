import { TFile, setIcon } from 'obsidian';
import type SagaPlugin from '../../main';
import { acquisitionGroups, recordAcquisition, editRevelation } from './knowledge-authoring';
import { KnowledgeConsumer, type KnowledgeReadout } from './knowledge-consumer';
import { command, quietIcon, textLink, titleOf, type KnowledgeContext } from './knowledge-controls';
import { storylineItems } from './knowledge-assignment';
import type { KnowledgeTarget } from './knowledge-authority';
import type { KnowledgeSnapshot } from './knowledge-storage';
import type { KnowledgeItem } from './knowledge-model';
import { reviewKnowledgeRecovery } from './knowledge-repair';

export interface PanelTarget extends KnowledgeTarget {
	linkedScene?:string; eventId?:string|null; issue?:string;
	suggested:readonly string[]; pov?:string; storylines?:readonly string[];
	current:()=>boolean;
}
/** The parent inspector builds a detached tree for its signature. Attach work only after that tree wins. */
export class KnowledgePanel {
	private slots=new WeakMap<HTMLElement,PanelTarget>();
	private target?:PanelTarget;
	private body?:HTMLElement;
	private consumer?:KnowledgeConsumer;
	private revision=0;
	private signature='';
	/** Item disclosures the author opened or closed, kept while this panel lives. */
	private folds=new Map<string,boolean>();
	place(parent:HTMLElement,target:PanelTarget) {
		const slot=parent.createDiv('saga-knowledge-slot');
		slot.dataset.knowledgeContext=JSON.stringify([target.projectId,target.file.path,target.eventId,target.linkedScene,target.suggested,target.pov,target.storylines,target.issue]);
		this.slots.set(slot,target);
	}
	bind(plugin:SagaPlugin,parent:HTMLElement) {
		const slot=parent.querySelector<HTMLElement>('.saga-knowledge-slot'), target=slot && this.slots.get(slot);
		if(!slot || !target){this.close();return;}
		const key=slot.dataset.knowledgeContext!;
		if(this.body && this.target?.file===target.file && this.target.projectId===target.projectId) {
			this.target=target;slot.appendChild(this.body);
			if(key!==this.signature){this.signature=key;this.consumer?.refresh();}
			return;
		}
		this.close();this.target=target;this.signature=key;
		this.body=slot.createDiv('saga-knowledge-inspector');
		this.consumer=new KnowledgeConsumer(plugin,this.body,snapshot=>{
			const shown=this.target!;
			if(shown.kind==='scene') {
				// An Event acquisition counts for this Scene only through the Event's explicit Scene link, which needs the manuscript.
				const anchored=snapshot.items.some(i=>i.revelation || i.acquisitions.some(g=>g.anchor.kind==='event' || g.anchor.kind==='scene'));
				return {items:snapshot.items,scenes:anchored,stories:!!shown.storylines?.length};
			}
			// No ID yet means no acquisitions here; nothing is read and none is assigned on open.
			const items=shown.eventId?snapshot.items.filter(i=>i.acquisitions.some(g=>g.anchor.kind==='event' && g.anchor.projectId===shown.projectId && g.anchor.eventId===shown.eventId)):[];
			// Event anchors only: the Event panel shows no reader disclosure, so it reads no manuscript.
			return {items,scenes:false,stories:false};
		},data=>this.render(plugin,data));
	}
	private render(plugin:SagaPlugin,data:KnowledgeReadout|string) {
		const el=this.body,target=this.target;if(!el||!target)return;el.empty();
		const active=plugin.getActiveProject(), project=plugin.settings.projects.find(p=>p.id===target.projectId);
		if(!active||!project||active.id!==project.id&&(!active.seriesId||active.seriesId!==project.seriesId)){
			el.createDiv({text:'Activate this Event’s project to manage its knowledge.'});
			if(project)command(el,'Switch to '+project.name,()=>plugin.activateProject(project.id));return;
		}
		if(typeof data==='string'){el.createDiv({text:data,cls:'saga-knowledge-issue'});command(el,'Retry',()=>this.consumer?.refresh());
			if(plugin.settings.knowledgePending?.length)command(el,'Review interrupted operation',()=>reviewKnowledgeRecovery(plugin));return;}
		const revision=this.revision,path=target.file.path,activeId=active.id;
		const current=()=>revision===this.revision && activeId===plugin.settings.activeProjectId && !!this.target?.current() && plugin.app.vault.getAbstractFileByPath(path)===target.file;
		const scene=target.linkedScene?plugin.app.vault.getAbstractFileByPath(target.linkedScene):null;
		const ctx:KnowledgeContext={plugin,snapshot:data.snapshot,target,suggested:target.suggested,current,anchorPath:data.path,
			scene:target.kind==='scene'?target:scene instanceof TFile?{kind:'scene',projectId:target.projectId,file:scene}:undefined};
		const open=(id?:string)=>plugin.openKnowledge({itemId:id,projectId:activeId});
		const anchored=(item:KnowledgeItem)=>item.acquisitions.filter(g=>{
			const anchorPath=data.path(item,g.id);if(!anchorPath)return false;
			if(target.kind==='event')return g.anchor.kind==='event' && anchorPath===path;
			if(g.anchor.kind==='scene')return anchorPath===path;
			const event=data.source?.events.get(anchorPath);
			return event?.manuscript?.precision==='scene' && event.event.scene?.path===path;
		});
		const shown=data.snapshot.items.map(item=>({item,groups:anchored(item)})).filter(entry=>entry.groups.length);
		// The section's actions are quiet icons in its header (style guide: inspector utilities), never full buttons.
		const bar=el.createDiv('saga-knowledge-bar');
		if(target.kind==='scene')bar.createEl('h4',{text:'Acquired in this Scene'});
		else {
			const label=bar.createDiv('saga-ted-notes-label');
			setIcon(label.createSpan({cls:'saga-ted-row-icon',attr:{'aria-hidden':'true'}}),'book-key');
			label.createSpan({text:'Knowledge'});
			if(shown.length)label.createSpan({cls:'saga-knowledge-count',text:String(shown.length)});
		}
		const tools=bar.createDiv('saga-knowledge-tools');
		// From an Event's own panel the acquisition is at that Event; from a Scene its anchor is chosen.
		quietIcon(tools,'plus','Record acquisition',()=>recordAcquisition(ctx,{atEvent:target.kind==='event'}));
		quietIcon(tools,'eraser','Record forgetting',()=>recordAcquisition(ctx,{atEvent:target.kind==='event',change:'forgets'}));
		// Reader disclosure is the item's own: from a Scene, choose the item the reader learns here.
		if(target.kind==='scene')quietIcon(tools,'glasses','Record that the reader learns a knowledge item in this Scene',()=>editRevelation(ctx));
		quietIcon(tools,'book-key','Open knowledge',()=>open());
		const direct=el.createDiv(), readers=el.createDiv(), related=el.createDiv();
		// One compact disclosure per item: title, learner count and a quiet open icon; open by default when it is alone.
		for(const {item,groups} of shown) {
			let opened=this.folds.get(item.id) ?? shown.length===1;
			const fold=direct.createDiv({cls:'saga-knowledge-fold'+(opened?' is-open':'')}), head=fold.createDiv('saga-knowledge-fold-head');
			const toggle=head.createEl('button',{cls:'saga-knowledge-fold-toggle',attr:{type:'button','aria-expanded':String(opened)}});
			setIcon(toggle.createSpan({cls:'saga-knowledge-fold-chevron',attr:{'aria-hidden':'true'}}),'chevron-right');
			toggle.createSpan({cls:'saga-knowledge-fold-title',text:item.title,attr:{title:item.title}});
			const learners=new Set(groups.flatMap(g=>g.characters.map(ref=>ref.path.toLowerCase()))).size;
			toggle.createSpan({cls:'saga-knowledge-fold-count',text:learners+' learner'+(learners===1?'':'s')});
			quietIcon(head,'arrow-up-right','Open '+item.title+' in Knowledge',()=>open(item.id));
			const body=fold.createDiv('saga-knowledge-fold-body');body.hidden=!opened;
			toggle.addEventListener('click',()=>{
				opened=!opened;this.folds.set(item.id,opened);
				fold.toggleClass('is-open',opened);body.hidden=!opened;toggle.setAttribute('aria-expanded',String(opened));
			});
			// The Event's own section needs no anchor heading; a Scene distinguishes its Events from direct anchors.
			acquisitionGroups(body,ctx,item,groups,group=>{
				if(target.kind==='event')return null;
				const anchor=data.path(item,group.id)!;
				return group.anchor.kind==='event'?{prefix:'Event:',label:titleOf(anchor),path:anchor}:{label:'In this Scene'};
			});
		}
		// Plot's Scene also lists the items whose reader disclosure is this Scene. Event Details does not: an Event
		// anchors character acquisitions, never the reader's.
		if(target.kind==='scene')for(const item of data.snapshot.items) if(data.path(item)===path){
			if(!readers.childElementCount) readers.createEl('h4',{text:'Reader revelation'});
			const line=readers.createDiv('saga-knowledge-line');
			textLink(line,item.title,()=>open(item.id),'Open in Knowledge');quietIcon(line,'pencil','Change disclosure',()=>editRevelation(ctx,item));
		}
		if(!shown.length)direct.createDiv({cls:'saga-knowledge-caption',text:target.kind==='event'?'No knowledge is learned or forgotten at this Event.':'No recorded acquisitions here.'});
		if(data.stories) {
			const ids=new Set(target.storylines?.flatMap(p=>[...storylineItems(data.stories!,p)]));
			if(ids.size){related.createEl('h4',{text:'Related knowledge'});const links=related.createDiv('saga-knowledge-links');
				for(const item of data.snapshot.items)if(ids.has(item.id))textLink(links,item.title,()=>open(item.id),'Open in Knowledge');}
		}
		if(target.pov)el.createDiv({text:'POV · '+target.pov,cls:'saga-knowledge-caption'});
		for(const reason of new Set([target.issue,...data.issues].filter(Boolean)))el.createDiv({text:reason,cls:'saga-knowledge-issue'});
	}
	close(){this.consumer?.close();this.consumer=undefined;this.target=undefined;this.body=undefined;this.revision++;this.folds.clear();}
}

/** One ledger read serves every visible Storylines & focus shortcut; a Plot re-render refills them from that read. */
export class KnowledgeStorylineShortcuts {
	private consumer?:KnowledgeConsumer;
	private host?:HTMLElement;
	private data?:KnowledgeReadout|string;
	bind(plugin:SagaPlugin,host:HTMLElement) {
		const buttons=host.querySelectorAll<HTMLElement>('[data-knowledge-storyline]');
		if(!buttons.length){this.close();return;}
		if(this.host===host && this.consumer){if(this.data)this.fill(plugin,host,this.data);return;}
		this.close();this.host=host;
		this.consumer=new KnowledgeConsumer(plugin,host,(_:KnowledgeSnapshot)=>({items:[],stories:true}),data=>{this.data=data;this.fill(plugin,host,data);});
	}
	private fill(plugin:SagaPlugin,host:HTMLElement,data:KnowledgeReadout|string) {
		for(const slot of Array.from(host.querySelectorAll<HTMLElement>('[data-knowledge-storyline]'))){
			slot.empty();if(typeof data==='string'||!data.stories)continue;
			const path=slot.dataset.knowledgeStoryline!, count=storylineItems(data.stories,path).size;
			if(count)command(slot,'Knowledge · '+count,()=>plugin.openKnowledge({projectId:data.snapshot.projectId,storyline:{kind:slot.dataset.kind==='thread'?'thread':'plotline',path}}),'book-key');
		}
	}
	close(){this.consumer?.close();this.consumer=undefined;this.host=undefined;this.data=undefined;}
}

