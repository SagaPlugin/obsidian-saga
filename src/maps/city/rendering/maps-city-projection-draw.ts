import { projectionTexture, projectionPaths, type CityProjection } from './maps-city-projection';

const NS = 'http://www.w3.org/2000/svg';
let drawn = 0;
function el(tag: string, parent: Element, attributes: Record<string, string>): SVGElement {
	const e = parent.ownerDocument.createElementNS(NS, tag);
	for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v);
	parent.appendChild(e); return e;
}
/** Shared structure mounting for the native Region and read-only preview. Core tone stays on occupied ground, including holes. */
export function mountProjectionStructure(group: SVGElement, p: CityProjection): SVGElement {
	const paths = projectionPaths(p), built = paths.find(part => part.kind === 'built')?.path ?? '', id = `saga-projection-core-${++drawn}`;
	el('path', el('clipPath', el('defs', group, {}), { id }), { d: built, 'clip-rule': 'evenodd' });
	let fabric: SVGElement | undefined;
	for (const part of paths) {
		if (!fabric && !['municipal', 'built'].includes(part.kind)) fabric = el('g', group, { class: 'saga-map-projection-fabric', 'aria-hidden': 'true' });
		el('path', group, { class: `saga-map-projection-${part.kind}`, d: part.path, 'fill-rule': part.kind === 'core' ? 'nonzero' : 'evenodd', 'vector-effect': 'non-scaling-stroke',
			...(part.kind === 'core' ? { 'clip-path': `url(#${id})` } : {}) });
	}
	return fabric ?? el('g', group, { class: 'saga-map-projection-fabric', 'aria-hidden': 'true' });
}
/** Stored architectural masses, cut back from the actual street and wall courses and clipped to occupied ground. */
export function mountProjectionFabric(group: SVGElement, p: CityProjection, aspect: number, built: string): void {
 const blocks = projectionTexture(p, aspect), footprint = blocks.paths.find(part => part.family === 7)?.path ?? built, id = 'saga-projection-blocks-' + (++drawn), defs = el('defs', group, {});
 el('path', el('clipPath', defs, { id: id + '-clip' }), { d: footprint, 'clip-rule': 'evenodd' });
 let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
 for (const area of p.builtUp) for (const [x, y] of area.outer) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
 const mask = el('mask', defs, { id, maskUnits: 'userSpaceOnUse', x: String(x0), y: String(y0), width: String(Math.max(0, x1 - x0)), height: String(Math.max(0, y1 - y0)), 'mask-type': 'luminance' });
 el('path', mask, { d: footprint, fill: 'white', 'fill-rule': 'evenodd' });
 const structure = projectionPaths(p);
 for (const kind of ['street', 'secondary', 'wall'] as const) {
  const d = structure.find(part => part.kind === kind)?.path;
  if (d) el('path', mask, { d, fill: 'none', stroke: 'black', 'stroke-width': String(blocks.gap * (kind === 'secondary' ? .65 : 1)), 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
 }
 const ground = blocks.paths.find(part => part.family === 7);
 if (ground) el('path', group, { d: ground.path, class: 'saga-map-projection-context-7', 'fill-rule': 'evenodd' });
 el('path', el('clipPath', defs, { id: id + '-context' }), { d: structure.find(part => part.kind === 'municipal')?.path ?? built, 'clip-rule': 'evenodd' });
 const context = el('g', group, { 'clip-path': 'url(#' + id + '-context)' });
 for (const part of blocks.paths.filter(part => part.family === 4 || part.family === 5)) el('path', context, { d: part.path, class: 'saga-map-projection-context-' + part.family, 'fill-rule': 'evenodd' });
 const faces = el('g', group, { 'clip-path': 'url(#' + id + '-clip)', mask: 'url(#' + id + ')' });
 for (const part of blocks.paths.filter(part => part.family < 4)) el('path', faces, { d: part.path, class: 'saga-map-projection-block-' + part.family + '-' + part.tone, 'fill-rule': 'evenodd', 'vector-effect': 'non-scaling-stroke' });
 group.setAttribute('data-urban-clusters', String(blocks.count));
}
