import { Notice, TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { LOCATION_KINDS, readGeographyField, type GeographyField } from './geography';
import { bindSearchDropdown } from '../../shared/search-dropdown';
import { loreTypeResolver } from '../../lore/types/lore-type-identity';

export function renderGeographyFields(parent: HTMLElement, file: TFile, source: string, plugin: SagaPlugin,
	save: (file: TFile, field: GeographyField, value: string | number | null, token: string) => Promise<void>,
	row: (parent: HTMLElement, label: string) => HTMLElement,
	iconButton: (parent: HTMLElement, icon: string, label: string, action: () => void | Promise<unknown>) => HTMLButtonElement,
	openNote: (file: TFile) => Promise<void>, hint: (parent: HTMLElement, message?: string, warning?: boolean) => void): void {
	const kind = readGeographyField(source, 'kind'), kindRow = row(parent, 'Kind');
	const select = kindRow.createEl('select', { cls: 'saga-plot-control', attr: { 'aria-label': 'Location kind' } });
	select.createEl('option', { value: '', text: 'Not set' });
	for (const value of LOCATION_KINDS) select.createEl('option', { value, text: value });
	if (typeof kind.value === 'string' && !(LOCATION_KINDS as readonly string[]).includes(kind.value))
		select.createEl('option', { value: kind.value, text: `${kind.value} (needs correction)` });
	select.value = String(kind.value ?? ''); select.disabled = !kind.editable;
	select.addEventListener('change', () => { void save(file, 'kind', select.value || null, kind.token); });
	hint(kindRow, kind.message, kind.state === 'invalid');

	const parentReading = readGeographyField(source, 'parent'), parentRow = row(parent, 'Parent');
	const parentField = parentRow.createDiv('saga-geography-control');
	const parentFile = parentReading.state === 'valid' && typeof parentReading.value === 'string'
		? plugin.app.metadataCache.getFirstLinkpathDest(parentReading.value.slice(2, -2), file.path) : null;
	const parentInput = parentField.createEl('input', { cls: 'saga-plot-control', type: 'search',
		attr: { 'aria-label': 'Parent location', placeholder: 'Choose location', autocomplete: 'off' } });
	parentInput.value = parentFile instanceof TFile ? parentFile.basename : String(parentReading.value ?? '');
	parentInput.disabled = !parentReading.editable;
	bindSearchDropdown(parentField, parentInput, 'geography-parent', () => {
		const resolve = loreTypeResolver(plugin.getActiveLoreCatalog());
		return plugin.loreIndex.all().filter(candidate => candidate.path !== file.path && resolve(candidate.loreType).status === 'eligible');
	}, candidate => {
		const target = plugin.app.vault.getAbstractFileByPath(candidate.path);
		if (target instanceof TFile) void save(file, 'parent', plugin.geography.parentLink(target, file), parentReading.token);
	});
	if (parentFile instanceof TFile) iconButton(parentField, 'arrow-up-right', 'Open parent location', () => openNote(parentFile));
	if (parentReading.state !== 'unset') iconButton(parentField, 'x', 'Clear parent location', () => save(file, 'parent', null, parentReading.token)).disabled = !parentReading.editable;
	hint(parentRow, parentReading.message ?? (parentReading.state === 'valid' && !parentFile ? 'Parent location is unresolved. Repair or choose another location.' : undefined),
		parentReading.state === 'invalid' || (parentReading.state === 'valid' && !parentFile));

	const population = readGeographyField(source, 'population'), populationRow = row(parent, 'Population');
	const populationField = populationRow.createDiv('saga-geography-control');
	const input = populationField.createEl('input', { cls: 'saga-plot-control', type: 'text',
		attr: { 'aria-label': 'Population', inputmode: 'numeric', placeholder: 'Not set' } });
	const initial = String(population.value ?? '');
	input.value = initial; input.disabled = !population.editable; input.dataset.property = 'saga-location-population';
	input.addEventListener('input', () => { input.dataset.dirty = 'true'; });
	const commit = () => {
		if (input.disabled || input.value === initial) return;
		if (input.value !== '' && (!/^\d+$/u.test(input.value) || !Number.isSafeInteger(Number(input.value)))) { new Notice('Population must be a nonnegative safe integer.'); return; }
		void save(file, 'population', input.value === '' ? null : Number(input.value), population.token);
	};
	input.addEventListener('change', commit);
	input.addEventListener('keydown', event => {
		if (event.isComposing) return;
		if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
		else if (event.key === 'Escape') { event.preventDefault(); input.value = initial; input.dataset.dirty = 'false'; input.blur(); }
	});
	hint(populationRow, population.message, population.state === 'invalid');
}
