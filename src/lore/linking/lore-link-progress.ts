import type SagaPlugin from '../../main';

/** Non-modal status-bar controls; also usable from the command palette. */
export function registerLoreLinkProgress(plugin: SagaPlugin): void {
	const job = plugin.loreLinker.job;
	const status = plugin.addStatusBarItem();
	status.addClass('saga-lore-link-progress');
	const label = status.createSpan();
	const pause = status.createEl('button', { text: 'Pause' });
	const cancel = status.createEl('button', { text: 'Cancel' });
	plugin.registerDomEvent(pause, 'click', () => job.progress.status === 'paused' ? job.resume() : job.pause());
	plugin.registerDomEvent(cancel, 'click', () => job.cancel());
	plugin.register(job.subscribe(state => {
		const active = ['running', 'waiting', 'paused'].includes(state.status);
		status.toggle(active);
		label.setText(`Lore links: ${state.processed}/${state.total}${state.status === 'paused' ? ' (paused)' : ''}`);
		status.setAttribute('aria-label', label.textContent ?? 'Lore links');
		status.setAttribute('title', state.current ?? 'Waiting for idle files');
		pause.setText(state.status === 'paused' ? 'Resume' : 'Pause');
	}));
	for (const [id, name, callback] of [
		['pause-lore-linking', 'Pause lore linking', () => job.pause()],
		['resume-lore-linking', 'Resume lore linking', () => job.resume()],
		['cancel-lore-linking', 'Cancel lore linking', () => job.cancel()],
		['scan-active-lore-links', 'Scan active view for lore links', () => plugin.loreLinker.scanActiveScope()],
	] as const) plugin.addCommand({ id, name, callback });
}
