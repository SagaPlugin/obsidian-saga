import { FuzzySuggestModal, Notice } from 'obsidian';
import type SagaPlugin from '../../main';
import { confirmAction } from '../../shared/confirm-action';
import type { KnowledgePending } from './knowledge-recovery';

export function reviewKnowledgeRecovery(plugin: SagaPlugin) {
	const pending = plugin.settings.knowledgePending ?? [];
	class RecoveryChoice extends FuzzySuggestModal<{ operation: KnowledgePending; action: 'rollback' | 'complete' }> {
		getItems() {
			return pending.flatMap(operation => [{ operation, action: 'rollback' as const }, { operation, action: 'complete' as const }]);
		}
		getItemText({ operation, action }: ReturnType<RecoveryChoice['getItems']>[number]) {
			return (action === 'rollback' ? 'Roll back' : 'Finish') + ' · ' + (operation.eventPath ?? operation.folders[0]);
		}
		onChooseItem({ operation, action }: ReturnType<RecoveryChoice['getItems']>[number]) {
			void (async () => {
				const detail = await plugin.knowledge.recovery.describe(operation);
				const label = action === 'rollback' ? 'Roll back operation' : 'Finish operation';
				if (!await confirmAction(plugin.app, label, detail, label, { detail: 'Saga checks the recorded files and preserves conflicting changes.' })) return;
				await plugin.knowledge.recover(operation.operationId, action);
				new Notice('Knowledge recovery finished.');
			})().catch(error => new Notice(error instanceof Error ? error.message : 'Knowledge recovery needs review.'));
		}
	}
	const chooser = new RecoveryChoice(plugin.app); chooser.setPlaceholder('Choose a Knowledge recovery operation'); chooser.open();
}
