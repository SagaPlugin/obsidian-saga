import { setIcon, setTooltip } from 'obsidian';
import { plotPointColor } from '../canvas/planning-colors';
import type { PlotPointBeat, StoryStructureDefinition, StructureLayout } from './planning-plot-structures';

/**
 * Presentation shared by the story structure picker and inspector: structure icons, the beat strip and
 * placement labels. Read-only over the catalogue; colours come from the canonical `plotPointColor` ramp.
 */
const STRUCTURE_ICONS: Readonly<Record<string, string>> = {
	'three-act': 'columns-3', 'eight-point': 'list', 'save-the-cat': 'clapperboard',
	'heros-journey': 'mountain-snow', 'seven-point': 'trending-up', 'story-circle': 'circle-dashed',
};

/** Built-ins keep their own icon; a custom structure shows its shape. */
export function structureIcon(definition: Pick<StoryStructureDefinition, 'id' | 'layout'>): string {
	return STRUCTURE_ICONS[definition.id] ?? (definition.layout === 'circle' ? 'circle-dashed' : 'waypoints');
}

export function renderIconTile(parent: HTMLElement, icon: string, cls = '', prepend = false): HTMLElement {
	const tile = parent.createDiv({ cls: `saga-story-icon-tile ${cls}`.trim(), attr: { 'aria-hidden': 'true' }, prepend });
	setIcon(tile, icon);
	return tile;
}

export function beatColorProps(beat: PlotPointBeat): Record<string, string> {
	const color = plotPointColor(beat.index, beat.count);
	return color ? { '--saga-story-beat-color': color } : {};
}

/**
 * "0–10%", "25%", or undefined when the beat has no numeric placement. Every suggested position is presented
 * the same way: the catalogue records each value's provenance, but no source is treated as definitive.
 */
export function placementLabel(beat: PlotPointBeat): string | undefined {
	const placement = beat.placement;
	if (!placement) return undefined;
	return `${placement.start === placement.end ? placement.start : `${placement.start}–${placement.end}`}%`;
}

export const PLACEMENT_TOOLTIP = 'Suggested position in the finished manuscript, by word count.';

/** A definition's own layout (built-in Story Circle, or a custom structure drawn as a wheel). */
export function structureLayout(definition: Pick<StoryStructureDefinition, 'layout'>): StructureLayout {
	return definition.layout ?? 'linear';
}

export interface BeatSection { readonly name: string | undefined; readonly beats: readonly PlotPointBeat[] }

/** Consecutive beats sharing a section heading; a structure without headings yields one unnamed section. */
export function beatSections(definition: StoryStructureDefinition): BeatSection[] {
	const sections: { name: string | undefined; beats: PlotPointBeat[] }[] = [];
	for (const beat of definition.points) {
		const last = sections[sections.length - 1];
		if (last && last.name === beat.section) last.beats.push(beat);
		else sections.push({ name: beat.section, beats: [beat] });
	}
	return sections;
}

/** "Act I — Setup" → { tag: "Act I", name: "Setup" }; "Act II" → { tag: "Act II" }; "Departure" → { name: "Departure" }. */
export function splitSection(section: string): { tag?: string; name?: string } {
	const [head, ...rest] = section.split(' — ');
	const tail = rest.join(' — ').trim();
	if (tail) return { tag: head!.trim(), name: tail };
	return /^Act\s/i.test(section) ? { tag: section } : { name: section };
}

/** Compact strip label: the Roman numeral of an Act, otherwise the section's first part. */
function shortSection(section: string): string {
	return /^Act\s+([IVXLC]+)\b/i.exec(section)?.[1] ?? section.split(' — ')[0]!;
}

export interface BeatStripOptions {
	/** Full section names and focusable beat diamonds (inspector); otherwise a compact, decorative summary. */
	readonly interactive?: (beat: PlotPointBeat) => void;
}

export interface BeatStrip { readonly el: HTMLElement; select(index: number): void; focus?(index: number): void }

/**
 * One diamond per beat in canonical order, evenly spaced, with section labels and dividers above. The strip
 * summarises order and grouping; numeric placement is shown in text, never inferred from diamond spacing.
 */
export function renderBeatStrip(parent: HTMLElement, definition: StoryStructureDefinition, options: BeatStripOptions = {}): BeatStrip {
	const sections = beatSections(definition), named = sections.some(section => section.name);
	const strip = parent.createDiv({ cls: `saga-story-strip${options.interactive ? ' is-interactive' : ''}${named ? ' has-sections' : ''}` });
	strip.setCssProps({ '--saga-story-strip-count': String(definition.points.length) });
	if (!options.interactive) strip.setAttr('aria-hidden', 'true');
	const first = definition.points[0], last = definition.points[definition.points.length - 1];
	const from = first && plotPointColor(first.index, first.count), to = last && plotPointColor(last.index, last.count);
	strip.createDiv({ cls: 'saga-story-strip-track', attr: { 'aria-hidden': 'true' } })
		.setCssProps(from && to ? { '--saga-story-strip-from': from, '--saga-story-strip-to': to } : {});
	const diamonds: HTMLElement[] = [];
	let column = 1;
	sections.forEach((section, sectionIndex) => {
		const span = `${column} / span ${section.beats.length}`;
		if (named) {
			const label = strip.createDiv({ cls: 'saga-story-strip-section', text: section.name ? options.interactive ? section.name : shortSection(section.name) : '' });
			label.setCssProps({ '--saga-story-strip-column': span });
			if (sectionIndex) label.addClass('is-divided');
		}
		section.beats.forEach((beat, beatIndex) => {
			const cell = strip.createDiv('saga-story-strip-cell');
			cell.setCssProps({ '--saga-story-strip-column': String(column + beatIndex) });
			if (named && sectionIndex && !beatIndex) cell.addClass('is-divided');
			const diamond = options.interactive
				? cell.createEl('button', { cls: 'saga-story-strip-diamond', attr: { type: 'button', 'aria-label': [beat.label, placementLabel(beat) ?? beat.placementNote].filter(Boolean).join(' · ') } })
				: cell.createSpan('saga-story-strip-diamond');
			diamond.setCssProps(beatColorProps(beat));
			if (options.interactive) {
				setTooltip(diamond, [beat.label, placementLabel(beat) ?? beat.placementNote].filter(Boolean).join(' · '));
				const pick = options.interactive;
				diamond.addEventListener('click', () => pick(beat));
			}
			diamonds.push(diamond);
		});
		column += section.beats.length;
	});
	return {
		el: strip,
		select(index: number) {
			diamonds.forEach((diamond, i) => {
				diamond.toggleClass('is-selected', i === index);
				if (options.interactive) diamond.setAttr('aria-pressed', String(i === index));
			});
		},
	};
}

const round = (value: number) => Math.round(value * 100) / 100;
const polar = (center: number, radius: number, degrees: number): [number, number] => {
	const radians = degrees * Math.PI / 180;
	return [round(center + radius * Math.cos(radians)), round(center + radius * Math.sin(radians))];
};
// A full turn has coincident endpoints, which SVG draws as nothing: stop just short of it (a one-beat wheel).
const span = (from: number, to: number) => Math.min(to, from + 359.9);
const arc = (center: number, radius: number, from: number, to: number) => {
	to = span(from, to);
	const [x0, y0] = polar(center, radius, from), [x1, y1] = polar(center, radius, to);
	return `M ${x0} ${y0} A ${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
};
const sector = (center: number, inner: number, outer: number, from: number, to: number) => {
	to = span(from, to);
	const [ix0, iy0] = polar(center, inner, from), large = to - from > 180 ? 1 : 0;
	return `${arc(center, outer, from, to)} L ${polar(center, inner, to).join(' ')} A ${inner} ${inner} 0 ${large} 0 ${ix0} ${iy0} Z`;
};
/**
 * Segment labels are drawn for up to a dozen beats and shortened to what a segment holds: its arc near the top
 * and bottom, its radial depth at the sides. The segment's tooltip and the beat list keep the full name.
 */
const WHEEL_LABEL_BEATS = 12;
const shorten = (label: string, length: number) => label.length > length ? label.slice(0, length - 1).trimEnd() + '…' : label;
const segmentChars = (count: number) => Math.min(10, Math.max(5, Math.floor(82 / count)));

/**
 * A circular framework's beats clockwise from the top, coloured with `plotPointColor`. The compact form is a
 * decorative ring of diamonds (picker); the interactive form is a wheel of selectable segments with flow arrows
 * and a hub naming the wheel's two halves (inspector). Order is the beat number; positions stay in text.
 */
export function renderBeatWheel(parent: HTMLElement, definition: StoryStructureDefinition, options: BeatStripOptions = {}): BeatStrip {
	const pick = options.interactive, count = definition.points.length, step = 360 / Math.max(1, count);
	// Half a step clockwise: segment boundaries meet the vertical and (for 4k beats) the horizontal axis, so the hub's
	// line continues between beats instead of cutting through two of them.
	const angle = (index: number) => -90 + (index + 0.5) * step;
	const colors = definition.points.map(beat => plotPointColor(beat.index, beat.count) ?? 'var(--interactive-accent)');
	const wrap = parent.createDiv({ cls: `saga-story-wheel ${pick ? 'is-interactive' : 'is-compact'}` });
	const size = pick ? 320 : 100, center = size / 2;
	const svg = wrap.createSvg('svg', { attr: { viewBox: `0 0 ${size} ${size}` } });
	if (!pick) {
		wrap.setAttr('aria-hidden', 'true');
		svg.createSvg('line', { cls: 'saga-story-wheel-axis', attr: { x1: center - 18, y1: center, x2: center + 18, y2: center } });
		definition.points.forEach((_, index) => svg.createSvg('path', { cls: 'saga-story-wheel-flow', attr: { d: arc(center, 36, angle(index), angle(index + 1)) } })
			.setCssProps({ '--saga-story-beat-color': colors[index]! }));
		definition.points.forEach((_, index) => {
			const [x, y] = polar(center, 36, angle(index));
			svg.createSvg('polygon', { cls: 'saga-story-wheel-dot', attr: { points: `${x},${y - 6} ${x + 6},${y} ${x},${y + 6} ${x - 6},${y}` } })
				.setCssProps({ '--saga-story-beat-color': colors[index]! });
		});
		return { el: wrap, select: () => undefined };
	}
	svg.setAttr('role', 'group');
	svg.setAttr('aria-label', `${definition.name} beats`);
	const flowRadius = 144, inner = 60, outer = 128;
	definition.points.forEach((_, index) => {
		const end = angle(index + 1) - 12, props = { '--saga-story-beat-color': colors[index]! };
		svg.createSvg('path', { cls: 'saga-story-wheel-flow', attr: { d: arc(center, flowRadius, angle(index) + 8, end), 'aria-hidden': 'true' } }).setCssProps(props);
		const head = [polar(center, flowRadius, end + 7), polar(center, flowRadius - 6, end), polar(center, flowRadius + 6, end)];
		svg.createSvg('polygon', { cls: 'saga-story-wheel-arrow', attr: { points: head.map(point => point.join(',')).join(' '), 'aria-hidden': 'true' } }).setCssProps(props);
	});
	const segments = definition.points.map((beat, index) => {
		const label = [`${index + 1}. ${beat.label}`, placementLabel(beat) ?? beat.placementNote].filter(Boolean).join(' · ');
		const group = svg.createSvg('g', { cls: 'saga-story-wheel-beat', attr: { role: 'button', tabindex: index ? '-1' : '0', 'aria-label': label } });
		group.setCssProps({ '--saga-story-beat-color': colors[index]! });
		group.createSvg('title').textContent = label;
		group.createSvg('path', { cls: 'saga-story-wheel-segment', attr: { d: sector(center, inner, outer, angle(index) - step / 2, angle(index) + step / 2) } });
		const [nx, ny] = polar(center, outer, angle(index)), [lx, ly] = polar(center, (inner + outer) / 2 - 2, angle(index));
		group.createSvg('circle', { cls: 'saga-story-wheel-badge', attr: { cx: nx, cy: ny, r: 10 } });
		group.createSvg('text', { cls: 'saga-story-wheel-number', attr: { x: nx, y: ny } }).textContent = String(index + 1);
		if (count <= WHEEL_LABEL_BEATS) group.createSvg('text', { cls: 'saga-story-wheel-label', attr: { x: lx, y: ly } }).textContent = shorten(beat.label, segmentChars(count));
		group.addEventListener('click', () => pick(beat));
		group.addEventListener('keydown', event => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			pick(beat);
		});
		return group;
	});
	const halves = definition.halves;
	const hub = svg.createSvg('g', { cls: 'saga-story-wheel-hub', attr: { 'aria-hidden': 'true' } });
	hub.createSvg('circle', { attr: { cx: center, cy: center, r: inner - 6 } });
	if (halves) {
		hub.createSvg('line', { attr: { x1: center - inner + 6, y1: center, x2: center + inner - 6, y2: center } });
		hub.createSvg('text', { attr: { x: center, y: center - 18 } }).textContent = shorten(halves[0], 12);
		hub.createSvg('text', { attr: { x: center, y: center + 20 } }).textContent = shorten(halves[1], 12);
	}
	let selected = 0;
	svg.addEventListener('keydown', event => {
		const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (selected + 1) % count
			: event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (selected - 1 + count) % count
				: event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : undefined;
		if (next === undefined) return;
		event.preventDefault();
		pick(definition.points[next]!);
		segments[next]?.focus();
	});
	return {
		el: wrap,
		select(index: number) {
			selected = index;
			segments.forEach((segment, i) => {
				segment.toggleClass('is-selected', i === index);
				segment.setAttr('aria-pressed', String(i === index));
				segment.setAttr('tabindex', i === index ? '0' : '-1');
			});
		},
		focus(index: number) { segments[index]?.focus(); },
	};
}
