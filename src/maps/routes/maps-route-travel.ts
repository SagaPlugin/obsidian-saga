import { renderTransportationControls, travelTimeFacts, travelUnitsNote, type TransportationForm, type TransportationReading, type TravelDistance } from '../timeline/maps-journey-transportation';
import type { TravelContext } from './maps-travel-context';

/** Where a route estimate draws and listens. `clear` removes the listeners `listen` added under a root. */
export interface RouteTravelHost {
	listen(element: HTMLElement, type: keyof HTMLElementEventMap, run: () => void): void;
	clear(root: HTMLElement): void;
}
export interface RouteTravel {
	/** The leaf's choice for its session, shared by its maps and the Atlas. Never saved. */
	form: TransportationForm;
	context: TravelContext;
	/** Null where the route has no distance, such as on an uncalibrated image map: never a zero instead. */
	distance: TravelDistance | null;
	disabled: boolean;
}

/**
 * A selected route's travel time: the Mode controls, then the time with its basis in the tooltip. It writes nothing.
 * A choice that changes the fields redraws this group only, and typing redraws only the time.
 */
export function renderRouteTravel(parent: HTMLElement, travel: RouteTravel, host: RouteTravelHost): void {
	const section = parent.createDiv({ cls: 'saga-maps-transportation saga-maps-route-travel', attr: { role: 'group', 'aria-label': 'Travel time' } });
	const draw = (focus?: string) => {
		host.clear(section); section.empty();
		section.createDiv({ cls: 'saga-maps-section-label', text: 'Travel time' });
		let facts: HTMLElement | null = null, note: HTMLElement | null = null;
		const show = (reading: TransportationReading) => {
			if (!facts || !note) return;
			facts.empty();
			const rows = reading.choice ? travelTimeFacts(reading.choice, travel.distance, travel.context.units) : [];
			for (const fact of rows) {
				const row = facts.createDiv('saga-maps-fact'); row.createEl('dt', { text: fact.label });
				const value = row.createEl('dd', { text: fact.value });
				if (fact.title) { value.setAttribute('title', fact.title); value.setAttribute('aria-description', fact.title); }
			}
			facts.hidden = !rows.length;
			const text = reading.choice && !travel.distance ? 'No distance, so no travel time.' : rows.length ? travelUnitsNote(travel.context.units) : '';
			note.setText(text); note.hidden = !text;
		};
		const reading = renderTransportationControls(section, { form: travel.form, units: travel.context.units, distance: travel.distance, saved: travel.context.saved, disabled: travel.disabled, inline: true },
			(element, type, run) => host.listen(element, type as keyof HTMLElementEventMap, run), (next, redraw) => { if (redraw) draw(redraw); else show(next); });
		// The inspector's own redraws restore focus by this key.
		for (const field of Array.from(section.querySelectorAll<HTMLElement>('[data-travel-field]'))) field.setAttribute('data-maps-focus', `route-travel-${field.getAttribute('data-travel-field') ?? ''}`);
		facts = section.createEl('dl', { cls: 'saga-maps-facts' }); note = section.createDiv({ cls: 'saga-maps-hint' });
		show(reading);
		if (focus) section.querySelector<HTMLElement>(`[data-travel-field="${focus}"]`)?.focus();
	};
	draw();
}
