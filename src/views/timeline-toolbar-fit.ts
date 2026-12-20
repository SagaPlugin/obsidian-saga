/** Toolbar steps from roomy to wrapped; each keeps the one before it. Only the last one gives up the single row. */
const STEPS = ['is-compact', 'is-tight', 'is-crowded'] as const;

/**
 * Keeps the top toolbar row of the Timeline and the Knowledge timeline on one line. The search field gives way first
 * (styles.css); when the row still overflows, the controls tighten step by step, and the row wraps only after the last
 * step fails. Measured rather than set at fixed widths, so it holds at any text size and with any choice shown.
 */
export class TimelineToolbarFit {
	/** The widest Timeline at which each step (0 = roomy) was seen to overflow with the present content. */
	private failed: number[] = [];

	constructor(private readonly root: HTMLElement, private readonly rows: readonly HTMLElement[]) {}

	/** `contentChanged`: a control's text changed, so what overflowed before may fit now. */
	update(contentChanged = false): void {
		const width = this.root.clientWidth;
		if (!width) return;
		if (contentChanged) this.failed = [];
		for (let step = 0; step <= STEPS.length; step++) {
			if ((this.failed[step] ?? 0) >= width) continue;
			STEPS.forEach((cls, index) => this.root.toggleClass(cls, index < step));
			if (step === STEPS.length || !this.rows.some(row => row.scrollWidth > row.clientWidth + 1)) return;
			this.failed[step] = width;
		}
	}
}
