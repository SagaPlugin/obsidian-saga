import { createCityPreparationProgress, paintCityPreparationProgress, type CityPreparationProgress } from '../city/rendering/maps-city-progress';

const NS = 'http://www.w3.org/2000/svg';
/** Fixed decorative terrain, independent of vault geometry, generation and camera scale. */
function terrainIllustration(parent: HTMLElement): void {
	const svg = parent.ownerDocument.createElementNS(NS, 'svg');
	svg.setAttribute('viewBox', '0 0 640 350'); svg.setAttribute('class', 'saga-city-loading-art saga-terrain-loading-art');
	svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false'); parent.appendChild(svg);
	const path = (cls: string, d: string) => { const el = parent.ownerDocument.createElementNS(NS, 'path'); el.setAttribute('class', cls); el.setAttribute('d', d); svg.appendChild(el); return el; };
	const height = (x: number, y: number) => 110 * Math.exp(-((x + 1.7) ** 2 + (y + 1.5) ** 2) * 1.8)
		+ 52 * Math.exp(-((x - 2.1) ** 2 + (y + 1.4) ** 2) * 2.4)
		+ 43 * Math.exp(-((x + 1.7) ** 2 + (y - 2) ** 2) * 2)
		+ 5 * (1 + Math.sin(x * 6 + y * 3)) * Math.exp(-(x * x + y * y) / 16);
	const point = (x: number, y: number, elevated = true) => `${(320 + (x - y) * 34).toFixed(1)},${(190 + (x + y) * 16 - (elevated ? height(x, y) : 0)).toFixed(1)}`;
	path('saga-city-loading-ground', `M${point(-4,-4,false)}L${point(4,-4,false)}L${point(4,4,false)}L${point(-4,4,false)}Z`);
	const peaks = [[-1.7, 2], [2.1, -1.4], [-1.7, -1.5]], highlights = ['', '', ''];
	const highlight = (x: number, y: number, nextX: number, nextY: number) => {
		const index = peaks.findIndex(([px, py]) => Math.hypot((x + nextX) / 2 - px!, (y + nextY) / 2 - py!) < 1.15);
		if (index >= 0) highlights[index] += `M${point(x,y)}L${point(nextX,nextY)}`;
	};
	for (let row = 0; row <= 24; row++) {
		let a = '', b = '';
		for (let col = 0; col <= 48; col++) {
			const x = -4 + row / 3, y = -4 + col / 6;
			a += `${col ? 'L' : 'M'}${point(x,y)}`; b += `${col ? 'L' : 'M'}${point(y,x)}`;
			if (col < 48) { highlight(x, y, x, y + 1 / 6); highlight(y, x, y + 1 / 6, x); }
		}
		path('saga-terrain-loading-contour', a + b);
	}
	highlights.forEach((d, index) => path('saga-terrain-loading-peak', d).setAttribute('data-terrain-peak', String(index)));
}

function progress(completed: number | null, description: string): CityPreparationProgress {
	return { text: 'Preparing terrain', description, fraction: completed === null ? null : completed / 4,
		...(completed === null ? {} : { stages: { completed, total: 4 } }) };
}
export function createTerrainPreparationProgress(parent: HTMLElement): HTMLElement {
	const panel = createCityPreparationProgress(parent, progress(null, 'Finding and reading the saved map'), terrainIllustration);
	panel.removeAttribute('data-city-preparation-panel'); panel.setAttribute('data-terrain-preparation-panel', ''); panel.addClass('saga-terrain-loading-panel');
	panel.querySelector('[role="progressbar"]')!.setAttribute('aria-label', 'Terrain preparation progress');
	paintTerrainPreparationProgress(panel, null, 'Finding and reading the saved map'); return panel;
}
export function paintTerrainPreparationProgress(panel: HTMLElement, completed: number | null, description: string): void {
	paintCityPreparationProgress(panel, progress(completed, description));
	const stage = completed ?? 0;
	const brightness = [stage >= 1 ? .75 : .35, stage >= 2 ? .75 : stage === 1 ? .35 : 0, stage === 4 ? .9 : stage === 3 ? .65 : stage === 2 ? .35 : 0];
	for (const peak of Array.from(panel.querySelectorAll<SVGElement>('[data-terrain-peak]'))) {
		const index = Number(peak.getAttribute('data-terrain-peak'));
		peak.style.setProperty('--saga-terrain-peak', String(brightness[index]));
	}
	panel.classList.toggle('is-complete', completed === 4);
	panel.querySelector<HTMLElement>('.saga-city-loading-count')!.setText(completed === null ? 'Reading map…' : `${completed} / 4 stages complete`);
}
