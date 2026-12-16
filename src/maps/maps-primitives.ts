import type { MapPoint } from './maps-model';

/** Kept byte-for-byte compatible with the accepted Region v1 seed stream. */
export function hash(value: string): number { let result = 2166136261; for (let i = 0; i < value.length; i++) result = Math.imul(result ^ value.charCodeAt(i), 16777619); return result >>> 0; }
export function random(seed: string): () => number {
	let state = hash(seed); return () => { state += 0x6D2B79F5; let n = Math.imul(state ^ state >>> 15, 1 | state); n ^= n + Math.imul(n ^ n >>> 7, 61 | n); return ((n ^ n >>> 14) >>> 0) / 4294967296; };
}
export function square(x: number, y: number, size: number): MapPoint[] { return [[x, y], [x + size, y], [x + size, y + size], [x, y + size]]; }
export function cellPoint(index: number, cells: number): MapPoint { return [(index % cells + .5) / cells, (Math.floor(index / cells) + .5) / cells]; }
export function neighbours(index: number, cells: number): number[] {
	const x = index % cells, y = Math.floor(index / cells);
	return [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].filter(([nx, ny]) => nx! >= 0 && ny! >= 0 && nx! < cells && ny! < cells).map(([nx, ny]) => ny! * cells + nx!);
}

type Entry = [number, number, number];
const before = (x: Entry, y: Entry) => x[0] < y[0] || x[0] === y[0] && (x[1] < y[1] || x[1] === y[1] && x[2] < y[2]);
/** A binary heap ordered by cost, then by its two indexes, so equal costs are taken in one fixed order. */
export class Heap {
	private items: Entry[] = [];
	push(cost: number, a: number, b = 0): void {
		const items = this.items; let i = items.length; items.push([cost, a, b]);
		while (i > 0) { const up = (i - 1) >> 1; if (!before(items[i]!, items[up]!)) break; const held = items[i]!; items[i] = items[up]!; items[up] = held; i = up; }
	}
	pop(): Entry | undefined {
		const items = this.items, top = items[0], last = items.pop(); if (!items.length || !last) return top;
		items[0] = last;
		for (let i = 0; ;) { const left = i * 2 + 1, right = left + 1; let least = i;
			if (left < items.length && before(items[left]!, items[least]!)) least = left; if (right < items.length && before(items[right]!, items[least]!)) least = right;
			if (least === i) break; const held = items[i]!; items[i] = items[least]!; items[least] = held; i = least; }
		return top;
	}
}
