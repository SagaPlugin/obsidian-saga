import { setTooltip } from 'obsidian';
import type { CharacterTravel, JourneyDistance, JourneyDistanceSummary, TimedJourney } from '../maps/timeline/maps-journey-summary';
import { formatKm } from '../maps/rendering/maps-presentation';
import { transportationStateText, transportationText, travelDistanceBasis, travelTimeFacts, travelUnitsNote } from '../maps/timeline/maps-journey-transportation';
import { formatTravelDuration, type TravelUnits } from '../timeline/calendar/calendar-duration';
import type { TimelineMode } from '../timeline/timeline-view-model';
import { num, plural, type Renderer, type TableCell } from './statistics-renderer';

/** View memory of the Journeys panel: its chronology order and expanded characters. Never written anywhere. */
export interface JourneyPanelState { mode: TimelineMode; open: Set<string>; }
export const JOURNEY_MODES: readonly { id: TimelineMode; label: string }[] = [{ id: 'world', label: 'World time' }, { id: 'manuscript', label: 'Manuscript order' }];

const km = (value: number | null) => value === null ? '—' : formatKm(value);
const ROUTE = { authored: 'Authored route', suggested: 'Suggested route', direct: 'Straight line' } as const;
function basis(journey: JourneyDistance): string {
	if (journey.state !== 'measured') return '';
	if (journey.map?.source === 'atlas') return 'great-circle estimate';
	if (journey.map?.source === 'image') return 'image map scale';
	return '';
}
function routeText(journey: JourneyDistance): string {
	if (journey.state === 'missing') return 'No distance';
	if (journey.state === 'stale') return 'Needs review';
	return [ROUTE[journey.route!], journey.approximate ? 'approximate' : '', basis(journey)].filter(Boolean).join(' · ');
}
const mapText = (journey: JourneyDistance) => journey.map ? `${journey.map.title} (${journey.map.kind === 'atlas' ? 'Atlas' : journey.map.kind.charAt(0).toUpperCase() + journey.map.kind.slice(1)})` : '—';

/** A Character's time, always with its coverage: a partial sum must never read as complete. */
function characterTime(row: CharacterTravel, units: TravelUnits): TableCell {
	const unmeasured = row.missing + row.stale;
	const untimed = [row.unset ? `${num(row.unset)} without transportation` : '', row.review ? `${num(row.review)} with transportation to review` : '',
		unmeasured ? `${num(unmeasured)} without a usable distance` : ''].filter(Boolean).join(', ');
	const tip = [row.timed ? `Estimated for ${plural(row.timed, 'journey')}, each starting rested. Time between journeys isn't included.` : '',
		untimed ? `Not timed: ${untimed}.` : ''].filter(Boolean).join(' ');
	const value = row.travelHours === null ? '—' : `${formatTravelDuration(row.travelHours, units)} (${num(row.timed)} of ${num(row.journeys)})`;
	return { text: value, build: cell => { const text = cell.createSpan({ text: value }); if (tip) setTooltip(text, tip); } };
}
function transportationCell({ travel }: TimedJourney): TableCell {
	const value = travel.choice ? transportationText(travel.choice) : transportationStateText(travel.state as Exclude<typeof travel.state, 'set'>);
	return { text: value, build: cell => { setTooltip(cell.createSpan({ cls: 'saga-ps-journey-transport', text: value }), travel.reason || value); } };
}
function journeyTime(journey: TimedJourney, units: TravelUnits): TableCell {
	const { choice, hours } = journey.travel;
	if (!choice || hours === null || !journey.route || !journey.map) return { text: '—', build: cell => { cell.createSpan({ text: '—' }); } };
	const value = formatTravelDuration(hours, units);
	const distance = { km: journey.lengthKm!, straight: journey.route === 'direct', approximate: journey.approximate,
		basis: travelDistanceBasis(journey.route, journey.map.source, journey.approximate) };
	const basisText = travelTimeFacts(choice, distance, units)[0]?.title ?? '';
	return { text: value, build: cell => { setTooltip(cell.createSpan({ text: value }), `Estimated. ${basisText}`); } };
}
/** The calendar, what the times assume and what they leave out. There is never a grand total of time. */
function travelNotes<P extends string>(ui: Renderer<P>, parent: HTMLElement, summary: JourneyDistanceSummary): void {
	const sum = (pick: (row: CharacterTravel) => number) => summary.characters.reduce((total, row) => total + pick(row), 0);
	const unset = sum(row => row.unset), review = sum(row => row.review), units = summary.travelUnits;
	ui.note(parent, `Travel times are estimates in ${units.calendar}, from each journey's transportation. Each journey starts rested, and time between journeys isn't counted.`
		+ (unset ? ` ${plural(unset, 'measured journey')} ${unset === 1 ? 'has' : 'have'} no transportation: set it in Journey details on a map.` : '')
		+ (review ? ` ${plural(review, 'measured journey')} ${review === 1 ? 'has' : 'have'} transportation that needs review.` : ''));
	if (units.reason) ui.note(parent, travelUnitsNote(units));
}

/**
 * Journeys from the Maps-owned summary: distance travelled per character, expandable to each journey. Measured
 * distances only are totalled; missing and stale ones are counted apart and never read as zero.
 */
export function renderJourneys<P extends string>(ui: Renderer<P>, parent: HTMLElement, summary: JourneyDistanceSummary | null, error: string | undefined,
	state: JourneyPanelState): void {
	if (error) { ui.note(parent, `Journeys could not be read: ${error}`); return; }
	if (!summary) { ui.note(parent, 'Journeys need ready Lore and Planning roots.'); return; }
	const { totals } = summary;
	if (!totals.journeys) {
		ui.note(parent, `No journeys in ${state.mode === 'world' ? 'World time' : 'Manuscript order'} yet: a Character needs two consecutive confirmed Timeline events at different Locations.`);
	} else {
		ui.note(parent, `${plural(totals.journeys, 'journey')}: ${km(totals.totalKm)} over ${plural(totals.measured, 'measured journey')}`
			+ (totals.missing ? ` · ${num(totals.missing)} without a distance` : '') + (totals.stale ? ` · ${num(totals.stale)} ${totals.stale === 1 ? 'needs' : 'need'} review` : '')
			+ (totals.missing || totals.stale ? ' (not counted)' : '') + '.');
		const byCharacter = new Map<string, TimedJourney[]>();
		for (const journey of summary.journeys) { const rows = byCharacter.get(journey.character.key) ?? []; rows.push(journey); byCharacter.set(journey.character.key, rows); }
		ui.expandableTable(parent, ['Character', 'Distance travelled', 'Travel time', 'Journeys', 'Longest', 'Along routes', 'Straight line', 'Unmeasured'], summary.characters.map(row => ({
			label: row.character.name, open: state.open.has(row.character.key),
			toggle: open => { if (open) state.open.add(row.character.key); else state.open.delete(row.character.key); },
			cells: [{ text: row.character.name, path: row.character.path }, km(row.measured ? row.totalKm : null), characterTime(row, summary.travelUnits), `${num(row.measured)} / ${num(row.journeys)}`, km(row.longestKm),
				km(row.measured ? row.routedKm : null), km(row.measured ? row.directKm : null),
				[row.missing ? `${num(row.missing)} missing` : '', row.stale ? `${num(row.stale)} review` : ''].filter(Boolean).join(' · ') || '—'],
			detail: (el: HTMLElement) => journeyRows(ui, el, byCharacter.get(row.character.key) ?? [], summary.travelUnits),
		})));
		if (totals.approximate) ui.note(parent, `${plural(totals.approximate, 'measured journey')} ${totals.approximate === 1 ? 'has' : 'have'} an end known only within an area or through a parent map, so ${totals.approximate === 1 ? 'its' : 'their'} distance is approximate.`);
		ui.note(parent, 'Each journey counts once, however many maps show it: a valid authored route first, then a route over a straight line, exact ends over approximate ones, then the most detailed map. Atlas distances are great-circle estimates; image maps use their set scale.');
		travelNotes(ui, parent, summary);
	}
	if (summary.issues.length) ui.note(parent, `${plural(summary.issues.length, 'map file')} could not be read; journeys there are not measured. Review them in Maps.`);
}

function journeyRows<P extends string>(ui: Renderer<P>, parent: HTMLElement, rows: readonly TimedJourney[], units: TravelUnits): void {
	const link = (cell: HTMLElement, text: string, path: string | null) => ui.link(cell, text, path);
	ui.table(parent, ['Journey', 'Distance', 'Transportation', 'Travel time', 'Route', 'Measured on', 'Events'], rows.map((journey): TableCell[] => [
		{ text: '', build: cell => { link(cell, journey.from?.name ?? '—', journey.from?.path ?? null); cell.appendText(' → '); link(cell, journey.to?.name ?? '—', journey.to?.path ?? null); } },
		km(journey.lengthKm),
		transportationCell(journey),
		journeyTime(journey, units),
		{ text: '', build: cell => { const text = cell.createSpan({ text: routeText(journey) }); if (journey.reason) setTooltip(text, journey.reason); } },
		journey.state === 'measured' ? `${mapText(journey)}${journey.maps > 1 ? ` · on ${num(journey.maps)} maps` : ''}` : journey.maps ? `${plural(journey.maps, 'map')} show it` : 'Not on a map',
		{ text: '', build: cell => { link(cell, journey.source.title, journey.source.path); cell.appendText(' → '); link(cell, journey.destination.title, journey.destination.path); } },
	]));
}
