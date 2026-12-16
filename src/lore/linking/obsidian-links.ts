import { Notice, TFile } from 'obsidian';
import type { App, Events, MetadataCache } from 'obsidian';

/**
 * Obsidian link behaviour that its public plugin API does not expose: the vault's "New link format"
 * setting and every candidate of a link path. Each access is guarded; an unavailable method degrades to
 * the documented behaviour (no setting change, Obsidian's single resolved target) instead of guessing.
 */

/** The vault config value Obsidian labels "New link format: Path from vault folder". */
export const FULL_PATH_LINK_FORMAT = 'absolute';
const LINK_FORMAT_KEY = 'newLinkFormat';
/** Where the owner can change the setting by hand when Saga cannot. */
export const LINK_FORMAT_LOCATION = 'Settings → Files and links → New link format → Path from vault folder';

export type LinkFormatState = 'full-path' | 'shortened' | 'unknown';

interface VaultConfigAccess {
	getConfig?: (key: string) => unknown;
	setConfig?: (key: string, value: unknown) => void;
}
interface LinkpathCandidates { getLinkpathDest?: (linkpath: string, sourcePath: string) => unknown }

/** Whether Obsidian writes vault-root paths when it inserts or updates links. Unreadable reads as unknown, never as a choice. */
export function linkFormatState(app: App): LinkFormatState {
	const vault = app.vault as unknown as VaultConfigAccess;
	if (typeof vault.getConfig !== 'function') return 'unknown';
	try {
		const value = vault.getConfig(LINK_FORMAT_KEY);
		if (value === FULL_PATH_LINK_FORMAT) return 'full-path';
		// Unset means Obsidian's default, the shortest form.
		return value === undefined || typeof value === 'string' ? 'shortened' : 'unknown';
	} catch {
		return 'unknown';
	}
}

/** Explicit owner action only. Returns true when Obsidian then reports the full-path format. */
export function setFullPathLinkFormat(app: App): boolean {
	const vault = app.vault as unknown as VaultConfigAccess;
	if (typeof vault.setConfig !== 'function') return false;
	try { vault.setConfig(LINK_FORMAT_KEY, FULL_PATH_LINK_FORMAT); }
	catch { return false; }
	return linkFormatState(app) === 'full-path';
}

/** The button action shared by Settings and Internal links: apply the setting, then say what happened. */
export function requestFullPathLinkFormat(app: App): boolean {
	const applied = setFullPathLinkFormat(app);
	new Notice(applied
		? 'Obsidian now writes links with their path from the vault folder, so renames keep full link paths.'
		: `Saga could not change Obsidian's link format. Change it in ${LINK_FORMAT_LOCATION}.`);
	return applied;
}

/** Obsidian announces vault config changes with the key that changed. Returns the unsubscriber. */
export function onLinkFormatChange(app: App, listener: () => void): () => void {
	const vault: Events = app.vault;
	const ref = vault.on('config-changed', (key: unknown) => { if (key === LINK_FORMAT_KEY) listener(); });
	return () => vault.offref(ref);
}

/**
 * Every note a link path can resolve to from `sourcePath`, Obsidian's own choice first. A full vault path has
 * one candidate; a bare or partial name has one per matching note. Without the method, Obsidian's single answer.
 */
export function linkpathCandidates(metadataCache: MetadataCache, linkpath: string, sourcePath: string): TFile[] {
	const access = metadataCache as unknown as LinkpathCandidates;
	if (typeof access.getLinkpathDest === 'function') {
		try {
			const result = access.getLinkpathDest.call(metadataCache, linkpath, sourcePath);
			if (Array.isArray(result)) return result.filter((file): file is TFile => file instanceof TFile);
		} catch { /* Fall back to the public resolver. */ }
	}
	const first = metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
	return first ? [first] : [];
}
