import { Modal, type App } from 'obsidian';
import type { MapDocument } from '../maps-model';
import { cooperative } from '../landscape/maps-region-v2';
import { villageLayer, type VillageRecord } from './maps-village';
import { villageBuildingCountsSteps } from './maps-village-lab';
import { villageStatistics } from './maps-village-statistics';

const words=(s:string)=>s.charAt(0).toUpperCase()+s.slice(1).replace(/-/gu,' ');
/** The Village statistics, drawn into `root`: suggested professions for the record, and what the generated map holds. Building
 * counts are read cooperatively and stop when `signal` aborts (the dialog redrew or closed). Read only. */
export function writeVillageStatistics(root:HTMLElement,record:VillageRecord,document:MapDocument,signal:AbortSignal):void {
	root.addClass('saga-maps-city-statistics','saga-maps-village-statistics');
	const layer=villageLayer(document),s=villageStatistics(record,layer);
	root.createEl('p',{text:'Suggested professions are worldbuilding estimates. Building counts and land areas describe the generated map.'});
	const columns=root.createDiv('saga-maps-village-statistics-columns'),summary=columns.createDiv('saga-maps-village-statistics-column');
	const section=(title:string,rows:readonly (readonly [string,string])[],parent=summary)=>{const box=parent.createDiv('saga-maps-city-statistics-group');box.createEl('h5',{text:title});const list=box.createEl('dl');for(const [label,value]of rows){list.createEl('dt',{text:label});list.createEl('dd',{text:value});}return list;};
	section('Size',[['Population',s.population.toLocaleString()],['Suggested households',s.households.toLocaleString()],['Suggested workforce',s.workforce.toLocaleString()]]);
	section('Suggested professions',s.professions.map(p=>[p.name,p.count.toLocaleString()]));
	if(s.generated){const g=s.generated;section(`Generated settlement (${g.population.toLocaleString()} people)`,[['Households housed',g.housed.toLocaleString()],['Private holdings',g.holdings.toLocaleString()],['Shared sites',g.sharedSites.toLocaleString()],['Clusters',g.clusters.toLocaleString()]]);section('Land on the map',Object.entries(g.landUse).map(([name,ha])=>[words(name),`${ha.toLocaleString(undefined,{maximumFractionDigits:1})} ha`]));}
	if(layer){const list=section('Buildings on the map',[],columns.createDiv('saga-maps-village-statistics-column'));list.createEl('dd',{text:'Counting…',attr:{role:'status'}});void buildings(layer,list,signal).catch(error=>{if(!signal.aborted)list.setText(error instanceof Error?error.message:'Building counts unavailable.');});}
}
async function buildings(layer:NonNullable<ReturnType<typeof villageLayer>>,list:HTMLElement,signal:AbortSignal):Promise<void> {
	const steps=villageBuildingCountsSteps(layer),{checkpoint}=cooperative({signal});
	try{let item;do{await checkpoint();item=steps.next();}while(!item.done);if(signal.aborted)return;list.empty();for(const [role,count]of Object.entries(item.value).sort(([a],[b])=>a.localeCompare(b))){list.createEl('dt',{text:words(role)});list.createEl('dd',{text:count.toLocaleString()});}}
	finally{steps.return({});}
}
/** The same statistics in a dialog of their own. */
export function showVillageStatistics(app:App,record:VillageRecord,document:MapDocument):void {
	new class extends Modal {
		private controller=new AbortController();
		onOpen():void {this.modalEl.addClass('saga-maps-city-statistics-modal','saga-maps-village-statistics-modal');this.titleEl.setText('Village statistics');writeVillageStatistics(this.contentEl.createDiv(),record,document,this.controller.signal);}
		onClose():void {this.controller.abort();this.contentEl.empty();}
	}(app).open();
}
