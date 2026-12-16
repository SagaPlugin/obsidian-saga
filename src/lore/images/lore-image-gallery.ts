import { setIcon, TFile, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { effectiveLoreAssociatedProperties, type EffectiveLoreScope } from '../../core/projects';
import { type ProjectCoverSource } from '../../core/project-cover';
import { LOCAL_IMAGE_MAX_BYTES, LOCAL_IMAGE_TOO_LARGE, openComputerImagePicker, openImageSourceMenu, openVaultImageChooser } from '../../shared/image-source-picker';
import { buildLoreImagesEdit, importLoreImage, LoreImageSelection, LORE_ACTIVE_IMAGE_PROPERTY, LORE_IMAGES_PROPERTY, readLoreImages, resolveActiveLoreImage, type LoreImagesReading } from './lore-images';
import { createLoreImageGalleryDialog, type LoreImageGalleryDialog } from './lore-image-gallery-modal';

interface GalleryHost {
	scope: () => EffectiveLoreScope;
	guard: (file: TFile, writingSelection?: boolean) => () => boolean;
	/** Share the owning panel's write queue, including its other property edits. */
	enqueue: (action: () => Promise<void>) => Promise<void>;
	refresh: () => void;
	notice: (error: unknown) => void;
}

/** One gallery implementation; the note remains the only persistent image/selection authority. */
export class LoreImageGallery {
	readonly selection: LoreImageSelection;
	images?: LoreImagesReading;
	imageEl?: HTMLImageElement;
	countEl?: HTMLElement;
	private file: TFile | null = null;
	private remove: (() => void)[] = [];
	private dialog?: LoreImageGalleryDialog;
	constructor(private app: App, private plugin: SagaPlugin, private host: GalleryHost) {
		this.selection = new LoreImageSelection(this.persist.bind(this), () => { this.update(); if (!this.selection.path) this.host.refresh(); }, host.notice);
	}
	clear(): void {
		this.dialog?.close(); this.selection.cancel(); this.release(); this.file = null; this.images = undefined;
	}
	private release(): void {
		for (const remove of this.remove.splice(0)) remove(); this.imageEl?.removeAttribute('src'); this.imageEl = undefined; this.countEl = undefined;
	}
	private async persist(path: string, token: string, selected: () => boolean): Promise<string | null> {
		const file = this.file; if (!file) return null;
		const current = this.host.guard(file, true); let next: string | null = null;
		await this.host.enqueue(async () => {
			if (!current() || !selected()) return;
			await this.plugin.lorePreparation.editFile(file, content => {
				const reading = readLoreImages(content);
				if (!resolveActiveLoreImage(this.app, reading).files.some(image => image.path === path)) throw new Error('The selected image is no longer available.');
				const edit = buildLoreImagesEdit(content, reading.paths, path, token); next = readLoreImages(edit?.content ?? content).token; return edit;
			}, () => current() && selected());
			if (current()) this.plugin.loreIndex.modified(file);
		}); return next;
	}
	private save(file: TFile, action: (current: () => boolean) => Promise<void>): void {
		const current = this.host.guard(file);
		void this.host.enqueue(async () => {
			if (!current()) return;
			try { await action(current); }
			catch (error) { if (current()) this.host.notice(error); }
			finally { if (current()) { this.plugin.loreIndex.modified(file); this.host.refresh(); } }
		}).catch(this.host.notice);
	}
	private importImages(file: TFile, reading: LoreImagesReading, sources: readonly ProjectCoverSource[], current: () => boolean): void {
		this.save(file, async guard => {
			if (!current() || !guard()) return; const imported: TFile[] = [];
			try {
				for (const source of sources) imported.push(await importLoreImage(this.app, this.host.scope(), source, () => current() && guard()));
				if (!imported.length) return;
				const applied = await this.plugin.lorePreparation.editFile(file, content => {
					const paths = [...readLoreImages(content).paths]; for (const image of imported) if (!paths.includes(image.path)) paths.push(image.path);
					return buildLoreImagesEdit(content, paths, imported[0]!.path, reading.token);
				}, () => current() && guard());
				if (!applied && !current()) throw new Error('The note changed during import.');
			} catch (error) {
				const failure = new Error(`${error instanceof Error ? error.message : 'Association failed.'}${imported.length ? ` Imported images remain at ${imported.map(image => image.path).join(', ')}.` : ''}`);
				if (!current() && imported.length) this.host.notice(failure); throw failure;
			}
		});
	}
	private uploadImages(button: HTMLElement, file: TFile, reading: LoreImagesReading): void {
		const current = this.host.guard(file);
		openComputerImagePicker(button.ownerDocument, sources => this.importImages(file, reading, sources, current), this.host.notice, { current, maxBytes: LOCAL_IMAGE_MAX_BYTES, tooLarge: LOCAL_IMAGE_TOO_LARGE });
	}
	private linkExisting(file: TFile, reading: LoreImagesReading): void {
		const current = this.host.guard(file);
		openVaultImageChooser(this.app, chosen => { if (current()) this.importImages(file, reading, [{ kind: 'vault', path: chosen.path }], current); });
	}
	addImage(button: HTMLElement, file: TFile, reading: LoreImagesReading): void {
		openImageSourceMenu(button, { upload: () => this.uploadImages(button, file, reading), existing: () => this.linkExisting(file, reading) });
	}
	private editable(reading: LoreImagesReading): boolean {
		return reading.editable && !Object.values(effectiveLoreAssociatedProperties(this.plugin.settings, this.host.scope().projectId))
			.some(properties => properties.some(property => [LORE_IMAGES_PROPERTY, LORE_ACTIVE_IMAGE_PROPERTY].includes(property.key)));
	}
	private openGallery(file: TFile): void {
		if (this.dialog) return;
		const current = this.host.guard(file);
		this.dialog = createLoreImageGalleryDialog(this.app, file.basename, {
			read: () => current() && this.file === file && this.images ? { reading: this.images, active: this.selection.path, editable: this.editable(this.images) } : null,
			setActive: async path => {
				if (!current() || !this.images || !this.editable(this.images)) return;
				this.selection.select(path, this.images.token); await this.selection.flush();
			},
			upload: button => { if (current() && this.images && this.editable(this.images)) this.uploadImages(button, file, this.images); },
			link: () => { if (current() && this.images && this.editable(this.images)) this.linkExisting(file, this.images); },
			unlink: path => { if (current() && this.images && this.editable(this.images)) this.unlink(file, path, this.images); },
			notice: this.host.notice, closed: () => { this.dialog = undefined; },
		});
		this.dialog.open();
	}
	private unlink(file: TFile, path: string, reading: LoreImagesReading): void {
		this.selection.cancel(); this.save(file, async current => {
			await this.plugin.lorePreparation.editFile(file, content => {
				const paths = reading.paths.filter(value => value !== path);
				const active = reading.active === path ? resolveActiveLoreImage(this.app, { ...reading, paths, active: null }).file?.path ?? null : reading.active;
				return buildLoreImagesEdit(content, paths, active, reading.token);
			}, current);
		});
	}
	render(parent: HTMLElement, file: TFile, reading: LoreImagesReading, activate = true): () => void {
		const resolved = resolveActiveLoreImage(this.app, reading), cleanup: (() => void)[] = [];
		let imageEl: HTMLImageElement | undefined, countEl: HTMLElement | undefined;
		const section = parent.createDiv('saga-plot-section saga-lore-gallery');
		const conflict = Object.values(effectiveLoreAssociatedProperties(this.plugin.settings, this.host.scope().projectId))
			.some(properties => properties.some(property => [LORE_IMAGES_PROPERTY, LORE_ACTIVE_IMAGE_PROPERTY].includes(property.key)));
		const on = (element: HTMLElement, event: string, action: EventListener) => { element.addEventListener(event, action); cleanup.push(() => element.removeEventListener(event, action)); };
		const hint = (text: string, target = section) => target.createDiv({ cls: 'saga-geography-hint is-warning', text });
		const button = (parent: HTMLElement, icon: string, label: string, action: () => void) => {
			const current = this.host.guard(file), element = parent.createEl('button', { cls: 'clickable-icon saga-plot-icon-button saga-plot-quiet-icon', attr: { type: 'button', title: label, 'aria-label': label } }); setIcon(element, icon);
			on(element, 'click', () => { void Promise.resolve().then(() => { if (current()) action(); }).catch(this.host.notice); }); return element;
		};
		if (resolved.file) {
			imageEl = section.createEl('img', { cls: 'saga-lore-image', attr: { alt: file.basename, draggable: 'false' } });
			on(imageEl, 'error', () => { imageEl?.setAttribute('hidden', ''); hint('Image could not be displayed.'); });
		}
		const toolbar = reading.paths.length ? section.createDiv('saga-lore-image-toolbar') : section;
		if (reading.paths.length) {
			const leading = toolbar.createDiv('saga-lore-gallery-leading'); button(leading, 'images', 'Open image gallery', () => this.openGallery(file));
		}
		if (resolved.file) {
			const navigation = toolbar.createDiv('saga-lore-image-navigation');
			for (const [icon, offset, label] of [['chevron-left', -1, 'Previous image'], ['chevron-right', 1, 'Next image']] as const) {
				const arrow = button(navigation, icon, label, () => {
					const path = this.selection.path ?? resolveActiveLoreImage(this.app, reading).file?.path;
					const index = resolved.files.findIndex(image => image.path === path), next = resolved.files[(index + offset + resolved.files.length) % resolved.files.length];
					if (next) this.selection.select(next.path, reading.token);
				}); arrow.disabled = resolved.files.length < 2 || !reading.editable || conflict; arrow.dataset.property = `image-navigation:${offset}`;
				if (offset === -1) countEl = navigation.createSpan('saga-lore-image-count');
			}
		}
		const actions = toolbar.createDiv('saga-lore-gallery-actions'), add = button(actions, 'plus', 'Add image', () => this.addImage(add, file, reading)); add.disabled = !reading.editable || conflict;
		if (!resolved.file) add.createSpan({ text: 'Add image' });
		else button(actions, 'unlink', 'Remove image association', () => { const path = this.selection.path ?? resolved.file?.path; if (path) this.unlink(file, path, reading); }).disabled = !reading.editable || conflict;
		if (!reading.editable) hint('Image metadata needs repair in native Properties/YAML.');
		if (conflict) hint('Remove associated-property configuration using reserved Lore image keys in Settings.');
		for (const path of resolved.missing) {
			const missing = section.createDiv('saga-lore-missing-image'); hint(`Missing image: ${path}`, missing);
			button(missing, 'unlink', `Remove association to ${path}`, () => this.unlink(file, path, reading)).disabled = !reading.editable || conflict;
		}
		const install = () => { this.release(); this.remove = cleanup; this.file = file; this.images = reading; this.imageEl = imageEl; this.countEl = countEl; this.update(); };
		if (activate) install(); return install;
	}
	update(): void {
		this.dialog?.refresh();
		if (!this.images || !this.imageEl) return;
		const resolved = resolveActiveLoreImage(this.app, this.images), file = resolved.files.find(file => file.path === this.selection.path) ?? resolved.file; if (!file) return;
		const src = this.app.vault.getResourcePath(file);
		if (this.imageEl.getAttribute('src') !== src) { this.imageEl.removeAttribute('hidden'); this.imageEl.setAttribute('src', src); }
		if (this.countEl) this.countEl.textContent = `${resolved.files.indexOf(file) + 1} / ${resolved.files.length}`;
	}
}
