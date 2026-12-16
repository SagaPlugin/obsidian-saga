import { Modal, Setting, type App } from 'obsidian';
import { AZGAAR_DEFAULT_DETAIL, azgaarWithDetail, AzgaarUnitNeeded, type AzgaarImport, type AzgaarReport } from './maps-azgaar';
import { REGION_DETAILS, type RegionDetail } from '../landscape/maps-v2-recipe';
import type { MapDocument } from '../maps-model';

export interface AzgaarReview {
	fileName: string;
	/** The conversion, which touches no map. `kmPerUnit` is what the author stated for a unit Saga cannot convert. */
	run: (kmPerUnit: number | undefined, signal: AbortSignal) => Promise<AzgaarImport>;
}
/** The preview of one chosen file: what it became, what was approximated, what was left out, or why it was refused. Nothing is
 * saved here. Closing cancels a running conversion, and the source goes with the dialog. Resolves with the accepted proposal or null. */
export function reviewAzgaarImport(app: App, request: AzgaarReview): Promise<MapDocument | null> {
	return new Promise(resolve => {
		class Preview extends Modal {
			private result: MapDocument | null = null;
			private job = new AbortController();
			onOpen(): void { this.titleEl.setText('Import Azgaar map'); void this.convert(undefined); }
			onClose(): void { this.job.abort(); this.contentEl.empty(); resolve(this.result); }
			private async convert(kmPerUnit: number | undefined): Promise<void> {
				const el = this.contentEl, job = new AbortController(); this.job.abort(); this.job = job;
				el.empty(); el.createEl('p', { text: `Reading ${request.fileName}…`, attr: { role: 'status' } });
				new Setting(el).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()));
				try {
					const made = await request.run(kmPerUnit, job.signal); if (!job.signal.aborted) this.preview(made.document, made.report);
				} catch (error) {
					if (job.signal.aborted) return;
					if (error instanceof AzgaarUnitNeeded) this.askUnit(error); else this.refused(error instanceof Error ? error.message : 'This file could not be read.');
				}
			}
			private askUnit(needed: AzgaarUnitNeeded): void {
				const el = this.contentEl; el.empty(); el.createEl('p', { text: needed.message }); let value = NaN;
				new Setting(el).setName(`Kilometres per ${needed.unit}`).addText(text => { text.inputEl.type = 'number'; text.inputEl.min = '0'; text.inputEl.step = 'any'; text.inputEl.setAttribute('aria-label', `Kilometres per ${needed.unit}`); text.onChange(next => { value = Number(next); accept?.setDisabled(!(value > 0)); }); });
				let accept: { setDisabled(disabled: boolean): unknown } | undefined;
				new Setting(el).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
					.addButton(button => { accept = button; button.setButtonText('Continue').setCta().setDisabled(true).onClick(() => { void this.convert(value); }); });
			}
			private refused(reason: string): void {
				const el = this.contentEl; el.empty();
				el.createEl('p', { cls: 'saga-maps-error', text: reason, attr: { role: 'alert' } }); el.createEl('p', { cls: 'saga-maps-muted', text: 'Nothing was changed.' });
				new Setting(el).addButton(button => button.setButtonText('Close').onClick(() => this.close()));
			}
			private preview(document: MapDocument, report: AzgaarReport): void {
				const el = this.contentEl, km = (size: readonly number[]) => `${size.map(v => (Math.round(v * 10) / 10).toLocaleString()).join(' × ')} km`; el.empty();
				el.createEl('p', { text: `${report.name} becomes a ${report.scale} map. Its frame is ${km(report.frameKm)} and its land ${km(report.landKm)}, the distance approved in Azgaar.` });
				const section = (title: string, lines: readonly string[], warning = false) => {
					if (!lines.length) return;
					const row = el.createDiv({ cls: warning ? 'saga-maps-link-row is-review' : 'saga-maps-link-row' }); row.createEl('strong', { text: title });
					const items = row.createEl('ul'); for (const line of lines) items.createEl('li', { text: line });
				};
				section('Warnings', report.warnings, true);
				section('Kept', report.kept.map(item => `${item.label}: ${item.count.toLocaleString()}`));
				section('Approximated', report.approximated);
				section('Left out', report.dropped);
				let detail: RegionDetail = AZGAAR_DEFAULT_DETAIL;
				new Setting(el).setName('Detail of child maps').setDesc('This map keeps every Azgaar cell at any setting. This sets how finely maps generated from its areas are made; Ultra takes longest to generate.')
					.addDropdown(dropdown => { for (const value of REGION_DETAILS) dropdown.addOption(value, value.charAt(0).toUpperCase() + value.slice(1)); dropdown.setValue(detail).onChange(value => { detail = value as RegionDetail; }); });
				el.createEl('p', { cls: 'saga-maps-muted', text: 'Only this map’s file is written: no Lore notes, Lore fields or Events. Its geography cannot be regenerated unless you convert it to procedural.' });
				new Setting(el).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
					.addButton(button => button.setButtonText('Import map').setCta().onClick(() => { this.result = azgaarWithDetail(document, detail); this.close(); }));
			}
		}
		new Preview(app).open();
	});
}
