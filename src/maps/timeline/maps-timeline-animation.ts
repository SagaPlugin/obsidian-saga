import { estimateTravel, travelPace, type TravelChoice } from '../../timeline/timeline-travel-endurance';
/** Small native motion-path glyphs. Route geometry/chronology remain owned by the caller. */
const NS = 'http://www.w3.org/2000/svg';
export const TRAVEL_MARKERS = 8;
const LIFT = -23.4; // 65% of the original 36 screen-pixel lift.
export interface TravelMarker { key: string; node: SVGGElement; glyph: SVGGElement; echo: number; replay: SVGPathElement; }
export function createTravelMarkers(parent: SVGElement, key: string, color: string, extent: { widthKm: number; heightKm: number }, id: string): TravelMarker[] {
	const doc = parent.ownerDocument;
	const make = <K extends keyof SVGElementTagNameMap>(tag: K, host: SVGElement, attrs: Record<string, string>) => {
		const node = doc.createElementNS(NS, tag); for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value); host.appendChild(node); return node;
	};
	const group = make('g', parent, { class: 'saga-maps-travel-motion', transform: `scale(${1 / extent.widthKm} ${1 / extent.heightKm})`, 'data-travel-character': key, 'aria-hidden': 'true' });
	group.style.setProperty('--saga-travel-color', color);
	const defs = make('defs', group, {}), gradient = make('radialGradient', defs, { id });
	for (const [offset, opacity] of [['0', '.95'], ['.3', '.75'], ['.6', '.28'], ['1', '0']]) make('stop', gradient, { offset: offset!, 'stop-color': 'var(--saga-travel-color)', 'stop-opacity': opacity! });
	const replay = make('path', group, { class: 'saga-maps-travel-replay', 'vector-effect': 'non-scaling-stroke' });
	return Array.from({ length: TRAVEL_MARKERS }, (_, echo) => {
		const node = make('g', group, { class: 'saga-maps-travel-marker', 'data-travel-echo': String(echo) });
		const glyph = make('g', node, { class: 'saga-maps-travel-glyph' }), size = 1 - echo * .065;
		make('line', glyph, { class: 'saga-maps-travel-tether', x1: '0', y1: '0', x2: '0', y2: String(LIFT) });
		make('circle', glyph, { class: 'saga-maps-travel-foot', cx: '0', cy: '0', r: '2.2' });
		make('circle', glyph, { class: 'saga-maps-travel-glow', cx: '0', cy: String(LIFT), r: String(18 * size), fill: `url(#${id})` });
		make('circle', glyph, { class: 'saga-maps-travel-orb', cx: '0', cy: String(LIFT), r: String(5.5 * size) });
		return { key, node, glyph, echo, replay };
	}).reverse(); // Faint echoes paint below the leading orb and its tether.
}
export function resizeTravelMarkers(markers: readonly TravelMarker[], extent: { widthKm: number; heightKm: number }, matrix: DOMMatrix | null): void {
	const x = Math.max(.00001, matrix ? Math.hypot(matrix.a, matrix.b) / extent.widthKm : 500 / extent.heightKm);
	const y = Math.max(.00001, matrix ? Math.hypot(matrix.c, matrix.d) / extent.heightKm : x);
	const transform = `scale(${1 / x} ${1 / y})`;
	for (const marker of markers) if (marker.glyph.getAttribute('transform') !== transform) marker.glyph.setAttribute('transform', transform);
}
export function travelMarkerFrames(echo: number): Keyframe[] {
	const opacity = Math.pow(.7, echo);
	return [{ offsetDistance: '0%', opacity: 0, offset: 0 }, { offsetDistance: '4%', opacity, offset: .04 },
		{ offsetDistance: '88%', opacity, offset: .88 }, { offsetDistance: '100%', opacity: 0, offset: 1 }];
}

/** One journey of a joined course part: its length on the drawn plane, and its playback time in milliseconds. */
export interface TravelLeg { span: number; ms: number; }
/** `raw` is the legs' summed time before the minimum; `duration` and `lag` are for the scale it was asked at. */
export interface TravelTiming { raw: number; duration: number; lag: number; frames: (echo: number) => Keyframe[]; }

/** Playback is proportional to the shown travel time, on one scale per map: walking across the map's whole frame width
 * (By foot, Walk, Realistic) plays in this time. Routes rarely span the frame, so it is long (owner-tuned from 20 s). */
export const TRAVEL_CROSSING_MS = 57000;
/** The shortest playback of one continuous course part, so a short journey stays visible. */
export const TRAVEL_MIN_MS = 1000;
/** The walking reference of the scale, and the speed of a drawn-only fallback. */
export const TRAVEL_WALK: TravelChoice = { mode: 'foot', pace: 'walk' };
const WALK_KMH = 5;
/** How a journey without transportation is timed: walking in a City or Village, riding at a trot on larger maps. */
export const travelPlaybackDefault = (settlement: boolean): TravelChoice => settlement ? TRAVEL_WALK : { mode: 'horse', pace: 'trot' };

/**
 * Milliseconds of playback per hour of shown travel time on a map `widthKm` wide, in the traveller's `dayHours` day.
 * Null without a usable width (an uncalibrated image map).
 */
export function travelPlaybackRate(widthKm: number | null, dayHours: number): number | null {
	if (widthKm === null || !Number.isFinite(widthKm) || widthKm <= 0) return null;
	const hours = estimateTravel(TRAVEL_WALK, widthKm, dayHours)?.totalHours;
	return hours && Number.isFinite(hours) && hours > 0 ? TRAVEL_CROSSING_MS / hours : null;
}
/**
 * The Atlas follows the zoom: its courses are timed for a map `referenceKm` wide, and playback runs at this factor for
 * the real width in view, so walking across the view takes TRAVEL_CROSSING_MS as on a generated map of that size.
 * 1 without a usable view.
 */
export function travelPlaybackScale(viewKm: number | null, referenceKm: number, dayHours: number): number {
	const view = travelPlaybackRate(viewKm, dayHours), reference = travelPlaybackRate(referenceKm, dayHours);
	return view !== null && reference !== null ? view / reference : 1;
}
/** A part's duration and echo lag at a playback scale: its time scaled, at least TRAVEL_MIN_MS. */
export function travelDuration(raw: number, scale = 1): { duration: number; lag: number } {
	const duration = Math.max(TRAVEL_MIN_MS, raw * scale);
	return { duration, lag: Math.min(180, duration / 20) };
}
/**
 * Playback of a journey without a distance: its drawn share of the map's width, at the choice's own speed relative to a
 * walk, so walking across still takes TRAVEL_CROSSING_MS. Endurance needs a distance and is not applied.
 */
export function travelDrawnMs(choice: TravelChoice, share: number): number {
	const speed = choice.mode === 'custom' ? choice.speedKmh : travelPace(choice.mode, choice.pace)?.first[0]?.[0];
	return TRAVEL_CROSSING_MS * Math.max(0, share) * WALK_KMH / (speed && Number.isFinite(speed) && speed > 0 ? speed : WALK_KMH);
}

/**
 * Timing of one joined course part from its legs, in path order with spans on the drawn plane. Its duration is the sum
 * of the legs' times, at least TRAVEL_MIN_MS (a shorter part is stretched evenly). The echo lag is R6's
 * `min(180, duration / 20)`. With one speed the keyframes are R6's own; with legs at different speeds, opacity stays on
 * time and position follows each leg's share of the time.
 */
export function travelTiming(legs: readonly TravelLeg[], original: (echo: number) => Keyframe[], scale = 1): TravelTiming {
	const merged: TravelLeg[] = [];
	for (const leg of legs) {
		if (!(leg.span > 0) || !(leg.ms >= 0) || !Number.isFinite(leg.ms)) continue;
		const previous = merged[merged.length - 1];
		if (previous && Math.abs(previous.ms * leg.span - leg.ms * previous.span) <= 1e-9 * previous.ms * leg.span) { previous.span += leg.span; previous.ms += leg.ms; }
		else merged.push({ ...leg });
	}
	const raw = merged.reduce((sum, leg) => sum + leg.ms, 0), { duration, lag } = travelDuration(raw, scale);
	if (merged.length < 2 || !(raw > 0)) return { raw, duration, lag, frames: original };
	// The boundaries are computed once per part; each echo only adds its own fades, in time order.
	const span = merged.reduce((sum, leg) => sum + leg.span, 0), boundaries: { offset: number; offsetDistance: string }[] = [];
	let distance = 0, time = 0;
	for (let i = 0; i < merged.length - 1; i++) {
		distance += merged[i]!.span; time += merged[i]!.ms;
		boundaries.push({ offset: time / raw, offsetDistance: `${100 * distance / span}%` });
	}
	return { raw, duration, lag, frames: echo => {
		const [start, fadeIn, fadeOut, end] = original(echo) as [Keyframe, Keyframe, Keyframe, Keyframe];
		const fades: Keyframe[] = [{ offset: fadeIn.offset, opacity: fadeIn.opacity }, { offset: fadeOut.offset, opacity: fadeOut.opacity }];
		const result: Keyframe[] = [start];
		let next = 0;
		for (const boundary of boundaries) {
			while (next < fades.length && fades[next]!.offset! <= boundary.offset) result.push(fades[next++]!);
			result.push({ ...boundary });
		}
		while (next < fades.length) result.push(fades[next++]!);
		result.push(end);
		return result;
	} };
}

/** Same linear envelope as the native keyframes, sampled from their own clock. */
export function travelOpacity(progress: number | null, echo: number, reduced = false): number {
	if (progress === null) return 0;
	if (reduced) return .6 * (progress < .5 ? progress * 2 : (1 - progress) * 2);
	return Math.pow(.7, echo) * (progress < .04 ? progress / .04 : progress > .88 ? (1 - progress) / .12 : 1);
}

function writeTravelOpacity(target: SVGElement, opacity: string): void {
	if (target.style.opacity !== opacity) target.style.opacity = opacity;
}

/** One leaf-owned sampler; never puts opacity on a compositor animation track.
 * Normalized landscape SVGs can otherwise acquire enormous obsolete Chromium tilings.
 * Native effects still own motion, delays, iteration progress and completion.
 */
export class TravelOpacityPlayback {
	private tracks = new Map<Animation, { target: SVGElement; document: Document; echo: number; reduced: boolean }>();
	private frame: number | null = null;
	private view: Window | null = null;
	private epoch = 0;
	constructor(private invalidated: () => void) {}
	add(animation: Animation, target: SVGElement, echo: number, reduced: boolean): void {
		this.view ??= target.ownerDocument.defaultView;
		this.tracks.set(animation, { target, document: target.ownerDocument, echo, reduced });
		writeTravelOpacity(target, '0');
		this.schedule();
	}
	remove(animation: Animation): void {
		const track = this.tracks.get(animation);
		if (track) writeTravelOpacity(track.target, '');
		this.tracks.delete(animation);
		if (!this.tracks.size) this.clear();
	}
	clear(): void {
		this.epoch++;
		if (this.frame !== null) this.view?.cancelAnimationFrame(this.frame);
		this.frame = null;
		for (const { target } of this.tracks.values()) writeTravelOpacity(target, '');
		this.tracks.clear(); this.view = null;
	}
	private schedule(): void {
		if (this.frame !== null || !this.tracks.size || !this.view?.requestAnimationFrame) return;
		const epoch = this.epoch;
		this.frame = this.view.requestAnimationFrame(() => {
			if (epoch !== this.epoch) return;
			this.frame = null;
			for (const [animation, { target, document, echo, reduced }] of this.tracks) {
				if (target.ownerDocument !== document || document.hidden || !target.isConnected) {
					this.clear(); this.invalidated(); return;
				}
				const opacity = String(travelOpacity(animation.effect?.getComputedTiming().progress ?? null, echo, reduced));
				writeTravelOpacity(target, opacity);
			}
			this.schedule();
		});
	}
}
