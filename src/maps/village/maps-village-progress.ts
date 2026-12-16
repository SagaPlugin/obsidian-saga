import { createCityPreparationProgress, paintCityPreparationProgress, type CityPreparationProgress } from '../city/rendering/maps-city-progress';

const NS = 'http://www.w3.org/2000/svg';
/** Fixed rural illustration, independent of generation, saved geometry and RNG.
 * The common progress painter illuminates its bounded groups in work order. */
function villageIllustration(parent: HTMLElement): void {
	const svg = parent.ownerDocument.createElementNS(NS, 'svg');
	svg.setAttribute('viewBox', '0 0 640 370'); svg.setAttribute('class', 'saga-city-loading-art saga-village-loading-art');
	svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false'); parent.appendChild(svg);
	const point = (x: number, y: number, z = 0) => `${(320 + (x - y) * 34).toFixed(2)},${(176 + (x + y) * 17 - z).toFixed(2)}`;
	const path = (holder: SVGElement, cls: string, d: string) => { const el = parent.ownerDocument.createElementNS(NS, 'path'); el.setAttribute('class', cls); el.setAttribute('d', d); holder.appendChild(el); return el; };
	const polygon = (pts: [number, number, number?][]) => `M${pts.map(p => point(p[0], p[1], p[2])).join('L')}Z`;
	let order = 0;
	const group = () => { const g = parent.ownerDocument.createElementNS(NS, 'g'); g.setAttribute('class', 'saga-city-loading-building saga-village-loading-unit'); g.setAttribute('data-city-building', String(order++)); svg.appendChild(g); return g; };
	path(svg, 'saga-city-loading-ground', polygon([[-4.5,-4], [4.5,-4], [4.5,4], [-4.5,4]]));
	let grid = '';
	for (let x = -4.5; x <= 4.5; x += .5) grid += `M${point(x,-4)}L${point(x,4)}`;
	for (let y = -4; y <= 4; y += .5) grid += `M${point(-4.5,y)}L${point(4.5,y)}`;
	path(svg, 'saga-city-loading-grid', grid);
	const fields = [[-4.1,-3.6,2.3,1.7], [-4.1,-1.6,2.5,1.8], [-4.1,.55,2.5,1.5], [-4.1,2.4,2.8,1.25], [-1,2.45,2.5,1.2], [1.85,2.1,2.2,1.5]];
	for (const [x,y,l,w] of fields as [number,number,number,number][]) {
		const g = group(); path(g, 'saga-village-loading-field', polygon([[x,y],[x+l,y],[x+l,y+w],[x,y+w]]));
		let strips = '', hedge = '';
		for (let i = .16; i < w; i += .16) strips += `M${point(x+.08,y+i)}L${point(x+l-.08,y+i)}`;
		for (let i = 0; i < l; i += .19) { const [px,py] = point(x+i,y+w).split(',').map(Number); hedge += `M${px!-2.6},${py!}q0,-4 3,-3q4,-1 4,3`; }
		path(g, 'saga-village-loading-furrow', strips); path(g, 'saga-village-loading-hedge', hedge);
	}
	const green = group(); path(green, 'saga-village-loading-field', polygon([[-.9,-.4],[.05,-1.1],[.9,-.2],[.1,.6]]));
	// A well on the green: no monument or urban tower.
	const well = group(), [wx,wy] = point(0,0).split(',').map(Number);
	path(well, 'saga-city-loading-left', `M${wx!-8},${wy!-6}q8,5 16,0v9q-8,5 -16,0Z`);
	path(well, 'saga-city-loading-roof', `M${wx!-10},${wy!-20}l10,-8 10,8 -10,5Z`);
	path(well, 'saga-village-loading-line', `M${wx!-6},${wy!-6}v-13M${wx!+6},${wy!-6}v-13`);
	const cottages: [number,number,number,number][] = [[-.9,-3,1.3,.9], [1,-3.2,1.4,.85], [2.7,-2.6,1.25,.85], [-1.15,1,1.15,.8], [2.5,.2,1.4,.9], [1.5,-1.7,1,.7]];
	for (const [x,y,l,w] of cottages.sort((a,b) => a[0]+a[1]-b[0]-b[1])) {
		const g = group(), h = 24, rise = 16;
		path(g, 'saga-village-loading-fence', polygon([[x-.25,y-.2],[x+l+.25,y-.2],[x+l+.25,y+w+.4],[x-.25,y+w+.4]]));
		path(g, 'saga-city-loading-left', polygon([[x,y+w],[x+l,y+w],[x+l,y+w,h],[x,y+w,h]]));
		path(g, 'saga-city-loading-right', polygon([[x+l,y],[x+l,y+w],[x+l,y+w,h],[x+l,y+w/2,h+rise],[x+l,y,h]]));
		path(g, 'saga-city-loading-roof', polygon([[x,y+w,h],[x+l,y+w,h],[x+l,y+w/2,h+rise],[x,y+w/2,h+rise]]));
		path(g, 'saga-village-loading-roof-back', polygon([[x,y,h],[x+l,y,h],[x+l,y+w/2,h+rise],[x,y+w/2,h+rise]]));
		let roof = '';
		for (let i = .2; i < l; i += .2) roof += `M${point(x+i,y+w,h)}L${point(x+i,y+w/2,h+rise)}`;
		path(g, 'saga-village-loading-roof-line', roof);
		for (const i of [.22,.7]) path(g, 'saga-village-loading-window', polygon([[x+l*i,y+w,10],[x+l*i+.14,y+w,10],[x+l*i+.14,y+w,17],[x+l*i,y+w,17]]));
		path(g, 'saga-village-loading-line', `M${point(x+l,y+w*.42)}L${point(x+l,y+w*.42,15)}L${point(x+l,y+w*.68,15)}L${point(x+l,y+w*.68)}`);
		path(g, 'saga-city-loading-left', polygon([[x+.23,y+w*.55,h+rise-3],[x+.23,y+w*.55,h+rise+8],[x+.4,y+w*.55,h+rise+8],[x+.4,y+w*.55,h+rise-3]]));
	}
	for (const [x,y] of [[-1.5,-3.7],[3.9,-3.3],[-1.35,.6],[3.9,-.3],[3.9,1.8],[-.6,3.6],[-4,.2],[-4,2.2]]) {
		const g = group(), [px,py] = point(x!,y!).split(',').map(Number);
		path(g, 'saga-village-loading-line', `M${px},${py}v-24m0,15l-6,-5m6,0l6,-6`);
		path(g, 'saga-village-loading-tree', `M${px!-9},${py!-14}c-8,-6 -3,-13 1,-14c-1,-10 12,-13 15,-4c9,2 10,12 5,15c3,10 -14,12 -21,3Z`);
	}
}

export function createVillagePreparationProgress(parent: HTMLElement, progress: CityPreparationProgress): HTMLElement {
	const panel = createCityPreparationProgress(parent, progress, villageIllustration);
	panel.removeAttribute('data-city-preparation-panel'); panel.setAttribute('data-village-preparation-panel', '');
	panel.querySelector('[role="progressbar"]')!.setAttribute('aria-label', 'Village map preparation progress');
	paintVillagePreparationProgress(panel, progress); return panel;
}
export function paintVillagePreparationProgress(panel: HTMLElement, progress: CityPreparationProgress): void {
	paintCityPreparationProgress(panel, { ...progress, illustrationFraction: progress.fraction ?? 0 });
	const stages = progress.stages;
	panel.querySelector<HTMLElement>('.saga-city-loading-count')!.setText(stages ? `${stages.completed} / ${stages.total} stages complete` : 'Reading Village map…');
	panel.querySelector<HTMLElement>('.saga-city-loading-remaining')!.setText(stages ? `${Math.max(0,stages.total-stages.completed)} remaining` : '');
}
