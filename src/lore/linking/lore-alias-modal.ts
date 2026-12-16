import { FuzzySuggestModal, Notice, TFile, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import {
	assignAndLinkLoreAlias,
	loreAliasCandidateLabel,
	loreAliasInvocationStillValid,
	type LoreAliasInvocation,
} from './lore-alias';
import type { LoreCandidate } from '../lore-index';

export class LoreAliasModal extends FuzzySuggestModal<LoreCandidate> {
	private constructor(app: App, private plugin: SagaPlugin, private invocation: LoreAliasInvocation,
		private candidates: LoreCandidate[]) {
		super(app);
		this.setTitle(`Add “${invocation.selection}” as an alias`);
		this.setPlaceholder(candidates.length ? 'Search existing lore notes…' : 'No lore notes found in the active lore root');
		this.emptyStateText = candidates.length ? 'No matching lore note found.' : 'No lore notes found in the active lore root.';
		this.setInstructions([
			{ command: '↑↓', purpose: 'Choose lore note' },
			{ command: '↵', purpose: 'Add alias' },
			{ command: 'esc', purpose: 'Cancel' },
		]);
	}

	static async openFor(app: App, plugin: SagaPlugin, invocation: LoreAliasInvocation): Promise<void> {
		await plugin.loreIndex.whenIdle();
		if (!loreAliasInvocationStillValid(invocation, plugin.getActiveProject(), plugin.loreIndex.effectiveScope,
			plugin.getActiveManuscriptRoot(), app)) {
			throw new Error('The active manuscript project or lore root changed. Reopen Add alias.');
		}
		const candidates = [...plugin.loreIndex.all()].sort((left, right) =>
			loreAliasCandidateLabel(left).localeCompare(loreAliasCandidateLabel(right), undefined, { numeric: true, sensitivity: 'base' }));
		new LoreAliasModal(app, plugin, invocation, candidates).open();
	}

	getItems(): LoreCandidate[] { return this.candidates; }
	getItemText(candidate: LoreCandidate): string { return loreAliasCandidateLabel(candidate); }

	onChooseItem(candidate: LoreCandidate): void { void this.add(candidate); }

	private async add(candidate: LoreCandidate): Promise<void> {
		try {
			const valid = () => loreAliasInvocationStillValid(this.invocation, this.plugin.getActiveProject(),
				this.plugin.loreIndex.effectiveScope, this.plugin.getActiveManuscriptRoot(), this.app)
				&& this.plugin.loreIndex.get(candidate.path) !== undefined;
			if (!valid()) throw new Error('The manuscript project, lore root, or chosen note changed. Reopen Add alias.');
			const file = this.app.vault.getAbstractFileByPath(candidate.path);
			if (!(file instanceof TFile)) throw new Error('The chosen lore note is no longer available.');
			const result = await assignAndLinkLoreAlias(this.plugin.loreAliases, file, this.invocation,
				this.plugin.loreIndex.effectiveScope, this.plugin.loreIndex, valid);
			if (result.linkError) {
				new Notice(`${result.aliasAdded ? 'Alias added' : 'Alias already existed'}, but the source selection could not be linked: ${result.linkError.message}`);
				return;
			}
			if (result.aliasAdded && result.linkApplied) new Notice(`Alias added and linked: ${candidate.path}`);
			else if (result.aliasAdded) new Notice(`Alias added; the selection already links to ${candidate.path}.`);
			else if (result.linkApplied) new Notice(`Alias already existed; selection linked to ${candidate.path}.`);
			else new Notice(`Alias and link already exist for ${candidate.path}.`);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'Could not add the lore alias.');
		}
	}
}
