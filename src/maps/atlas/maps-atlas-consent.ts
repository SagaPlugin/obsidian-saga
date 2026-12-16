import { Modal, Setting, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { atlasLocalStore, reopenAtlasLocalStore, type AtlasLocalStore } from './maps-atlas-local';
import { clearAtlasTileCache } from './maps-atlas-stage';
export { clearAtlasTileCache };

declare module 'obsidian' {
	interface Workspace { on(name: 'saga-atlas-connection-changed', callback: () => void, ctx?: unknown): EventRef; }
}

/** The Atlas's two external connections. Both are off until the author turns them on here, and everything that connects asks this module first.
 * They are separate because they differ in who receives what, and when. */
export type AtlasConnection = 'map' | 'roads';
const SETTING = { map: 'atlasOnlineMap', roads: 'atlasRoadRouting' } as const;
export type AtlasConnectionSettings = { atlasOnlineMap?: boolean; atlasRoadRouting?: boolean; atlasBasemapSource?: 'online' | 'local'; atlasLocalFolder?: string };
interface Disclosure { title: string; what: string; points: readonly string[]; link: { text: string; href: string }; }
const DISCLOSURES: Record<AtlasConnection, Disclosure> = {
	map: {
		title: 'Use the online map?',
		what: 'The Atlas’s background map comes from OpenFreeMap over the internet. Saga’s other map types don’t need this.',
		points: [
			'While an Atlas tab is visible, OpenFreeMap and its network provider, Cloudflare, receive your IP address and which parts of the world you look at. That can hint at the places you’re writing about.',
			'Your notes, Location names and everything you place on the Atlas stay on this device.',
			'You can turn this off at any time in Saga’s settings.',
		],
		link: { text: 'OpenFreeMap’s privacy policy', href: 'https://openfreemap.org/privacy/' },
	},
	roads: {
		title: 'Use online road routing?',
		what: 'Follow roads asks FOSSGIS’s public road router for a course along real roads.',
		points: [
			'Each time you use it, FOSSGIS receives your IP address and the coordinates of your waypoints, and logs the request.',
			'No names or notes are sent. The course is saved on this device, and works offline afterward.',
			'You can turn this off at any time in Saga’s settings.',
		],
		link: { text: 'About the FOSSGIS router', href: 'https://routing.openstreetmap.de/about.html' },
	},
};
export const atlasConnectionAllowed = (settings: AtlasConnectionSettings, kind: AtlasConnection): boolean => settings[SETTING[kind]] === true;

/** The local map to read, if that's the chosen source. */
export const atlasLocalSource = (settings: AtlasConnectionSettings): AtlasLocalStore | null => settings.atlasBasemapSource === 'local' ? atlasLocalStore(settings.atlasLocalFolder ?? '') : null;
/** Whether the Atlas can draw its map as things stand. */
export function atlasMapAvailable(settings: AtlasConnectionSettings): boolean { const local = atlasLocalSource(settings); return local ? !local.problem : atlasConnectionAllowed(settings, 'map'); }
export function reportAtlasSourceChanged(plugin: SagaPlugin): void { reopenAtlasLocalStore(); plugin.app.workspace.trigger('saga-atlas-connection-changed'); }
export async function setAtlasLocal(plugin: SagaPlugin, patch: Pick<AtlasConnectionSettings, 'atlasBasemapSource' | 'atlasLocalFolder'>): Promise<void> {
	Object.assign(plugin.settings, patch); await plugin.saveData(plugin.settings); reportAtlasSourceChanged(plugin);
}
/** The same facts for one look at the online map, which changes no setting. */
const ONCE: Disclosure = { ...DISCLOSURES.map, title: 'Look at the online map in this tab?', what: 'This shows OpenFreeMap’s map here so you can find and frame an area. Your Online setting stays off.', points: [
	'While you look, OpenFreeMap and its network provider, Cloudflare, receive your IP address and which parts of the world you look at.',
	'Your notes, Location names and everything you place on the Atlas stay on this device.',
	'This tab goes back when you save an area, finish, or leave the tab.',
] };
function confirmDisclosure(app: App, copy: Disclosure, accept: string): Promise<boolean> {
	return new Promise(resolve => {
		class Consent extends Modal {
			private accepted = false;
			onOpen(): void {
				this.titleEl.setText(copy.title);
				this.contentEl.createEl('p', { text: copy.what });
				const list = this.contentEl.createEl('ul');
				for (const point of copy.points) list.createEl('li', { text: point });
				this.contentEl.createEl('p').createEl('a', { text: copy.link.text, attr: { href: copy.link.href, target: '_blank', rel: 'noopener' } });
				new Setting(this.contentEl)
					.addButton(button => button.setButtonText('Not now').onClick(() => this.close()))
					.addButton(button => button.setButtonText(accept).setCta().onClick(() => { this.accepted = true; this.close(); }));
			}
			onClose(): void { this.contentEl.empty(); resolve(this.accepted); }
		}
		new Consent(app).open();
	});
}
/** Recorded and announced together, so every open Atlas tab connects or stops at once. */
export async function setAtlasConnection(plugin: SagaPlugin, kind: AtlasConnection, on: boolean): Promise<void> {
	const before = plugin.settings[SETTING[kind]];
	plugin.settings[SETTING[kind]] = on;
	try { await plugin.saveData(plugin.settings); }
	catch (error) { plugin.settings[SETTING[kind]] = before; throw error; }
	plugin.app.workspace.trigger('saga-atlas-connection-changed');
	if (!on && kind === 'map') await clearAtlasTileCache().catch(() => undefined);
}
/** Already on, or turned on now after the author read what it means. Saying no changes nothing. With a local map the Atlas needs no connection, so nothing is asked. */
export async function requestAtlasConnection(plugin: SagaPlugin, kind: AtlasConnection): Promise<boolean> {
	if (kind === 'map' && plugin.settings.atlasBasemapSource === 'local') return true;
	return requestAtlasOnline(plugin, kind);
}
/** One look at the online map for finding an area. It records nothing, so the setting and its meaning stay exactly as they were. */
export function requestAtlasLook(plugin: SagaPlugin): Promise<boolean> { return confirmDisclosure(plugin.app, ONCE, 'Look'); }
async function requestAtlasOnline(plugin: SagaPlugin, kind: AtlasConnection): Promise<boolean> {
	if (atlasConnectionAllowed(plugin.settings, kind)) return true;
	if (!await confirmDisclosure(plugin.app, DISCLOSURES[kind], 'Turn on')) return false;
	await setAtlasConnection(plugin, kind, true);
	return true;
}
