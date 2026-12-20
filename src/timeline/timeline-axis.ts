import type { CalendarScale } from './calendar/calendar-conversion';
import { calendarAverageTicks } from './calendar/calendar-arithmetic';

/**
 * World time's axis with long empty stretches shortened (owner decision: automatic, with a visible break naming the time
 * skipped, and a switch back to true scale). Shared by the Timeline and the Knowledge timeline. Dates, order and stored
 * data never change: a break only maps its stretch of time to a fixed width in px, at every zoom. Without breaks every
 * method is the plain linear scale.
 */

/** A stretch of time drawn shortened, in the axis's own units (days, or a display calendar's smallest units). */
export interface TimelineBreak { readonly from: number; readonly to: number }

/** A break's width on screen; less when many would take too much of a narrow Timeline. */
export const TIMELINE_BREAK_WIDTH = 104;
const BREAK_SHARE = 0.35;

/** A gap is long once it outlasts this many times all the shorter gaps together… */
const LONG_FACTOR = 3;
/** …and at true scale would leave the events it squeezes less room than this each, on a Timeline this wide. */
const CROWDED_PX = 80;
const NOMINAL_WIDTH = 1000;

/**
 * The stretches to shorten between the given positions (moments, and the two ends of durations). Measured by what the
 * gaps do to one another, not by a fixed length, so it suits a story of days and one of centuries: the shortest gap that
 * dwarfs all the shorter ones is long, as is every longer one, provided they are no more numerous than the rest (an
 * evenly sparse history has no outliers). A little of each stretch stays at true scale beside the events.
 */
export function timelineBreaks(positions: readonly number[]): TimelineBreak[] {
	// Events within one unit are one point: how a busy day spreads says nothing about the timeline's length.
	const points = [...new Set(positions.filter(Number.isFinite).map(Math.floor))].sort((left, right) => left - right);
	const gaps = points.slice(1).map((point, index) => ({ from: points[index]!, to: point, length: point - points[index]! }));
	const ordered = gaps.map(gap => gap.length).sort((left, right) => left - right);
	const total = ordered.reduce((sum, length) => sum + length, 0);
	let shorter = 0;
	for (let index = 0; index < ordered.length; index++) {
		const length = ordered[index]!, longer = ordered.length - index;
		if (index && longer <= index && length > LONG_FACTOR * shorter && shorter / total * NOMINAL_WIDTH / index < CROWDED_PX) {
			const margin = Math.max(0.5, shorter * 0.04);
			return gaps.filter(gap => gap.length >= length).map(gap => ({ from: gap.from + 1 + margin, to: gap.to - margin })).filter(gap => gap.to > gap.from);
		}
		shorter += length;
	}
	return [];
}

export class TimelineAxis {
	/** Each break's width in px. */
	readonly gap: number;

	/** `width` is the px the axis is drawn over: many breaks share a part of it at most. */
	constructor(readonly breaks: readonly TimelineBreak[], width: number) {
		this.gap = breaks.length ? Math.min(TIMELINE_BREAK_WIDTH, width * BREAK_SHARE / breaks.length) : 0;
	}

	/** Px from one position to another (negative when it lies before). */
	distance(from: number, to: number, scale: number): number {
		return this.breaks.length ? this.x(to, scale) - this.x(from, scale) : (to - from) * scale;
	}

	/** The position `px` away from another. */
	offset(from: number, px: number, scale: number): number {
		return this.breaks.length ? this.at(this.x(from, scale) + px, scale) : from + px / scale;
	}

	/** Time between two positions that is drawn at true scale. */
	length(from: number, to: number): number {
		let length = to - from;
		for (const { from: start, to: end } of this.breaks) length -= Math.max(0, Math.min(to, end) - Math.max(from, start));
		return length;
	}

	/** The scale at which the stretch takes exactly `px`. */
	fit(from: number, to: number, px: number): number {
		const inside = this.breaks.reduce((share, { from: start, to: end }) => share + Math.max(0, Math.min(to, end) - Math.max(from, start)) / (end - start), 0);
		return Math.max(px - inside * this.gap, 1) / Math.max(this.length(from, to), 1e-9);
	}

	/** The parts of a stretch drawn at true scale, for ticks. */
	segments(from: number, to: number): { from: number; to: number }[] {
		const parts: { from: number; to: number }[] = [];
		let start = from;
		for (const gap of this.breaks) {
			if (gap.to <= start || gap.from >= to) continue;
			if (gap.from > start) parts.push({ from: start, to: gap.from });
			start = gap.to;
		}
		if (start < to) parts.push({ from: start, to });
		return parts;
	}

	/**
	 * Ticks for a stretch, from a generator for plain time: only where the axis runs at true scale, and at least one beside
	 * a lone event, so its date can be read. `points` are the ordered positions; `closest` a scale that ticks single units.
	 */
	ticks<T extends { value: number; minor?: boolean }>(from: number, to: number, scale: number, plain: (from: number, to: number, scale: number) => T[], points: readonly number[], closest: number): T[] {
		if (!this.breaks.length) return plain(from, to, scale);
		return this.segments(from, to).flatMap(part => {
			const ticks = plain(part.from, part.to, scale);
			const point = ticks.some(tick => !tick.minor) ? undefined : points.find(value => value >= part.from && value <= part.to);
			if (point === undefined) return ticks;
			const unit = Math.floor(point);
			return [...plain(unit, unit + 1, closest).filter(tick => !tick.minor && tick.value === unit), ...ticks];
		});
	}

	private x(value: number, scale: number): number {
		let x = value * scale;
		for (const { from, to } of this.breaks) {
			if (value <= from) break;
			const share = Math.min(1, (value - from) / (to - from));
			x -= share * ((to - from) * scale - this.gap);
		}
		return x;
	}

	private at(x: number, scale: number): number {
		let skipped = 0;
		for (const { from, to } of this.breaks) {
			const start = from * scale - skipped;
			if (x <= start) break;
			if (x < start + this.gap) return from + (x - start) / this.gap * (to - from);
			skipped += (to - from) * scale - this.gap;
		}
		return (x + skipped) / scale;
	}
}

const plural = (count: number, name: string) => `${count.toLocaleString()} ${count === 1 || /s$/iu.test(name) ? name : `${name}s`}`;

/** The time a break skips, in the largest unit it holds at least two of: `12 years`, `11 months`, or a calendar's own divisions. */
export function timelineBreakLabel(length: number, scale: CalendarScale | null = null): string {
	const calendar = scale?.calendar;
	const units: readonly (readonly [string, number])[] = calendar
		? calendarAverageTicks(calendar).map((ticks, level) => [calendar.levels[level]!.name, ticks / calendar.ticksPerBase] as const)
		: [['year', 365.2425], ['month', 365.2425 / 12], ['day', 1]];
	const [name, size] = units.find(([, unit]) => Math.round(length / unit) >= 2) ?? units[units.length - 1]!;
	return plural(Math.max(1, Math.round(length / size)), name);
}
