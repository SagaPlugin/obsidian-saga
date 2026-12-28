/** Surface textures of Illustrated settlements: small procedural tiles of crisp marks (grain, grass blades, cobbles,
 * flag joints, ashlar, leaves) in translucent dark and light, laid over an ink's own fill so they shade whatever colour it is.
 * A texture is fixed to the ground in metres, fades in with the tile's pixels per metre and is never drawn from afar, so a
 * whole-City view does no texture work. Tiles are seeded, so every leaf draws the same marks; nothing is stored or placed.
 * Owned by one renderer and released with it. An ink names its texture with `--saga-city-texture` and its strength with
 * `--saga-city-texture-alpha` (`styles.css`). */
import '../../../../tools/village-structure-lab/js/textures.js';
const VILLAGE_TEXTURES = ['village-grass', 'village-meadow', 'village-earth', 'village-field', 'village-wood'] as const;
interface VillageTexturePainter { size: number; span: number; fade(k: number): number; paint(ctx: CanvasRenderingContext2D, name: string): void; }
const villageTextures = (window as typeof window & { SagaVillageTextures: VillageTexturePainter }).SagaVillageTextures;
export const CITY_TEXTURES = ['grain', 'speckle', 'grass', 'cobble', 'flag', 'stone', 'leaf', ...VILLAGE_TEXTURES] as const;
export type CityTexture = typeof CITY_TEXTURES[number];
/** The ground each tile covers, metres, and the pixels per metre over which a texture fades in. */
const SPAN: Record<CityTexture, number> = { grain: 6, speckle: 8, grass: 6, cobble: 4, flag: 8, stone: 6, leaf: 4, 'village-grass': villageTextures.span, 'village-meadow': villageTextures.span, 'village-earth': villageTextures.span, 'village-field': villageTextures.span, 'village-wood': villageTextures.span };
export const TEXTURE_FADE = [.9, 2.4] as const;
const SIZE = 128;

/** A deterministic stream for one texture. */
function stream(seed: number): () => number { let s = seed >>> 0; return () => { s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; s ^= s >>> 12; return (s >>> 0) / 4294967296; }; }
/** Draws a texture's marks; every mark wraps across the tile's edges so the repeat shows no seam. */
function paint(c: CanvasRenderingContext2D, name: CityTexture): void {
	if (name.startsWith('village-')) { villageTextures.paint(c, name); return; }
	const r = stream(CITY_TEXTURES.indexOf(name) * 7919 + 17), dark = (a: number) => `rgba(52, 38, 22, ${a})`, light = (a: number) => `rgba(255, 248, 228, ${a})`;
	const wrap = (draw: (dx: number, dy: number) => void) => { for (const dx of [-SIZE, 0, SIZE]) for (const dy of [-SIZE, 0, SIZE]) draw(dx, dy); };
	const dot = (x: number, y: number, rad: number, fill: string) => { c.fillStyle = fill; wrap((dx, dy) => { c.beginPath(); c.arc(x + dx, y + dy, rad, 0, Math.PI * 2); c.fill(); }); };
	const line = (x: number, y: number, ex: number, ey: number, w: number, stroke: string) => { c.strokeStyle = stroke; c.lineWidth = w; wrap((dx, dy) => { c.beginPath(); c.moveTo(x + dx, y + dy); c.lineTo(ex + dx, ey + dy); c.stroke(); }); };
	c.lineCap = 'round';
	if (name === 'grain' || name === 'speckle') {
		const n = name === 'grain' ? 700 : 520, big = name === 'grain' ? .9 : 1.5;
		for (let i = 0; i < n; i++) dot(r() * SIZE, r() * SIZE, .4 + r() * big, r() < .55 ? dark(.18 + r() * .22) : light(.16 + r() * .2));
		if (name === 'speckle') for (let i = 0; i < 14; i++) dot(r() * SIZE, r() * SIZE, 1.6 + r() * 1.4, dark(.16));
	} else if (name === 'grass') {
		for (let i = 0; i < 420; i++) { const x = r() * SIZE, y = r() * SIZE, l = 2.5 + r() * 4.5, a = -Math.PI / 2 + (r() - .5) * .9; line(x, y, x + Math.cos(a) * l, y + Math.sin(a) * l, .8 + r() * .5, r() < .6 ? 'rgba(34, 64, 16, .42)' : 'rgba(232, 246, 180, .34)'); }
	} else if (name === 'cobble') {
		const cell = 10.67; for (let row = 0; row < 12; row++) for (let col = 0; col < 12; col++) { const x = (col + (row % 2) * .5) * cell + (r() - .5) * 1.4, y = row * cell + (r() - .5) * 1.4, rad = cell * (.36 + r() * .08);
			c.strokeStyle = dark(.34); c.lineWidth = 1; wrap((dx, dy) => { c.beginPath(); c.arc(x + dx, y + dy, rad, 0, Math.PI * 2); c.stroke(); }); dot(x - rad * .3, y - rad * .3, rad * .35, light(.22)); }
	} else if (name === 'flag' || name === 'stone') {
		const course = name === 'flag' ? 16 : 12.8, lo = name === 'flag' ? 18 : 16, hi = name === 'flag' ? 34 : 28;
		for (let y = 0; y < SIZE; y += course) { line(0, y, SIZE, y, 1, dark(name === 'flag' ? .3 : .42)); if (name === 'stone') line(0, y + 1.4, SIZE, y + 1.4, 1, light(.3));
			let x = r() * hi; while (x < SIZE + hi) { line(x, y, x, y + course, 1, dark(name === 'flag' ? .28 : .4)); x += lo + r() * (hi - lo); } }
		for (let i = 0; i < 160; i++) dot(r() * SIZE, r() * SIZE, .5 + r() * .7, r() < .5 ? dark(.14) : light(.14));
	} else {
		for (let i = 0; i < 260; i++) dot(r() * SIZE, r() * SIZE, 1.4 + r() * 2.2, r() < .55 ? 'rgba(18, 42, 8, .3)' : 'rgba(214, 238, 150, .26)');
	}
}
export class CityTextures {
	private tiles = new Map<CityTexture, HTMLCanvasElement>();
	private patterns = new WeakMap<CanvasRenderingContext2D, Map<CityTexture, CanvasPattern | null>>();
	/** How strongly a texture shows at `k` pixels per metre: none from afar, full close up. */
	static fade(k: number, name?: CityTexture): number { return name?.startsWith('village-') ? villageTextures.fade(k) : Math.max(0, Math.min(1, (k - TEXTURE_FADE[0]) / (TEXTURE_FADE[1] - TEXTURE_FADE[0]))); }
	/** The texture as a pattern for `ctx`, scaled so one tile covers its span of ground, where the context's units are `unitX` and
	 * `unitY` metres; null where this context cannot draw patterns. */
	pattern(ctx: CanvasRenderingContext2D, name: CityTexture, unitX: number, unitY: number): CanvasPattern | null {
		if (typeof ctx.createPattern !== 'function' || typeof DOMMatrix === 'undefined') return null;
		let held = this.patterns.get(ctx); if (!held) { held = new Map(); this.patterns.set(ctx, held); }
		let pattern = held.get(name);
		if (pattern === undefined) {
			let tile = this.tiles.get(name);
			if (!tile) { const owner = (ctx.canvas as HTMLCanvasElement | undefined)?.ownerDocument; if (!owner) return null; tile = owner.createElement('canvas'); tile.width = tile.height = name.startsWith('village-') ? villageTextures.size : SIZE; const c = tile.getContext('2d', { willReadFrequently: true }); if (!c) return null; paint(c, name); this.tiles.set(name, tile); }
			pattern = ctx.createPattern(tile, 'repeat'); held.set(name, pattern);
		}
		if (pattern) { const s = SPAN[name] / (name.startsWith('village-') ? villageTextures.size : SIZE); pattern.setTransform(new DOMMatrix([s / unitX, 0, 0, s / unitY, 0, 0])); }
		return pattern;
	}
	release(): void { for (const tile of this.tiles.values()) { tile.width = 0; tile.height = 0; } this.tiles.clear(); this.patterns = new WeakMap(); }
}
/** A stylesheet's texture name for an ink, or null. */
export function textureOf(value: string | undefined): CityTexture | null { const v = (value ?? '').trim(); return (CITY_TEXTURES as readonly string[]).includes(v) ? v as CityTexture : null; }
