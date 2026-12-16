import { ButtonComponent, Menu, Modal, Notice, setIcon, setTooltip, type App } from 'obsidian';
import { plotPointColor } from '../canvas/planning-colors';
import { customCatalogue, newBeatId, validateCustomStructure, type CustomStructure } from './custom-story-structures';
import type { BeatDefinition, PlotPointBeat } from './planning-plot-structures';
import { beatSections, renderBeatStrip, renderBeatWheel, renderIconTile, splitSection, structureIcon, type BeatStrip } from './story-structure-presentation';

export function action(parent: HTMLElement, label: string, run: () => void | Promise<void>) {
	return new ButtonComponent(parent).setButtonText(label).onClick(() => {
		try { void Promise.resolve(run()).catch(showStructureError); } catch (error) { showStructureError(error); }
	});
}
export function showStructureError(error: unknown) { new Notice(error instanceof Error ? error.message : String(error)); }

type Tab = 'overview' | 'guidance' | 'related';
type PlacementMode = 'none' | 'point' | 'range';

const BEAT_TYPES = [['Moment', 'Moment (key turning point)'], ['Phase', 'Phase (stretch of story)']] as const;
const TYPE_HELP = 'A Moment is a turning point at one place in the story; a Phase is a stretch of it. Either can have a point or a range.';
const PLACEMENT_HELP = 'Suggested position in the finished manuscript, by word count (0–100%). Optional; a guide, not a rule.';

/** Label, optional required marker and help icon above a control. */
function fieldLabel(parent: HTMLElement, text: string, options: { required?: boolean; help?: string; id?: string } = {}) {
	const label = parent.createEl('label', { cls: 'saga-story-editor-label', attr: options.id ? { for: options.id } : {} });
	label.createSpan({ text });
	if (options.required) label.createSpan({ cls: 'saga-story-editor-required', text: '*', attr: { 'aria-hidden': 'true' } });
	if (options.help) {
		const help = label.createSpan({ cls: 'saga-story-editor-help', attr: { 'aria-label': options.help } });
		setIcon(help, 'help-circle');
		setTooltip(help, options.help);
	}
	return label;
}

let fieldIds = 0;
function textField(parent: HTMLElement, label: string, value: string, write: (text: string) => void,
	options: { multiline?: boolean; required?: boolean; help?: string; placeholder?: string; wide?: boolean } = {}) {
	const row = parent.createDiv(`saga-story-editor-field${options.wide ? ' is-wide' : ''}`);
	const id = `saga-story-editor-field-${++fieldIds}`;
	fieldLabel(row, label, { ...options, id });
	const input = options.multiline ? row.createEl('textarea', { attr: { id, rows: '4' } }) : row.createEl('input', { type: 'text', attr: { id } });
	if (options.placeholder) input.placeholder = options.placeholder;
	input.value = value;
	input.addEventListener('input', () => write(input.value));
	return input;
}

function iconButton(parent: HTMLElement, icon: string, label: string, cls: string, run: (button: HTMLButtonElement) => void) {
	const button = parent.createEl('button', { cls: `clickable-icon ${cls}`, attr: { type: 'button', 'aria-label': label } });
	setIcon(button, icon);
	setTooltip(button, label);
	button.addEventListener('click', () => run(button));
	return button;
}

/**
 * Master-detail editor for one custom definition draft: structure name, description and shape above a beat strip or
 * wheel, a grouped beat list with drag and menu reordering, and a tabbed beat form. Nothing persists until Save,
 * which validates the whole draft with the same rules as the library and import.
 */
export function editStructure(app: App, source: CustomStructure, save: (draft: CustomStructure) => Promise<void>, mode: 'new' | 'edit' = 'edit') {
	const draft = structuredClone(source);
	const halves: [string, string] = draft.halves ? [...draft.halves] : ['', ''];
	const newBeat = (section?: string): BeatDefinition => ({ subtype: newBeatId(), label: '', kind: 'Moment', purpose: '', development: [], review: [],
		...(section && { section }) });
	if (!draft.beats.length) draft.beats.push(newBeat());

	const modal = new Modal(app);
	modal.modalEl.addClass('saga-story-editor-modal');
	modal.titleEl.setText(mode === 'new' ? 'New story structure' : 'Edit story structure');
	modal.titleEl.addClass('saga-story-dialog-title');
	renderIconTile(modal.titleEl, 'layers', 'is-title', true);
	const root = modal.contentEl;
	root.addClass('saga-story-editor');
	root.createEl('p', { cls: 'saga-story-editor-intro', text: 'Change the details, manage the beats and edit each beat’s guidance.' });

	// Header: shape icon, name with Custom pill, shape selector, description.
	const header = root.createDiv('saga-story-editor-header');
	const iconTile = header.createDiv({ cls: 'saga-story-icon-tile saga-story-editor-icon', attr: { 'aria-hidden': 'true' } });
	const nameBox = header.createDiv('saga-story-editor-name');
	const nameInput = nameBox.createEl('input', { type: 'text', attr: { 'aria-label': 'Structure name', placeholder: 'Structure name' } });
	nameInput.value = draft.name;
	nameBox.createSpan({ cls: 'saga-story-pill is-active', text: 'Custom' });
	const shapeBox = header.createDiv('saga-story-editor-shape');
	fieldLabel(shapeBox, 'Shape', { id: 'saga-story-editor-shape', help: 'Linear structures run left to right. Circular ones run clockwise from the top and may name the wheel’s upper and lower halves.' });
	const shape = shapeBox.createEl('select', { cls: 'dropdown', attr: { id: 'saga-story-editor-shape' } });
	shape.createEl('option', { text: 'Linear', value: 'linear' });
	shape.createEl('option', { text: 'Circular', value: 'circle' });
	shape.value = draft.layout ?? 'linear';
	const description = header.createEl('textarea', { cls: 'saga-story-editor-description', attr: { rows: '2', 'aria-label': 'Description', placeholder: 'Short description of what this structure focuses on (optional)' } });
	description.value = draft.description;

	const overview = root.createDiv('saga-story-editor-overview');
	const body = root.createDiv('saga-story-editor-body');
	const listPane = body.createDiv('saga-story-editor-beats');
	const listHeader = listPane.createDiv('saga-story-editor-pane-header');
	const listTitle = listHeader.createEl('h3');
	const add = listHeader.createEl('button', { cls: 'mod-cta saga-story-editor-add', attr: { type: 'button' } });
	setIcon(add.createSpan({ attr: { 'aria-hidden': 'true' } }), 'plus');
	add.createSpan({ text: 'Add beat' });
	const list = listPane.createDiv({ cls: 'saga-story-editor-list', attr: { role: 'list', 'aria-label': 'Beats' } });
	const detail = body.createDiv('saga-story-editor-detail');

	const footer = root.createDiv('saga-story-editor-footer');
	const status = footer.createDiv({ cls: 'saga-story-editor-status', attr: { 'aria-live': 'polite' } });
	const buttons = footer.createDiv('saga-story-editor-buttons');
	action(buttons, 'Cancel', () => modal.close());
	let saving = false;
	const submit = action(buttons, mode === 'new' ? 'Create structure' : 'Save changes', async () => {
		if (saving) return;
		const valid = validateCustomStructure(prepared());
		saving = true; submit.setDisabled(true);
		try { await save(valid); modal.close(); }
		finally { saving = false; refreshStatus(); }
	}).setCta();

	let current = 0, tab: Tab = 'overview', navigator: BeatStrip | undefined, dragging: number | undefined;
	const collapsed = new Set<string>();
	const circular = () => shape.value === 'circle';

	/** The draft as the library stores it: linear drafts drop wheel labels, circular ones keep them only when named. */
	function prepared(): CustomStructure {
		const { layout: _layout, halves: _halves, ...rest } = draft;
		const labels: [string, string] = [halves[0].trim(), halves[1].trim()];
		return { ...rest, ...(circular() && { layout: 'circle' as const }), ...(circular() && labels.some(Boolean) && { halves: labels }) };
	}
	const catalogue = () => customCatalogue(prepared());
	const beatLabel = (beat: BeatDefinition | undefined) => beat?.label.trim() || 'Unnamed beat';
	const color = (index: number) => plotPointColor(index, draft.beats.length) ?? 'var(--interactive-accent)';
	const update = (patch: Partial<BeatDefinition>) => { draft.beats[current] = { ...draft.beats[current]!, ...patch }; };

	/** Friendly messages for the two required inputs, then the shared validation rules. */
	function problem(): string | undefined {
		if (!nameInput.value.trim()) return 'Name the structure.';
		const unnamed = draft.beats.findIndex(beat => !beat.label.trim());
		if (unnamed >= 0) return `Name beat ${unnamed + 1}.`;
		try { validateCustomStructure(prepared()); return undefined; }
		catch (error) { return error instanceof Error ? error.message : String(error); }
	}
	function refreshStatus() {
		status.empty();
		const issue = problem();
		status.toggleClass('is-invalid', !!issue);
		setIcon(status.createSpan({ cls: 'saga-story-editor-status-icon', attr: { 'aria-hidden': 'true' } }), issue ? 'alert-circle' : 'check-circle-2');
		if (issue) status.createSpan({ text: issue });
		else {
			const sections = beatSections(catalogue()).filter(section => section.name).length;
			status.createSpan({ text: ['Valid structure', circular() ? 'Circular' : undefined, sections ? `${sections} section${sections === 1 ? '' : 's'}` : undefined,
				`${draft.beats.length} beat${draft.beats.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ') });
		}
		submit.setDisabled(saving || !!issue);
	}

	function refreshOverview() {
		overview.empty();
		iconTile.empty();
		setIcon(iconTile, structureIcon({ id: draft.id, layout: circular() ? 'circle' : undefined }));
		overview.toggleClass('is-circular', circular());
		const pick = (beat: PlotPointBeat) => select(beat.index);
		if (!circular()) { navigator = renderBeatStrip(overview, catalogue(), { interactive: pick }); navigator.select(current); return; }
		navigator = renderBeatWheel(overview.createDiv('saga-story-editor-wheel'), catalogue(), { interactive: pick });
		navigator.select(current);
		const side = overview.createDiv('saga-story-editor-halves');
		side.createEl('h4', { text: 'Wheel' });
		side.createEl('p', { cls: 'saga-story-editor-note', text: 'Beats run clockwise from the top. The hub can name the wheel’s upper and lower halves; both labels are optional.' });
		const fields = side.createDiv('saga-story-editor-form');
		textField(fields, 'Upper half', halves[0], text => { halves[0] = text; redrawWheel(); }, { placeholder: 'For example, Order' });
		textField(fields, 'Lower half', halves[1], text => { halves[1] = text; redrawWheel(); }, { placeholder: 'For example, Chaos' });
	}
	/** Hub labels change only the wheel; the half-label inputs beside it keep focus. */
	function redrawWheel() {
		const host = overview.querySelector<HTMLElement>('.saga-story-editor-wheel');
		if (!host) return;
		host.empty();
		navigator = renderBeatWheel(host, catalogue(), { interactive: beat => select(beat.index) });
		navigator.select(current);
		refreshStatus();
	}

	function move(from: number, to: number, section: string | undefined) {
		const [beat] = draft.beats.splice(from, 1);
		const { section: _old, ...rest } = beat!;
		draft.beats.splice(to, 0, section ? { ...rest, section } : rest);
		current = to;
		collapsed.delete(section ?? '');
		changed(true);
	}
	/** One step within a section; at a section edge the beat first joins the neighbouring section, then moves past it. */
	function step(index: number, offset: -1 | 1) {
		const beat = draft.beats[index], neighbour = draft.beats[index + offset];
		if (!beat || !neighbour) return;
		if ((neighbour.section ?? '') !== (beat.section ?? '')) move(index, index, neighbour.section);
		else move(index, index + offset, beat.section);
	}
	function remove(index: number) {
		const gone = draft.beats[index];
		if (!gone || draft.beats.length === 1) return;
		draft.beats.splice(index, 1);
		draft.beats = draft.beats.map(b => ({ ...b, related: b.related?.filter(r => r.subtype !== gone.subtype) }));
		current = Math.max(0, Math.min(index, draft.beats.length - 1));
		changed(true);
	}
	function insert(after: number, beat: BeatDefinition) {
		draft.beats.splice(after + 1, 0, beat);
		current = after + 1; tab = 'overview';
		changed(true);
		detail.querySelector<HTMLInputElement>('.saga-story-editor-beat-name')?.focus();
	}
	function beatMenu(index: number, anchor: HTMLElement) {
		const menu = new Menu();
		const beat = draft.beats[index]!;
		menu.addItem(item => item.setTitle('Move up').setIcon('arrow-up').setDisabled(index === 0).onClick(() => step(index, -1)));
		menu.addItem(item => item.setTitle('Move down').setIcon('arrow-down').setDisabled(index === draft.beats.length - 1).onClick(() => step(index, 1)));
		menu.addItem(item => item.setTitle('Add beat after').setIcon('plus').onClick(() => insert(index, newBeat(beat.section))));
		menu.addItem(item => item.setTitle('Duplicate beat').setIcon('copy').onClick(() => {
			const { related, ...copy } = beat;
			insert(index, { ...copy, subtype: newBeatId(), label: beat.label ? `${beat.label} copy` : '', ...(related && { related: related.map(r => ({ ...r })) }) });
		}));
		menu.addSeparator();
		menu.addItem(item => item.setTitle('Remove beat').setIcon('trash-2').setWarning(true).setDisabled(draft.beats.length === 1).onClick(() => remove(index)));
		const rect = anchor.getBoundingClientRect();
		menu.showAtPosition({ x: rect.right, y: rect.bottom + 4 });
	}

	function refreshList() {
		list.empty();
		listTitle.setText(`Beats (${draft.beats.length})`);
		const definition = catalogue();
		for (const section of beatSections(definition)) {
			const group = list.createDiv('saga-story-editor-group');
			const key = section.name ?? '';
			if (section.name) {
				const toggle = group.createEl('button', { cls: 'saga-story-editor-group-header', attr: { type: 'button', 'aria-expanded': String(!collapsed.has(key)) } });
				setIcon(toggle.createSpan({ cls: 'saga-story-editor-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
				const { tag, name } = splitSection(section.name);
				toggle.createSpan({ cls: 'saga-story-editor-group-name', text: [tag, name].filter(Boolean).join(' — ') });
				toggle.createSpan({ cls: 'saga-story-editor-group-count', text: `(${section.beats.length})` });
				toggle.addEventListener('click', () => { if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key); refreshList(); });
				if (collapsed.has(key)) { group.addClass('is-collapsed'); continue; }
			}
			const beats = group.createDiv('saga-story-editor-group-beats');
			for (const beat of section.beats) row(beats, beat.index);
		}
	}
	function row(parent: HTMLElement, index: number) {
		const beat = draft.beats[index]!;
		const item = parent.createDiv({ cls: 'saga-story-editor-beat', attr: { role: 'listitem', draggable: 'true' } });
		item.toggleClass('is-selected', index === current);
		const grip = item.createSpan({ cls: 'saga-story-editor-grip', attr: { 'aria-hidden': 'true' } });
		setIcon(grip, 'grip-vertical');
		const pick = item.createEl('button', { cls: 'saga-story-editor-beat-select', attr: { type: 'button', 'aria-current': index === current ? 'true' : 'false',
			'aria-label': `${index + 1}. ${beatLabel(beat)}. Alt+Up or Alt+Down moves the beat.` } });
		pick.createSpan({ cls: 'saga-story-editor-diamond', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-story-beat-color': color(index) });
		pick.createSpan({ cls: 'saga-story-editor-beat-number', text: `${index + 1}.` });
		pick.createSpan({ cls: `saga-story-editor-beat-label${beat.label.trim() ? '' : ' is-unnamed'}`, text: beatLabel(beat) });
		pick.addEventListener('click', () => select(index));
		pick.addEventListener('keydown', event => {
			const offset = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
			if (!offset) return;
			event.preventDefault();
			if (event.altKey) step(index, offset);
			else if (draft.beats[index + offset]) select(index + offset);
			else return;
			list.querySelector<HTMLButtonElement>('.saga-story-editor-beat.is-selected .saga-story-editor-beat-select')?.focus();
		});
		iconButton(item, 'more-horizontal', `Actions for ${beatLabel(beat)}`, 'saga-story-editor-beat-more', button => beatMenu(index, button));
		item.addEventListener('dragstart', event => {
			dragging = index;
			item.addClass('is-dragging');
			event.dataTransfer?.setData('text/plain', beatLabel(beat));
			if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
		});
		item.addEventListener('dragend', () => { dragging = undefined; refreshList(); });
		const after = (event: DragEvent) => event.clientY > item.getBoundingClientRect().top + item.offsetHeight / 2;
		item.addEventListener('dragover', event => {
			if (dragging === undefined || dragging === index) return;
			event.preventDefault();
			item.toggleClass('is-drop-after', after(event));
			item.toggleClass('is-drop-before', !after(event));
		});
		item.addEventListener('dragleave', () => item.classList.remove('is-drop-before', 'is-drop-after'));
		item.addEventListener('drop', event => {
			if (dragging === undefined || dragging === index) return;
			event.preventDefault();
			// The dropped beat joins the section of the beat it lands beside.
			const target = (after(event) ? index + 1 : index) - (dragging < index ? 1 : 0), from = dragging;
			dragging = undefined;
			move(from, target, beat.section);
		});
	}

	function select(index: number) {
		if (!draft.beats[index]) return;
		current = index;
		collapsed.delete(draft.beats[index].section ?? '');
		navigator?.select(index);
		refreshList();
		refreshDetail();
	}

	/** Structural edits (labels, order, membership, sections) redraw the list, the strip or wheel and the status. */
	function changed(structure: boolean) {
		if (structure) { refreshOverview(); refreshList(); refreshDetail(); }
		refreshStatus();
	}
	/** Edits that keep focus in the beat form refresh everything except the form itself. */
	function edited(labels = false) {
		if (labels) { refreshOverview(); refreshList(); refreshHeading(); }
		refreshStatus();
	}

	let heading: HTMLElement | undefined;
	function refreshHeading() {
		if (!heading) return;
		heading.empty();
		const beat = draft.beats[current]!;
		heading.createEl('h3', { text: beatLabel(beat) });
		heading.createDiv({ cls: 'saga-story-editor-position', text: [`Beat ${current + 1} of ${draft.beats.length}`, beat.section].filter(Boolean).join(' · ') });
		detail.querySelector<HTMLElement>('.saga-story-editor-detail-diamond')?.setCssProps({ '--saga-story-beat-color': color(current) });
	}

	function refreshDetail() {
		detail.empty();
		const beat = draft.beats[current];
		if (!beat) return;
		const head = detail.createDiv('saga-story-editor-detail-header');
		head.createDiv({ cls: 'saga-story-icon-tile is-small saga-story-editor-detail-tile', attr: { 'aria-hidden': 'true' } })
			.createSpan('saga-story-editor-diamond is-large saga-story-editor-detail-diamond');
		heading = head.createDiv('saga-story-editor-detail-heading');
		refreshHeading();
		const nav = head.createDiv('saga-story-editor-nav');
		const previous = nav.createEl('button', { attr: { type: 'button' } });
		setIcon(previous.createSpan({ attr: { 'aria-hidden': 'true' } }), 'chevron-left');
		previous.createSpan({ text: 'Previous' });
		previous.disabled = current === 0;
		previous.addEventListener('click', () => select(current - 1));
		const next = nav.createEl('button', { attr: { type: 'button' } });
		next.createSpan({ text: 'Next' });
		setIcon(next.createSpan({ attr: { 'aria-hidden': 'true' } }), 'chevron-right');
		next.disabled = current === draft.beats.length - 1;
		next.addEventListener('click', () => select(current + 1));

		const tabs = detail.createDiv({ cls: 'saga-story-editor-tabs', attr: { role: 'tablist' } });
		const related = beat.related?.length ?? 0;
		const entries: [Tab, string, string][] = [['overview', 'file-text', 'Overview'], ['guidance', 'book-open', 'Guidance'],
			['related', 'link', related ? `Related beats (${related})` : 'Related beats']];
		const panel = detail.createDiv({ cls: 'saga-story-editor-panel', attr: { role: 'tabpanel' } });
		const tabButtons = entries.map(([id, icon, label]) => {
			const button = tabs.createEl('button', { cls: 'saga-story-editor-tab', attr: { type: 'button', role: 'tab', 'aria-selected': String(id === tab), tabindex: id === tab ? '0' : '-1' } });
			button.toggleClass('is-selected', id === tab);
			setIcon(button.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
			button.createSpan({ text: label });
			button.addEventListener('click', () => { tab = id; refreshDetail(); detail.querySelector<HTMLElement>('.saga-story-editor-tab.is-selected')?.focus(); });
			return button;
		});
		tabs.addEventListener('keydown', event => {
			const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
			if (!offset) return;
			event.preventDefault();
			const index = (entries.findIndex(([id]) => id === tab) + offset + entries.length) % entries.length;
			tabButtons[index]?.click();
		});
		if (tab === 'overview') overviewTab(panel, beat);
		else if (tab === 'guidance') guidanceTab(panel, beat);
		else relatedTab(panel, beat);
	}

	function overviewTab(panel: HTMLElement, beat: BeatDefinition) {
		const form = panel.createDiv('saga-story-editor-form');
		textField(form, 'Beat name', beat.label, label => { update({ label }); edited(true); }, { required: true })
			.addClass('saga-story-editor-beat-name');
		const kind = form.createDiv('saga-story-editor-field');
		fieldLabel(kind, 'Beat type', { help: TYPE_HELP, id: 'saga-story-editor-kind' });
		const kindSelect = kind.createEl('select', { cls: 'dropdown', attr: { id: 'saga-story-editor-kind' } });
		for (const [value, text] of BEAT_TYPES) kindSelect.createEl('option', { text, value });
		kindSelect.value = beat.kind;
		kindSelect.addEventListener('change', () => { update({ kind: kindSelect.value as BeatDefinition['kind'] }); edited(); });

		const sections = [...new Set(draft.beats.map(b => b.section).filter((s): s is string => !!s))];
		const section = textField(form, 'Act / Section', beat.section ?? '', text => {
			const trimmed = text.trim();
			const { section: _old, ...rest } = draft.beats[current]!;
			draft.beats[current] = trimmed ? { ...rest, section: trimmed } : rest;
			edited(true);
		}, { placeholder: 'None', help: 'Consecutive beats with the same heading form a section, such as “Act I — Setup”. Optional.' });
		const options = section.parentElement!.createEl('datalist', { attr: { id: `${section.id}-sections` } });
		for (const name of sections) options.createEl('option', { value: name });
		section.setAttr('list', options.id);

		const placement = form.createDiv('saga-story-editor-field');
		fieldLabel(placement, 'Suggested placement', { help: PLACEMENT_HELP, id: 'saga-story-editor-placement' });
		const controls = placement.createDiv('saga-story-editor-placement');
		const modeSelect = controls.createEl('select', { cls: 'dropdown', attr: { id: 'saga-story-editor-placement' } });
		for (const [value, text] of [['none', 'None'], ['point', 'Position'], ['range', 'Range']] as const) modeSelect.createEl('option', { text, value });
		const p = beat.placement;
		let modeValue: PlacementMode = !p ? 'none' : p.start === p.end ? 'point' : 'range';
		let start = p && Number.isFinite(p.start) ? String(p.start) : '', end = p && Number.isFinite(p.end) && p.end !== p.start ? String(p.end) : '';
		modeSelect.value = modeValue;
		const percent = (label: string, value: string, write: (text: string) => void) => {
			const box = controls.createDiv('saga-story-editor-percent');
			const input = box.createEl('input', { type: 'number', attr: { min: '0', max: '100', step: 'any', 'aria-label': label } });
			input.value = value;
			box.createSpan({ text: '%', attr: { 'aria-hidden': 'true' } });
			input.addEventListener('input', () => { write(input.value.trim()); apply(); });
			return box;
		};
		const from = percent('Start (%)', start, v => { start = v; });
		const dash = controls.createSpan({ cls: 'saga-story-editor-dash', text: '–', attr: { 'aria-hidden': 'true' } });
		const to = percent('End (%)', end, v => { end = v; });
		const number = (text: string) => text === '' ? NaN : Number(text);
		function apply() {
			const { placement: _old, ...rest } = draft.beats[current]!;
			draft.beats[current] = modeValue === 'none' ? rest
				: { ...rest, placement: { start: number(start), end: number(modeValue === 'point' ? start : end) } };
			edited();
		}
		const showControls = () => {
			from.toggleClass('is-hidden', modeValue === 'none');
			dash.toggleClass('is-hidden', modeValue !== 'range');
			to.toggleClass('is-hidden', modeValue !== 'range');
		};
		modeSelect.addEventListener('change', () => { modeValue = modeSelect.value as PlacementMode; showControls(); apply(); });
		showControls();

		textField(form, 'Placement note', beat.placementNote ?? '', placementNote => { update({ placementNote }); edited(); },
			{ placeholder: 'Qualitative guidance, such as “near the end of the first act”', wide: true });
		textField(form, 'Purpose', beat.purpose, purpose => { update({ purpose }); edited(); },
			{ multiline: true, wide: true, placeholder: 'What this beat does for the story' });
	}

	function guidanceTab(panel: HTMLElement, beat: BeatDefinition) {
		const form = panel.createDiv('saga-story-editor-form');
		const questions = (key: 'development' | 'review', label: string, help: string, placeholder: string) =>
			textField(form, label, beat[key].join('\n'), value => { update({ [key]: value.split(/\r?\n/u).filter(line => line.trim()) }); edited(); },
				{ multiline: true, help, placeholder });
		questions('development', 'Development questions', 'Questions that help discover or shape the beat. One per line.', 'One question per line');
		questions('review', 'Review points', 'Questions that help assess an existing plan or manuscript. One per line.', 'One question per line');
		for (const area of Array.from(form.querySelectorAll('textarea'))) area.rows = 8;
	}

	function relatedTab(panel: HTMLElement, beat: BeatDefinition) {
		panel.createEl('p', { cls: 'saga-story-editor-note', text: 'Compare this beat with others in the structure. Informational only: no Canvas connection is made.' });
		if (draft.beats.length === 1) { panel.createEl('p', { cls: 'saga-story-editor-note', text: 'Add another beat to relate it.' }); return; }
		const rows = panel.createDiv('saga-story-editor-related');
		draft.beats.forEach((other, index) => {
			if (index === current) return;
			const existing = beat.related?.find(r => r.subtype === other.subtype);
			const item = rows.createDiv('saga-story-editor-related-row');
			item.toggleClass('is-checked', !!existing);
			const label = item.createEl('label', { cls: 'saga-story-editor-related-beat' });
			const box = label.createEl('input', { type: 'checkbox' });
			box.checked = !!existing;
			label.createSpan({ cls: 'saga-story-editor-diamond', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-story-beat-color': color(index) });
			label.createSpan({ text: `${index + 1}. ${beatLabel(other)}` });
			const reason = item.createEl('input', { type: 'text', attr: { 'aria-label': `Comparison prompt for ${beatLabel(other)}`, placeholder: 'Comparison prompt (optional)' } });
			reason.value = existing?.reason ?? '';
			reason.disabled = !box.checked;
			const write = () => {
				const related = (draft.beats[current]!.related ?? []).filter(r => r.subtype !== other.subtype);
				if (box.checked) related.push({ subtype: other.subtype, reason: reason.value });
				// Keep definition order so the stored list does not depend on click order.
				const order = new Map(draft.beats.map((b, i) => [b.subtype, i]));
				related.sort((a, b) => order.get(a.subtype)! - order.get(b.subtype)!);
				update({ related });
				reason.disabled = !box.checked;
				item.toggleClass('is-checked', box.checked);
				const tabLabel = detail.querySelector('.saga-story-editor-tab:last-child span:last-child');
				tabLabel?.setText(related.length ? `Related beats (${related.length})` : 'Related beats');
				edited();
			};
			box.addEventListener('change', () => { write(); if (box.checked) reason.focus(); });
			reason.addEventListener('input', write);
		});
	}

	nameInput.addEventListener('input', () => { draft.name = nameInput.value; refreshStatus(); });
	description.addEventListener('input', () => { draft.description = description.value; });
	shape.addEventListener('change', () => { refreshOverview(); refreshStatus(); });
	add.addEventListener('click', () => insert(current, newBeat(draft.beats[current]?.section)));

	refreshOverview();
	refreshList();
	refreshDetail();
	refreshStatus();
	modal.open();
	if (!draft.name) nameInput.focus();
}
