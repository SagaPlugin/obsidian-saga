/** A minimized, hidden or closing window paints no frames; work waiting on one runs after this instead. */
export const WINDOW_FRAME_FALLBACK_MS = 100;

/** The window the writer is using: Obsidian's `activeWindow` (a pop-out included), else this one. */
export function focusedWindow(): Window {
	// `typeof` keeps this safe where Obsidian's global is absent (tests, a browser fixture).
	const active = typeof activeWindow === 'undefined' ? undefined : activeWindow;
	return active && !active.closed ? active : window;
}

/**
 * Run `callback` once on the next animation frame of `win`, or after
 * `WINDOW_FRAME_FALLBACK_MS` on this (the main) window's timer when `win` paints no
 * frame (the main window minimized while the writer works in a pop-out, or a pop-out
 * closing). Without `requestAnimationFrame` it runs on the next task. Returns a cancel
 * function; cancelling after the callback ran does nothing.
 */
export function requestWindowFrame(callback: () => void, win: Window = focusedWindow()): () => void {
	let pending = true;
	let frame: number | undefined;
	let timer: number | undefined;
	const cancel = () => {
		pending = false;
		if (frame !== undefined && !win.closed) win.cancelAnimationFrame(frame);
		if (timer !== undefined) window.clearTimeout(timer);
		frame = timer = undefined;
	};
	const run = () => {
		if (!pending) return;
		cancel();
		callback();
	};
	const canFrame = typeof win.requestAnimationFrame === 'function';
	if (canFrame) frame = win.requestAnimationFrame(run);
	timer = window.setTimeout(run, canFrame ? WINDOW_FRAME_FALLBACK_MS : 0);
	return cancel;
}
