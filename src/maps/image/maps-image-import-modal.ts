import { Notice, TFile, type App } from 'obsidian';
import { browserMapImageDecoder, MAP_IMAGE_CAPACITY, prepareMapImage, type PreparedMapImage } from './maps-image-assets';
import { openComputerImagePicker, openImageSourceMenu, openVaultImageChooser } from '../../shared/image-source-picker';
import type { ProjectCoverSource } from '../../core/project-cover';

export interface MapImageChoice { prepared: PreparedMapImage; current: () => boolean; release: () => void; }
/** Native gallery dropdown and acquisition only. Maps retains its own source validation and transaction. */
export function chooseMapImage(app: App, anchor?: HTMLElement): Promise<MapImageChoice | null> {
	const trigger = anchor ?? app.workspace.containerEl;
	return new Promise(resolve => {
		const controller = new AbortController(); let settled = false, selected = false;
		let sourceCurrent = () => true, releaseSource = () => {};
		const finish = (choice: MapImageChoice | null) => {
			if (settled) return; settled = true; controller.abort(); if (!choice) releaseSource(); resolve(choice);
		};
		const failed = (error: unknown) => { if (!settled) { new Notice(error instanceof Error ? error.message : 'Image could not be read.'); finish(null); } };
		const prepare = async (source: ProjectCoverSource) => {
			try {
				let name: string, bytes: ArrayBuffer;
				if (source.kind === 'vault') {
					const file = app.vault.getAbstractFileByPath(source.path); if (!(file instanceof TFile)) throw new Error('The selected vault image is no longer available.');
					if (file.stat.size > MAP_IMAGE_CAPACITY.sourceBytes) throw new Error('Source file exceeds supported image capacity.');
					const path = file.path, { mtime, size } = file.stat; let changed = false;
					const refs = [app.vault.on('modify', affected => { if (affected === file) changed = true; }), app.vault.on('delete', affected => { if (affected === file) changed = true; }), app.vault.on('rename', affected => { if (affected === file) changed = true; })];
					releaseSource = () => refs.forEach(ref => app.vault.offref(ref));
					sourceCurrent = () => !changed && app.vault.getAbstractFileByPath(path) === file && file.path === path && file.stat.mtime === mtime && file.stat.size === size;
					name = file.name; bytes = await app.vault.readBinary(file);
				} else { name = source.name; bytes = source.data; }
				if (settled) return;
				const prepared = await prepareMapImage(bytes, name, '', MAP_IMAGE_CAPACITY, browserMapImageDecoder(trigger.ownerDocument), controller.signal);
				if (settled) return; if (!sourceCurrent()) throw new Error('Source image changed while reading. Choose it again.');
				finish({ prepared, current: sourceCurrent, release: releaseSource });
			} catch (error) { failed(error); }
		};
		openImageSourceMenu(trigger, {
			upload: () => {
				selected = true;
				openComputerImagePicker(trigger.ownerDocument, sources => { if (sources[0]) void prepare(sources[0]); else finish(null); }, failed,
					{ multiple: false, accept: 'image/png,image/jpeg,image/webp', maxBytes: MAP_IMAGE_CAPACITY.sourceBytes, signal: controller.signal, cancelled: () => finish(null) });
			},
			existing: () => {
				selected = true; let received = false;
				openVaultImageChooser(app, file => { received = true; void prepare({ kind: 'vault', path: file.path }); }, {
					accepts: file => /^(?:png|jpe?g|webp)$/iu.test(file.extension), signal: controller.signal,
					closed: () => { queueMicrotask(() => { if (!received) finish(null); }); },
				});
			},
			closed: () => { queueMicrotask(() => { if (!selected) finish(null); }); },
		});
	});
}
