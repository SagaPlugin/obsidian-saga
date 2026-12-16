import type { MapGenerationProgress } from '../../generation/maps-generation-progress';
import type { CityFabricProgress } from './maps-city-fabric';

export interface CityPreparationProgress extends MapGenerationProgress {
	stages?: { completed: number; total: number };
	batches?: CityFabricProgress;
	/** Display preparation waits for real building totals before illuminating the city. */
	illustrationFraction?: number;
}
const NS = 'http://www.w3.org/2000/svg';
/** A bounded decorative drawing, built once per loading panel. It never reads or renders map geometry. */
function cityIllustration(parent: HTMLElement): void {
	const svg = parent.ownerDocument.createElementNS(NS, 'svg');
	svg.setAttribute('viewBox', '0 0 640 360'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false'); svg.setAttribute('class', 'saga-city-loading-art'); parent.appendChild(svg);
	const shape = (tag: 'path' | 'g', cls: string, d = '', holder: SVGElement = svg) => {
		const el = parent.ownerDocument.createElementNS(NS, tag); el.setAttribute('class', cls); if (d) el.setAttribute('d', d); holder.appendChild(el); return el;
	};
	const point = (x: number, y: number) => `${320 + (x - y) * 25},${190 + (x + y) * 12.5}`;
	shape('path', 'saga-city-loading-ground', `M${point(-5,-5)}L${point(5,-5)}L${point(5,5)}L${point(-5,5)}Z`);
	let grid = '', streets = '';
	for (let i = -5; i <= 5; i++) grid += `M${point(i,-5)}L${point(i,5)}M${point(-5,i)}L${point(5,i)}`;
	for (const i of [-3, 1, 3]) streets += `M${point(i,-5)}L${point(i,5)}M${point(-5,i)}L${point(5,i)}`;
	shape('path', 'saga-city-loading-grid', grid); shape('path', 'saga-city-loading-streets', streets);
	const lots: [number, number, number][] = [];
	for (let x = -4; x <= 4; x += 2) for (let y = -4; y <= 4; y += 2) lots.push([x, y, 10 + ((x + 4) * 3 + (y + 4) * 7) % 18]);
	lots.push([-1,-2,52],[0,-1,65],[1,0,116],[2,-1,42],[-2,1,60],[0,1,78],[2,1,72],[-1,2,32],[1,2,44],[3,2,28],[2,3,20]);
	// Rear buildings mount first; illumination order spreads from the centre to the outskirts.
	const rank = [...lots].sort((a,b) => Math.hypot(a[0],a[1])-Math.hypot(b[0],b[1]));
	for (const lot of lots.sort((a,b) => a[0]+a[1]-b[0]-b[1])) {
		const [x,y,h] = lot, cx = 320+(x-y)*25, cy = 190+(x+y)*12.5, w = h > 40 ? 17 : 12, d = w/2;
		const group = shape('g', 'saga-city-loading-building'); group.setAttribute('data-city-building', String(rank.indexOf(lot)));
		shape('path', 'saga-city-loading-left', `M${cx-w},${cy-h}L${cx},${cy-h+d}V${cy+d}L${cx-w},${cy}Z`, group);
		shape('path', 'saga-city-loading-right', `M${cx},${cy-h+d}L${cx+w},${cy-h}V${cy}L${cx},${cy+d}Z`, group);
		shape('path', 'saga-city-loading-roof', `M${cx},${cy-h-d}L${cx+w},${cy-h}L${cx},${cy-h+d}L${cx-w},${cy-h}Z`, group);
	}
}

/** One panel/one progressbar. Updates only text, segment fills and a fixed number of SVG classes. */
export function createCityPreparationProgress(parent: HTMLElement, progress: CityPreparationProgress, illustration: (parent: HTMLElement) => void = cityIllustration): HTMLElement {
	const panel = parent.createDiv({ cls: 'saga-city-loading-panel', attr: { 'data-city-preparation-panel': '' } });
	illustration(panel);
	panel.createEl('h2', { cls: 'saga-city-loading-title' });
	panel.createDiv({ cls: 'saga-city-loading-description' });
	const summary = panel.createDiv('saga-city-loading-summary');
	summary.createSpan({ cls: 'saga-city-loading-count', attr: { role: 'status' } }); summary.createSpan('saga-city-loading-stage');
	const track = panel.createDiv({ cls: 'saga-city-loading-track', attr: { role: 'progressbar', 'aria-label': 'City map preparation progress', 'aria-valuemin': '0', 'aria-valuemax': '100' } });
	for (let i = 0; i < 8; i++) track.createSpan('saga-city-loading-segment').createSpan('saga-city-loading-fill');
	panel.createDiv('saga-city-loading-remaining');
	paintCityPreparationProgress(panel, progress); return panel;
}
export function paintCityPreparationProgress(panel: HTMLElement, progress: CityPreparationProgress): void {
	const { batches, stages } = progress, fraction = progress.fraction === null ? null : Math.max(0,Math.min(1,progress.fraction));
	panel.querySelector<HTMLElement>('.saga-city-loading-title')!.setText(progress.text.replace(/…$/u,''));
	panel.querySelector<HTMLElement>('.saga-city-loading-description')!.setText(progress.description);
	panel.querySelector<HTMLElement>('.saga-city-loading-count')!.setText(batches ? `${batches.completed.toLocaleString()} / ${batches.total.toLocaleString()} batches` : '');
	panel.querySelector<HTMLElement>('.saga-city-loading-remaining')!.setText(batches ? `${Math.max(0,batches.total-batches.completed).toLocaleString()} remaining` : '');
	panel.querySelector<HTMLElement>('.saga-city-loading-stage')!.setText(stages?.total ? `Stage ${Math.min(stages.total,stages.completed+1)} of ${stages.total}` : '');
	const track = panel.querySelector<HTMLElement>('.saga-city-loading-track')!, count = stages?.total ? Math.max(1,Math.min(16,stages.total)) : 8;
	while (track.children.length > count) track.children[track.children.length-1]!.remove();
	while (track.children.length < count) track.createSpan('saga-city-loading-segment').createSpan('saga-city-loading-fill');
	track.setAttribute('aria-valuetext', `${progress.text}. ${batches ? `${batches.completed} of ${batches.total} batches complete; ${batches.total-batches.completed} remaining. ` : ''}${stages ? `${stages.completed} of ${stages.total} stages complete.` : progress.description}`);
	if (fraction === null) track.removeAttribute('aria-valuenow'); else track.setAttribute('aria-valuenow', String(fraction*100));
	Array.from(track.children).forEach((el,i) => {
		const fill = fraction === null ? 0 : Math.max(0,Math.min(1,fraction*count-i));
		(el as HTMLElement).setCssProps({ '--saga-city-segment': `${fill*100}%` }); el.classList.toggle('is-current', fraction === null ? i === 0 : fill > 0 && fill < 1);
	});
	track.classList.toggle('is-indeterminate', fraction === null);
	const buildings = panel.querySelectorAll<SVGElement>('[data-city-building]'), lit = Math.floor((progress.illustrationFraction??(batches?.total ? batches.completed/batches.total : fraction??0))*buildings.length);
	for (const building of Array.from(buildings)) { const i = Number(building.getAttribute('data-city-building')); building.classList.toggle('is-lit', i < lit); building.classList.toggle('is-current', i === lit); }
}
