import { mapsSelect } from '../rendering/maps-select';
import { formatKm } from '../rendering/maps-presentation';
import { formatTravelDuration, type TravelUnits } from '../../timeline/calendar/calendar-duration';
import { TRANSPORTATION_LIMITS, transportationChoice, validTransportationName, type TransportationMatch } from '../../timeline/timeline-transportation';
import { estimateTravel, paceTires, travelPace, TRAVEL_MODES, type BuiltInMode, type EnduranceValues, type TravelChoice, type TravelEstimate } from '../../timeline/timeline-travel-endurance';

/** Transportation controls and fact text. Rendering only: the caller owns the state, the listeners and every write. */
export interface TransportationForm {
	mode: '' | BuiltInMode | 'custom';
	pace: string;
	endurance: 'auto' | 'tireless' | 'adjusted';
	/** As typed; an empty Adjusted field is Auto. */
	name: string; speed: string; paceMaintained: string; hoursPerDay: string; restEvery: string;
}
export type TransportationField = 'name' | 'speed' | 'paceMaintained' | 'hoursPerDay' | 'restEvery';
export interface TransportationReading {
	choice: TravelChoice | null;
	message: string;
	/** The field holding a value that can't be saved; null while something is only still missing. */
	invalid: TransportationField | null;
}

export function transportationForm(choice?: TravelChoice): TransportationForm {
	const form: TransportationForm = { mode: '', pace: '', endurance: 'auto', name: '', speed: '', paceMaintained: '', hoursPerDay: '', restEvery: '' };
	if (!choice) return form;
	form.mode = choice.mode;
	if (choice.mode === 'custom') { form.name = choice.name; form.speed = String(choice.speedKmh); }
	else form.pace = choice.pace;
	if (choice.endurance === 'tireless') form.endurance = 'tireless';
	else if (choice.endurance) {
		form.endurance = 'adjusted';
		for (const field of ['paceMaintained', 'hoursPerDay', 'restEvery'] as const) form[field] = choice.endurance[field] === undefined ? '' : String(choice.endurance[field]);
	}
	return form;
}

/** A point or a comma as the decimal mark, except a comma that could be grouping thousands (`2,000`). */
function typedNumber(text: string): number {
	const value = text.trim();
	return /^(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:e[+-]?\d+)?$/iu.test(value) && !/^\d+,\d{3}$/u.test(value) ? Number(value.replace(',', '.')) : NaN;
}

export function readTransportationForm(form: TransportationForm, dayHours: number): TransportationReading {
	const refuse = (message: string, invalid: TransportationField | null = null): TransportationReading => ({ choice: null, message, invalid });
	const limits = TRANSPORTATION_LIMITS, accept = (choice: TravelChoice): TransportationReading => ({ choice: transportationChoice(choice), message: '', invalid: null });
	if (!form.mode) return refuse('Choose a Mode.');
	const custom = form.mode === 'custom', pace = form.mode === 'custom' ? null : travelPace(form.mode, form.pace);
	if (!custom && !pace) return refuse('Choose a Pace.');
	const name = form.name.trim(), speedKmh = typedNumber(form.speed);
	if (custom) {
		if (!name) return refuse('Enter a name.');
		if (!validTransportationName(name)) return refuse(`Use a name of up to ${limits.name} characters, without [[.`, 'name');
		if (!form.speed.trim()) return refuse('Enter an average speed.');
		if (!(speedKmh >= limits.speedMin && speedKmh <= limits.speedMax)) return refuse(`Enter a speed from ${decimal(limits.speedMin)} to ${limits.speedMax.toLocaleString()} km/h.`, 'speed');
	}
	const values: EnduranceValues = {};
	if (form.endurance === 'adjusted') {
		if (pace && paceTires(pace) && form.paceMaintained.trim()) {
			const value = typedNumber(form.paceMaintained);
			if (!(value >= 0 && value <= 100)) return refuse('Pace maintained is a percentage from 0 to 100.', 'paceMaintained');
			values.paceMaintained = value;
		}
		if (form.hoursPerDay.trim()) {
			const value = typedNumber(form.hoursPerDay);
			if (!(value >= limits.hoursMin && value <= limits.hoursMax)) return refuse(`Hours per day are from ${decimal(limits.hoursMin)} to ${limits.hoursMax.toLocaleString()}.`, 'hoursPerDay');
			values.hoursPerDay = value;
		} else if (custom) return refuse('Enter the hours per day.');
		if (form.restEvery.trim()) {
			const value = typedNumber(form.restEvery);
			if (Number.isInteger(value) && value >= 0 && value <= limits.restMax) values.restEvery = value;
			// A whole day of travel disables the field, so what it holds can't block Apply.
			else if ((values.hoursPerDay ?? 0) < dayHours) return refuse(`Rest day after is a whole number of days from 0 to ${limits.restMax}.`, 'restEvery');
		}
	}
	if (form.mode === 'custom') return accept({ mode: 'custom', name, speedKmh, endurance: values });
	return accept({ mode: form.mode, pace: form.pace, endurance: form.endurance === 'tireless' ? 'tireless' : values });
}

const decimal = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });

export function transportationText(choice: TravelChoice): string {
	const name = choice.mode === 'custom' ? `${choice.name} · ${decimal(choice.speedKmh)} km/h`
		: `${TRAVEL_MODES[choice.mode].label} · ${travelPace(choice.mode, choice.pace)?.label ?? choice.pace}`;
	return `${name}${choice.endurance === 'tireless' ? ' · Tireless' : choice.endurance ? ' · Adjusted' : ''}`;
}

/** What the Transportation fact says when none is set for the journey. */
export function transportationStateText(state: Exclude<TransportationMatch['state'], 'set'>): string {
	return state === 'none' ? 'Not set' : state === 'other-start' ? 'Set for a different start event' : 'Needs review';
}
const measuredOn = (map: 'generated' | 'image' | 'atlas'): string => map === 'atlas' ? ', great-circle estimate' : map === 'image' ? ', by the map scale' : '';
/** A time's basis, worded alike in Journey details and statistics. */
export function travelDistanceBasis(route: 'authored' | 'suggested' | 'direct', map: 'generated' | 'image' | 'atlas', approximate: boolean): string {
	const along = route === 'direct' ? 'straight line' : route === 'authored' ? 'assigned route' : 'suggested route';
	return `${along}${measuredOn(map)}${approximate ? ', approximate ends' : ''}`;
}
/** A selected route's basis. Several are timed as one journey of their summed length, which claims nothing about whether they connect. */
export function routeTravelBasis(count: number, map: 'generated' | 'image' | 'atlas'): string {
	return `${count > 1 ? `${count.toLocaleString()} selected routes, timed as one journey whether or not they connect` : 'selected route'}${measuredOn(map)}`;
}

/** What a distance is measured along. Time inherits its caveats. */
export interface TravelDistance {
	km: number;
	basis: string;
	straight: boolean;
	approximate: boolean;
}
export interface TravelFact { label: string; value: string; title?: string; }

function timeText(estimate: TravelEstimate, distance: TravelDistance, units: TravelUnits): string {
	return `${formatTravelDuration(estimate.totalHours, units)}, estimated${distance.straight ? ', straight line' : ''}${distance.approximate ? ', approximate ends' : ''}`;
}
const stepsText = (estimate: TravelEstimate) => estimate.breakdown.map(step => `${formatKm(step.km)} ${step.name}`).join(', ');

/** Travel time and how it comes about. Nothing without a choice and a distance: a zero is never substituted. */
export function travelTimeFacts(choice: TravelChoice, distance: TravelDistance | null, units: TravelUnits): TravelFact[] {
	const estimate = distance && estimateTravel(choice, distance.km, units.dayHours);
	if (!distance || !estimate) return [];
	const steps = stepsText(estimate), nights = estimate.overnight ? estimate.days - 1 + estimate.restDays : 0;
	const standard = { ...units, units: null };
	const title = [
		`Distance: ${formatKm(distance.km)}, ${distance.basis}.`,
		steps ? `Steps: ${steps}.` : '',
		`On the move: ${formatTravelDuration(estimate.movingHours, standard)} in Standard time.`,
		nights ? `${nights.toLocaleString()} night${nights === 1 ? '' : 's'}, ${estimate.restDays.toLocaleString()} rest day${estimate.restDays === 1 ? '' : 's'}.` : '',
		`Calendar: ${units.calendar}.`,
		units.reason,
		'Each journey starts rested.',
	].filter(Boolean).join(' ');
	const facts: TravelFact[] = [{ label: 'Travel time', value: timeText(estimate, distance, units), title }];
	const pace = choice.mode === 'custom' ? null : travelPace(choice.mode, choice.pace);
	if (pace && paceTires(pace)) {
		const share = Math.round(estimate.maintained * 100);
		facts.push({ label: 'Pace maintained', value: `${!share && estimate.maintained > 0 ? '<1' : share}%${steps ? `: ${steps}` : ''}`, title });
	}
	if (estimate.overnight) facts.push({ label: 'On the move', value: `${formatTravelDuration(estimate.movingHours, units)} over ${estimate.days.toLocaleString()} days`, title });
	return facts;
}

/** Why travel times read in Standard units although a custom calendar was meant. */
export const travelUnitsNote = (units: TravelUnits): string => units.reason ? `Shown in Standard units. ${units.reason}` : '';

export interface TransportationControls {
	form: TransportationForm;
	units: TravelUnits;
	distance: TravelDistance | null;
	/** The owner's custom modes, offered to copy. */
	saved: readonly Extract<TravelChoice, { mode: 'custom' }>[];
	disabled: boolean;
	/** The controls are the estimate itself, not a draft of a saved choice: no preview line, since the caller shows the
	 * time, and no prompt until a Mode is chosen. */
	inline?: boolean;
}
type Listen = (element: HTMLElement, type: string, run: () => void) => void;
let controlId = 0;

/**
 * Draws the controls into `parent`. `changed` gets the reading after every edit and, where the set of fields changed,
 * the field to keep focused: the caller then draws again. Typing never draws again.
 */
export function renderTransportationControls(parent: HTMLElement, state: TransportationControls, listen: Listen,
	changed: (reading: TransportationReading, redraw?: string) => void): TransportationReading {
	const { form, units, distance, saved, disabled, inline } = state, dayHours = units.dayHours, grid = parent.createDiv('saga-maps-transportation-fields');
	const field = (text: string): { id: string; control: HTMLElement } => {
		const row = grid.createDiv('saga-maps-transportation-field'), id = `saga-transportation-${++controlId}`;
		row.createEl('label', { text, attr: { for: id } });
		return { id, control: row.createDiv('saga-maps-transportation-control') };
	};
	const choose = (text: string, key: string, options: readonly (readonly [string, string])[], value: string, apply: (value: string) => void) => {
		const { id, control } = field(text);
		const select = mapsSelect(control, options, value, { id, 'aria-label': text, 'data-travel-field': key }, (element, sync) => listen(element, 'change', sync));
		select.disabled = disabled;
		listen(select, 'change', () => { apply(select.value); changed(readTransportationForm(form, dayHours), key); });
	};
	const inputs = new Map<TransportationField, HTMLInputElement>();
	const entry = (text: string, key: TransportationField, placeholder: string, suffix = ''): HTMLElement => {
		const { id, control } = field(text);
		const input = control.createEl('input', { type: 'text', value: form[key], attr: { id, 'aria-label': text, 'data-travel-field': key, placeholder, autocomplete: 'off', ...key === 'name' ? {} : { inputmode: 'decimal' } } });
		input.disabled = disabled; inputs.set(key, input);
		if (suffix) control.createSpan({ cls: 'saga-maps-muted', text: suffix });
		listen(input, 'input', () => { form[key] = input.value; changed(sync()); });
		return control;
	};

	const savedLabel = (mode: Extract<TravelChoice, { mode: 'custom' }>) => {
		const base = `${mode.name} · ${decimal(mode.speedKmh)} km/h`, values = mode.endurance;
		if (!values) return base;
		return `${base} · ${decimal(values.hoursPerDay!)} h a day${values.restEvery ? `, rest after ${values.restEvery}` : values.restEvery === 0 ? ', no rest days' : ''}`;
	};
	choose('Mode', 'mode', [['', 'Not selected'], ...Object.entries(TRAVEL_MODES).map(([id, mode]) => [id, mode.label] as const),
		...saved.map((mode, index) => [`saved:${index}`, savedLabel(mode)] as const), ['custom', 'Custom']], form.mode, value => {
		const copy = value.startsWith('saved:') ? saved[Number(value.slice(6))] : undefined;
		if (copy) { Object.assign(form, transportationForm(copy)); return; }
		form.mode = value as TransportationForm['mode'];
		form.pace = value && value !== 'custom' ? TRAVEL_MODES[value as BuiltInMode].defaultPace : '';
		form.endurance = 'auto'; form.paceMaintained = form.hoursPerDay = form.restEvery = '';
	});

	const builtIn = form.mode && form.mode !== 'custom' ? TRAVEL_MODES[form.mode] : null;
	if (builtIn) choose('Pace', 'pace', builtIn.paces.map(pace => [pace.id, `${pace.label} · ${decimal(pace.first[0]![0])}\u00a0km/h`]), form.pace, value => { form.pace = value; });
	if (form.mode === 'custom') { entry('Name', 'name', 'Airship'); entry('Average speed', 'speed', '', 'km/h'); }
	if (form.mode) choose('Endurance', 'endurance', builtIn ? [['auto', 'Realistic'], ['tireless', 'Tireless'], ['adjusted', 'Adjusted']] : [['auto', 'Nonstop'], ['adjusted', 'Adjusted']],
		form.endurance, value => { form.endurance = value as TransportationForm['endurance']; });

	let converted: HTMLElement | null = null;
	if (form.mode && form.endurance === 'adjusted') {
		const pace = builtIn?.paces.find(item => item.id === form.pace);
		if (pace && paceTires(pace)) entry('Pace maintained', 'paceMaintained', 'Auto', '%');
		const hours = entry('Hours per day', 'hoursPerDay', builtIn ? `Auto (${decimal(builtIn.hours * dayHours / 24)})` : 'Required', 'h');
		converted = hours.createSpan('saga-maps-muted');
		entry('Rest day after', 'restEvery', builtIn ? `Auto (${builtIn.restEvery})` : 'Auto (none)', 'days');
	}
	const message = parent.createDiv({ cls: 'saga-maps-hint', attr: { 'aria-live': 'polite' } });
	const preview = inline ? null : parent.createDiv({ cls: 'saga-maps-hint saga-maps-transportation-preview' });

	function sync(): TransportationReading {
		const reading = readTransportationForm(form, dayHours);
		for (const [key, input] of inputs) input.setAttribute('aria-invalid', String(reading.invalid === key));
		const maintained = inputs.get('paceMaintained');
		if (maintained) {
			const automatic = distance && readTransportationForm({ ...form, paceMaintained: '' }, dayHours).choice;
			const estimate = automatic && distance ? estimateTravel(automatic, distance.km, dayHours) : null;
			maintained.setAttribute('placeholder', estimate ? `Auto (${Math.round(estimate.maintained * 100)})` : 'Auto');
		}
		if (converted) {
			const hours = typedNumber(form.hoursPerDay), usable = hours >= TRANSPORTATION_LIMITS.hoursMin && hours <= TRANSPORTATION_LIMITS.hoursMax, wholeDay = usable && hours >= dayHours;
			converted.setText(wholeDay ? 'nonstop' : usable && units.units ? `= ${formatTravelDuration(hours, units)}` : '');
			inputs.get('restEvery')!.disabled = disabled || wholeDay;
		}
		const prompt = inline && !form.mode ? '' : reading.message;
		message.setText(prompt); message.hidden = !prompt;
		message.toggleClass('saga-maps-warning', !!reading.invalid); message.toggleClass('saga-maps-hint', !reading.invalid);
		if (preview) {
			const estimate = reading.choice && distance ? estimateTravel(reading.choice, distance.km, dayHours) : null;
			preview.setText(estimate && distance ? `Travel time: ${timeText(estimate, distance, units)}` : reading.choice ? 'No distance, so no travel time. The choice can still be saved.' : '');
			preview.hidden = !reading.choice;
		}
		if (reading.invalid) message.scrollIntoView?.({ block: 'nearest' });
		return reading;
	}
	return sync();
}
