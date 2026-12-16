import { Menu } from 'obsidian';
import type SagaPlugin from '../main';
import { applyBatchStatus, batchStatusChecked } from './binder-selection';

/**
 * The Binder's status choices for exactly the given items (never their descendants): No status, then each defined
 * status. A choice saves at once and the menu opens again in place, so several can be set. Shared by the Binder and the
 * Chapter overview.
 */
export function openBinderStatusMenu(plugin: SagaPlugin, paths: string[], show: (menu: Menu) => void): void {
	const menu = new Menu(), statuses = plugin.settings.itemStatuses;
	const apply = (statusId: string | null) => {
		applyBatchStatus(statuses, paths, statusId);
		plugin.notifyStatusesChanged(paths.length === 1 ? paths[0] : paths);
		window.setTimeout(() => { void plugin.saveStatusData(); openBinderStatusMenu(plugin, paths, show); }, 0);
	};
	menu.addItem(choice => choice.setTitle('No status').setIcon('x').setChecked(batchStatusChecked(statuses, paths, null)).onClick(() => apply(null)));
	for (const status of plugin.settings.statusDefinitions)
		menu.addItem(choice => choice.setTitle(status.name).setIcon(status.icon).setChecked(batchStatusChecked(statuses, paths, status.id)).onClick(() => apply(status.id)));
	show(menu);
}
