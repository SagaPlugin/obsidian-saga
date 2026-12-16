import { formatKm } from './maps-presentation';
import { formatTravelDuration } from '../../timeline/calendar/calendar-duration';
import { estimateTravel } from '../../timeline/timeline-travel-endurance';
import { renderTransportationControls, travelTimeFacts, travelUnitsNote, type TransportationReading, type TravelDistance } from '../timeline/maps-journey-transportation';
import { planTravel, samePlannedEnd, type PlannedEnd, type TravelOption, type TravelPlan } from '../routes/maps-travel-estimate';
import type { RouteTravel, RouteTravelHost } from '../routes/maps-route-travel';
import type { JourneyRouteReader } from '../timeline/maps-timeline-journeys';
import type { MapRecord } from '../image/maps-image-model';
import type { AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import type { MapPoint } from '../maps-model';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** What a map surface gives Plan travel. The reader is built on first need and released with the session. */
export interface TravelPlannerHost extends RouteTravelHost {
	document(): MapRecord | AtlasJourneyMap | null;
	reader(): (Pick<JourneyRouteReader, 'automatic' | 'checkpoint'> & { settlementError?: string }) | null;
	imageReady(): boolean;
	/** The leaf's choice and the owner's units, for this distance. */
	travel(distance: TravelDistance | null): RouteTravel;
	basis: 'generated' | 'image' | 'atlas';
	button(parent: HTMLElement, text: string, action: () => void, icon?: string, key?: string): HTMLButtonElement;
	/** The ends or the chosen option changed: the surface redraws its preview. */
	changed(): void;
	close(): void;
}

/**
 * One Plan travel session in a leaf: two ends, the options between them and the chosen one. It saves nothing and is never a
 * journey. Mode, Pace and Endurance are the leaf's, shared with Route details; the session itself ends with the tool.
 */
export class TravelPlanner {
	from: PlannedEnd | null = null;
	to: PlannedEnd | null = null;
	/** The end the next click sets. With both set, a click replaces End. */
	picking: 'from' | 'to' = 'from';
	chosen = 0;
	message = '';
	private result: TravelPlan | null = null;
	constructor(private readonly host: TravelPlannerHost) {}
	get plan(): TravelPlan | null { return this.result; }
	/** Sets the end being picked. The same end twice is refused. */
	pick(end: PlannedEnd): void {
		const other = this.picking === 'from' ? this.to : this.from;
		if (other && samePlannedEnd(end, other)) { this.message = 'Choose a different place for the other end.'; this.host.changed(); return; }
		this.message = '';
		if (this.picking === 'from') this.from = end; else this.to = end;
		this.picking = 'to'; this.replan();
	}
	/** The next click sets this end. */
	change(end: 'from' | 'to'): void { this.picking = end; this.message = ''; this.host.changed(); }
	/** On new map data each end is placed again (a Location by its object ID; null where it's gone), and the options are planned again. */
	refresh(again: (end: PlannedEnd) => PlannedEnd | null, notify = true): void {
		this.from = this.from && again(this.from); this.to = this.to && again(this.to);
		if (!this.from) this.picking = 'from'; else if (!this.to) this.picking = 'to';
		this.replan(notify);
	}
	/** Without `notify`, the caller is already drawing. */
	private replan(notify = true): void {
		const document = this.host.document();
		this.result = this.from && this.to && document ? planTravel(this.host.reader(), document, this.from, this.to, this.host.imageReady()) : null;
		this.chosen = 0; if (notify) this.host.changed();
	}
	/** The chosen course, the alternatives and the ends, in the map's plane. */
	preview(): { chosen: MapPoint[] | null; others: MapPoint[][]; ends: MapPoint[] } {
		const options = this.result?.options ?? [], chosen = options[this.chosen];
		return { chosen: chosen?.points ?? null, others: options.filter(item => item !== chosen).map(item => item.points), ends: [this.from, this.to].flatMap(end => end ? [end.point] : []) };
	}
	private distance(item: TravelOption | undefined): TravelDistance | null {
		if (!item || item.km === null) return null;
		const route = item.straight ? 'straight line' : 'planned route';
		const measure = this.host.basis === 'atlas' ? ', great-circle estimate' : this.host.basis === 'image' ? ', by the map scale' : '';
		return { km: item.km, basis: `${route}${measure}${item.straight ? ', ignoring roads, water and walls' : ''}`, straight: item.straight, approximate: false };
	}
	/** The inspector: ends, the leaf's transportation and the options with their times. */
	render(panel: HTMLElement): void {
		const header = panel.createDiv('saga-maps-panel-header'); header.createEl('h3', { text: 'Travel estimate' });
		this.host.button(header, 'Close travel estimate', () => this.host.close(), 'x', 'travel-plan-close').addClass('saga-maps-icon-button');
		const body = panel.createDiv({ cls: 'saga-maps-travel-plan', attr: { role: 'group', 'aria-label': 'Travel estimate' } });
		body.createDiv({ cls: 'saga-maps-hint', attr: { 'aria-live': 'polite' }, text: this.message || (this.picking === 'from' ? 'Click a start: a placed Location, or any point.' : this.to ? 'Click the map to choose another end.' : 'Click an end.') });
		const ends = body.createEl('dl', { cls: 'saga-maps-facts' });
		for (const [key, label, end] of [['from', 'Start', this.from], ['to', 'End', this.to]] as const) {
			const row = ends.createDiv('saga-maps-fact'); row.createEl('dt', { text: label });
			const value = row.createEl('dd'); value.createSpan({ text: end ? end.kind === 'location' ? end.name : 'Point on the map' : this.picking === key ? 'Choose on the map' : '—' });
			if (end) this.host.button(value, 'Change', () => this.change(key), undefined, `travel-plan-change-${key}`).toggleClass('is-active', this.picking === key);
		}
		const options = this.result?.options ?? [], selected = options[this.chosen], distance = this.distance(selected), travel = this.host.travel(distance);
		const section = body.createDiv('saga-maps-transportation saga-maps-route-travel');
		let rows: { item: TravelOption; time: HTMLElement }[] = [];
		const times = (reading: TransportationReading) => {
			for (const { item, time } of rows) {
				const estimate = reading.choice && item.km !== null ? estimateTravel(reading.choice, item.km, travel.context.units.dayHours) : null;
				time.setText(estimate ? formatTravelDuration(estimate.totalHours, travel.context.units) : '');
				const facts = reading.choice ? travelTimeFacts(reading.choice, this.distance(item), travel.context.units) : [];
				if (facts[0]?.title) time.setAttribute('title', `Estimated. ${facts[0].title}`); else time.removeAttribute('title');
			}
		};
		const draw = (focus?: string) => {
			this.host.clear(section); section.empty();
			const reading = renderTransportationControls(section, { form: travel.form, units: travel.context.units, distance, saved: travel.context.saved, disabled: travel.disabled, inline: true },
				(element, type, run) => this.host.listen(element, type as keyof HTMLElementEventMap, run), (next, redraw) => { if (redraw) { draw(redraw); } else times(next); });
			for (const field of Array.from(section.querySelectorAll<HTMLElement>('[data-travel-field]'))) field.setAttribute('data-maps-focus', `travel-plan-${field.getAttribute('data-travel-field') ?? ''}`);
			times(reading);
			if (focus) section.querySelector<HTMLElement>(`[data-travel-field="${focus}"]`)?.focus();
		};
		if (options.length) {
			const list = body.createDiv({ cls: 'saga-maps-travel-options', attr: { role: 'radiogroup', 'aria-label': 'Routes' } });
			rows = options.map((item, index) => {
				const row = list.createEl('label', { cls: `saga-maps-travel-option${index === this.chosen ? ' is-selected' : ''}` });
				const input = row.createEl('input', { type: 'radio', attr: { name: 'saga-travel-plan-option', 'data-maps-focus': `travel-plan-option-${item.id}` } });
				input.checked = index === this.chosen;
				this.host.listen(input, 'change', () => { if (!input.checked) return; this.chosen = index; this.host.changed(); });
				row.createSpan({ cls: 'saga-maps-travel-option-label', text: item.label });
				row.createSpan({ cls: 'saga-maps-travel-option-km', text: item.km === null ? 'No distance' : formatKm(item.km) });
				return { item, time: row.createSpan({ cls: 'saga-maps-travel-option-time' }) };
			});
		}
		draw();
		if (this.result?.reason) body.createDiv({ cls: 'saga-maps-hint', text: `${this.result.reason} Straight line only.` });
		if (selected?.straight && selected.km !== null) body.createDiv({ cls: 'saga-maps-hint', text: 'A straight line ignores roads, water and walls.' });
		if (options.some(item => item.km === null)) body.createDiv({ cls: 'saga-maps-hint', text: 'Set the map scale for distances and times.' });
		if (travel.context.units.reason && options.some(item => item.km !== null)) body.createDiv({ cls: 'saga-maps-hint', text: travelUnitsNote(travel.context.units) });
		body.createDiv({ cls: 'saga-maps-muted', text: 'Estimates only. Nothing is saved.' });
	}
	/** Draws the preview into a plane group: the chosen course over the alternatives, and the ends. */
	draw(group: SVGGElement): void {
		group.replaceChildren();
		const { chosen, others, ends } = this.preview(), document = group.ownerDocument;
		const path = (points: readonly MapPoint[], cls: string) => {
			if (points.length < 2) return;
			const shape = document.createElementNS(SVG_NS, 'path'); shape.setAttribute('d', `M${points.map(p => p.join(',')).join('L')}`);
			shape.setAttribute('class', cls); shape.setAttribute('vector-effect', 'non-scaling-stroke'); group.appendChild(shape);
		};
		for (const points of others) path(points, 'saga-maps-travel-alternative');
		if (chosen) path(chosen, 'is-selected');
		if (ends.length) {
			const dots = document.createElementNS(SVG_NS, 'path'); dots.setAttribute('class', 'saga-map-measure-points'); dots.setAttribute('vector-effect', 'non-scaling-stroke');
			dots.setAttribute('d', ends.map(p => `M${p.join(',')}h0`).join('')); group.appendChild(dots);
		}
	}
}
