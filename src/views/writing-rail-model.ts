// Geometry and timing decisions for the writing rails, kept free of the DOM so they can be tested and
// reasoned about alone. `writing-rails.ts` measures the owning host and applies the results.

/** Space kept free between an expanded rail and the writable line box. */
export const RAIL_CLEARANCE = 4;
/** Further space a retracted rail needs before it expands again, so a border-line width cannot flicker. */
export const RAIL_REEXPAND_MARGIN = 4;
/** Space kept free above and below a rail inside the host's writing area. */
export const RAIL_EDGE_MARGIN = 4;
/** Continuous hover on a retracted rail's handle before the rail is revealed. */
export const RAIL_REVEAL_DELAY = 500;
/** Grace after the pointer, focus or a menu leaves a revealed rail before it retracts. */
export const RAIL_RETRACT_DELAY = 250;
/** The curved shoulders joining a rail (or its retracted strip) to the edge, room permitting. */
export const RAIL_SHOULDER = 12;
/**
 * The retracted strip's width before any narrowing at minimal margins; it keeps the rail's height. A
 * strip at an edge is as wide as its shoulders, so they do not overhang it; a bridged strip is
 * narrower, since the bridge across the scrollbar gutter carries the shoulders.
 */
export const RAIL_GRIP_WIDTH = RAIL_SHOULDER;
export const RAIL_BRIDGED_GRIP_WIDTH = 6;
/** The handle's target reaches this far past the strip into free margin, never into the line box. */
export const RAIL_HANDLE_REACH = 8;
/** ...and is at least this wide where the margin allows. */
export const RAIL_HANDLE_TARGET_MIN = 18;

/**
 * Whether a rail of `railWidth` belongs expanded beside `free` pixels of margin. It retracts below
 * the rail width plus the clearance (48 px at 44 px), and once retracted expands again only with a
 * further `RAIL_REEXPAND_MARGIN` (52 px). `previous` is null on the host's first layout.
 */
export function railFits(free: number, railWidth: number, previous: boolean | null): boolean {
	const needed = railWidth + RAIL_CLEARANCE;
	return free >= (previous === false ? needed + RAIL_REEXPAND_MARGIN : needed);
}

/** Client-pixel edges, as `getBoundingClientRect` reports them. */
export interface RailEdges { left: number; right: number; top: number; bottom: number }

export interface RailMeasurement {
	host: RailEdges;
	/** The owning scroller's box: the rails sit inside its height, so stack Find and status strips stay clear. */
	scroller: RailEdges;
	/** Where the scroller's client area ends, inside its vertical scrollbar. */
	scrollbarInnerEdge: number;
	/** The scroller's top border width: the scrollbar track starts below it. */
	scrollerBorderTop: number;
	/** The full writable line box; null when the host shows no prose. */
	lines: { left: number; right: number } | null;
}

export interface RailSpace {
	/** Free margin between the host's left edge and the line box. */
	left: number;
	/** Free margin between the line box and the inner edge of the scrollbar. */
	right: number;
	/** Offset of the scrollbar's inner edge from the host's right edge, where the right rail attaches. */
	rightInset: number;
	/** The writing area's top, relative to the host, and its height. */
	areaTop: number;
	areaHeight: number;
	/** Width of the vertical scrollbar gutter between the right rail and the workspace boundary; 0 when there is none. */
	gutter: number;
	/** Top of the scrollbar track, relative to the host. */
	trackTop: number;
}

/** Free space on each side and the vertical writing area, in host coordinates. */
export function railSpace(measure: RailMeasurement): RailSpace {
	const { host, scroller, scrollbarInnerEdge, lines } = measure;
	const top = Math.max(host.top, scroller.top), bottom = Math.min(host.bottom, scroller.bottom);
	const innerRight = Math.min(scrollbarInnerEdge, host.right);
	return {
		left: Math.max(0, (lines ? lines.left : innerRight) - host.left),
		right: Math.max(0, innerRight - (lines ? lines.right : host.left)),
		rightInset: Math.max(0, host.right - innerRight),
		areaTop: top - host.top,
		areaHeight: Math.max(0, bottom - top),
		// The gutter reaches the boundary only when the scroller does.
		gutter: Math.abs(measure.scroller.right - host.right) <= 1 ? Math.max(0, Math.round(host.right - innerRight)) : 0,
		trackTop: scroller.top + measure.scrollerBorderTop - host.top,
	};
}

export interface RailPlacement {
	top: number;
	/** The rail's height: its natural height when that fits, otherwise the area less its margins. */
	height: number;
	scrolls: boolean;
}

/** Centre a rail of `natural` height in the writing area, or fill it and scroll inside when it is too short. */
export function railPlacement(areaTop: number, areaHeight: number, natural: number): RailPlacement {
	const usable = Math.max(0, areaHeight - 2 * RAIL_EDGE_MARGIN);
	if (natural <= usable) return { top: Math.round(areaTop + RAIL_EDGE_MARGIN + (usable - natural) / 2), height: natural, scrolls: false };
	return { top: areaTop + RAIL_EDGE_MARGIN, height: usable, scrolls: true };
}

export interface RailHandleSize { grip: number; target: number }

/**
 * The retracted handle's widths: a strip against the edge (12 px, or 6 px when bridged) at the rail's
 * own top and height, and a target reaching a little past it into free margin; both kept the
 * clearance away from prose.
 */
export function railHandle(free: number, bridged = false): RailHandleSize {
	const room = Math.max(0, Math.floor(free - RAIL_CLEARANCE));
	const grip = Math.max(2, Math.min(bridged ? RAIL_BRIDGED_GRIP_WIDTH : RAIL_GRIP_WIDTH, room));
	return { grip, target: Math.max(grip, Math.min(Math.max(grip + RAIL_HANDLE_REACH, RAIL_HANDLE_TARGET_MIN), room)) };
}

/** Shoulder radii above and below a placed rail: full size where the writing area leaves room, smaller where it does not. */
export function railShoulders(areaTop: number, areaHeight: number, placement: RailPlacement): { top: number; bottom: number } {
	const above = placement.top - areaTop, below = areaTop + areaHeight - placement.top - placement.height;
	return { top: Math.max(0, Math.min(RAIL_SHOULDER, Math.floor(above))), bottom: Math.max(0, Math.min(RAIL_SHOULDER, Math.floor(below))) };
}

/** `pending` until the host's first layout; then whether the rail is shown and why. */
export type RailState = 'pending' | 'expanded' | 'retracted' | 'revealed';

export interface RailClock {
	setTimeout(callback: () => void, delay: number): number;
	clearTimeout(id: number | undefined): void;
}

/**
 * When a rail is shown. It is expanded whenever it fits; otherwise it is retracted behind its handle,
 * revealed after continuous hover or at once on explicit activation, and held open while `held()`
 * reports focus, an open menu or the pointer inside it. A release (pointer, focus or menu leaving)
 * retracts it after the grace delay unless it is held again by then.
 */
export class RailPresence {
	private fits: boolean | null = null;
	private revealed = false;
	private revealTimer: number | undefined;
	private retractTimer: number | undefined;

	constructor(
		private readonly clock: RailClock,
		private readonly held: () => boolean,
		private readonly changed: (state: RailState) => void,
	) {}

	get state(): RailState {
		if (this.fits === null) return 'pending';
		if (this.fits) return 'expanded';
		return this.revealed ? 'revealed' : 'retracted';
	}

	/** A new measurement. Losing the fit while the rail is in use keeps it revealed until released. */
	measure(free: number, railWidth: number): void {
		const before = this.state;
		const fits = railFits(free, railWidth, this.fits);
		if (fits === this.fits) return;
		this.fits = fits;
		this.cancel();
		this.revealed = !fits && before === 'expanded' && this.held();
		this.emit(before);
	}

	/** The pointer entered (`true`) or left the retracted handle. */
	hoverHandle(inside: boolean): void {
		this.clock.clearTimeout(this.revealTimer);
		this.revealTimer = undefined;
		if (inside && this.state === 'retracted') {
			this.revealTimer = this.clock.setTimeout(() => { this.revealTimer = undefined; this.reveal(); }, RAIL_REVEAL_DELAY);
		}
	}

	/** Explicit activation of the handle: reveal now. */
	reveal(): void {
		this.clock.clearTimeout(this.revealTimer);
		this.revealTimer = undefined;
		this.keep();
		if (this.state !== 'retracted') return;
		this.revealed = true;
		this.emit('retracted');
	}

	/** The pointer, focus or a menu returned: cancel a pending retraction. */
	keep(): void {
		this.clock.clearTimeout(this.retractTimer);
		this.retractTimer = undefined;
	}

	/** The pointer, focus or a menu left: retract after the grace delay unless held again. */
	release(): void {
		if (this.state !== 'revealed') return;
		this.keep();
		this.retractTimer = this.clock.setTimeout(() => {
			this.retractTimer = undefined;
			if (this.state !== 'revealed' || this.held()) return;
			this.revealed = false;
			this.emit('revealed');
		}, RAIL_RETRACT_DELAY);
	}

	dispose(): void { this.cancel(); }

	private cancel(): void {
		this.clock.clearTimeout(this.revealTimer);
		this.clock.clearTimeout(this.retractTimer);
		this.revealTimer = this.retractTimer = undefined;
	}

	private emit(before: RailState): void {
		if (this.state !== before) this.changed(this.state);
	}
}
