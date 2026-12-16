import { addIcon, BasesView, Menu, removeIcon, requireApiVersion, type Plugin, type QueryController } from 'obsidian';
import type { PlanningService } from '../planning/planning-service';
import {
	PLOTLINE_BASE_PROJECT_KEY,
	PLOTLINE_ICON,
	PLOTLINE_ICON_SVG,
	PLOTLINE_TIMELINE_VIEW,
	renderPlotlineTimeline,
	renderSeriesPlotlineTimeline,
	SERIES_BASE_KEY,
	SERIES_PLOTLINE_TIMELINE_VIEW,
	seriesPlotlineTimeline,
	type SeriesPlotlineTimelineScene,
} from '../planning/storylines/planning-plotline-base';
import { seriesStorylineDetail, type SeriesStorylineEntry } from '../planning/storylines/planning-series-storylines';
import { configuredPathContains, normalizeConfiguredRoot, orderedSeriesProjects, type ProjectSettingsState } from '../core/projects';
import { manuscriptScenePaths } from '../timeline/events/timeline-event';
import { isDomInstance } from '../shared/dom-instance';

/** What the Plotline timeline views need from the plugin besides Planning. */
export interface PlotlineTimelineHost {
	activeProjectId: () => string | null;
	settings: () => Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'>;
	/** Project/Series settings transitions (membership, order, manuscript roots). */
	subscribe: (listener: () => void) => () => void;
}

/**
 * Registers Saga's "Plotline timeline" and "Series plotline timeline" Bases views. Guarded by
 * `requireApiVersion`: Obsidian < 1.10 has no Bases API (the manifest allows 1.7.2), and `registerBasesView`
 * returns false when Bases is disabled in the vault. The classes are defined inside the guard because
 * `BasesView` is undefined on older Obsidian and a top-level subclass would fail at load.
 */
export function registerPlotlineTimelineView(plugin: Plugin, planning: PlanningService, host: PlotlineTimelineHost): boolean {
	if (requireApiVersion('1.10.0')) {
		class PlotlineTimelineView extends BasesView {
			readonly type = PLOTLINE_TIMELINE_VIEW;
			private readonly root: HTMLElement;
			private signature = '';

			constructor(controller: QueryController, containerEl: HTMLElement) {
				super(controller);
				this.root = containerEl.createDiv({ cls: 'saga-plotline-timeline' });
			}

			onload(): void { this.register(planning.subscribe(() => this.render())); }
			onunload(): void { this.root.remove(); }
			onDataUpdated(): void { this.render(); }

			/** Derived on every service emit or query result, but the DOM is rebuilt only when the output changed. */
			private render(): void {
				// The query result arrives after construction; until then there is nothing to show.
				if (!this.data) return;
				const stored = this.config?.get(PLOTLINE_BASE_PROJECT_KEY);
				const projectId = typeof stored === 'string' && stored ? stored : host.activeProjectId();
				const timeline = projectId ? planning.plotlineTimeline(projectId, new Set(this.data.data.map(entry => entry.file.path))) : null;
				const signature = JSON.stringify(timeline && [timeline.scenes,
					timeline.rows.map(row => [row.plotline.id, row.plotline.name, row.plotline.path, row.plotline.color, row.columns])]);
				if (signature === this.signature) return;
				this.signature = signature;
				this.root.empty();
				if (!timeline) {
					this.root.createDiv({ cls: 'saga-plotline-timeline-message',
						text: 'This Base belongs to a Saga project that is not active. Switch to that project to see its plotline timeline.' });
					return;
				}
				if (!timeline.rows.length) {
					this.root.createDiv({ cls: 'saga-plotline-timeline-message', text: 'No plotlines yet.' });
					return;
				}
				renderPlotlineTimeline(this.root, timeline, {
					openScene: path => { void this.app.workspace.openLinkText(path, '', false); },
					openPlotline: path => { void this.app.workspace.openLinkText(path, '', false); },
				});
			}
		}

		/**
		 * The Series Plotline timeline (`Series plotlines.base`): a lane per Series plotline — connected chains and
		 * unconnected local Plotlines — over each member's own scene block in Series order. Data comes from
		 * Planning's Series derivation (`seriesStorylineView`), the Base query (which scenes are shown) and each
		 * member's manuscript order; it writes nothing and stores nothing.
		 */
		class SeriesPlotlineTimelineView extends BasesView {
			readonly type = SERIES_PLOTLINE_TIMELINE_VIEW;
			private readonly root: HTMLElement;
			private signature = '';
			private timer: number | null = null;
			/** Ordered manuscript scene paths per root; a root is dropped on any create/delete/rename inside it. */
			private scenes = new Map<string, string[]>();

			constructor(controller: QueryController, containerEl: HTMLElement) {
				super(controller);
				this.root = containerEl.createDiv({ cls: 'saga-plotline-timeline is-series' });
			}

			onload(): void {
				// Only emits that changed storyline inputs (not Canvas selection); coalesced, and the DOM follows the output signature.
				this.register(planning.subscribeStorylines(() => this.schedule()));
				this.register(host.subscribe(() => this.schedule()));
				const touched = (path: string) => {
					let changed = false;
					for (const root of [...this.scenes.keys()]) if (configuredPathContains(root, path)) { this.scenes.delete(root); changed = true; }
					if (changed) this.schedule();
				};
				this.registerEvent(this.app.vault.on('create', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('delete', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('rename', (file, oldPath) => { touched(oldPath); touched(file.path); }));
			}
			onunload(): void {
				if (this.timer !== null) window.clearTimeout(this.timer);
				this.timer = null;
				this.root.remove();
			}
			onDataUpdated(): void { this.schedule(); }

			private schedule(): void {
				if (this.timer !== null) return;
				this.timer = window.setTimeout(() => { this.timer = null; this.render(); }, 150);
			}

			private scenePaths(root: string): string[] {
				let paths = this.scenes.get(root);
				if (!paths) { paths = manuscriptScenePaths(this.app, root); this.scenes.set(root, paths); }
				return paths;
			}

			private message(text: string): void {
				if (this.signature === text) return;
				this.signature = text;
				this.root.empty();
				this.root.createDiv({ cls: 'saga-plotline-timeline-message', text });
			}

			private render(): void {
				if (!this.data) return;
				const settings = host.settings();
				const stored = this.config?.get(SERIES_BASE_KEY);
				const active = settings.projects.find(project => project.id === settings.activeProjectId);
				const seriesId = typeof stored === 'string' && stored ? stored : active?.seriesId ?? null;
				const series = seriesId ? settings.series.find(record => record.id === seriesId) : undefined;
				if (!series) {
					this.message(seriesId ? 'This Base belongs to a Saga Series that no longer exists.' : 'Choose a Saga Series to see its plotline timeline.');
					return;
				}
				const view = planning.seriesStorylineView(series.id);
				if (!view) { this.message(`Switch to a project in ${series.name} to see its Series plotline timeline.`); return; }
				const members = orderedSeriesProjects(settings.projects, series.id);
				const shown = new Set(this.data.data.map(entry => entry.file.path));
				// Each member's shown scenes in its own manuscript order, with the Series plotlines each belongs to.
				const scenes = new Map<string, SeriesPlotlineTimelineScene[]>(members.map(member => {
					const root = normalizeConfiguredRoot(member.manuscriptRoot);
					return [member.id, (root ? this.scenePaths(root) : []).filter(path => shown.has(path))
						.map(path => ({ path, keys: view.sceneStorylines(member.id, path).plotlines }))];
				}));
				const timeline = seriesPlotlineTimeline(view.plotlines, members.map(({ id, name }) => ({ id, name })), scenes);
				const signature = JSON.stringify([timeline.columns, timeline.projects, timeline.rows.map(row => [row.entry.key, row.entry.name,
					row.entry.color, seriesStorylineDetail(row.entry), row.entry.segments.map(segment => segment.record.path), row.blocks])]);
				if (signature === this.signature) return;
				this.signature = signature;
				this.root.empty();
				if (!timeline.rows.length) { this.root.createDiv({ cls: 'saga-plotline-timeline-message', text: `${series.name} has no plotlines yet.` }); return; }
				renderSeriesPlotlineTimeline(this.root, timeline, {
					openScene: path => { void this.app.workspace.openLinkText(path, '', false); },
					openEntry: (entry, event) => this.openEntry(entry, event),
					detail: seriesStorylineDetail,
				});
			}

			/** One segment opens its note; a chain across books offers each book's note. Never switches project. */
			private openEntry(entry: SeriesStorylineEntry, event: MouseEvent): void {
				const open = (path: string) => { void this.app.workspace.openLinkText(path, '', false); };
				if (entry.segments.length === 1) { open(entry.segments[0]!.record.path); return; }
				const menu = new Menu();
				for (const segment of entry.segments) menu.addItem(item => item.setTitle(`${segment.projectName}: ${segment.record.name}`)
					.setIcon(PLOTLINE_ICON).onClick(() => open(segment.record.path)));
				// Anchored to the label, so keyboard activation (no pointer position) opens it in place too.
				const rect = isDomInstance(event.currentTarget, HTMLElement) ? event.currentTarget.getBoundingClientRect() : null;
				if (rect) menu.showAtPosition({ x: rect.left, y: rect.bottom });
				else menu.showAtMouseEvent(event);
			}
		}

		addIcon(PLOTLINE_ICON, PLOTLINE_ICON_SVG);
		plugin.register(() => removeIcon(PLOTLINE_ICON));
		const project = plugin.registerBasesView(PLOTLINE_TIMELINE_VIEW, {
			name: 'Plotline timeline',
			icon: PLOTLINE_ICON,
			factory: (controller, containerEl) => new PlotlineTimelineView(controller, containerEl),
		});
		const series = plugin.registerBasesView(SERIES_PLOTLINE_TIMELINE_VIEW, {
			name: 'Series plotline timeline',
			icon: PLOTLINE_ICON,
			factory: (controller, containerEl) => new SeriesPlotlineTimelineView(controller, containerEl),
		});
		return project && series;
	}
	return false;
}
