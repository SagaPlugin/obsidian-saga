import { Notice, type ItemView } from 'obsidian';
import type SagaPlugin from '../main';

/** The view-header action of the manuscript overviews: shows the active project's Planning Canvas, reusing an open one. */
export function addPlanningCanvasAction(view: ItemView, plugin: SagaPlugin): void {
	view.addAction('layout-dashboard', 'Open planning canvas', () => {
		void plugin.planning.openPlanningCanvas().then(opened => { if (!opened) new Notice('This project has no Planning Canvas to open.'); },
			error => { new Notice(error instanceof Error ? error.message : String(error)); });
	});
}
