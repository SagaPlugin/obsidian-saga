export interface MapGenerationProgress { text: string; fraction: number | null; description: string; }

/** Stage counts describe work order, not elapsed time. A retried candidate starts its stages again. */
export function mapGenerationProgress(task: string, stages: readonly string[] = []): MapGenerationProgress {
	const index = stages.indexOf(task.split(' ')[0]!);
	return { text: `Generating ${task}…`, fraction: index < 0 ? null : index / (stages.length + 1),
		description: index < 0 ? task : `Stage ${index + 1} of ${stages.length}: ${task}` };
}

export function paintMapGenerationProgress(row: HTMLElement, progress: MapGenerationProgress): void {
	row.querySelector<HTMLElement>('.saga-maps-progress-text')!.setText(progress.text);
	const track = row.querySelector<HTMLElement>('.saga-maps-progress-track')!;
	track.setAttribute('aria-valuetext', progress.description);
	track.classList.toggle('is-indeterminate', progress.fraction === null);
	if (progress.fraction === null) track.removeAttribute('aria-valuenow');
	else track.setAttribute('aria-valuenow', String(progress.fraction * 100));
	track.setCssProps({ '--saga-maps-progress': `${(progress.fraction ?? 0) * 100}%` });
}

export function createMapGenerationProgress(parent: HTMLElement, progress: MapGenerationProgress, routes = false): HTMLElement {
	const row = parent.createDiv({ cls: 'saga-maps-hint saga-maps-progress', attr: { 'data-maps-generation-progress': '', ...(routes ? { 'data-maps-routes': 'progress' } : {}) } });
	const track = row.createDiv({ cls: 'saga-maps-progress-track', attr: { role: 'progressbar', 'aria-label': 'Map generation progress', 'aria-valuemin': '0', 'aria-valuemax': '100' } });
	track.createDiv({ cls: 'saga-maps-progress-fill', attr: { 'aria-hidden': 'true' } });
	row.createSpan({ cls: 'saga-maps-progress-text', attr: { role: 'status' } });
	paintMapGenerationProgress(row, progress);
	return row;
}
