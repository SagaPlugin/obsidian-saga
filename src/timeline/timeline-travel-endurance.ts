/**
 * How long one journey takes: a pace steps down with the day's distance, travel stops at night and long trips rest.
 * Pure arithmetic in Standard hours and kilometres; nothing here reads notes, maps or calendars.
 * The tables belong to record version 1 and never change: new numbers are a new version.
 */
export type BuiltInMode = 'foot' | 'horse' | 'vehicle';
export interface EnduranceValues { paceMaintained?: number; hoursPerDay?: number; restEvery?: number; }
export type TravelEndurance = 'tireless' | EnduranceValues;
export type TravelChoice =
	| { mode: BuiltInMode; pace: string; endurance?: TravelEndurance }
	| { mode: 'custom'; name: string; speedKmh: number; endurance?: EnduranceValues };

/** Speed, the kilometres of the day until which it holds, and the step's name. */
type Band = readonly [speed: number, until: number, name: string];
export interface PaceDefinition { id: string; label: string; first: readonly Band[]; later?: readonly Band[]; }
export interface ModeDefinition { label: string; hours: number; stretch: number; restEvery: number; defaultPace: string; paces: readonly PaceDefinition[]; }

const END = Infinity;
const HORSE_DAILY: readonly Band[] = [[13, 25, 'Trot'], [8, 60, 'Walk and trot'], [6, END, 'Walk']];
export const TRAVEL_MODES: Readonly<Record<BuiltInMode, ModeDefinition>> = {
	foot: { label: 'By foot', hours: 6, stretch: 1.5, restEvery: 6, defaultPace: 'walk', paces: [
		{ id: 'stroll', label: 'Stroll', first: [[3, END, 'Stroll']] },
		{ id: 'walk', label: 'Walk', first: [[5, END, 'Walk']] },
		{ id: 'brisk', label: 'Brisk walk', first: [[6.5, 20, 'Brisk walk'], [5, END, 'Walk']] },
		{ id: 'run', label: 'Run', first: [[12.6, 20, 'Run'], [9.5, 42, 'Jog'], [5, END, 'Walk']], later: [[9.5, 20, 'Jog'], [5, END, 'Walk']] },
	] },
	horse: { label: 'Horse', hours: 6, stretch: 1.5, restEvery: 6, defaultPace: 'trot', paces: [
		{ id: 'walk', label: 'Walk', first: [[6, END, 'Walk']] },
		{ id: 'trot', label: 'Trot', first: HORSE_DAILY },
		{ id: 'canter', label: 'Canter', first: [[20, 18, 'Canter'], ...HORSE_DAILY], later: HORSE_DAILY },
		{ id: 'gallop', label: 'Gallop', first: [[40, 4, 'Gallop'], [20, 18, 'Canter'], ...HORSE_DAILY], later: HORSE_DAILY },
	] },
	vehicle: { label: 'Vehicle', hours: 8, stretch: 1.25, restEvery: 6, defaultPace: 'average', paces: [
		{ id: 'slow', label: 'Slow', first: [[30, END, 'Slow']] },
		{ id: 'average', label: 'Average', first: [[60, END, 'Average']] },
		{ id: 'fast', label: 'Fast', first: [[100, END, 'Fast']] },
	] },
};
const CUSTOM_STRETCH = 1.25;

export const travelPace = (mode: BuiltInMode, id: string): PaceDefinition | undefined => TRAVEL_MODES[mode].paces.find(pace => pace.id === id);
/** Only a pace with a slower step can take a Pace maintained value. */
export const paceTires = (pace: PaceDefinition): boolean => pace.first.length > 1;

/** One step of a day, with what it consists of (several names only under a Pace maintained override). */
interface Step { speed: number; until: number; parts: readonly (readonly [name: string, share: number])[]; }

function steps(bands: readonly Band[], pace: Band, share: number | undefined): Step[] {
	if (share === undefined) return bands.map(([speed, until, name]) => ({ speed, until, parts: [[name, 1]] }));
	if (share >= 1) return [{ speed: pace[0], until: END, parts: [[pace[2], 1]] }];
	const result: Step[] = [];
	let from = 0, end = 0;
	for (const [speed, until, name] of bands) {
		if (speed < pace[0]) {
			end += (until - from) / (1 - share);
			result.push({ speed: 1 / (share / pace[0] + (1 - share) / speed), until: end, parts: [[pace[2], share], [name, 1 - share]] });
		}
		from = until;
	}
	return result.length ? result : [{ speed: pace[0], until: END, parts: [[pace[2], 1]] }];
}
function movingHours(day: readonly Step[], km: number): number {
	let total = 0, from = 0;
	for (const step of day) {
		total += Math.max(0, Math.min(km, step.until) - from) / step.speed;
		if (km <= step.until) break;
		from = step.until;
	}
	return total;
}
function reach(day: readonly Step[], hours: number): number {
	let total = 0, from = 0;
	for (const step of day) {
		const needed = (step.until - from) / step.speed;
		if (total + needed >= hours) return from + (hours - total) * step.speed;
		total += needed; from = step.until;
	}
	return from;
}
function addKilometres(into: Map<string, number>, day: readonly Step[], km: number, days: number): void {
	let from = 0;
	for (const step of day) {
		const covered = Math.max(0, Math.min(km, step.until) - from);
		if (covered) for (const [name, share] of step.parts) if (share) into.set(name, (into.get(name) ?? 0) + covered * share * days);
		if (km <= step.until) break;
		from = step.until;
	}
}

export interface TravelEstimate {
	/** Setting out to arriving: time on the move, nights and rest days. */
	totalHours: number;
	movingHours: number;
	/** Days on which travel happens, and whether nights separate them. */
	days: number; overnight: boolean;
	restDays: number;
	/** Share of the distance at the chosen pace, 0–1. */
	maintained: number;
	/** Kilometres per step, in the order they are first travelled. */
	breakdown: readonly { name: string; km: number }[];
}

/** `dayHours` is the traveller's day: 24, or the converted calendar's day (see `travelUnits`). Null for an unknown pace. */
export function estimateTravel(choice: TravelChoice, km: number, dayHours = 24): TravelEstimate | null {
	if (!Number.isFinite(km) || km < 0 || !(dayHours > 0)) return null;
	const builtIn = choice.mode === 'custom' ? null : TRAVEL_MODES[choice.mode];
	const pace = choice.mode === 'custom' ? null : travelPace(choice.mode, choice.pace);
	if (choice.mode !== 'custom' && !pace) return null;
	const top: Band = choice.mode === 'custom' ? [choice.speedKmh, END, choice.name] : pace!.first[0]!;
	const values = typeof choice.endurance === 'object' ? choice.endurance : {};
	const steady = choice.endurance === 'tireless' || (!builtIn && values.hoursPerDay === undefined);
	if (steady || km === 0) {
		return { totalHours: km / top[0], movingHours: km / top[0], days: 1, overnight: false, restDays: 0, maintained: 1, breakdown: km ? [{ name: top[2], km }] : [] };
	}
	const share = builtIn && values.paceMaintained !== undefined ? values.paceMaintained / 100 : undefined;
	const first = steps(pace?.first ?? [top], top, share), later = steps(pace?.later ?? pace?.first ?? [top], top, share);
	const hours = Math.min(dayHours, values.hoursPerDay ?? builtIn!.hours * dayHours / 24);
	const longest = Math.min(dayHours, hours * (builtIn?.stretch ?? CUSTOM_STRETCH));
	const restEvery = hours >= dayHours ? 0 : values.restEvery ?? builtIn?.restEvery ?? 0;
	const covered = new Map<string, number>();

	let middle = 0, before = 0, last = km, lastDay = first;
	if (km > reach(first, longest) + 1e-9) {
		const dayOne = reach(first, hours), daily = reach(later, hours);
		middle = Math.max(0, Math.ceil((km - dayOne - reach(later, longest)) / daily - 1e-9));
		before = middle + 1;
		last = Math.max(0, km - dayOne - middle * daily); lastDay = later;
		addKilometres(covered, first, dayOne, 1);
		addKilometres(covered, later, daily, middle);
	}
	addKilometres(covered, lastDay, last, 1);
	const restDays = restEvery ? Math.floor(before / restEvery) : 0, tail = movingHours(lastDay, last);
	return {
		totalHours: (before + restDays) * dayHours + tail,
		movingHours: before * hours + tail,
		days: before + 1, overnight: before > 0 && hours < dayHours, restDays,
		maintained: Math.min(1, (covered.get(top[2]) ?? 0) / km),
		breakdown: [...covered].filter(([, part]) => part > 1e-9).map(([name, part]) => ({ name, km: part })),
	};
}
