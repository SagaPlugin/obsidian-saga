import { Modal, Notice, Setting, setIcon, TFolder, type App } from 'obsidian';
import { MAP_NAME_MAX, validMapName } from '../maps-model';
import type { SeaKind } from '../landscape/maps-v2-patches';
import type SagaPlugin from '../../main';
import type { MapsOwnerScope } from '../storage/maps-owner';
import { bindSearchDropdown } from '../../shared/search-dropdown';
import { confirmAction } from '../../shared/confirm-action';
import type { MapsReview } from '../generation/maps-regeneration-review';
import { configuredPathContains } from '../../core/projects';
import { buildGeographyEdit, LOCATION_KINDS } from '../locations/geography';
import { inspectTypeIdentities, LOCATION_TYPE_ID, migrateTypeIdentities, resolveLoreType } from '../../lore/types/lore-type-identity';
import { loreCollisions, normalizeLoreAliases, type SourceIndependentLoreInput } from '../../lore/creation/lore-create';
import { LoreTemplateAccess } from '../../lore/creation/lore-template-access';
import { applyObsidianPropertyTypes, readObsidianPropertyTypes } from '../../lore/types/lore-property-types';
import { exactTemplates } from '../../lore/creation/lore-template-assignments';
import { parseLoreTemplate, retainMatchingTemplateFields, type ParsedLoreTemplate, type TemplateFieldValues } from '../../lore/creation/lore-template';

/** All Maps conflicts use an explicit action or cancellation, with no default submission. A blank line in the message starts a new paragraph; `notes` list beneath the first. */
export function chooseMapsAction<T extends string>(app: App, title: string, message: string, choices: readonly { value: T; label: string; disabledReason?: string }[], notes: readonly string[] = []): Promise<T | null> {
	return new Promise(resolve => {
		class Choice extends Modal {
			private accepted: T | null = null;
			onOpen(): void {
				this.titleEl.setText(title); const paragraphs = message.split('\n\n');
					this.contentEl.createEl('p', { text: paragraphs[0] ?? '' });
					if (notes.length) { const list = this.contentEl.createEl('ul'); for (const note of notes) list.createEl('li', { text: note }); }
					for (const paragraph of paragraphs.slice(1)) this.contentEl.createEl('p', { text: paragraph });
					const setting = new Setting(this.contentEl).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()));
				for (const choice of choices) {
					if (choice.disabledReason) this.contentEl.createEl('p', { text: `${choice.label}: ${choice.disabledReason}`, cls: 'saga-maps-muted' });
					setting.addButton(button => button.setButtonText(choice.label).setDisabled(!!choice.disabledReason).onClick(() => { if (choice.disabledReason) return; this.accepted = choice.value; this.close(); }));
				}
			}
			onClose(): void { this.contentEl.empty(); resolve(this.accepted); }
		}
		new Choice(app).open();
	});
}
/** Kept as Maps' own export so its callers and tests address one Maps confirmation; the dialog itself is shared. */
export function confirmMapsAction(app: App, title: string, message: string, accept: string): Promise<boolean> {
	return confirmAction(app, title, message, accept);
}

/** The one dialog of every regeneration and sync: what changes, what stays, the consequences that apply, and the rest under
 * Details. It has one action; a riskier or wider choice is a checkbox, and the text follows it. Null when cancelled. */
export function reviewMapsAction(app: App, review: MapsReview): Promise<Record<string, boolean> | null> {
	return new Promise(resolve => {
		class Review extends Modal {
			private accepted: Record<string, boolean> | null = null;
			private readonly on: Record<string, boolean> = Object.fromEntries((review.checks ?? []).map(check => [check.key, !!check.on]));
			private more = false;
			onOpen(): void { this.titleEl.setText(review.title); this.paint(); }
			private paint(): void {
				const el = this.contentEl, text = review.describe(this.on), blocked = text.blocked ?? []; el.empty(); el.addClass('saga-maps-review');
				if (text.lead) el.createEl('p', { text: text.lead });
				if (text.steps?.length) { const steps = el.createEl('ol'); for (const step of text.steps) steps.createEl('li', { text: step }); }
				for (const [name, value] of [['Changes', text.changes], ['Stays', text.stays]] as const) if (value) {
					const row = el.createDiv({ cls: 'saga-maps-review-row' }); row.createSpan({ cls: 'saga-maps-review-label', text: name }); row.createSpan({ text: value });
				}
				for (const check of review.checks ?? []) {
					const label = el.createEl('label', { cls: 'saga-confirm-option' }), box = label.createEl('input', { type: 'checkbox', attr: { 'data-maps-review-check': check.key } });
					box.checked = !!this.on[check.key]; label.createSpan({ text: check.label });
					box.addEventListener('change', () => { this.on[check.key] = box.checked; this.paint(); this.contentEl.querySelector<HTMLElement>(`[data-maps-review-check="${check.key}"]`)?.focus(); });
				}
				if (text.warnings.length || blocked.length) {
					const warnings = el.createDiv({ cls: 'saga-maps-review-warnings', attr: { role: 'status' } });
					for (const line of [...blocked, ...text.warnings]) { const row = warnings.createDiv(); setIcon(row.createSpan({ attr: { 'aria-hidden': 'true' } }), 'triangle-alert'); row.createSpan({ text: line }); }
				}
				if (text.details?.length) {
					const more = el.createEl('details', { cls: 'saga-maps-review-details' }); more.open = this.more; more.addEventListener('toggle', () => { this.more = more.open; });
					more.createEl('summary', { text: 'Details' }); for (const line of text.details) more.createEl('p', { text: line });
				}
				if (text.after) el.createEl('p', { text: text.after });
				new Setting(el).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
					.addButton(button => button.setButtonText(review.accept).setCta().setDisabled(blocked.length > 0).onClick(() => { this.accepted = { ...this.on }; this.close(); }));
			}
			onClose(): void { this.contentEl.empty(); resolve(this.accepted); }
		}
		new Review(app).open();
	});
}

/** One link of a map in the Linked geography dialog: what it is, how it stands, and what can be done about it. */
export interface MapLinkRow { key: string; title: string; summary: string; review: boolean; actions: readonly { value: string; label: string; primary?: boolean }[]; }
/** A map's links in one dialog, opened on request so the list takes no room from the map. Returns the chosen action and
 * the row it belongs to, or null. Choosing only closes the dialog: each action then confirms for itself. */
export function chooseMapLinkAction(app: App, intro: string, rows: readonly MapLinkRow[]): Promise<{ key: string; value: string } | null> {
	return new Promise(resolve => {
		class Links extends Modal {
			private accepted: { key: string; value: string } | null = null;
			onOpen(): void {
				this.titleEl.setText('Linked geography'); this.contentEl.createEl('p', { text: intro });
				for (const row of rows) {
					const item = this.contentEl.createDiv({ cls: row.review ? 'saga-maps-link-row is-review' : 'saga-maps-link-row' });
					item.createEl('strong', { text: row.title }); item.createEl('p', { text: row.summary });
					const setting = new Setting(item);
					for (const action of row.actions) setting.addButton(button => { button.setButtonText(action.label).onClick(() => { this.accepted = { key: row.key, value: action.value }; this.close(); }); if (action.primary) button.setCta(); });
				}
				new Setting(this.contentEl).addButton(button => button.setButtonText('Close').onClick(() => this.close()));
			}
			onClose(): void { this.contentEl.empty(); resolve(this.accepted); }
		}
		new Links(app).open();
	});
}

const SEA_LABELS: Readonly<Record<SeaKind, string>> = { open: 'Open sea', inland: 'Inland sea', lake: 'Large lake' };
/** Where existing Region maps are to lie in a Country that is about to be generated around them. Distances are kilometres
 * inside the Country's own ground; `issues` says why a set of placements cannot be generated around, in the author's words. */
export interface RegionPlacement { id: string; offsetKm: [number, number]; /** What its sea is here, where the author chose it. */ sea?: 'inland' | 'lake'; }
export interface RegionPlacementRequest {
	country: string; /** A Continent places Country and Region maps, a World Continent maps; absent, a Country places Region maps. */ scale?: 'continent' | 'world'; groundKm: [number, number];
	/** A World only: the size an item's frame has on the atlas when its north edge lies `offsetYKm` from the top, which grows towards the poles. Absent, an item is as large as its map. */
	frame?: (childKm: [number, number], offsetYKm: number) => [number, number];
	items: { id: string; title: string; childKm: [number, number]; /** The Region's land as an SVG path in its own unit square. */ outline: string; offsetKm: [number, number]; /** Already a Region of the Country: it can be moved, not left out. */ held?: boolean; /** It has a sea coast. */ coast?: boolean; sea?: 'inland' | 'lake' }[];
	/** What the author chooses between for a sea, the usual one first (`seaChoices`); none where there is only one way. */ seas?: readonly SeaKind[]; /** The Country has no open sea. */ landlocked?: boolean;
	issues: (placed: RegionPlacement[]) => string[];
}
/** The explicit placement step before a Country is generated around Region maps that existed first. Saga proposes a place
 * for each new one and shows those the Country holds where they lie; the author moves any of them by dragging or by typing
 * its distance from the Country's west and north edge, may leave a new Region out, and accepts. Nothing is generated or
 * saved here. Resolves with every Region to generate around and its place, or null when cancelled. */
export function placeRegionMaps(app: App, request: RegionPlacementRequest): Promise<RegionPlacement[] | null> {
	return new Promise(resolve => {
		class Placement extends Modal {
			private result: RegionPlacement[] | null = null;
			private offsets = new Map(request.items.map(item => [item.id, [item.offsetKm[0], item.offsetKm[1]] as [number, number]]));
			private left = new Set<string>();
			private seas = new Map<string, SeaKind>(request.items.flatMap(item => item.sea ? [[item.id, item.sea] as const] : []));
			private refresh: (() => void)[] = [];
			private placed(): RegionPlacement[] { return request.items.filter(item => !this.left.has(item.id)).map(item => ({ id: item.id, offsetKm: this.offsets.get(item.id)!, ...this.seaOf(item.id) })); }
			private seaOf(id: string): Pick<RegionPlacement, 'sea'> { const sea = this.seas.get(id); return sea && sea !== 'open' && sea !== request.seas?.[0] ? { sea } : {}; }
			onOpen(): void {
				const el = this.contentEl, [width, height] = request.groundKm, km = (v: number) => (Math.round(v * 10) / 10).toLocaleString(), one = request.items.length === 1;
				// What an item takes up of the ground at a place: its own kilometres, or on a World's atlas its frame there.
				const sizeOf = (item: RegionPlacementRequest['items'][number], offset: [number, number]): [number, number] => request.frame?.(item.childKm, offset[1]) ?? item.childKm;
				this.modalEl.addClass('saga-maps-placement-modal'); this.titleEl.setText(request.scale === 'world' ? 'Place existing continents' : request.scale === 'continent' ? 'Place existing countries and regions' : 'Place existing regions');
				if (request.scale === 'world') el.createEl('p', { text: `${request.country} is generated around ${one ? 'a continent map that already exists' : 'continent maps that already exist'}: each keeps its map exactly as it is, at its true size, and is a pinned continent of the world, linked to its map. Drag one, or enter its distance from the west and north edge of the atlas (${km(width)} km round the equator, ${km(height)} km from pole to pole). The atlas stretches towards the poles: a continent placed farther north or south is drawn wider, and is the same size on the ground. It cannot cross the atlas’s edge or lie at a pole. Land, ocean and climate are generated around ${one ? 'it' : 'them'}.` });
				else if (request.scale === 'continent') el.createEl('p', { text: `${request.country} is generated around ${one ? 'a country or region map that already exists' : 'country and region maps that already exist'}: each keeps its map exactly as it is, at its true size, and is a pinned country or direct region of the continent, linked to its map. A region placed here belongs to the continent itself, with no country between. Drag one, or enter its distance from the west and north edge of the continent’s own ground (${km(width)} × ${km(height)} km). Coast, relief, rivers and the other countries and regions are generated around ${one ? 'it' : 'them'}; where one has a sea, the ocean is brought to it, unless you make it an inland sea or a large lake.` });
				else el.createEl('p', { text: `${request.country} is generated around ${one ? 'a region map that already exists' : 'region maps that already exist'}: each keeps its map exactly as it is, at its true size, and is a pinned region of the country, linked to its map. Drag a region, or enter its distance from the west and north edge of the country’s own ground (${km(width)} × ${km(height)} km). Coast, border, relief, rivers and the other regions are generated around ${one ? 'it' : 'them'}; ${request.landlocked ? 'where a region has a sea, it becomes an inland sea of the country, or a large lake if you choose that' : 'where a region has a sea, the country’s sea is brought to it, unless you make it an inland sea or a large lake'}.` });
				const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg'); el.appendChild(svg);
				svg.setAttribute('class', 'saga-maps-placement-preview'); svg.setAttribute('viewBox', `0 0 ${width} ${height}`); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Regions in the country’s own ground');
				const shape = (parent: Element, tag: string, cls: string, attributes: Record<string, string> = {}) => { const node = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag); node.setAttribute('class', cls); for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value); parent.appendChild(node); return node; };
				shape(svg, 'rect', 'saga-maps-placement-ground', { x: '0', y: '0', width: String(width), height: String(height) });
				const clamp = (item: RegionPlacementRequest['items'][number], offset: [number, number]): [number, number] => { const y = Math.max(0, Math.min(Math.max(0, height - item.childKm[1]), offset[1])); return [Math.max(0, Math.min(Math.max(0, width - sizeOf(item, [offset[0], y])[0]), offset[0])), y]; };
				for (const item of request.items) {
					const group = shape(svg, 'g', `saga-maps-placement-region is-movable${item.held ? ' is-held' : ''}`), inner = shape(group, 'g', '', { transform: `scale(${item.childKm[0]} ${item.childKm[1]})` });
					if (request.frame) this.refresh.push(() => { const [w, h] = sizeOf(item, this.offsets.get(item.id)!); inner.setAttribute('transform', `scale(${w} ${h})`); });
					shape(inner, 'rect', 'saga-maps-placement-frame', { x: '0', y: '0', width: '1', height: '1' }); shape(inner, 'path', 'saga-maps-placement-land', { d: item.outline });
					shape(group, 'title', '').textContent = `${item.title} · ${km(item.childKm[0])} × ${km(item.childKm[1])} km`;
					shape(group, 'text', 'saga-maps-placement-name', { x: String(item.childKm[0] / 2), y: String(item.childKm[1] / 2), 'font-size': String(Math.min(width, height) * .035) }).textContent = item.title;
					this.refresh.push(() => { const [x, y] = this.offsets.get(item.id)!; group.setAttribute('transform', `translate(${x} ${y})`); group.classList.toggle('is-left-out', this.left.has(item.id)); });
					// Dragging moves the region in kilometres; the pointer's travel is read against the drawn width of the ground.
					let drag: { x: number; y: number; from: [number, number] } | null = null;
					group.addEventListener('pointerdown', event => { if (this.left.has(item.id)) return; drag = { x: event.clientX, y: event.clientY, from: this.offsets.get(item.id)! }; group.setPointerCapture(event.pointerId); event.preventDefault(); });
					group.addEventListener('pointermove', event => { if (!drag) return; const scale = width / (svg.getBoundingClientRect().width || width);
						this.offsets.set(item.id, clamp(item, [Math.round(drag.from[0] + (event.clientX - drag.x) * scale), Math.round(drag.from[1] + (event.clientY - drag.y) * scale)])); this.update(); });
					const end = (event: PointerEvent) => { if (drag && group.hasPointerCapture(event.pointerId)) group.releasePointerCapture(event.pointerId); drag = null; };
					group.addEventListener('pointerup', end); group.addEventListener('pointercancel', end);
				}
				for (const item of request.items) {
					const row = new Setting(el).setName(item.title).setDesc(`${km(item.childKm[0])} × ${km(item.childKm[1])} km. Kilometres from the west and from the north edge.`);
					const inputs: HTMLInputElement[] = [];
					if (request.seas?.length && item.coast) row.addDropdown(select => { for (const kind of request.seas!) select.addOption(kind, SEA_LABELS[kind]); select.setValue(this.seas.get(item.id) ?? request.seas![0]!).onChange(value => { this.seas.set(item.id, value as SeaKind); this.update(); });
						select.selectEl.setAttribute('aria-label', `${item.title}: what its sea is here`); this.refresh.push(() => { select.selectEl.disabled = this.left.has(item.id); }); });
					for (const axis of [0, 1] as const) row.addText(text => { text.inputEl.type = 'number'; text.inputEl.min = '0'; text.inputEl.step = '1'; text.inputEl.setAttribute('aria-label', `${item.title}: kilometres from the ${axis ? 'north' : 'west'} edge`); inputs.push(text.inputEl);
						text.onChange(value => { const next = [...this.offsets.get(item.id)!] as [number, number]; next[axis] = Number(value); if (Number.isFinite(next[axis])) { this.offsets.set(item.id, next); this.update(text.inputEl); } }); });
					if (!item.held) row.addToggle(toggle => { toggle.setValue(true).setTooltip('Place this region in the country').onChange(value => { if (value) this.left.delete(item.id); else this.left.add(item.id); this.update(); }); });
					this.refresh.push(() => { const offset = this.offsets.get(item.id)!; inputs.forEach((input, axis) => { if (input !== this.editing) input.value = String(Math.round(offset[axis]! * 10) / 10); input.disabled = this.left.has(item.id); }); });
				}
				const problems = el.createDiv({ cls: 'saga-maps-placement-issues', attr: { role: 'alert' } }); let accept: { setDisabled(value: boolean): unknown; setButtonText(text: string): unknown } | undefined;
				new Setting(el).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
					.addButton(button => { accept = button; button.setCta().onClick(() => { if (request.issues(this.placed()).length) return; this.result = this.placed(); this.close(); }); });
				this.refresh.push(() => { const issues = request.issues(this.placed()), count = this.placed().length;
					problems.empty(); for (const issue of issues) problems.createEl('p', { text: issue });
					accept?.setDisabled(issues.length > 0); accept?.setButtonText(count ? request.scale === 'world' ? `Generate around ${count === 1 ? 'this continent' : 'these continents'}` : `Generate around ${count === 1 ? 'this region' : 'these regions'}` : 'Generate without them'); });
				this.update();
			}
			private editing: HTMLInputElement | null = null;
			private update(editing: HTMLInputElement | null = null): void { this.editing = editing; for (const run of this.refresh) run(); this.editing = null; }
			onClose(): void { this.refresh = []; this.contentEl.empty(); resolve(this.result); }
		}
		new Placement(app).open();
	});
}

/** What `chooseMapLocation` answers when the author would rather make a new note. */
export const MAP_LOCATION_CREATE = '\0create';
export function chooseMapLocation(app: App, plugin: SagaPlugin, paths?: readonly string[], message = 'Choose location Lore to link.', createLabel?: string): Promise<string | null> {
	return new Promise(resolve => {
		class Picker extends Modal {
			private chosen: string | null = null;
			private results: { dispose(): void } | null = null;
			onOpen(): void {
				this.modalEl.addClass('saga-maps-location-modal'); this.modalEl.addClass('saga-maps-location-picker');
				this.titleEl.setText('Choose location'); this.contentEl.createEl('p', { text: message });
				const host = this.contentEl.createDiv(), input = host.createEl('input', { type: 'search', attr: { 'aria-label': 'Location', placeholder: 'Search locations' } });
				// Floating, as Find location is, because the list is taller than this small dialog. Obsidian focuses a dialog's first field, so focus can't mean the author asked.
				this.results = bindSearchDropdown(host, input, 'maps-location', () => plugin.loreIndex.all().filter(candidate => (!paths || paths.includes(candidate.path))
					&& resolveLoreType(plugin.getActiveLoreCatalog(), candidate.loreType).status === 'eligible'), candidate => { this.chosen = candidate.path; this.close(); }, undefined, true, false);
				const actions = new Setting(this.contentEl).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()));
				if (createLabel) actions.addButton(button => button.setButtonText(createLabel).setCta().onClick(() => { this.chosen = MAP_LOCATION_CREATE; this.close(); }));
			}
			onClose(): void { this.results?.dispose(); this.contentEl.empty(); resolve(this.chosen); }
		}
		new Picker(app).open();
	});
}

/** A map-owned name for an unlinked object. It changes this map only: nothing is written to Lore. */
/** `others` are the other maps that show the same place, which take the name too. */
export function requestMapName(app: App, current: string, others: readonly string[] = []): Promise<string | null> {
	return new Promise(resolve => {
		class Rename extends Modal {
			private accepted: string | null = null;
			private value = current;
			onOpen(): void {
				this.titleEl.setText('Rename'); this.contentEl.createEl('p', { text: others.length ? `Also used on every other map that shows this place: ${others.join(', ')}. No note is created.` : 'This name belongs to the map and creates no note.' });
				const accept = () => { const name = this.value.trim(); if (validMapName(name)) { this.accepted = name; this.close(); } };
				new Setting(this.contentEl).setName('Name').addText(text => { text.setValue(current).onChange(value => { this.value = value; }); text.inputEl.maxLength = MAP_NAME_MAX; text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); accept(); } }); window.setTimeout(() => text.inputEl.select()); });
				new Setting(this.contentEl).addButton(button => button.setButtonText('Cancel').onClick(() => this.close())).addButton(button => button.setButtonText('Rename').onClick(accept));
			}
			onClose(): void { this.contentEl.empty(); resolve(this.accepted); }
		}
		new Rename(app).open();
	});
}

export function requestMapLocation(app: App, plugin: SagaPlugin, owner: MapsOwnerScope, requiredKind?: 'Region' | 'Country' | 'Continent', suggestedKind = '', suggestedName = ''): Promise<SourceIndependentLoreInput | null> {
	return new Promise(resolve => {
		class CreateLocation extends Modal {
			private result: SourceIndependentLoreInput | null = null;
			private destination = owner.loreRoot;
			private title = suggestedName;
			private aliases = '';
			private kind = requiredKind ?? suggestedKind;
			private templatePath = '';
			private parsed: ParsedLoreTemplate | null = null;
			private templateContent = '';
			private fields: TemplateFieldValues = {};
			private sequence = 0;
			private busy = false;
			private seriesWide = true;
			private selectedIds = new Set<string>();
			private access = new LoreTemplateAccess(app, () => plugin.settings.loreTemplateFolder || null);
			onOpen(): void { this.modalEl.addClass('saga-maps-location-modal'); this.titleEl.setText('Create location'); this.render(); }
			onClose(): void { this.sequence++; this.contentEl.empty(); resolve(this.result); }
			private render(): void {
				const el = this.contentEl; el.empty();
				new Setting(el).setName('Name').addText(text => text.setValue(this.title).onChange(value => { this.title = value; }));
				new Setting(el).setName('Aliases').setDesc('One per line.').addTextArea(text => text.setValue(this.aliases).onChange(value => { this.aliases = value; }));
				new Setting(el).setName('Kind').addDropdown(dropdown => { dropdown.addOption('', 'Unset'); for (const kind of LOCATION_KINDS) dropdown.addOption(kind, kind); dropdown.setValue(this.kind).setDisabled(!!requiredKind).onChange(value => { this.kind = value; }); });
				if (owner.kind === 'series') {
					new Setting(el).setName('Series-wide').setDesc('Available to every book in this series.').addToggle(toggle => toggle.setValue(this.seriesWide).onChange(value => { this.seriesWide = value; this.render(); }));
					if (!this.seriesWide) for (const project of plugin.settings.projects.filter(project => project.seriesId === owner.id))
						new Setting(el).setName(project.name).addToggle(toggle => toggle.setValue(this.selectedIds.has(project.id)).onChange(value => { if (value) this.selectedIds.add(project.id); else this.selectedIds.delete(project.id); }));
				}
				new Setting(el).setName('Lore folder').addText(text => { text.setValue(this.destination);
					const input = text.inputEl, host = input.parentElement!.createDiv('saga-maps-folder-field'); host.appendChild(input);
					input.type = 'search'; input.placeholder = 'Search lore folders'; input.setAttribute('aria-label', 'Lore folder'); input.autocomplete = 'off';
					input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation(); });
					input.addEventListener('input', () => { if (input.value !== this.destination) { this.destination = ''; this.sequence++; this.busy = false; this.templatePath = ''; this.templateContent = ''; this.parsed = null; this.fields = {}; } });
					bindSearchDropdown(host, input, 'maps-destination', () => {
						const folders: { title: string; path: string }[] = [], root = owner.loreRoot === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(owner.loreRoot);
						const visit = (folder: TFolder) => { folders.push({ title: folder.path || '/', path: folder.path || '/' }); for (const child of folder.children) if (child instanceof TFolder) visit(child); };
						if (root instanceof TFolder) visit(root);
						return folders.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
					}, folder => { this.destination = folder.path; input.value = folder.path; this.sequence++; this.busy = false; this.templatePath = ''; this.templateContent = ''; this.parsed = null; this.fields = {}; this.render(); }); });
				const templates = exactTemplates(plugin.settings.loreTemplateAssignments, this.destination).filter(path => this.access.valid(path));
				new Setting(el).setName('Template').addDropdown(dropdown => {
					dropdown.addOption('', 'No template'); for (const path of templates) dropdown.addOption(path, path);
					dropdown.setValue(this.templatePath).onChange(value => { void this.template(value); });
				});
				for (const field of this.parsed?.fields ?? []) {
					if (!field.editable) { el.createEl('p', { text: `${field.label}: unsupported value preserved.` }); continue; }
					const row = new Setting(el).setName(field.label);
					const initial = this.fields[field.key] ?? field.initialValue;
					if (field.propertyType === 'checkbox') row.addToggle(toggle => toggle.setValue(initial === true).onChange(value => { this.fields[field.key] = value; }));
					else row.addTextArea(text => text.setValue(Array.isArray(initial) ? initial.join('\n') : String(initial)).onChange(value => {
						this.fields[field.key] = field.propertyType === 'list' || field.propertyType === 'tags' ? value.split(/\r?\n/u).filter(Boolean) : field.propertyType === 'number' ? Number(value) : value;
					}));
				}
				new Setting(el).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
					.addButton(button => button.setButtonText(requiredKind ? 'Create and link' : 'Create and pin').setDisabled(this.busy).onClick(() => { void this.submit(); }));
			}
			private async template(path: string): Promise<void> {
				const sequence = ++this.sequence; this.busy = true;
				try { const [content, types] = await Promise.all([path ? this.access.read(path) : Promise.resolve(''), readObsidianPropertyTypes(app)]); if (sequence !== this.sequence) return;
					this.templatePath = path; this.templateContent = content; this.parsed = path ? applyObsidianPropertyTypes(parseLoreTemplate(content), types) : null; this.fields = retainMatchingTemplateFields(this.parsed, {});
				} catch (error) { new Notice(error instanceof Error ? error.message : 'Template unavailable.'); }
				finally { if (sequence === this.sequence) { this.busy = false; this.render(); } }
			}
			private async submit(): Promise<void> {
				if (this.busy) return; this.busy = true;
				try {
					const catalog = plugin.getActiveLoreCatalog(), project = plugin.getActiveProject(); if (!catalog || !project) throw new Error('The active Lore owner changed.');
					const location = inspectTypeIdentities({ ...catalog, loreTypeIdentities: migrateTypeIdentities(catalog) }).find(item => item.id === LOCATION_TYPE_ID);
					if (!location || resolveLoreType(catalog, location.label).status !== 'eligible') throw new Error('Restore the active Location semantic type before creating Lore.');
					const folder = this.destination === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(this.destination); if (!(folder instanceof TFolder) || !configuredPathContains(owner.loreRoot, this.destination)) throw new Error('Choose an existing folder within this owner’s Lore root.');
					if (this.templatePath && (!exactTemplates(plugin.settings.loreTemplateAssignments, this.destination).includes(this.templatePath) || await this.access.read(this.templatePath) !== this.templateContent)) throw new Error('Template changed. Review it before creating.');
					if (this.parsed && JSON.stringify(applyObsidianPropertyTypes(parseLoreTemplate(this.templateContent), await readObsidianPropertyTypes(app)).fields) !== JSON.stringify(this.parsed.fields)) throw new Error('Template property types changed. Review the template again.');
					if (owner.kind === 'series' && !this.seriesWide && !this.selectedIds.size) throw new Error('Choose at least one book or Series-wide applicability.');
					await plugin.loreIndex.whenIdle();
					const aliases = normalizeLoreAliases(this.aliases.split(/\r?\n/u), this.title), collisions = loreCollisions(plugin.loreIndex, this.destination, this.title, aliases);
					if (collisions.local.length) throw new Error('A title or alias is already used in this Lore folder. Choose another name or link the existing note.');
					if (collisions.elsewhere.length && !await confirmMapsAction(app, 'Name also exists', `These Lore notes already use this name or alias: ${collisions.elsewhere.map(item => item.path).join(', ')}. Create a separate Location in ${this.destination}?`, 'Create separate Location')) return;
					const kind = this.kind;
					this.result = { projectId: project.id, loreRoot: owner.loreRoot, destination: folder, destinationPath: this.destination, title: this.title, aliases,
						bookIds: [...this.selectedIds], seriesWide: this.seriesWide, loreType: location.label, parsedTemplate: this.parsed, fields: this.fields,
						transformContent: kind ? content => buildGeographyEdit(content, 'kind', kind)?.content ?? content : undefined };
					this.close();
				} catch (error) { new Notice(error instanceof Error ? error.message : 'Location could not be created.'); }
				finally { this.busy = false; }
			}
		}
		new CreateLocation(app).open();
	});
}
