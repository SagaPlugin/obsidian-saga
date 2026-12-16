import { ItemView, Notice, setIcon, type ViewStateResult, type Workspace, type WorkspaceLeaf } from 'obsidian';
import type { SearchDropdownBinding } from '../shared/search-dropdown';
import { comparisonCursor, comparisonMemory, emptyComparison, KNOWLEDGE_PAGES, renderComparison, renderReader, type KnowledgePage } from '../planning/knowledge/knowledge-pages';
import type SagaPlugin from '../main';
import { confirmAction } from '../shared/confirm-action';
import { actionIconButton } from '../shared/action-button';
import { KnowledgeConsumer, type KnowledgeReadout } from '../planning/knowledge/knowledge-consumer';
import { command, entityPill, issue, titleOf, type KnowledgeContext } from '../planning/knowledge/knowledge-controls';
import { renderManuscriptScene } from '../planning/structure/beat-detail-presentation';
import { configuredPathContains } from '../core/projects';
import { acquisitionGroups, editItem, editRevelation, recordAcquisition } from '../planning/knowledge/knowledge-authoring';
import { editAssociations, storylineChoices, storylineItems } from '../planning/knowledge/knowledge-assignment';
import { eligibleKnowledgeLore, knowledgeLearnerCandidates } from '../planning/knowledge/knowledge-authority';
import { openLearnerTypes } from '../planning/knowledge/knowledge-learner-types';
import { reviewKnowledgeRecovery } from '../planning/knowledge/knowledge-repair';
import { knowledgeConcernsProject, knowledgeConditionComplete, knowledgeMatches, openKnowledgeFilter, type KnowledgeFilter, type KnowledgeFilterFacts } from '../planning/knowledge/knowledge-filter';
import type { Acquisition, KnowledgeItem } from '../planning/knowledge/knowledge-model';

export const VIEW_TYPE_KNOWLEDGE = 'saga-knowledge';
export interface KnowledgeFocus { itemId?:string; storyline?:{kind:'plotline'|'thread';path:string}; projectId?:string; page?:KnowledgePage }
export async function openKnowledge(workspace: Workspace, focus?:KnowledgeFocus) {
	const existing = workspace.getLeavesOfType(VIEW_TYPE_KNOWLEDGE)[0], leaf = existing ?? workspace.getLeaf('tab');
	if (!existing) await leaf.setViewState({type:VIEW_TYPE_KNOWLEDGE,active:true});
	await workspace.revealLeaf(leaf);
	if (focus && leaf.view instanceof KnowledgeView) leaf.view.focusOn(focus);
}
export class KnowledgeView extends ItemView {
	private consumer?:KnowledgeConsumer;
	private data?:KnowledgeReadout;
	private project = '';
	private selected = '';
	/** The applied filter; the dialog edits a draft and applies it whole. */
	private filter:KnowledgeFilter|null = null;
	private closeFilter?:(focus:boolean)=>void;
	private series = true;
	private drill = false;
	private live = false;
	private search!:HTMLInputElement;
	private list!:HTMLElement;
	private detail!:HTMLElement;
	private split!:HTMLElement;
	private message!:HTMLElement;
	private caption!:HTMLElement;
	private add!:HTMLButtonElement;
	private learners!:HTMLButtonElement;
	private filterButton!:HTMLButtonElement;
	private filterLabel!:HTMLElement;
	private scopeSlot!:HTMLElement;
	/** The workspace function shown: Knowledge items, Comparison or Reader; each reuses this one read, scope and filter. */
	private page:KnowledgePage='items';
	private compare=emptyComparison();
	private pageEl!:HTMLElement;
	private readonly tabs=new Map<KnowledgePage,HTMLButtonElement>();
	private pageBindings:SearchDropdownBinding[]=[];
	constructor(leaf:WorkspaceLeaf, private plugin:SagaPlugin) {super(leaf);}
	getViewType(){return VIEW_TYPE_KNOWLEDGE;}
	getDisplayText(){return 'Knowledge';}
	getIcon(){return 'book-key';}
	/** The leaf's saved state carries Comparison's remembered characters, so they survive a restart. */
	getState():Record<string,unknown>{return {...super.getState(),comparisonCharacters:Object.fromEntries(comparisonMemory)};}
	async setState(state:unknown,result:ViewStateResult):Promise<void>{
		const saved=state&&typeof state==='object'?(state as {comparisonCharacters?:unknown}).comparisonCharacters:undefined;
		if(saved&&typeof saved==='object')for(const [owner,paths] of Object.entries(saved))
			if(!comparisonMemory.has(owner)&&Array.isArray(paths)&&paths.every(path=>typeof path==='string'))comparisonMemory.set(owner,paths);
		await super.setState(state,result);
	}
	focusOn(focus:KnowledgeFocus) {
		const active = this.plugin.settings.activeProjectId;
		if (focus.projectId && active !== focus.projectId) return;
		this.syncProject(active ?? '');
		this.closeFilter?.(false);
		this.search.value='';this.series=true;
		this.filter=focus.storyline?{match:'all',conditions:[{kind:focus.storyline.kind,value:focus.storyline.path}]}:null;
		this.selected=focus.itemId??'';this.drill=!!focus.itemId;
		if(focus.page||focus.itemId)this.setPage(focus.page??'items',false);
		if(this.data?.snapshot.projectId===active){this.drawScope();this.drawItems();}
		else this.consumer?.refresh();
	}
	private syncProject(id:string) {
		if (this.project===id) return;
		this.closeFilter?.(false);
		this.project=id;this.selected=this.search.value='';this.filter=null;this.drill=false;this.series=true;this.compare=emptyComparison();
		this.data=undefined;
	}
	onOpen():Promise<void> {
		this.live=true;const el=this.contentEl;el.empty();el.addClass('saga-knowledge-workspace');
		const header=el.createDiv('saga-knowledge-actions');header.createEl('h2',{text:'Knowledge'});
		// The three functions as Scene overview's header segments, at the header's right: working contexts of one leaf.
		const tabs=header.createDiv({cls:'saga-so-tabs',attr:{role:'tablist','aria-label':'Knowledge functions'}});
		for(const entry of KNOWLEDGE_PAGES){
			const button=tabs.createEl('button',{cls:'saga-so-tab',attr:{type:'button',role:'tab'}});
			setIcon(button.createSpan({cls:'saga-so-tab-icon',attr:{'aria-hidden':'true'}}),entry.icon);
			button.createSpan({text:entry.label});
			button.addEventListener('click',()=>this.setPage(entry.key,true));
			this.tabs.set(entry.key,button);
		}
		this.caption=el.createDiv('saga-knowledge-caption');
		// One toolbar row: search, Filter (its dialog floats, so nothing below moves), Learner types, New item and, for a Series, the scope.
		const toolbar=el.createDiv('saga-knowledge-actions saga-knowledge-toolbar');
		this.search=toolbar.createEl('input',{type:'search',attr:{placeholder:'Search title or description','aria-label':'Search knowledge items'}});
		this.search.oninput=()=>this.drawItems();
		this.filterButton=command(toolbar,'',()=>this.toggleFilter(),'filter');this.filterLabel=this.filterButton.createSpan({text:'Filter'});
		this.filterButton.setAttribute('aria-haspopup','dialog');this.filterButton.setAttribute('aria-expanded','false');
		// Which Lore types can learn: the owner's configuration, opened as a dialog; the button stays plain.
		this.learners=command(toolbar,'Learner types',()=>{if(this.data)openLearnerTypes(this.plugin,this.data.snapshot);},'users');this.learners.disabled=true;
		this.add=toolbar.createEl('button',{text:'New item',cls:'mod-cta'});this.add.disabled=true;
		this.add.onclick=()=>{if(this.data) editItem(this.context(this.data),undefined,id=>this.select(id));};
		this.scopeSlot=toolbar.createDiv();
		this.message=el.createDiv({cls:'saga-knowledge-issue',attr:{role:'status'}});
		this.split=el.createDiv('saga-knowledge-split');this.list=this.split.createDiv('saga-knowledge-list');this.detail=this.split.createDiv('saga-knowledge-detail');
		this.pageEl=el.createDiv('saga-knowledge-page');this.syncTabs();
		// One read resolves every item's anchors, so selection, search and filters redraw without reading again.
		this.consumer=new KnowledgeConsumer(this.plugin,el,snapshot=>{
			this.syncProject(snapshot.projectId);
			// Comparison needs every dated Event as a cursor, so it asks for World time (and keeps any Scene axis).
			const scenes=snapshot.items.some(i=>i.revelation||i.acquisitions.some(a=>a.anchor.kind==='scene'));
			return this.page==='comparison'?{items:snapshot.items,stories:true,events:true,scenes,axis:scenes?'both':'world'}:{items:snapshot.items,stories:true};
		}, result=>{
			this.syncProject(this.plugin.settings.activeProjectId??'');this.message.empty();
			if(typeof result==='string'){
				this.closeFilter?.(false);
				this.data=undefined;this.add.disabled=true;this.learners.disabled=true;this.filterButton.disabled=true;this.list.empty();this.detail.empty();this.pageBindings.splice(0).forEach(binding=>binding.dispose());this.pageEl.empty();this.scopeSlot.empty();this.caption.empty();
				this.message.setText(result);command(this.message,'Retry',()=>this.consumer?.refresh());
				if(this.plugin.settings.knowledgePending?.length) command(this.message,'Review interrupted operation',()=>reviewKnowledgeRecovery(this.plugin));return;
			}
			this.data=result;this.add.disabled=false;this.learners.disabled=false;this.filterButton.disabled=false;const project=this.plugin.getActiveProject();
			const series=this.plugin.settings.series.find(s=>s.id===project?.seriesId);
			this.caption.setText([project?.name,series?.name].filter(Boolean).join(' · '));
			if(result.issues.length){const d=this.message.createEl('details');d.createEl('summary',{text:'Needs attention'});for(const reason of new Set(result.issues)) d.createDiv({text:reason});}
			this.drawScope();this.drawItems();
		});
		return Promise.resolve();
	}
	onClose():Promise<void>{this.live=false;this.closeFilter?.(false);this.pageBindings.splice(0).forEach(binding=>binding.dispose());this.consumer?.close();this.data=undefined;this.contentEl.empty();return Promise.resolve();}
	private syncTabs() {
		for(const [key,button] of this.tabs){button.toggleClass('is-active',key===this.page);button.setAttribute('aria-selected',String(key===this.page));}
		this.contentEl.toggleClass('is-items',this.page==='items');
	}
	/** Switching function redraws from the same read; only Comparison's World-time cursor needs another axis. */
	private setPage(page:KnowledgePage,redraw:boolean) {
		if(page===this.page)return;
		const axis=(this.page==='comparison')!==(page==='comparison');
		this.page=page;this.syncTabs();
		if(axis)this.consumer?.refresh();
		else if(redraw)this.drawItems();
	}
	private drawPage(data:KnowledgeReadout,visible:KnowledgeItem[]) {
		this.pageBindings.splice(0).forEach(binding=>binding.dispose());this.pageEl.empty();
		const select=(id:string)=>{this.selected=id;this.drill=true;this.setPage('items',true);};
		const options={plugin:this.plugin,data,items:visible,name:(path:string)=>this.name(path),selectItem:select,redraw:()=>this.drawItems()};
		if(this.page==='comparison'){
			const owner=data.snapshot.scope.owner;
			this.pageBindings=renderComparison(this.pageEl,{...options,total:data.snapshot.items.length,state:this.compare,characters:()=>[...new Set([
				...knowledgeLearnerCandidates(this.plugin,owner),
				...data.snapshot.items.flatMap(item=>item.acquisitions.flatMap(g=>g.characters.map(c=>c.path)))])],
				remember:characters=>{const key=owner.kind+':'+owner.id;if(characters.length)comparisonMemory.set(key,[...characters]);else comparisonMemory.delete(key);this.app.workspace.requestSaveLayout();}});
		} else renderReader(this.pageEl,{...options,openScene:path=>{void this.plugin.planning.openScene(path).catch(e=>new Notice(issue(e)));},edit:item=>editRevelation(this.context(data),item)});
	}
	private context(data:KnowledgeReadout):KnowledgeContext {
		return {plugin:this.plugin,snapshot:data.snapshot,current:()=>this.live && this.plugin.settings.activeProjectId===data.snapshot.projectId,anchorPath:data.path};
	}
	private select(id:string) {
		this.selected=id;this.drill=true;this.drawItems();
		// Redrawing replaced the pressed row: keep focus on it, or on Back where the narrow leaf shows the detail alone.
		const row=this.list.querySelector<HTMLElement>('[aria-pressed="true"]');
		(row?.isShown() ? row : this.detail.querySelector<HTMLElement>('.saga-knowledge-back'))?.focus();
	}
	private name(path:string) { return this.plugin.loreIndex.get(path)?.title??titleOf(path); }
	private facts(data:KnowledgeReadout):KnowledgeFilterFacts {
		const stories=data.stories;
		// On Comparison with a chosen point, Learner conditions read each learner's state there; elsewhere their recorded history.
		const cursor=this.page==='comparison'?comparisonCursor(data,this.compare.point):null, resolver=data.resolver;
		return {stories,path:data.path,storylineItems:path=>stories?storylineItems(stories,path):new Set<string>(),
			...cursor&&resolver?{state:(item:KnowledgeItem,path:string)=>resolver.state(item.id,path,cursor)}:{}};
	}
	/** A Series owner's scope: the filter dialog's compact segmented control, in the toolbar. */
	private drawScope() {
		const data=this.data!;this.scopeSlot.empty();
		if(data.snapshot.scope.owner.kind!=='series')return;
		const modes=this.scopeSlot.createDiv({cls:'saga-lens-segmented',attr:{role:'group','aria-label':'Scope'}});
		for(const [series,text,title] of [[true,'Series','Every book of the Series'],[false,'Active project','Items that concern the active project']] as const){
			const button=modes.createEl('button',{text,cls:this.series===series?'is-active':'',attr:{type:'button',title,'aria-pressed':String(this.series===series)}});
			button.addEventListener('click',()=>{
				this.series=series;
				modes.querySelectorAll('button').forEach(b=>{b.toggleClass('is-active',b===button);b.setAttribute('aria-pressed',String(b===button));});
				this.drawItems();
			});
		}
	}
	/** Filter opens the anchored filter dialog; an applied filter tints the button and counts its conditions. */
	private toggleFilter() {
		if(this.closeFilter){this.closeFilter(true);return;}
		const data=this.data;if(!data)return;
		const owner=data.snapshot.scope.owner, items=data.snapshot.items, facts=this.facts(data);
		const characters=new Set([...knowledgeLearnerCandidates(this.plugin,owner),
			...items.flatMap(item=>item.acquisitions.flatMap(g=>g.characters.map(c=>c.path)))]);
		const events=new Set(items.flatMap(item=>item.acquisitions.flatMap(g=>{const path=g.anchor.kind==='event'?data.path(item,g.id):null;return path?[path]:[];})));
		const book=(id:string)=>this.plugin.settings.projects.find(p=>p.id===id)?.name;
		const stories=data.stories?storylineChoices(data.stories,book):[];
		const byTitle=<T extends {title:string}>(list:T[])=>list.sort((a,b)=>a.title.localeCompare(b.title));
		const dispose=openKnowledgeFilter({anchor:this.filterButton,host:this.contentEl,applied:this.filter,
			choices:{
				character:byTitle([...characters].map(path=>({path,title:this.name(path)}))),
				event:byTitle([...events].map(path=>({path,title:titleOf(path),detail:path}))),
				plotline:stories.filter(c=>c.kind==='plotline').map(c=>({path:c.path,title:c.title,detail:c.detail,icon:c.icon})),
				thread:stories.filter(c=>c.kind==='thread').map(c=>({path:c.path,title:c.title,detail:c.detail,icon:c.icon})),
			},
			total:items.length,count:filter=>items.filter(item=>knowledgeMatches(filter,item,facts)).length,
			apply:filter=>{this.filter=filter;this.drawItems();},
			close:focus=>this.closeFilter?.(focus)});
		this.closeFilter=focus=>{this.closeFilter=undefined;dispose();this.filterButton.setAttribute('aria-expanded','false');if(focus)this.filterButton.focus();};
		this.filterButton.setAttribute('aria-expanded','true');
	}
	/** One learner's anchor as the list notes it. */
	private anchorLabel(data:KnowledgeReadout,item:KnowledgeItem,group:Acquisition) {
		const k=group.anchor.kind,path=data.path(item,group.id);
		return k==='initial'?'Initial':k==='unassigned'?'Unassigned':path?(k==='event'?'Event: ':'Scene: ')+titleOf(path):'Needs attention';
	}
	private drawItems() {
		const data=this.data;if(!data)return;
		const {snapshot,stories}=data, query=this.search.value.toLocaleLowerCase().trim(), facts=this.facts(data);
		const choices=stories?storylineChoices(stories):[];
		const visible=snapshot.items.filter(item=>{
			return (this.series || knowledgeConcernsProject(item,stories?.reverse.get(item.id)??[],snapshot.projectId))
				&& knowledgeMatches(this.filter,item,facts) && (item.title+' '+(item.description??'')).toLocaleLowerCase().includes(query);
		});
		// An applied filter is a state: an accent tint and its condition count on the button, never a row that moves the list.
		const applied=this.filter?.conditions.filter(knowledgeConditionComplete) ?? [];
		this.filterButton.toggleClass('mod-accent',applied.length>0);
		// On Comparison the filter chooses the item rows, never the learners compared: the tooltip says so.
		this.filterButton.title=this.page==='comparison'?'Filter the knowledge item rows. The learners compared are the ones chosen under Learners. With a date or Event chosen, Learner conditions use it.':'';
		this.filterLabel.setText(applied.length?'Filter · '+applied.length:'Filter');
		const characters=applied.filter(c=>c.kind==='character').map(c=>c.value), events=applied.filter(c=>c.kind==='event').map(c=>c.value);
		this.list.empty();this.detail.empty();
		this.split.hidden=this.page!=='items';this.pageEl.hidden=this.page==='items';
		if(this.page!=='items'){this.drawPage(data,visible);return;}
		const selection=visible.find(i=>i.id===this.selected)??visible[0];
		if(!selection){this.drill=false;this.split.removeClass('is-detail');this.list.createEl('p',{text:snapshot.items.length?'No matching items.':'Create your first knowledge item.'});return;}
		// `selected` keeps the intended item: one saved a moment ago appears with the next read.
		for(const item of visible){
			const row=this.list.createEl('button',{cls:'saga-knowledge-item',attr:{type:'button','aria-pressed':String(item===selection)}});
			row.createEl('strong',{text:item.title});const count=new Set(item.acquisitions.flatMap(a=>a.characters.map(c=>c.path.toLowerCase()))).size;
			row.createDiv({cls:'saga-knowledge-caption',text:count+' learner'+(count===1?'':'s')+' · Reader '+(item.revelation?'assigned':'unassigned')});
			const links=stories?.reverse.get(item.id)??[];
			if(links.length)row.createDiv({cls:'saga-knowledge-caption',text:links.map(l=>choices.find(c=>c.path===l.path)?.title??titleOf(l.path)).join(' · ')});
			// Filtered learners: where each learns the item, or that nothing is recorded; a filtered Event: who learns there.
			// A learner's history reads in ledger order, a forgetting marked: `Mara (Initial → forgets Event: Fire → Unassigned)`.
			if(characters.length)row.createDiv({cls:'saga-knowledge-note',text:characters.map(path=>{
				const groups=item.acquisitions.filter(g=>g.characters.some(c=>c.path.toLowerCase()===path.toLowerCase()));
				return this.name(path)+' ('+(groups.length?groups.map(g=>(g.change==='forgets'?'forgets ':'')+this.anchorLabel(data,item,g)).join(' → '):'not recorded')+')';
			}).join(' · ')});
			for(const event of events)for(const change of ['learns','forgets'] as const){
				const learners=item.acquisitions.filter(g=>g.change===change && g.anchor.kind==='event' && data.path(item,g.id)===event).flatMap(g=>g.characters.map(c=>this.name(c.path)));
				if(learners.length)row.createDiv({cls:'saga-knowledge-note',text:(change==='learns'?'Learn at ':'Forget at ')+titleOf(event)+': '+learners.join(', ')});
			}
			row.addEventListener('click',()=>this.select(item.id));
		}
		this.split.toggleClass('is-detail',this.drill);this.drawDetail(data,selection);
	}
	private drawDetail(data:KnowledgeReadout,item:KnowledgeItem) {
		const box=this.detail,ctx=this.context(data);
		command(box,'Back to items',()=>{this.drill=false;this.split.removeClass('is-detail');this.list.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();},'arrow-left').addClass('saga-knowledge-back');
		const header=box.createDiv('saga-knowledge-actions');header.createEl('h3',{text:item.title});
		command(header,'Edit',()=>editItem(ctx,item),'pencil');
		// The item in the Timeline Bases' Knowledge view: the Series Base in Series scope, else the project's.
		const timeline=command(header,'Show on Timeline',()=>this.plugin.showKnowledgeOnTimeline(item.id,this.series),'calendar-range');
		if(!this.plugin.knowledgeTimelineRegistered){timeline.disabled=true;timeline.title='Needs Obsidian 1.10 or later with the Bases core plugin enabled.';}
		actionIconButton(header,'trash-2','Delete item',{cls:'saga-knowledge-delete'}).onclick=()=>{void this.delete(ctx,item).catch(e=>new Notice(issue(e)));};
		if(item.description)box.createEl('p',{text:item.description,cls:'saga-knowledge-description'});
		const section=(title:string)=>{const s=box.createDiv('saga-knowledge-section');s.createEl('h4',{text:title});return s;};
		const open=(path:string)=>this.plugin.app.workspace.openLinkText(path,'',false);
		// Record acquisition is the item's one contextual primary.
		const acq=section('Acquisitions');command(acq,'Record acquisition',()=>recordAcquisition(ctx,{item}),'plus',true);
		// Forgetting keeps the history: a learner who knows the item forgets it at a later anchor and can learn it again.
		if(item.acquisitions.length)command(acq,'Record forgetting',()=>recordAcquisition(ctx,{item,change:'forgets'}),'eraser');
		if(!item.acquisitions.length)acq.createDiv({text:'No recorded learners.',cls:'saga-knowledge-caption'});
		acquisitionGroups(acq,ctx,item,item.acquisitions,group=>{
			const k=group.anchor.kind,path=data.path(item,group.id);
			if(k==='initial'||k==='unassigned')return {label:k==='initial'?'Initial':'Unassigned'};
			return path?{prefix:k==='event'?'Event:':'Scene:',label:titleOf(path),path}:{label:'Needs attention · '+(k==='event'?'Event':'Scene')};
		});
		// Linked notes are text links or entity pills; only the actions use the action family.
		// The item's own reader disclosure, as the Beat Sheet lists a manuscript Scene: its Chapter folder, the Scene beneath.
		const reader=section('Reader disclosure'),path=data.path(item);
		if(path){
			const book=this.plugin.settings.projects.find(p=>p.manuscriptRoot && configuredPathContains(p.manuscriptRoot,path));
			renderManuscriptScene(reader,{app:this.app,root:book?.manuscriptRoot??'',path,openScene:scene=>this.plugin.planning.openScene(scene),
				book:book && book.id!==data.snapshot.projectId?book.name:undefined});
		} else reader.createDiv({text:item.revelation?'Scene needs attention':'Unassigned',cls:'saga-knowledge-caption'});
		command(reader.createDiv('saga-knowledge-line'),item.revelation?'Change disclosure':'Assign disclosure',()=>editRevelation(ctx,item));
		const lore=section('Related Lore'),lorePills=lore.createDiv('saga-knowledge-pills');
		if(!item.relatedLore.length)lorePills.createSpan({text:'None assigned',cls:'saga-knowledge-caption'});
		for(const ref of item.relatedLore) {
			const name=this.plugin.loreIndex.get(ref.path)?.title??titleOf(ref.path);
			const resolved=eligibleKnowledgeLore(this.plugin,data.snapshot.scope.owner,ref,'lore');
			entityPill(lorePills,name,{title:resolved?ref.path:'Needs attention · '+ref.path,unresolved:!resolved,open:()=>open(ref.path)});
		}
		const stories=section('Storylines'),storyPills=stories.createDiv('saga-knowledge-pills');
		const records=new Map((data.stories?storylineChoices(data.stories):[]).map(c=>[c.path,c.record]));
		for(const ref of data.stories?.reverse.get(item.id)??[]){
			const record=records.get(ref.path);
			entityPill(storyPills,record?.name??titleOf(ref.path),{title:ref.path,dot:true,color:record?.color,open:()=>open(ref.path)});
		}
		command(stories,'Edit assignments',()=>editAssociations(ctx,{item}));
	}
	private async delete(ctx:KnowledgeContext,item:KnowledgeItem) {
		const associations=()=>this.plugin.knowledge.storylines(ctx.snapshot);
		const reviewed=associations(), links=reviewed.reverse.get(item.id)??[];
		const detail=[...links.map(l=>l.path+' will keep an unresolved reference.'),...reviewed.issues].join('\n');
		if(!await confirmAction(this.app,'Delete knowledge item','Delete “'+item.title+'”, its '+item.acquisitions.length+' acquisition groups and its reader assignment?','Delete item',{destructive:true,detail}))return;
		const check=associations();
		if(JSON.stringify(check.reverse.get(item.id)??[])!==JSON.stringify(links)||JSON.stringify(check.issues)!==JSON.stringify(reviewed.issues))throw new Error('Storyline references changed. Review deletion again.');
		await this.plugin.knowledge.save(ctx.snapshot,ctx.snapshot.items.filter(i=>i.id!==item.id),ctx.current);
	}
}

