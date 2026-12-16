import { MANUSCRIPT_GOALS_CHANGED } from '../core/manuscript-goals';
import { MANUSCRIPT_EXCLUSION_CHANGED } from '../manuscript/manuscript-exclusion';
import { BasesView, Notice, requireApiVersion, type QueryController } from 'obsidian';
import type SagaPlugin from '../main';
import { basisCaption, chartHeading, chartLayers, chartLegend, dashboardHeader, dashboardReview, type DashboardActions } from './story-pacing-dashboard';
import { pacingInterval, primarySceneLabel, pacingPosition, type StoryPacing } from '../planning/structure/story-pacing';
import type { PlanningService } from '../planning/planning-service';
import { PLOTLINE_BASE_PROJECT_KEY } from '../planning/storylines/planning-plotline-base';
import { plotPointColor } from '../planning/canvas/planning-colors';
import { placeLabels, sceneName, STORY_STRUCTURE_VIEW, tensionHeight, tensionPath, type StoryPlotPointMarker, type PacingBasis } from '../planning/structure/planning-story-structure';

export interface StoryStructureRenderOptions extends DashboardActions {
	/** `newTab` for a middle-click, as everywhere else in Saga. */
	openScene: (path: string, newTab: boolean) => void;
	showObject: (nodeId: string) => void;
	/** Selects the scene's card on the Planning Canvas; `fallbackNodeId` when the scene has no card. */
	showScene: (path: string, fallbackNodeId: string) => void;
}

let tooltipCount = 0;
const words = (count: number) => `${Math.round(count).toLocaleString()} word${Math.round(count) === 1 ? '' : 's'}`;

function bindOpen(element: HTMLElement, open: (newTab: boolean) => void, middleClick: boolean): void {
	element.addEventListener('click', () => open(false));
	if (!middleClick) return;
	element.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); open(true); } });
	element.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
}

/**
 * A Plot point with one connected target reveals that Scene (or Chapter) on the Canvas; one with several
 * reveals its own card, since no single target speaks for it.
 */
function revealMarker(marker: StoryPlotPointMarker, options: StoryStructureRenderOptions): void {
	if (marker.targetCount !== 1) options.showObject(marker.nodeId);
	else if (marker.target.kind === 'scene') options.showScene(marker.target.path, marker.nodeId);
	else options.showObject(marker.target.nodeId);
}
const revealLabel = (marker: StoryPlotPointMarker) => marker.targetCount !== 1 ? 'Show plot point on canvas'
	: marker.target.kind === 'scene' ? 'Show scene on canvas' : 'Show chapter on canvas';

/**
 * Tension curve over manuscript progress (0–100 % by word count) with Plot point markers above it, then a
 * Plot points table and totals. Presentation only: the path shape comes from `tensionPath`, so a later
 * styling decision doesn't touch the data. Points and markers are HTML over an unscaled SVG, so they stay
 * round and keyboard-focusable at any width. Returns the label layout pass, which measures the rendered
 * labels; the view reruns it when its width changes.
 */
export function renderStoryStructure(container: HTMLElement, structure: StoryPacing, options: StoryStructureRenderOptions): () => void {
	dashboardHeader(container, structure, options);
	const axis = (position: number) => position / structure.axisEnd;
	const positionLabel = (position: number, offset: number) => {
		if (structure.basis === 'order') return `${pacingPosition(position)} of scene order`;
		if (structure.basis === 'chapters') return `≈${pacingPosition(position)} (${words(offset)} on the chapter plan)`;
		return `${pacingPosition(position)} (${words(offset)}${structure.basis === 'planned' ? ' planned' : ' saved'})`;
	};
	const chart = container.createDiv({ cls: 'saga-story-chart' });
	chartHeading(chart, structure);
	chartLayers(chart, structure, options, marker => revealMarker(marker, options));
	const band = chart.createDiv({ cls: 'saga-story-markers' });
	const yAxis = chart.createDiv({ cls: 'saga-story-y-axis', attr: { 'aria-hidden': 'true' } });
	const plot = chart.createDiv({ cls: 'saga-story-plot' });
	const tooltipId = `saga-story-tooltip-${++tooltipCount}`;
	const tooltip = plot.createDiv({ cls: 'saga-story-tooltip', attr: { role: 'tooltip', id: tooltipId } });
	const showTip = (anchor: HTMLElement, left: number, top: number, lines: readonly string[]) => {
		tooltip.empty();
		lines.forEach((line, index) => tooltip.createDiv({ cls: index ? 'saga-story-tooltip-line' : 'saga-story-tooltip-title', text: line }));
		tooltip.setCssProps({ '--saga-story-x': `${left * 100}%`, '--saga-story-y': `${top * 100}%` });
		tooltip.toggleClass('is-flipped', left > 0.6);
		tooltip.toggleClass('is-below', top < 0.35);
		tooltip.addClass('is-visible');
		anchor.setAttribute('aria-describedby', tooltipId);
	};
	const hideTip = () => tooltip.removeClass('is-visible');
	const hover = (element: HTMLElement, tip: () => void) => {
		element.addEventListener('pointerenter', tip); element.addEventListener('focus', tip);
		element.addEventListener('pointerleave', hideTip); element.addEventListener('blur', hideTip);
	};
	for (const tension of [10, 8, 6, 4, 2]) {
		const y = `${(1 - tensionHeight(tension)) * 100}%`;
		plot.createDiv({ cls: 'saga-story-grid', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-story-y': y });
		yAxis.createDiv({ cls: 'saga-story-tick', text: String(tension) }).setCssProps({ '--saga-story-y': y });
	}
	yAxis.createDiv({ cls: 'saga-story-tick', text: 'Low' }).setCssProps({ '--saga-story-y': `${(1 - tensionHeight(1)) * 100}%` });
	// Outside the measured interval there is no Tension data: a subdued region, never an inferred value.
	const measured = structure.measured;
	const regions: [number, number][] = measured ? [[0, axis(measured.from)], [axis(measured.to), 1]] : [[0, 1]];
	for (const [from, to] of regions) {
		if (to - from < 0.002) continue;
		const region = plot.createDiv({ cls: 'saga-story-nodata' });
		region.setCssProps({ '--saga-story-x': `${from * 100}%`, '--saga-story-width': `${(to - from) * 100}%` });
		if (!measured) region.createDiv({ cls: 'saga-story-nodata-label', text: structure.shownTensionCount ? 'Scene positions unavailable on this basis' : structure.tensionCount ? 'No tension in this filter' : 'No scene tension yet. Set Tension in Scene details (Plot panel).' });
		else if (to - from >= 0.1) region.createDiv({ cls: 'saga-story-nodata-label', text: 'No tension data' });
	}
	// Plot point guides, diamonds and labels: one per connected target. Labels are laid out after measuring.
	const labels: HTMLElement[] = [], leaders: HTMLElement[] = [];
	const byIndex = new Map(structure.rows.map(row => [row.beat.index, row]));
	// A Phase label sits over each covered interval. Overlapping assignments share a span;
	// disjoint assignments keep their gap, including within an interleaved chapter.
	const markers = structure.rows.flatMap(row => row.beat.kind === 'Moment' ? row.markers : row.spans.map(span => {
		const marker = row.markers.find(m => m.start <= span.end && m.end >= span.start)!;
		const position = (span.start + span.end) / 2;
		return { ...marker, ...span, position, word: position * (structure.denominator ?? 0) };
	})).sort((a, b) => a.position - b.position || a.index - b.index);
	for (const marker of markers) {
		const color = plotPointColor(marker.index, marker.count);
		const colorProps: Record<string, string> = color ? { '--saga-story-point-color': color } : {};
		const x = `${axis(marker.position) * 100}%`;
		plot.createDiv({ cls: 'saga-story-guide', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-story-x': x, ...colorProps });
		const target = marker.target.kind === 'scene' ? marker.target.name : `Chapter: ${marker.target.name}`;
		const row = byIndex.get(marker.index)!;
		const primaryLabel = primarySceneLabel(row, marker), primary = primaryLabel !== null;
		const phase = row.beat.kind === 'Phase';
		const tipLines = phase ? [marker.label, `Phase coverage · ${pacingInterval(marker.start, marker.end)}`]
			: [marker.label, target, `${primaryLabel ? `${primaryLabel} · ` : ''}${marker.start === marker.end ? 'Approximate boundary' : 'Approximate midpoint'} · ${positionLabel(marker.position, marker.word)}`];
		const leader = band.createDiv({ cls: 'saga-story-leader', attr: { 'aria-hidden': 'true' } });
		leader.setCssProps({ '--saga-story-x': x, ...colorProps });
		const diamond = band.createEl('button', { cls: 'saga-story-diamond-button', attr: { type: 'button',
			'aria-label': `${marker.label}, ${phase ? pacingInterval(marker.start, marker.end) : pacingPosition(marker.position)}, ${target}. ${revealLabel(marker)}` } });
		diamond.dataset.beat = row.beat.subtype;
		diamond.toggleClass('is-phase', phase);
		diamond.toggleClass('is-primary', primary);
		diamond.setCssProps({ '--saga-story-x': x, ...colorProps });
		diamond.createSpan({ cls: 'saga-story-diamond', attr: { 'aria-hidden': 'true' } });
		// The diamond is the keyboard target; the label is a larger pointer target for the same action.
		const label = band.createEl('button', { cls: 'saga-story-marker', attr: { type: 'button', tabindex: '-1', 'aria-hidden': 'true' } });
		label.dataset.beat = row.beat.subtype;
		label.createSpan({ cls: 'saga-story-marker-label', text: marker.label });
		label.createSpan({ cls: 'saga-story-marker-position', text: phase ? pacingInterval(marker.start, marker.end) : pacingPosition(marker.position) });
		for (const element of [diamond, label]) {
			hover(element, () => showTip(element, axis(marker.position), 0.02, tipLines));
			element.addEventListener('click', () => revealMarker(marker, options));
		}
		labels.push(label); leaders.push(leader);
	}
	const { line, area } = tensionPath(structure.tension.map(point => ({ ...point, position: axis(point.position) })));
	const svg = plot.createSvg('svg', { cls: 'saga-story-curve', attr: { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' } });
	if (area) svg.createSvg('path', { cls: 'saga-story-area', attr: { d: area } });
	if (line) svg.createSvg('path', { cls: 'saga-story-line', attr: { d: line, 'vector-effect': 'non-scaling-stroke' } });
	for (const point of structure.tension) {
		const top = 1 - tensionHeight(point.tension), name = sceneName(point.path);
		const dot = plot.createEl('button', { cls: 'saga-story-point', attr: { type: 'button',
			'aria-label': `${name}, tension ${point.tension} of 10, ${pacingPosition(point.position)}. Open scene` } });
		dot.setCssProps({ '--saga-story-x': `${axis(point.position) * 100}%`, '--saga-story-y': `${top * 100}%` });
		hover(dot, () => showTip(dot, axis(point.position), top, [name, `Tension: ${point.tension}/10`, positionLabel(point.position, point.word)]));
		bindOpen(dot, newTab => options.openScene(point.path, newTab), true);
	}
	if (structure.axisEnd > 1) {
		const boundary = plot.createDiv({ cls: 'saga-pacing-goal-line', attr: { 'aria-label': '100% of project goal' } });
		boundary.setCssProps({ left: `${100 / structure.axisEnd}%` });
		boundary.createSpan({ text: 'Goal · 100%' });
	}
	const xAxis = chart.createDiv({ cls: 'saga-story-x-axis', attr: { 'aria-hidden': 'true' } });
	for (const tick of [0, 0.25, 0.5, 0.75, 1]) {
		const label = xAxis.createDiv({ cls: `saga-story-tick${tick === 0 ? ' is-start' : tick === 1 ? ' is-end' : ''}`, text: pacingPosition(tick * structure.axisEnd) });
		label.setCssProps({ '--saga-story-x': `${tick * 100}%` });
	}
	chart.createDiv({ cls: 'saga-story-axis-title', text: basisCaption(structure) });

	chartLegend(chart, structure);
	dashboardReview(container, structure, options, marker => revealMarker(marker, options), options.openScene, options.showObject);
	// Link each plotted layer to its inventory row using the definition identity, including keyboard focus.
	const beatElements = new Map<string, HTMLElement[]>();
	container.querySelectorAll<HTMLElement>('[data-beat]').forEach(element => {
		const key = element.dataset.beat!;
		const group = beatElements.get(key) ?? [];
		group.push(element); beatElements.set(key, group);
		const highlight = (active: boolean) => group.forEach(item => item.toggleClass('is-highlighted', active));
		element.addEventListener('pointerenter', () => highlight(true));
		element.addEventListener('pointerleave', () => highlight(false));
		element.addEventListener('focusin', () => highlight(true));
		element.addEventListener('focusout', () => highlight(false));
	});

	/** Measures the labels and places them (`placeLabels`): centred on their marker, nudged, else a row up. */
	let lastWidth = -1;
	return () => {
		const width = band.clientWidth;
		if (!width || width === lastWidth) return;
		lastWidth = width;
		const placed = placeLabels(labels.map((label, index) =>
			({ center: axis(markers[index]?.position ?? 0) * width, width: label.offsetWidth })), width, 6);
		const heights: number[] = [];
		placed.forEach((item, index) => { heights[item.row] = Math.max(heights[item.row] ?? 0, labels[index]!.offsetHeight + 4); });
		let height = 0;
		const bottoms = heights.map(h => { const bottom = height; height += h; return bottom; });
		band.setCssProps({ '--saga-story-label-height': `${height}px` });
		placed.forEach((item, index) => {
			labels[index]?.setCssProps({ '--saga-story-left': `${item.left}px`, '--saga-story-bottom': `${bottoms[item.row]}px` });
			leaders[index]?.setCssProps({ '--saga-story-leader': `${bottoms[item.row]}px` });
			labels[index]?.addClass('is-placed');
		});
	};
}

/**
 * Registers Saga's "Story structure" Bases view, guarded like the Plotline timeline: Obsidian < 1.10 has no
 * Bases API, and `registerBasesView` returns false when Bases is disabled. The class lives inside the guard.
 */
export function registerStoryStructureView(plugin: SagaPlugin, planning: PlanningService, activeProjectId: () => string | null): boolean {
	if (requireApiVersion('1.10.0')) {
		class StoryStructureView extends BasesView {
			readonly type = STORY_STRUCTURE_VIEW;
			private readonly root: HTMLElement;
			private signature = '';
			private basis: PacingBasis = 'current';
			private plannedBasis: 'planned' | 'chapters' = 'planned';
			private dirty = true;
			private timer: number | null = null;
			private generation = 0;
			private layout: (() => void) | null = null;
			/** Labels are measured in pixels, so a width change reruns their layout (no rebuild). */
			private readonly resize = new ResizeObserver(() => {
				if (!this.root.isShown()) return;
				if (this.dirty) this.schedule();
				else this.layout?.();
			});

			constructor(controller: QueryController, containerEl: HTMLElement) {
				super(controller);
				this.root = containerEl.createDiv({ cls: 'saga-story-structure' });
			}

			onload(): void {
				this.register(planning.subscribe(() => this.schedule()));
				this.register(plugin.subscribeProjectSettings(() => this.schedule()));
				const goalsChanged = () => this.schedule();
				window.addEventListener(MANUSCRIPT_GOALS_CHANGED, goalsChanged);
				this.register(() => window.removeEventListener(MANUSCRIPT_GOALS_CHANGED, goalsChanged));
				// Cut scenes are left out of measured positions.
				window.addEventListener(MANUSCRIPT_EXCLUSION_CHANGED, goalsChanged);
				this.register(() => window.removeEventListener(MANUSCRIPT_EXCLUSION_CHANGED, goalsChanged));
				this.registerEvent(this.app.vault.on('modify', file => {
					if (file.path === planning.activeScope?.canvasPath || plugin.isPathInActiveManuscript(file.path)) this.schedule();
				}));
				this.registerEvent(this.app.metadataCache.on('changed', file => {
					if (plugin.isPathInActiveManuscript(file.path)) this.schedule();
				}));
				this.resize.observe(this.root);
			}
			onunload(): void {
				this.resize.disconnect(); this.layout = null;
				if (this.timer !== null) window.clearTimeout(this.timer);
				this.timer = null; this.generation++; this.root.remove();
			}
			onDataUpdated(): void { this.schedule(); }

			/** Service emits are frequent (Canvas selection); coalesce them into one derivation. */
			private schedule(): void {
				this.dirty = true;
				if (this.timer !== null || !this.root.isShown()) return;
				this.timer = window.setTimeout(() => { this.timer = null; void this.render(); }, 150);
			}

			/** Derived on demand; the DOM is rebuilt only when the output changed. Writes nothing. */
			private async render(): Promise<void> {
				if (!this.data || !this.root.isShown()) return;
				this.dirty = false;
				const generation = ++this.generation;
				const stored = this.config?.get(PLOTLINE_BASE_PROJECT_KEY);
				const projectId = typeof stored === 'string' && stored ? stored : activeProjectId();
				let structure: StoryPacing | null = null, failure = '';
				try { structure = projectId ? await planning.storyStructure(projectId, new Set(this.data.data.map(entry => entry.file.path)), this.basis,
					plugin.getActiveProject()?.manuscriptWordGoal ?? null, plugin.settings.folderWordGoals, plugin.manuscriptCutPredicate()) : null; }
				catch (error) { failure = error instanceof Error ? error.message : String(error); }
				if (generation !== this.generation) return;
				const signature = JSON.stringify([projectId, structure, failure]);
				if (signature === this.signature) return;
				this.signature = signature;
				const focusBasis = this.root.contains(this.root.ownerDocument.activeElement)
					? this.root.ownerDocument.activeElement?.getAttribute('data-basis') : null;
				const tableScroll = this.root.querySelector('.saga-pacing-table-scroll')?.scrollTop ?? 0;
				this.root.empty(); this.layout = null;
				if (failure) { this.root.createDiv({ cls: 'saga-story-message', text: `Could not read the story structure: ${failure}` }); return; }
				if (!structure) {
					this.root.createDiv({ cls: 'saga-story-message',
						text: activeProjectId() === projectId ? 'The active manuscript or registered Planning Canvas is unavailable.' : 'Switch to this Base’s project to see its story structure.' });
					return;
				}
				const failed = (error: unknown) => new Notice(error instanceof Error ? error.message : String(error));
				this.layout = renderStoryStructure(this.root, structure, {
					plannedBasis: this.plannedBasis,
					changeBasis: basis => {
						if (this.basis === basis) return;
						if (basis === 'planned' || basis === 'chapters') this.plannedBasis = basis;
						this.basis = basis;
						void this.render();
					},
					openSheet: (node, beat) => { if (activeProjectId() === projectId) void plugin.openBeatSheet(node, beat).catch(failed); },
					editGoal: () => { if (projectId && activeProjectId() === projectId) void plugin.openSceneOverview(projectId).catch(failed); },
					openScene: (path, newTab) => { if (activeProjectId() !== projectId) return; void this.app.workspace.openLinkText(path, '', newTab ? 'tab' : false); },
					showObject: nodeId => { if (activeProjectId() !== projectId) return; void planning.showPlanningObject(nodeId).catch(failed); },
					showScene: (path, fallbackNodeId) => {
						if (activeProjectId() !== projectId) return;
						void planning.showSceneInPlanning(path).then(found => found || planning.showPlanningObject(fallbackNodeId)).catch(failed);
					},
				});
				this.layout();
				const scroll = this.root.querySelector('.saga-pacing-table-scroll');
				if (scroll) scroll.scrollTop = tableScroll;
				if (focusBasis) this.root.querySelector<HTMLElement>(`[data-basis="${focusBasis}"]`)?.focus({ preventScroll: true });
			}
		}

		return plugin.registerBasesView(STORY_STRUCTURE_VIEW, {
			name: 'Story structure',
			icon: 'trending-up',
			factory: (controller, containerEl) => new StoryStructureView(controller, containerEl),
		});
	}
	return false;
}
