import { FuzzySuggestModal, Menu, type App, type TFile } from 'obsidian';
import { projectCoverCandidates, type ProjectCoverSource } from '../core/project-cover';

/** Acquisition only. Callers retain their own validation, destinations and associations. */
export const LOCAL_IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/bmp,image/avif';
/** Lore and cover images copied in from the computer: the same ceiling as a map image, refused before the file is read. */
export const LOCAL_IMAGE_MAX_BYTES = 60 * 1024 * 1024;
export const LOCAL_IMAGE_TOO_LARGE = 'This image is larger than the 60 MB Saga imports.';
/** The gallery's anchored native dropdown, shared by both image features. */
export function openImageSourceMenu(button: HTMLElement, actions: { upload: () => void; existing: () => void; closed?: () => void }): Menu {
	const menu = new Menu();
	menu.addItem(item => item.setTitle('Upload images').setIcon('upload').onClick(actions.upload));
	menu.addItem(item => item.setTitle('Choose existing vault image').setIcon('image').onClick(actions.existing));
	if (actions.closed) menu.onHide(actions.closed);
	const rect = button.getBoundingClientRect(); menu.showAtPosition({ x: rect.left, y: rect.bottom }); return menu;
}
export function openComputerImagePicker(document: Document, choose: (sources: ProjectCoverSource[]) => void, notice: (error: unknown) => void,
	options: { multiple?: boolean; accept?: string; maxBytes?: number; tooLarge?: string; signal?: AbortSignal; current?: () => boolean; cancelled?: () => void } = {}): void {
	const input = document.createElement('input'); input.type = 'file'; input.multiple = options.multiple ?? true; input.accept = options.accept ?? LOCAL_IMAGE_ACCEPT;
	const current = () => !options.signal?.aborted && (options.current?.() ?? true);
	const release = () => { input.removeEventListener('change', changed); input.removeEventListener('cancel', cancelled); options.signal?.removeEventListener('abort', release); input.remove(); };
	const cancelled = () => { release(); if (current()) options.cancelled?.(); };
	const changed = () => {
		const files = Array.from(input.files ?? []); release(); if (!files.length) { if (current()) options.cancelled?.(); return; }
		if (!current()) return;
		void Promise.all(files.map(async file => {
			if (options.maxBytes !== undefined && file.size > options.maxBytes) throw new Error(options.tooLarge ?? 'Source file exceeds supported image capacity.');
			return { kind: 'data' as const, name: file.name, data: await file.arrayBuffer() };
		})).then(sources => { if (current()) choose(sources); }).catch(error => { if (current()) notice(error); });
	};
	if (!current()) return;
	input.addEventListener('change', changed, { once: true }); input.addEventListener('cancel', cancelled, { once: true });
	options.signal?.addEventListener('abort', release, { once: true }); input.click();
}

/** The existing gallery fuzzy chooser, shared without any gallery metadata or writes.
 * Candidate enumeration is user-requested metadata work; no content reads/index. */
export function openVaultImageChooser(app: App, choose: (file: TFile) => void,
	options: { accepts?: (file: TFile) => boolean; signal?: AbortSignal; closed?: () => void } = {}): void {
	class ImageChooser extends FuzzySuggestModal<TFile> {
		private files: TFile[];
		constructor() { super(app); this.files = projectCoverCandidates(app); this.setPlaceholder('Search vault images…'); }
		getItems(): TFile[] { return this.files.filter(file => options.accepts?.(file) ?? true); }
		getItemText(file: TFile): string { return file.path; }
		onChooseItem(file: TFile): void { if (!options.signal?.aborted) choose(file); }
		onClose(): void { options.signal?.removeEventListener('abort', abort); super.onClose(); options.closed?.(); }
	}
	const modal = new ImageChooser(), abort = () => modal.close();
	if (options.signal?.aborted) return;
	options.signal?.addEventListener('abort', abort, { once: true }); modal.open();
}
