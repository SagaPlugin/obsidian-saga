import { Modal, setIcon, type App } from 'obsidian';
import { resolveActiveLoreImage, type LoreImagesReading } from './lore-images';

interface GalleryActions {
	read: () => { reading: LoreImagesReading; active: string | null; editable: boolean } | null;
	setActive: (path: string) => Promise<void>;
	upload: (button: HTMLElement) => void;
	link: () => void;
	unlink: (path: string) => void;
	notice: (error: unknown) => void;
	closed: () => void;
}
export interface LoreImageGalleryDialog { open(): void; close(): void; refresh(): void; }

/** A disposable view of the host gallery, with no independent reader, writer or image index. */
export function createLoreImageGalleryDialog(app: App, title: string, actions: GalleryActions): LoreImageGalleryDialog {
	class Gallery extends Modal {
		private selected = '';
		private key = '';
		private cleanup: (() => void)[] = [];
		private cardCleanup: (() => void)[] = [];
		private cards = new Map<string, HTMLButtonElement>();
		private unlinkButtons = new Map<string, HTMLButtonElement>();
		private activeButton?: HTMLButtonElement;
		private uploadButton?: HTMLButtonElement;
		private linkButton?: HTMLButtonElement;
		private grid?: HTMLElement;
		private opened = false;
		private listen(element: HTMLElement, type: string, action: EventListener, card = false): void {
			element.addEventListener(type, action); (card ? this.cardCleanup : this.cleanup).push(() => element.removeEventListener(type, action));
		}
		private button(parent: HTMLElement, text: string, icon: string, action: () => void): HTMLButtonElement {
			const button = parent.createEl('button', { attr: { type: 'button' } }); setIcon(button.createSpan({ attr: { 'aria-hidden': 'true' } }), icon); button.createSpan({ text });
			this.listen(button, 'click', () => { try { action(); } catch (error) { actions.notice(error); } }); return button;
		}
		onOpen(): void {
			this.opened = true; this.modalEl.addClass('saga-lore-image-modal'); this.titleEl.setText('Image gallery');
			this.contentEl.createEl('p', { cls: 'saga-lore-gallery-description', text: `Images linked to ${title}` });
			const toolbar = this.contentEl.createDiv('saga-lore-gallery-dialog-actions');
			this.uploadButton = this.button(toolbar, 'Add image', 'plus', () => actions.upload(this.uploadButton!)); this.uploadButton.addClass('mod-cta');
			this.linkButton = this.button(toolbar, 'Link existing', 'link', actions.link);
			this.activeButton = this.button(toolbar, 'Set active', 'star', () => { void actions.setActive(this.selected).catch(actions.notice); });
			this.grid = this.contentEl.createDiv({ cls: 'saga-lore-gallery-grid', attr: { 'aria-label': 'Linked images' } });
			this.listen(this.modalEl, 'click', event => {
				if (!(event.target as HTMLElement | null)?.closest('.saga-lore-gallery-card')) { this.selected = ''; this.refresh(); }
			});
			this.refresh();
		}
		refresh(): void {
			if (!this.opened || !this.grid) return;
			const state = actions.read(); if (!state) { this.close(); return; }
			const resolved = resolveActiveLoreImage(app, state.reading), active = state.active ?? resolved.file?.path ?? '';
			const files = new Map(resolved.files.map(file => [file.path, file]));
			const paths = [...new Set(state.reading.paths)]; if (!paths.includes(this.selected)) this.selected = '';
			const key = JSON.stringify(paths.map(path => { const file = files.get(path); return [path, file ? app.vault.getResourcePath(file) : null]; }));
			if (key !== this.key) {
				const focus = this.cards.has(this.selected) && this.grid.contains(this.grid.ownerDocument.activeElement);
				this.releaseCards(); this.grid.empty(); this.key = key;
				for (const path of paths) {
					const file = files.get(path), label = file?.basename ?? path.split('/').pop() ?? path;
					const tile = this.grid.createDiv('saga-lore-gallery-tile');
					const card = tile.createEl('button', { cls: 'saga-lore-gallery-card', attr: { type: 'button', 'aria-label': label, title: path } }); card.dataset.imagePath = path;
					const preview = card.createSpan('saga-lore-gallery-preview');
					if (file) {
						const image = preview.createEl('img', { attr: { src: app.vault.getResourcePath(file), alt: label, loading: 'lazy', draggable: 'false' } });
						this.listen(image, 'error', () => { image.hidden = true; preview.addClass('is-missing'); }, true);
					} else preview.addClass('is-missing');
					preview.createSpan({ cls: 'saga-lore-gallery-unavailable', text: file ? 'Image could not be displayed' : 'Missing image' });
					preview.createSpan({ cls: 'saga-lore-gallery-active', text: 'Active' });
					this.listen(card, 'click', () => { this.selected = path; this.refresh(); }, true); this.cards.set(path, card);
					const unlink = tile.createEl('button', { cls: 'clickable-icon saga-lore-gallery-unlink', attr: { type: 'button', title: 'Remove image association', 'aria-label': `Unlink ${label}` } }); setIcon(unlink, 'unlink');
					this.listen(unlink, 'click', () => { if (!unlink.disabled) actions.unlink(path); }, true); this.unlinkButtons.set(path, unlink);
				}
				if (!paths.length) this.grid.createEl('p', { text: 'No linked images.' });
				if (focus) this.cards.get(this.selected)?.focus();
			}
			for (const [path, card] of this.cards) {
				card.toggleClass('is-selected', path === this.selected); card.toggleClass('is-active', path === active); card.setAttribute('aria-pressed', String(path === this.selected));
				card.setAttribute('aria-label', `${files.get(path)?.basename ?? path.split('/').pop()}${path === active ? ', active image' : ''}`);
				this.unlinkButtons.get(path)!.disabled = !state.editable;
			}
			this.activeButton!.disabled = !state.editable || this.selected === active || !resolved.files.some(file => file.path === this.selected);
			this.uploadButton!.disabled = this.linkButton!.disabled = !state.editable;
		}
		private releaseCards(): void {
			for (const card of this.cards.values()) for (const image of Array.from(card.querySelectorAll('img'))) image.removeAttribute('src');
			for (const remove of this.cardCleanup.splice(0)) remove(); this.cards.clear();
			this.unlinkButtons.clear();
		}
		onClose(): void {
			this.opened = false; this.releaseCards(); for (const remove of this.cleanup.splice(0)) remove(); this.contentEl.empty(); actions.closed();
		}
	}
	return new Gallery(app);
}
