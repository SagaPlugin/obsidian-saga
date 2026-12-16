import { TFile, type App } from 'obsidian';
import { followedPlacement, readSagaCanvasMetadata, type CanvasSide, type PlanningCanvasObject, type PlanningCanvasSnapshot, type SagaCanvasMetadata } from './planning-canvas-adapter';
import type { PlanningGeometryChange } from './planning-layout';
import type { ConnectedTextAddition } from './planning-connected-text';
import { PLANNING_COLORS } from './planning-colors';

type CanvasData = { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[]; [key: string]: unknown };

/** Closed registered Canvas fallback. Mutations commit together through one CAS write. */
export class PlanningCanvasFile {
	private base: string | null = null;
	private data: CanvasData | null = null;
	private dirty = false;
	constructor(private app: App, private path: string, private projectId: string) {}
	private file(): TFile {
		const file = this.app.vault.getAbstractFileByPath(this.path);
		if (!(file instanceof TFile) || file.extension !== 'canvas') throw new Error('The primary Planning Canvas is unavailable.');
		return file;
	}
	private parse(raw: string): CanvasData {
		let value: unknown;
		try { value = JSON.parse(raw); } catch { throw new Error('The primary Planning Canvas has invalid JSON.'); }
		if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The primary Planning Canvas has invalid data.');
		const data = value as CanvasData;
		if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)
			|| [...data.nodes, ...data.edges].some(item => !item || typeof item !== 'object' || Array.isArray(item)))
			throw new Error('The primary Planning Canvas has invalid nodes.');
		const ids = new Set<string>();
		for (const item of [...data.nodes, ...data.edges]) {
			if (typeof item.id !== 'string' || !item.id || ids.has(item.id))
				throw new Error('The primary Planning Canvas has missing or duplicate object IDs; native content was left unchanged.');
			ids.add(item.id);
		}
		return data;
	}
	private async current(): Promise<CanvasData> {
		if (!this.data) {
			this.base = await this.app.vault.read(this.file());
			this.data = this.parse(this.base);
		}
		return this.data;
	}
	async snapshot(): Promise<PlanningCanvasSnapshot> {
		const { nodes, edges } = await this.current();
		const objects = (items: Record<string, unknown>[], edge = false): PlanningCanvasObject[] => items
			.filter(item => typeof item.id === 'string' && (edge || typeof item.type === 'string'))
			.map(item => ({ id: item.id as string, type: edge ? 'edge' : item.type as string,
				...(typeof item.file === 'string' ? { filePath: item.file } : {}), data: { ...item } }));
		return { projectId: this.projectId, canvasPath: this.path, nodes: objects(nodes), edges: objects(edges, true), selectedIds: [] };
	}
	async mark(id: string, sceneId: string, file: string, pendingCopyOf?: string): Promise<boolean> {
		const node = (await this.current()).nodes.find(item => item.id === id && item.type === 'file');
		if (!node) return false;
		const saga = { kind: 'scene', sceneId, ...(pendingCopyOf ? { pendingCopyOf } : {}) };
		if (node.file !== file || JSON.stringify(node.saga) !== JSON.stringify(saga)) {
			node.file = file; node.saga = saga; this.dirty = true;
		}
		return true;
	}
	async demote(id: string): Promise<boolean> {
		const node = (await this.current()).nodes.find(item => item.id === id);
		if (!node) return false;
		if (node.saga) { delete node.saga; this.dirty = true; }
		return true;
	}
	async writeMarker(id: string, marker: SagaCanvasMetadata, chapterLabel?: string): Promise<boolean> {
		const node = (await this.current()).nodes.find(item => item.id === id);
		if (!node || ((marker.kind === 'chapter-group' || marker.kind === 'act-group') && node.type !== 'group')) return false;
		if (chapterLabel !== undefined) {
			if (marker.kind !== 'chapter-group' && marker.kind !== 'act-group') return false;
			if (node.label !== chapterLabel) { node.label = chapterLabel; this.dirty = true; }
		}
		if (JSON.stringify(node.saga) !== JSON.stringify(marker)) { node.saga = marker; this.dirty = true; }
		return true;
	}
	/** Rewrites a text node's text only when its Saga metadata is still exactly what the caller read. */
	async writeText(id: string, expected: SagaCanvasMetadata | null, text: string): Promise<boolean> {
		const node = (await this.current()).nodes.find(item => item.id === id && item.type === 'text');
		if (!node || JSON.stringify(readSagaCanvasMetadata(node)) !== JSON.stringify(expected)) return false;
		if (node.text !== text) { node.text = text; this.dirty = true; }
		return true;
	}
	async remove(id: string): Promise<boolean> {
		const data = await this.current(), index = data.nodes.findIndex(node => node.id === id);
		if (index < 0) return false;
		data.nodes.splice(index, 1);
		data.edges = data.edges.filter(edge => edge.fromNode !== id && edge.toNode !== id);
		this.dirty = true;
		return true;
	}
	async create(file: string, sceneId: string, x: number, y: number, color?: string): Promise<string> {
		const data = await this.current();
		let id: string;
		do { id = crypto.randomUUID().replace(/-/gu, '').slice(0, 16); }
		while (data.nodes.some(node => node.id === id));
		data.nodes.push({ id, type: 'file', file, x, y, width: 300, height: 220, ...(color ? { color } : {}),
			saga: { kind: 'scene', sceneId } });
		this.dirty = true;
		return id;
	}
	/** A native directed edge in the live adapter's shape; refused for a missing endpoint or an existing same-direction edge. */
	async addEdge(fromNode: string, toNode: string, color?: string,
		sides: { fromSide: CanvasSide; toSide: CanvasSide } = { fromSide: 'right', toSide: 'left' }): Promise<string | null> {
		const data = await this.current();
		if (fromNode === toNode || !data.nodes.some(node => node.id === fromNode) || !data.nodes.some(node => node.id === toNode)
			|| data.edges.some(edge => edge.fromNode === fromNode && edge.toNode === toNode)) return null;
		const taken = new Set([...data.nodes, ...data.edges].map(item => item.id));
		let id: string;
		do { id = crypto.randomUUID(); } while (taken.has(id));
		data.edges.push({ id, fromNode, fromSide: sides.fromSide, fromEnd: 'none', toNode, toSide: sides.toSide, toEnd: 'arrow', ...(color ? { color } : {}) });
		this.dirty = true;
		return id;
	}
	/** Removes one edge only while it still joins the expected endpoints in the expected direction. */
	async removeEdge(id: string, expectedFrom: string, expectedTo: string): Promise<boolean> {
		const data = await this.current(), index = data.edges.findIndex(edge => edge.id === id);
		const edge = data.edges[index];
		if (!edge || edge.fromNode !== expectedFrom || edge.toNode !== expectedTo) return false;
		data.edges.splice(index, 1);
		this.dirty = true;
		return true;
	}
	async addConnectedText(addition: ConnectedTextAddition): Promise<void> {
		const data = await this.current();
		data.nodes.push(...addition.nodes);
		data.edges.push(...addition.edges);
		if (addition.trainEdgeIds.size) for (const edge of data.edges) {
			if (typeof edge.id === 'string' && addition.trainEdgeIds.has(edge.id) && edge.color === undefined)
				edge.color = PLANNING_COLORS.promisePayoffTrain;
		}
		this.dirty = true;
	}
	/** A native group node carrying a Chapter marker; the caller preflights its geometry. */
	async createGroup(label: string, box: PlanningGeometryChange['after'], marker: SagaCanvasMetadata, color?: string): Promise<string> {
		const data = await this.current();
		let id: string;
		do { id = crypto.randomUUID().replace(/-/gu, '').slice(0, 16); }
		while (data.nodes.some(node => node.id === id));
		data.nodes.push({ id, type: 'group', x: box.x, y: box.y, width: box.width, height: box.height, label,
			...(color ? { color } : {}), saga: marker });
		this.dirty = true;
		return id;
	}
	async resizeGroup(id: string, width: number, height: number): Promise<boolean> {
		const node = (await this.current()).nodes.find(item => item.id === id && item.type === 'group');
		if (!node) return false;
		if (node.width !== width || node.height !== height) {
			node.width = width; node.height = height; this.dirty = true;
		}
		return true;
	}
	async applyGeometry(changes: readonly PlanningGeometryChange[]): Promise<boolean> {
		const data = await this.current();
		if (changes.some(change => {
			const node = data.nodes.find(item => item.id === change.id);
			return !node || (['x', 'y', 'width', 'height'] as const).some(key => node[key] !== change.before[key]);
		})) return false;
		for (const change of changes) { const node = data.nodes.find(item => item.id === change.id)!; Object.assign(node, change.after, followedPlacement(node, change)); }
		if (changes.length) this.dirty = true;
		return true;
	}
	/** New sides for existing connections, each only while it still has the sides it was planned from. */
	async applyEdgeSides(changes: readonly { id: string; before: { fromSide: CanvasSide; toSide: CanvasSide }; after: { fromSide: CanvasSide; toSide: CanvasSide } }[]): Promise<boolean> {
		const data = await this.current();
		let changed = false;
		for (const change of changes) {
			const edge = data.edges.find(item => item.id === change.id);
			if (!edge || edge.fromSide !== change.before.fromSide || edge.toSide !== change.before.toSide) continue;
			edge.fromSide = change.after.fromSide; edge.toSide = change.after.toSide; changed = this.dirty = true;
		}
		return changed;
	}
	async commit(validate?: () => void): Promise<void> {
		if (!this.dirty) return;
		const base = this.base, data = this.data;
		if (base === null || !data) throw new Error('Planning Canvas was not read before saving.');
		await this.app.vault.process(this.file(), current => {
			validate?.();
			if (current !== base) throw new Error('Planning Canvas changed during synchronization; retry after it settles.');
			return JSON.stringify(data);
		});
		this.base = JSON.stringify(data); this.dirty = false;
	}
}
