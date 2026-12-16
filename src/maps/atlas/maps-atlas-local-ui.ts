import { Modal, Notice, Setting } from 'obsidian';
import type SagaPlugin from '../../main';
import { reportAtlasSourceChanged } from './maps-atlas-consent';
import { ATLAS_BUNDLES, ATLAS_PLANET_FILE, atlasAreaTileCount, atlasDownloadFile, atlasFetchTile, atlasFreeBytes, atlasInstallBundle, atlasLocalStore, atlasLocalSupported, atlasPlanetUrl, atlasPlanetVersionUrl, atlasRemoteSize, atlasRemoteText, atlasSaveArea, OFM_AREA_MAX_BYTES, OFM_AREA_MAX_TILES, OFM_AREA_PARALLEL, OFM_MAX_ZOOM, type AtlasBounds, type AtlasBundle, type AtlasDownloadProgress } from './maps-atlas-local';
import { confirmMapsAction } from '../rendering/maps-modals';
import { setSettingInfo } from '../../shared/setting-info';

/** One download at a time, surviving Settings being closed, and cancelled when Saga unloads. */
let job: { label: string; progress: AtlasDownloadProgress | null; abort: AbortController; listeners: Set<() => void>; show: (() => void) | null } | null = null;
export function cancelAtlasDownloads(): void { job?.abort.abort(); }
const size = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
async function runJob(plugin: SagaPlugin, label: string, run: (report: (progress: AtlasDownloadProgress) => void, signal: AbortSignal) => Promise<void>, changed: () => void): Promise<void> {
	if (job) { new Notice('Another map download is running.'); return; }
	const own = job = { label, progress: null as AtlasDownloadProgress | null, abort: new AbortController(), listeners: new Set([changed]), show: null as (() => void) | null };
	const tell = () => { for (const listener of own.listeners) listener(); };
	tell();
	// Progress touches one line. Rebuilding the section for it would take the focus out of its fields.
	try { await run(progress => { own.progress = progress; own.show?.(); }, own.abort.signal); new Notice(`${label}: done.`); }
	catch (error) { new Notice(error instanceof Error ? error.message : `${label} failed.`, 10000); }
	finally { job = null; tell(); reportAtlasSourceChanged(plugin); }
}
const requiredBundles = () => (Object.keys(ATLAS_BUNDLES) as AtlasBundle[]).filter(kind => ATLAS_BUNDLES[kind].required);
const installRequired = async (folder: string, bundles: readonly AtlasBundle[], report: (progress: AtlasDownloadProgress) => void, signal: AbortSignal) => { for (const kind of bundles) await atlasInstallBundle(kind, folder, report, signal); };
/** What a download needs said before it starts: how big, and whether it fits. Returns the confirmed size, or null when declined. */
async function confirmDownload(plugin: SagaPlugin, folder: string, title: string, url: string, note: string): Promise<{ bytes: number } | null> {
	const bytes = await atlasRemoteSize(url), free = await atlasFreeBytes(folder);
	if (free !== null && bytes > free) { new Notice(`This needs ${size(bytes)}, and the folder’s drive has ${size(free)} free.`, 10000); return null; }
	return await confirmMapsAction(plugin.app, title, `${note} It is ${size(bytes)}${free !== null ? `, and this drive has ${size(free)} free` : ''}. It downloads from OpenFreeMap, which sees your IP address, and can resume if interrupted.`, 'Download') ? { bytes } : null;
}
/** The local half of Settings → Geographical Atlas. Rebuilds itself as the folder and its contents change, without moving the rest of the page. */
export function renderAtlasLocalSettings(parent: HTMLElement, plugin: SagaPlugin, save: (patch: { atlasBasemapSource?: 'online' | 'local'; atlasLocalFolder?: string }) => Promise<void>, browse: () => Promise<string | null>): void {
	const host = parent.createDiv('saga-atlas-local-settings');
	const render = () => {
		host.empty();
		const settings = plugin.settings, source = settings.atlasBasemapSource === 'local' ? 'local' : 'online', folder = settings.atlasLocalFolder ?? '';
		if (!atlasLocalSupported()) { new Setting(host).setName('Local map').setDesc('Local map files need the desktop app, recently installed.'); return; }
		new Setting(host).setName('Map source').then(row => setSettingInfo(row, 'Online uses OpenFreeMap’s servers. Local reads OpenFreeMap’s files from a folder on this computer and sends nothing.'))
			.addDropdown(dropdown => dropdown.addOption('online', 'Online').addOption('local', 'Local file').setValue(source).onChange(value => { void save({ atlasBasemapSource: value as 'online' | 'local' }).then(render); }));
		let input: HTMLInputElement;
		new Setting(host).setName('Local map folder').then(row => setSettingInfo(row, 'Outside your vault, so sync doesn’t try to copy it.'))
			.addText(text => { input = text.inputEl; text.setPlaceholder('No folder chosen').setValue(folder); input.addEventListener('change', () => { void save({ atlasLocalFolder: input.value.trim() }).then(render); }); })
			.addButton(button => button.setButtonText('Browse…').onClick(() => { void browse().then(path => { if (path !== null) void save({ atlasLocalFolder: path }).then(render); }).catch(() => new Notice('Folder picker unavailable. Paste the path instead.')); }));
		if (!folder) return;
		const store = atlasLocalStore(folder), busy = !!job;
		const files = store.files.length ? store.files.map(file => `${file.name} (${size(file.bytes)}, to zoom ${file.maxZoom})`).join(', ') : 'none yet';
		new Setting(host).setName('In this folder').setDesc(`Map files: ${files}.${store.problem ? ` ${store.problem}` : ' Ready to use.'}`);
		const missing = store.missing;
		new Setting(host).setName('Styles and fonts').then(row => setSettingInfo(row, missing.length ? 'Every local map needs these. They are about 62 MB.' : 'Installed.'))
			.addButton(button => button.setButtonText(missing.length ? 'Download' : 'Download again').setDisabled(busy).onClick(() => { void (async () => {
				if (await confirmDownload(plugin, folder, 'Download styles and fonts?', ATLAS_BUNDLES.fonts.url, 'Every local map needs these.')) await runJob(plugin, 'Styles and fonts', (report, signal) => installRequired(folder, requiredBundles(), report, signal), render);
			})().catch((error: unknown) => new Notice(error instanceof Error ? error.message : 'The download could not start.')); }));
		new Setting(host).setName('Relief shading').then(row => setSettingInfo(row, store.hasRelief ? 'Installed.' : 'Optional. Adds shaded terrain when zoomed far out. About 330 MB.'))
			.addButton(button => button.setButtonText(store.hasRelief ? 'Download again' : 'Download').setDisabled(busy).onClick(() => { void (async () => {
				if (await confirmDownload(plugin, folder, 'Download relief shading?', ATLAS_BUNDLES.natural_earth.url, 'This adds shaded terrain at low zoom.')) await runJob(plugin, 'Relief shading', (report, signal) => atlasInstallBundle('natural_earth', folder, report, signal), render);
			})().catch((error: unknown) => new Notice(error instanceof Error ? error.message : 'The download could not start.')); }));
		new Setting(host).setName('Whole planet').then(row => setSettingInfo(row, 'OpenFreeMap’s complete map, updated weekly. Over 100 GB.'))
			.addButton(button => button.setButtonText('Download').setDisabled(busy).onClick(() => { void (async () => {
				const url = atlasPlanetUrl(await atlasRemoteText(atlasPlanetVersionUrl));
				const confirmed = await confirmDownload(plugin, folder, 'Download the whole planet?', url, 'This is the complete map for every Location you could place.');
				if (!confirmed) return;
				// Without a stated size, a download cut short could not be told from a whole one.
				if (!confirmed.bytes) { new Notice('OpenFreeMap didn’t say how large the planet is, so it can’t be checked when done. Try again later.', 10000); return; }
				await runJob(plugin, 'Whole planet', (report, signal) => atlasDownloadFile(url, `${folder}/${ATLAS_PLANET_FILE}`, report, signal, confirmed.bytes), render);
			})().catch((error: unknown) => new Notice(error instanceof Error ? error.message : 'The download could not start.')); }));
		new Setting(host).setName('A region').then(row => setSettingInfo(row, 'Open the Atlas, frame the area, and choose Save this area offline. OpenFreeMap allows at most 3,000 tiles and 50 MB per download. With the whole planet in this folder, a region of any size can be copied out of it.'));
		if (job) {
			const running = job; running.listeners.add(render);
			const line = new Setting(host).setName(running.label).addButton(button => button.setButtonText('Cancel').onClick(() => running.abort.abort()));
			running.show = () => { const progress = running.progress; line.setDesc(`${progress?.label ?? 'Starting'}${progress?.total ? ` ${Math.floor(progress.done / progress.total * 100)}%` : ''}`); }; running.show();
		}
	};
	render();
}
/** Frames an area for offline use, from a local planet with no limit, or from OpenFreeMap within its limit. */
export function openSaveAreaDialog(plugin: SagaPlugin, bounds: AtlasBounds, name: string, saving?: () => void): void {
	const folder = plugin.settings.atlasLocalFolder ?? '';
	if (!atlasLocalSupported()) { new Notice('Local map files need the desktop app, recently installed.'); return; }
	if (!folder) { new Notice('Choose a local map folder first, under Settings → Geographical Atlas.', 8000); return; }
	class SaveArea extends Modal {
		private title = name;
		onOpen(): void {
			const store = atlasLocalStore(folder), fromPlanet = (z: number) => store.covers(bounds, z), extras = store.missing.length ? ' It also fetches the styles and fonts every local map needs, about 62 MB, the first time.' : '';
			const choices = Array.from({ length: OFM_MAX_ZOOM + 1 }, (_, z) => z).map(z => ({ z, tiles: atlasAreaTileCount(bounds, z), local: fromPlanet(z) })).filter(choice => choice.local || choice.tiles <= OFM_AREA_MAX_TILES);
			this.titleEl.setText('Save this area offline');
			if (!choices.length) { this.contentEl.createEl('p', { text: 'This view needs more tiles at every detail level than OpenFreeMap allows per download. Zoom in to a smaller area.' }); return; }
			let chosen = choices.at(-1)!.z;
			const note = this.contentEl.createEl('p');
			const describe = () => { const choice = choices.find(item => item.z === chosen)!; note.setText(choice.local ? `This copies the area out of a map file in your folder. No map tiles are downloaded.${extras}` : `This downloads ${choice.tiles.toLocaleString()} tiles from OpenFreeMap once. OpenFreeMap and its network provider, Cloudflare, receive your IP address and this area. Your Online setting doesn’t change. It stops if the area passes OpenFreeMap’s ${Math.round(OFM_AREA_MAX_BYTES / 1e6)} MB allowance.${extras}`); };
			describe();
			new Setting(this.contentEl).setName('Name').addText(text => text.setValue(this.title).onChange(value => { this.title = value; }));
			new Setting(this.contentEl).setName('Detail').setDesc('Higher shows smaller streets, and takes more tiles.')
				.addDropdown(dropdown => { for (const choice of choices) dropdown.addOption(String(choice.z), `Zoom ${choice.z}: ${choice.tiles.toLocaleString()} tiles`); dropdown.setValue(String(chosen)).onChange(value => { chosen = Number(value); describe(); }); });
			new Setting(this.contentEl)
				.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
				.addButton(button => button.setButtonText('Save area').setCta().onClick(() => { const area = { name: this.title, bounds, maxZoom: chosen, folder }, local = choices.find(item => item.z === chosen)!.local; this.close(); saving?.(); void saveArea(plugin, area, local); }));
		}
		onClose(): void { this.contentEl.empty(); }
	}
	new SaveArea(plugin.app).open();
}
async function saveArea(plugin: SagaPlugin, area: { name: string; bounds: AtlasBounds; maxZoom: number; folder: string }, local: boolean): Promise<void> {
	const store = atlasLocalStore(area.folder), missing = store.missing;
	// Saving was the author's explicit choice, on a dialog saying what it sends. It is one download, so it changes no standing setting.
	await runJob(plugin, `Area “${area.name}”`, async (report, signal) => {
		await installRequired(area.folder, missing, report, signal);
		if (local) { await atlasSaveArea(area, (z, x, y) => Promise.resolve(atlasLocalStore(area.folder).tile(z, x, y)), null, report, signal); return; }
		const template = (JSON.parse(await atlasRemoteText('https://tiles.openfreemap.org/planet')) as { tiles?: unknown[] }).tiles?.[0];
		if (typeof template !== 'string' || !template.startsWith('https://tiles.openfreemap.org/')) throw new Error('OpenFreeMap sent an unexpected answer.');
		await atlasSaveArea(area, (z, x, y) => atlasFetchTile(template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))), { tiles: OFM_AREA_MAX_TILES, bytes: OFM_AREA_MAX_BYTES, parallel: OFM_AREA_PARALLEL }, report, signal);
	}, () => undefined);
	if (plugin.settings.atlasBasemapSource !== 'local') new Notice('To use saved areas, set Map source to Local file under Settings → Geographical Atlas.', 8000);
}
