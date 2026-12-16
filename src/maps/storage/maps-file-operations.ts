import { TFile, TFolder, type Vault } from 'obsidian';
import { configuredPathContains } from '../../core/projects';
import { serializeMapRecord } from '../maps-model';
import { isAtlasMap, parseStoredMap, serializeAtlas } from '../atlas/maps-atlas-model';
import type { MapsTransition } from './maps-transitions';
export interface MapsRewrite { file: TFile; before: string; after: string; }

/** Preflight every affected document before any filesystem/configuration mutation. */
export async function preflightMapsTransitions(vault: Vault, transitions: readonly MapsTransition[]): Promise<MapsRewrite[]> {
	const rewrites: MapsRewrite[] = [];
	for (const transition of transitions) {
		const folder = vault.getAbstractFileByPath(transition.from);
		if (!(folder instanceof TFolder)) throw new Error(`${transition.from} is missing.`);
		const ids = new Set<string>(), locations = new Set<string>(); let atlases = 0;
		for (const file of folder.children) {
			if (file instanceof TFolder && file.name === 'Images') continue;
			if (!(file instanceof TFile) || file.extension !== 'json') throw new Error(`${file.path} needs review before this Maps transition.`);
			const before = await vault.read(file), doc = parseStoredMap(before);
			if (isAtlasMap(doc)) {
				// The Atlas moves with its folder. Only its owner stamp changes; its Locations stay inside this same Lore root.
				if (doc.owner.kind !== transition.fromOwner.kind || doc.owner.id !== transition.fromOwner.id || doc.locations.some(item => !configuredPathContains(transition.loreRoot, item.lorePath))
					|| ids.has(doc.mapId) || atlases++) throw new Error(`${file.path} has conflicting Maps ownership or duplicate primary identity.`);
				ids.add(doc.mapId);
				if (JSON.stringify(transition.fromOwner) !== JSON.stringify(transition.toOwner)) {
					doc.owner = transition.toOwner; doc.revision++; rewrites.push({ file, before, after: serializeAtlas(doc) });
				} else rewrites.push({ file, before, after: before });
				continue;
			}
			if (doc.owner.kind !== transition.fromOwner.kind || doc.owner.id !== transition.fromOwner.id || !configuredPathContains(transition.loreRoot, doc.locationPath)
				|| ids.has(doc.mapId) || locations.has(doc.locationPath)) throw new Error(`${file.path} has conflicting Maps ownership or duplicate primary identity.`);
			ids.add(doc.mapId); locations.add(doc.locationPath);
			if (JSON.stringify(transition.fromOwner) !== JSON.stringify(transition.toOwner)) {
				doc.owner = transition.toOwner; doc.revision++; rewrites.push({ file, before, after: serializeMapRecord(doc) });
			} else rewrites.push({ file, before, after: before });
		}
	}
	return rewrites;
}

export async function applyMapsRewrite(vault: Vault, rewrite: MapsRewrite): Promise<void> {
	await vault.process(rewrite.file, content => { if (content !== rewrite.before) throw new Error(`${rewrite.file.path} changed after transition preflight.`); return rewrite.after; });
}
export async function restoreMapsRewrite(vault: Vault, rewrite: MapsRewrite): Promise<void> {
	await vault.process(rewrite.file, content => {
		if (content === rewrite.before) return content;
		if (content !== rewrite.after) throw new Error(`Repair required: ${rewrite.file.path} changed during Maps rollback. Both versions must be reviewed.`);
		return rewrite.before;
	});
}

export async function recordMapsTransitionRepair(vault: Vault, documents: readonly MapsRewrite[], failures: readonly unknown[]): Promise<string[]> {
	const paths: string[] = [], groups = new Map<string, MapsRewrite[]>();
	for (const document of documents) {
		const folder = document.file.path.slice(0, document.file.path.lastIndexOf('/'));
		const list = groups.get(folder) ?? []; list.push(document); groups.set(folder, list);
	}
	for (const [folder, list] of groups) {
		try {
			if (!(vault.getAbstractFileByPath(folder) instanceof TFolder)) continue;
			const records = [];
			for (const document of list) records.push({ path: document.file.path, before: document.before, attempted: document.after, observed: await vault.read(document.file) });
			const path = `${folder}/repair-${crypto.randomUUID()}.json`;
			await vault.create(path, JSON.stringify({ kind: 'saga-maps-repair', operation: 'owner-transition', documents: records,
				failures: failures.map(error => error instanceof Error ? error.message : 'Unknown rollback failure.') }, null, 2) + '\n'); paths.push(path);
		} catch { paths.push(`${folder} (repair record could not be saved; inspect surviving files)`); }
	}
	return paths;
}
