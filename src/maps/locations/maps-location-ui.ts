import { FileSystemAdapter, Modal, Notice, Platform, Setting, TFile, setIcon, setTooltip, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { readGeographyField } from './geography';
import type { MapsOwnerScope } from '../storage/maps-owner';
import { mapLabel } from '../rendering/maps-presentation';

/** Load the shared grid only when requested, leaving closed Maps consumers quiet. */
export async function chooseMapPinIcon(app: App, current: string | undefined, pick: (icon: string) => void | Promise<void>): Promise<void> {
	const { IconPickerModal } = await import('../../shared/icon-picker-modal');
	new IconPickerModal(app, current ?? 'map-pin', pick, { title: 'Choose pin icon', lucideOnly: true }).open();
}

/** An attached dialog belongs to its trigger's document (including pop-out windows). */
function attachedDialog(anchor: HTMLElement, title: string, current: () => boolean): { body: HTMLElement; readonly active: boolean; close(): void; reposition(): void; onClose(cleanup: () => void): void } {
	const doc = anchor.ownerDocument, win = doc.defaultView, host = doc.createElement('div');
	host.className = 'saga-maps-attached-dialog'; host.setAttribute('popover', 'auto'); host.setAttribute('role', 'dialog'); host.setAttribute('aria-label', title);
	anchor.parentElement!.appendChild(host);
	const controller = new AbortController(), cleanups: (() => void)[] = []; let observer: MutationObserver | undefined, closed = false;
	const close = () => { if (closed) return; const restore = host.contains(doc.activeElement); closed = true; controller.abort(); observer?.disconnect(); for (const cleanup of cleanups.splice(0)) cleanup(); host.hidePopover?.(); host.remove(); if (restore && anchor.isConnected) anchor.focus({ preventScroll: true }); };
	const head = host.createDiv('saga-maps-attached-heading'); head.createEl('strong', { text: title });
	const dismiss = head.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': 'Close dialog' } }); setIcon(dismiss, 'x'); dismiss.addEventListener('click', close);
	const position = () => {
		if (!anchor.isConnected || !current()) { close(); return; }
		const rect = anchor.getBoundingClientRect(), width = Math.min(360, (win?.innerWidth ?? 400) - 24);
		host.style.width = `${width}px`; host.style.left = `${Math.max(12, Math.min(rect.right - width, (win?.innerWidth ?? 400) - width - 12))}px`;
		host.style.top = `${Math.max(12, Math.min(rect.bottom + 6, (win?.innerHeight ?? 600) - host.offsetHeight - 12))}px`;
	};
	host.addEventListener('toggle', (event: ToggleEvent) => { if (event.newState === 'closed') close(); }, { signal: controller.signal });
	win?.addEventListener('resize', position, { signal: controller.signal }); doc.addEventListener('scroll', position, { capture: true, signal: controller.signal });
	// Trigger removal/retarget also ends its temporary listeners; no leaf-wide polling.
	if (win) { observer = new win.MutationObserver(() => { if (!anchor.isConnected || !current()) close(); }); observer.observe(doc.body, { childList: true, subtree: true }); }
	const body = host.createDiv('saga-maps-attached-body'); host.showPopover?.(); position(); dismiss.focus({ preventScroll: true });
	// Native dismissal closes the popover before its asynchronous toggle event fires.
	return { body, get active() { return !closed && (typeof host.showPopover !== 'function' || host.matches(':popover-open')); }, close, reposition: position, onClose: cleanup => { if (closed) cleanup(); else cleanups.push(cleanup); } };
}

/** Edits only Lore's Population through the existing field token and participating-document writer. */
export async function editMapPopulation(plugin: SagaPlugin, path: string, anchor: HTMLElement, stillCurrent: () => boolean): Promise<void> {
	const file = plugin.app.vault.getAbstractFileByPath(path), owner = JSON.stringify(plugin.getMapsOwner()), catalog = JSON.stringify(plugin.getActiveLoreCatalog());
	if (!(file instanceof TFile)) throw new Error('This Location note is missing.');
	await plugin.geography.eligible(file);
	const source = await plugin.lorePreparation.readAuthoritative(file), reading = readGeographyField(source, 'population');
	const current = () => anchor.isConnected && stillCurrent() && file.path === path && plugin.app.vault.getAbstractFileByPath(path) === file
		&& owner === JSON.stringify(plugin.getMapsOwner()) && catalog === JSON.stringify(plugin.getActiveLoreCatalog());
	if (!current()) return;
	const dialog = attachedDialog(anchor, 'Population', current), field = dialog.body.createEl('input', { type: 'text', value: String(reading.value ?? ''), attr: { inputmode: 'numeric', 'aria-label': 'Population', placeholder: 'Not set' } });
	const canWrite = () => dialog.active && current();
	field.disabled = !reading.editable;
	const status = dialog.body.createDiv({ cls: 'saga-maps-hint', text: reading.message ?? 'Saved in the Location’s Lore note. Leave blank to clear.', attr: { role: 'status' } });
	const commit = async () => {
		if (!reading.editable || !canWrite() || field.disabled) return;
		if (field.value !== '' && (!/^\d+$/u.test(field.value) || !Number.isSafeInteger(Number(field.value)))) { status.setText('Population must be a nonnegative safe integer.'); return; }
		field.disabled = true;
		try { await plugin.geography.assign(file, 'population', field.value === '' ? null : Number(field.value), reading.token, canWrite); dialog.close(); }
		catch (error) { if (dialog.active) { status.setText(error instanceof Error ? error.message : 'Population could not be saved.'); field.disabled = false; } }
	};
	new Setting(dialog.body).addButton(b => b.setButtonText('Cancel').onClick(() => dialog.close())).addButton(b => b.setButtonText('Save').setCta().setDisabled(!reading.editable).onClick(() => { void commit(); }));
	field.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void commit(); } }); dialog.reposition(); field.focus(); field.select();
}

export interface LocationMapDestination { revision?: number; mapId: string; label: string; atlas?: boolean; placed: boolean; preferred?: boolean; scale?: 'region' | 'country' | 'continent' | 'world' | 'city'; settlement?: 'village'; }
export interface LocationMapInformation { owner: MapsOwnerScope; primary: LocationMapDestination | null; associations: LocationMapDestination[]; parent: LocationMapDestination | null; }
export async function locationMapInformation(plugin: SagaPlugin, file: TFile): Promise<LocationMapInformation> {
	const owner = plugin.getMapsOwner(); if (owner.status !== 'ready') throw new Error(owner.message);
	await plugin.geography.eligible(file);
	const source = await plugin.lorePreparation.readAuthoritative(file), info = await plugin.maps.geographyInfo(owner.owner, file.path), atlas = await plugin.maps.atlasInfo(owner.owner, file.path);
	const primary = atlas?.primary ? { mapId: atlas.mapId, label: 'Geographical atlas', atlas: true, placed: !!atlas.focus } : info.primary ? { ...info.primary, label: mapLabel(info.primary.locationPath), placed: true } : null;
	const associations: LocationMapDestination[] = info.placements.map(p => ({ ...p, label: mapLabel(p.locationPath), placed: p.state !== 'unplaced' }));
	if (atlas) associations.push({ mapId: atlas.mapId, label: 'Geographical atlas', atlas: true, placed: !!atlas.focus });
	const reading = readGeographyField(source, 'parent'); let parent: LocationMapDestination | null = null;
	const parentFile = reading.state === 'valid' && typeof reading.value === 'string' ? plugin.app.metadataCache.getFirstLinkpathDest(reading.value.slice(2, -2), file.path) : null;
	if (parentFile instanceof TFile) {
		await plugin.geography.eligible(parentFile);
		const own = await plugin.maps.geographyInfo(owner.owner, parentFile.path), onAtlas = await plugin.maps.atlasInfo(owner.owner, parentFile.path);
		if (onAtlas?.primary) parent = { mapId: onAtlas.mapId, label: 'Geographical atlas', atlas: true, placed: !!atlas?.focus, preferred: true };
		else if (own.primary) parent = { ...own.primary, label: mapLabel(parentFile.path), placed: associations.some(p => p.mapId === own.primary?.mapId && p.placed), preferred: true };
	}
	if (JSON.stringify(owner) !== JSON.stringify(plugin.getMapsOwner())) throw new Error('The map owner changed. Try again.');
	return { owner: owner.owner, primary, associations, parent };
}
export async function openLocationDestination(plugin: SagaPlugin, file: TFile, info: LocationMapInformation, target: LocationMapDestination): Promise<void> {
	const fresh = await locationMapInformation(plugin, file);
	if (JSON.stringify(fresh.owner) !== JSON.stringify(info.owner) || ![fresh.primary, fresh.parent, ...fresh.associations].some(p => p?.mapId === target.mapId)) throw new Error('This map association changed. Review and try again.');
	if (target.atlas) await plugin.openAtlas(info.owner, target.placed ? { focus: file.path } : {});
	else await plugin.openMap(target.mapId, info.owner, target.settlement === 'village' ? 'village' : target.scale === 'city' ? 'city' : 'landscape');
}
/** Resolve the validated inventory's actual filename only on an explicit desktop action. */
async function revealLocationDestination(plugin: SagaPlugin, file: TFile, info: LocationMapInformation, target: LocationMapDestination, current: () => boolean): Promise<void> {
	if (!current() || !Platform.isDesktopApp) return;
	const fresh = await locationMapInformation(plugin, file);
	if (!current()) return;
	if (JSON.stringify(fresh.owner) !== JSON.stringify(info.owner) || ![fresh.primary, fresh.parent, ...fresh.associations].some(p => p?.mapId === target.mapId)) throw new Error('This map association changed. Review and try again.');
	const inventory = await plugin.maps.summaryInventory(info.owner), owner = plugin.getMapsOwner();
	if (!current() || owner.status !== 'ready' || JSON.stringify(owner.owner) !== JSON.stringify(info.owner)) return;
	const path = target.atlas ? inventory.atlas?.mapId === target.mapId ? inventory.atlas.path : undefined : inventory.maps.find(map => map.mapId === target.mapId)?.path;
	if (!path || !(plugin.app.vault.getAbstractFileByPath(path) instanceof TFile)) throw new Error('This map file is missing. Reload map information.');
	const adapter = plugin.app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) throw new Error('The native file explorer is unavailable for this vault.');
	const host = window as Window & { require?: (id: string) => { shell?: { showItemInFolder?: (path: string) => void } } };
	const shell = host.require?.('electron')?.shell;
	if (typeof shell?.showItemInFolder !== 'function') throw new Error('The native file explorer is unavailable.');
	shell.showItemInFolder(adapter.getFullPath(path));
}
/** The explicit Place on atlas choice: the existing Locate workflow (online-map consent, the crosshair, Place here). It rechecks the owner and the
 * note first, and writes nothing itself; the Atlas, if new, is created only by Place here. */
async function placeOnAtlas(plugin: SagaPlugin, file: TFile, info: LocationMapInformation): Promise<void> {
	const owner = plugin.getMapsOwner();
	if (owner.status !== 'ready' || JSON.stringify(owner.owner) !== JSON.stringify(info.owner)) throw new Error('The map owner changed. Try again.');
	await plugin.geography.eligible(file);
	await plugin.openAtlas(info.owner, { locate: file.path });
}
/** Site/Natural feature navigation never creates maps or placements; the Atlas is offered only as an explicit choice. */
export async function openContainingLocationMap(plugin: SagaPlugin, file: TFile): Promise<void> {
	const info = await locationMapInformation(plugin, file), containing = info.associations.filter(p => p.placed);
	const reading = readGeographyField(await plugin.lorePreparation.readAuthoritative(file), 'parent'), parentMissing = !(reading.state === 'valid' && reading.value);
	if (containing.length === 1) { await openLocationDestination(plugin, file, info, containing[0]!); return; }
	if (!containing.length && info.parent) { await openLocationDestination(plugin, file, info, info.parent); return; }
	const choices = [...containing]; if (info.parent) { const index = choices.findIndex(p => p.mapId === info.parent!.mapId); if (index < 0) choices.unshift(info.parent); else choices[index] = { ...choices[index]!, preferred: true }; }
	// With no Parent primary to fall back on, the Atlas is offered as an explicit choice, never taken by default.
	const atlasPlaced = info.associations.some(p => p.atlas && p.placed), offerAtlas = !info.parent && !atlasPlaced;
	class Destinations extends Modal {
		onOpen(): void {
			this.titleEl.setText(choices.length ? `Open map for ${file.basename}` : 'No map presence');
			this.contentEl.createEl('p', { text: choices.length ? 'Choose a containing map or the Parent’s primary map.' : `This Location has no map placement and ${parentMissing ? 'no Parent' : 'its Parent has no primary map'}.` });
			for (const choice of choices) {
				const row = new Setting(this.contentEl).setName(`${choice.label}${choice.preferred ? ' · Parent’s primary map' : ''}${!choice.placed ? ' *' : ''}`);
				row.addButton(button => { button.setButtonText('Open map'); if (choice.preferred) button.setCta(); button.onClick(() => { this.close(); void openLocationDestination(plugin, file, info, choice).catch(error => new Notice(String(error))); }); });
			}
			if (choices.some(p => !p.placed)) this.contentEl.createEl('p', { cls: 'saga-maps-hint', text: '* This Location is not placed on the Parent’s primary map. Opening it does not create a placement.' });
			if (offerAtlas) {
				new Setting(this.contentEl).setName('Place on atlas').setDesc('Choose its position on the geographical atlas. Nothing is saved until you place it there.')
					.addButton(button => { button.setButtonText('Place on atlas'); if (!choices.length) button.setCta(); button.onClick(() => { this.close(); void placeOnAtlas(plugin, file, info).catch(error => new Notice(error instanceof Error ? error.message : String(error))); }); });
			}
		}
		onClose(): void { this.contentEl.empty(); }
	}
	new Destinations(plugin.app).open();
}

export async function showLocationMapInformation(plugin: SagaPlugin, file: TFile, anchor: HTMLElement, current: () => boolean): Promise<void> {
	const info = await locationMapInformation(plugin, file); if (!current() || !anchor.isConnected) return;
	const dialog = attachedDialog(anchor, 'Geographical information', current);
	const row = (title: string, destination: LocationMapDestination, primary = false) => {
		const entry = dialog.body.createDiv('saga-maps-map-association'), heading = entry.createDiv('saga-maps-map-association-heading'); heading.createEl('strong', { text: title });
		if (Platform?.isDesktopApp) {
			const reveal = heading.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': 'Reveal in file explorer' } });
			setIcon(reveal, 'folder-open'); setTooltip(reveal, 'Reveal in file explorer');
			reveal.addEventListener('click', () => {
				if (reveal.disabled || !dialog.active || !current()) return;
				reveal.disabled = true;
				void revealLocationDestination(plugin, file, info, destination, () => dialog.active && current()).catch(error => new Notice(String(error))).finally(() => { if (dialog.active) reveal.disabled = false; });
			});
		}
		entry.createDiv({ text: `${destination.label}${primary && !destination.atlas ? '' : ` · ${destination.placed ? 'Placed' : 'Unplaced association'}`}` });
		entry.createDiv({ cls: 'saga-maps-muted', text: `${destination.mapId}${destination.scale ? ` · ${destination.settlement ?? destination.scale}` : ''}${destination.revision !== undefined ? ` · revision ${destination.revision}` : ''}` });
		const open = entry.createEl('button', { text: 'Open map', attr: { type: 'button' } }); open.addEventListener('click', () => { if (!current()) return; dialog.close(); void openLocationDestination(plugin, file, info, destination).catch(error => new Notice(String(error))); });
	};
	if (info.primary) row('Primary map', info.primary, true); else dialog.body.createDiv({ text: 'Primary map: none' });
	for (const association of info.associations) row('Map association', association);
	dialog.reposition();
	// All dismissal paths synchronously end subscriptions, including outside/Escape and trigger removal.
	dialog.onClose(plugin.maps.subscribe(() => dialog.close()));
	dialog.onClose(plugin.subscribeProjectSettings(() => dialog.close()));
}
