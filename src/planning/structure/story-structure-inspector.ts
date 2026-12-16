import { ButtonComponent, Modal, setIcon, setTooltip, type App } from 'obsidian';
import type { PlotPointBeat, StoryStructureDefinition } from './planning-plot-structures';
import {
	beatColorProps, beatSections, PLACEMENT_TOOLTIP, placementLabel, renderBeatStrip, renderBeatWheel, renderIconTile, splitSection,
	structureIcon, structureLayout,
} from './story-structure-presentation';

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Read-only guidance for one structure and the selected beat's detail. A linear structure shows its beat strip and
 * a grouped beat list; a circular one navigates with its beat wheel instead.
 */
export function inspectStoryStructure(app: App, definition: StoryStructureDefinition): void {
	const modal = new Modal(app);
	modal.modalEl.addClass('saga-story-inspector-modal');
	modal.titleEl.setText(definition.name);
	modal.titleEl.addClass('saga-story-dialog-title');
	renderIconTile(modal.titleEl, 'layers', 'is-title', true);
	const content = modal.contentEl;
	content.addClass('saga-story-inspector');
	const intro = content.createDiv('saga-story-dialog-intro');
	intro.createEl('p', { text: definition.description });
	intro.createEl('p', { cls: 'saga-story-dialog-note', text: 'Placement suggests where a beat tends to fall in the finished manuscript, by word count. It is a guide, not a rule.' });

	const circular = structureLayout(definition) === 'circle';
	const pick = (beat: PlotPointBeat) => select(beat.index, false);
	const overview = circular ? undefined : content.createDiv('saga-story-inspector-overview');
	if (overview) renderIconTile(overview, structureIcon(definition));
	const body = content.createDiv(`saga-story-inspector-body${circular ? ' is-circular' : ''}`);
	const navigator = overview ? renderBeatStrip(overview, definition, { interactive: pick })
		: renderBeatWheel(body.createDiv('saga-story-inspector-wheel'), definition, { interactive: pick });
	const list = circular ? undefined : body.createDiv({ cls: 'saga-story-inspector-beats', attr: { role: 'list', 'aria-label': 'Beats' } });
	const detail = body.createDiv({ cls: 'saga-story-inspector-detail', attr: { 'aria-live': 'polite' } });
	const items: HTMLButtonElement[] = [];
	const groups: { el: HTMLElement; toggle: HTMLButtonElement; beats: readonly PlotPointBeat[] }[] = [];

	if (list) for (const section of beatSections(definition)) {
		const group = list.createDiv('saga-story-inspector-group');
		let toggle: HTMLButtonElement | undefined;
		if (section.name) {
			const { tag, name } = splitSection(section.name);
			toggle = group.createEl('button', { cls: 'saga-story-inspector-group-header', attr: { type: 'button', 'aria-expanded': 'true' } });
			if (tag) toggle.createSpan({ cls: 'saga-story-inspector-tag', text: tag });
			if (name) toggle.createSpan({ cls: 'saga-story-inspector-group-name', text: name });
			setIcon(toggle.createSpan({ cls: 'saga-story-inspector-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
			const header = toggle, owner = group;
			header.addEventListener('click', () => {
				const collapsed = !owner.hasClass('is-collapsed');
				owner.toggleClass('is-collapsed', collapsed);
				header.setAttr('aria-expanded', String(!collapsed));
			});
		}
		const beats = group.createDiv('saga-story-inspector-group-beats');
		for (const beat of section.beats) {
			const item = beats.createEl('button', { cls: 'saga-story-inspector-beat', attr: { type: 'button', role: 'listitem' } });
			item.createSpan({ cls: 'saga-story-inspector-diamond', attr: { 'aria-hidden': 'true' } }).setCssProps(beatColorProps(beat));
			item.createSpan({ cls: 'saga-story-inspector-beat-label', text: beat.structureName ? `${beat.index + 1}. ${beat.label}` : beat.label });
			item.addEventListener('click', () => select(beat.index, false));
			items[beat.index] = item;
		}
		if (toggle) groups.push({ el: group, toggle, beats: section.beats });
	}

	list?.addEventListener('keydown', event => {
		const current = items.indexOf(body.ownerDocument.activeElement as HTMLButtonElement);
		if (current < 0) return;
		const visible = items.filter(item => !item.closest('.is-collapsed'));
		const position = visible.indexOf(items[current]!);
		const next = event.key === 'ArrowDown' ? visible[position + 1] : event.key === 'ArrowUp' ? visible[position - 1]
			: event.key === 'Home' ? visible[0] : event.key === 'End' ? visible[visible.length - 1] : undefined;
		if (!next) return;
		event.preventDefault();
		select(items.indexOf(next), true);
	});

	function select(index: number, focus: boolean): void {
		const beat = definition.points[index];
		if (!beat) return;
		const group = groups.find(entry => entry.beats.includes(beat));
		if (group?.el.hasClass('is-collapsed')) { group.el.removeClass('is-collapsed'); group.toggle.setAttr('aria-expanded', 'true'); }
		items.forEach((item, i) => { item.toggleClass('is-selected', i === index); item.setAttr('aria-current', i === index ? 'true' : 'false'); });
		navigator.select(index);
		if (focus) (circular ? navigator.focus?.(index) : items[index]?.focus());
		items[index]?.scrollIntoView({ block: 'nearest' });
		renderDetail(beat);
	}

	function renderDetail(beat: PlotPointBeat): void {
		detail.empty();
		detail.scrollTop = 0;
		const header = detail.createDiv('saga-story-inspector-detail-header');
		const tile = header.createDiv({ cls: 'saga-story-icon-tile is-beat', attr: { 'aria-hidden': 'true' } });
		tile.createSpan({ cls: 'saga-story-inspector-diamond is-large' }).setCssProps(beatColorProps(beat));
		const heading = header.createDiv('saga-story-inspector-detail-heading');
		heading.createEl('h3', { text: beat.label });
		heading.createDiv({ cls: 'saga-story-inspector-position', text: `Beat ${beat.index + 1} of ${beat.count}` });
		const pills = header.createDiv('saga-story-inspector-pills');
		pills.createSpan({ cls: 'saga-story-pill', text: beat.kind });
		const placement = placementLabel(beat);
		if (placement) {
			setTooltip(pills.createSpan({ cls: 'saga-story-pill is-placement', text: `Placement · ${placement}` }), PLACEMENT_TOOLTIP);
		}
		if ((!placement || beat.structureName) && beat.placementNote) {
			const note = detail.createDiv('saga-story-inspector-placement-note');
			setIcon(note.createSpan({ attr: { 'aria-hidden': 'true' } }), 'map-pin');
			note.createSpan({ text: `Placement: ${beat.placementNote}` });
		}
		if (beat.purpose) {
			const purpose = detail.createDiv('saga-story-inspector-section');
			purpose.createEl('h4', { text: 'Purpose' });
			purpose.createEl('p', { text: beat.purpose });
		}
		for (const [title, questions] of [['Development', beat.development], ['Review', beat.review]] as const) {
			if (!questions.length) continue;
			const section = detail.createDiv('saga-story-inspector-section');
			section.createEl('h4', { text: title });
			const bullets = section.createEl('ul');
			for (const question of questions) bullets.createEl('li', { text: question });
		}
		for (const ref of beat.related ?? []) {
			const other = definition.points.find(point => point.subtype === ref.subtype);
			if (!other) continue;
			const compare = detail.createDiv('saga-story-inspector-section saga-story-inspector-compare');
			renderIconTile(compare, 'link', 'is-small');
			const text = compare.createDiv('saga-story-inspector-compare-text');
			const line = text.createDiv('saga-story-inspector-compare-title');
			line.appendText('Compare with ');
			const link = line.createEl('button', { cls: 'saga-story-inspector-compare-link', text: other.label, attr: { type: 'button' } });
			link.addEventListener('click', () => select(other.index, true));
			if (ref.reason) text.createDiv({ cls: 'saga-story-inspector-compare-reason', text: /[.!?]$/u.test(ref.reason) ? sentence(ref.reason) : `${sentence(ref.reason)}.` });
		}
	}

	new ButtonComponent(content.createDiv('modal-button-container')).setButtonText('Back').onClick(() => modal.close());
	select(0, false);
	modal.open();
}
