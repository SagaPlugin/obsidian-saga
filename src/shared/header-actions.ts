/** The strip's own padding (it keeps focus outlines whole); losing only that hides no part of a button. */
const STRIP_PADDING = 3;

/**
 * Which ends of the strip hide part of a button. The strip is laid out from the right, so `scrollLeft` is 0 at its
 * right end and negative further left.
 */
export function headerActionsHidden(scrollLeft: number, scrollWidth: number, clientWidth: number): { left: boolean; right: boolean } {
	const right = Math.max(0, -scrollLeft), left = Math.max(0, scrollWidth - clientWidth - right);
	return { left: left > STRIP_PADDING, right: right > STRIP_PADDING };
}

/**
 * The icon buttons of an inspector header (Lore Details, Plot), on the context heading's row above the title. Create
 * it between the heading and the pin, so focus follows what is seen. Returns the row to add buttons to; `bindHeaderActions` keeps its fit cue current once the header is in the panel.
 */
export function createHeaderActions(header: HTMLElement): HTMLElement {
	return header.createDiv('saga-header-actions').createDiv('saga-header-actions-scroll').createDiv('saga-plot-actions');
}

/**
 * Buttons that don't fit fade out behind the context heading with a warning glow (docs/ui.md, "Inspector header
 * actions"). They stay reachable: the strip scrolls with the wheel and follows keyboard focus, without a scrollbar.
 * Returns the release.
 */
export function bindHeaderActions(root: HTMLElement): () => void {
	const strip = root.querySelector<HTMLElement>('.saga-header-actions');
	const scroller = strip?.querySelector<HTMLElement>('.saga-header-actions-scroll');
	const row = scroller?.querySelector<HTMLElement>('.saga-plot-actions');
	const Resize = root.ownerDocument?.defaultView?.ResizeObserver;
	if (!strip || !scroller || !row || !Resize) return () => {};
	const update = () => {
		const hidden = headerActionsHidden(scroller.scrollLeft, scroller.scrollWidth, scroller.clientWidth);
		strip.toggleClass('is-hidden-left', hidden.left);
		strip.toggleClass('is-hidden-right', hidden.right);
	};
	const wheel = (event: WheelEvent) => {
		if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		const before = scroller.scrollLeft;
		scroller.scrollLeft = before - event.deltaY;
		// At either end the wheel scrolls the panel as usual.
		if (scroller.scrollLeft !== before) event.preventDefault();
	};
	scroller.addEventListener('scroll', update);
	scroller.addEventListener('wheel', wheel, { passive: false });
	// The row is observed too: a button can arrive or leave after the header is shown.
	const observer = new Resize(update);
	observer.observe(scroller);
	observer.observe(row);
	return () => {
		observer.disconnect();
		scroller.removeEventListener('scroll', update);
		scroller.removeEventListener('wheel', wheel);
	};
}
