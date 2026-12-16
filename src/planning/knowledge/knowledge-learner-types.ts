import { Setting } from 'obsidian';
import type SagaPlugin from '../../main';
import { KnowledgeForm } from './knowledge-controls';
import { activeLearnerRules } from './knowledge-authority';
import { requireKnowledge } from './knowledge-model';
import { reviewedLearnerTypes } from './knowledge-learners';
import type { KnowledgeSnapshot } from './knowledge-storage';

/**
 * **Learner types**: which of the owner's Lore types can learn knowledge items. A type turned off keeps its recorded
 * acquisitions working and editable; only new acquisitions stop offering its notes (owner decision).
 */
export function openLearnerTypes(plugin: SagaPlugin, snapshot: KnowledgeSnapshot) {
	const owner = snapshot.scope.owner;
	const catalog = plugin.getActiveLoreCatalog();
	const rules = activeLearnerRules(plugin), reviewed = reviewedLearnerTypes(catalog);
	const form = new KnowledgeForm({ plugin, snapshot, current: () => plugin.settings.activeProjectId === snapshot.projectId }, 'Learner types');
	const name = owner.kind === 'series' ? plugin.settings.series.find(series => series.id === owner.id)?.name : plugin.settings.projects.find(project => project.id === owner.id)?.name;
	form.contentEl.createEl('p', { cls: 'saga-knowledge-scope', text: (owner.kind === 'series' ? 'Series: ' : 'Project: ') + (name ?? owner.id) });
	form.contentEl.createEl('p', { cls: 'saga-knowledge-caption', text: 'The Lore types whose notes can learn knowledge items. Turning a type off keeps its recorded acquisitions; new acquisitions no longer offer it.' });
	if (rules.mode === 'needs-repair') form.contentEl.createDiv({ cls: 'saga-knowledge-issue', text: 'The saved learner types could not be read, so no type can learn. Saving replaces them.' });
	// Recorded learners per type, so turning a type off says what stays.
	const recorded = new Map<string, Set<string>>();
	for (const item of snapshot.items) for (const group of item.acquisitions) for (const ref of group.characters) {
		const type = rules.typeOf(plugin.loreIndex.get(ref.path)?.loreType);
		if (type) recorded.set(type.id, (recorded.get(type.id) ?? new Set()).add(ref.path.toLowerCase()));
	}
	const chosen = new Set(rules.types.filter(type => rules.mode === 'needs-repair' ? type.byDefault : type.enabled).map(type => type.id));
	if (!rules.types.length) form.contentEl.createDiv({ cls: 'saga-knowledge-issue', text: 'This catalog has no Lore types other than Location, or it needs repair in Saga settings.' });
	for (const type of rules.types) {
		const row = new Setting(form.contentEl).setName(type.label);
		const describe = () => {
			const count = recorded.get(type.id)?.size ?? 0;
			// A description only reports what a choice keeps (style guide §9).
			row.setDesc(!chosen.has(type.id) && count ? `${count} recorded ${count === 1 ? 'learner keeps its acquisitions' : 'learners keep their acquisitions'}.` : '');
		};
		row.addToggle(toggle => toggle.setValue(chosen.has(type.id)).onChange(on => {
			if (on) chosen.add(type.id); else chosen.delete(type.id);
			describe();
		}));
		describe();
	}
	form.footer('Save', async () => {
		requireKnowledge(rules.types.length, 'Repair the Lore type catalog in Saga settings before choosing learner types.');
		await plugin.setKnowledgeLearnerTypes(owner, [...chosen], reviewed);
	});
	form.open();
}
