import type { App } from 'obsidian';

/** Bind only the accepted render. Native textarea resizing changes its inline height. */
export function bindPlotFieldHeights(app: App, container: HTMLElement): (() => void) | undefined {
	const inputs = container.querySelectorAll<HTMLTextAreaElement>('textarea[data-plot-height-key]');
	if (!inputs.length) return;
	const win = container.ownerDocument.defaultView;
	if (!win) return;

	const fields = Array.from(inputs, input => {
		const key = input.dataset.plotHeightKey!;
		const stored: unknown = app.loadLocalStorage(key);
		if (typeof stored === 'number' && Number.isFinite(stored) && stored > 0) input.style.height = `${stored}px`;
		return { input, key, lastHeight: input.style.height };
	});
	const saveChanges = () => {
		for (const field of fields) {
			const height = field.input.style.height;
			if (height === field.lastHeight || !height.endsWith('px')) continue;
			const pixels = Number(height.slice(0, -2));
			if (!Number.isFinite(pixels) || pixels <= 0) continue;
			app.saveLocalStorage(field.key, pixels);
			field.lastHeight = height;
		}
	};
	let timer: number | undefined;
	const observer = new win.MutationObserver(() => {
		win.clearTimeout(timer);
		timer = win.setTimeout(saveChanges, 200);
	});
	for (const { input } of fields) observer.observe(input, { attributes: true, attributeFilter: ['style'] });
	return () => {
		observer.disconnect();
		win.clearTimeout(timer);
		saveChanges();
	};
}
