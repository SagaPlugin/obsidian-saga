import { Menu, setIcon } from 'obsidian';
import { beatSections, renderIconTile, structureIcon } from '../planning/structure/story-structure-presentation';
import { formatBeatTarget, type BeatTarget } from '../planning/structure/beat-inventory';
import type { PacingBasis, StoryPlotPointMarker } from '../planning/structure/planning-story-structure';
import { isPrimaryMarker, pacingInterval, primarySceneLabel, pacingPosition, type PacingRow, type StoryPacing } from '../planning/structure/story-pacing';
import { plotPointColor } from '../planning/canvas/planning-colors';
import { sceneOverviewProgress } from '../scene-overview/scene-overview';

import type { PlotPointBeat } from '../planning/structure/planning-plot-structures';

export interface DashboardActions {
	openSheet: (nodeId?: string, beat?: PlotPointBeat) => void;
	editGoal: () => void;
	changeBasis: (basis: PacingBasis) => void;
	plannedBasis?: 'planned' | 'chapters';
}

const bases = {
	current: ['Current manuscript', 'file-text'],
	target: ['Target manuscript length', 'goal'],
	planned: ['Planned lengths', 'list-tree'],
	order: ['Scene order', 'list-ordered'],
} as const;

function button(parent: HTMLElement, label: string, icon: string, action: () => void, cls = '') {
	const el = parent.createEl('button', { cls: `saga-story-library-button ${cls}`, attr: { type: 'button' } });
	setIcon(el.createSpan(), icon);
	el.createSpan({ text: label });
	el.addEventListener('click', action);
	return el;
}

function stat(parent: HTMLElement, label: string, value: string) {
	const cell = parent.createDiv({ cls: 'saga-pacing-stat' });
	cell.createSpan({ cls: 'saga-story-stat-label', text: label });
	return cell.createEl('strong', { text: value });
}

export function basisCaption(s: StoryPacing): string {
	switch (s.basis) {
		case 'current': return `Current draft · ${s.totalWords.toLocaleString()} saved words · targets refer to finished length`;
		case 'order': return `Scene order · ordinal position across ${s.sceneCount} scenes · targets refer to finished length`;
		case 'planned': return `Planned words · ${s.denominator ? s.denominator.toLocaleString() + ' words · ' : ''}${s.goalCount} of ${s.sceneCount} scenes have goals`;
		case 'chapters': {
			const c = s.chapterCoverage;
			return !c ? 'Chapter plan unavailable' : [
				'Chapter plan', s.denominator && `${s.denominator.toLocaleString()} planned words`,
				`${c.goaled} of ${c.required} chapter budgets set`,
				c.outside && `${c.outside} ${c.outside === 1 ? 'scene outside a chapter' : 'scenes outside chapters'}`,
				s.denominator && 'Scene positions estimated by order within each chapter budget',
			].filter(Boolean).join(' · ');
		}
		case 'target': return s.projectGoal ? `Provisional draft position against ${s.projectGoal.toLocaleString()} words · ${Math.abs(s.projectGoal - s.totalWords).toLocaleString()} ${s.totalWords > s.projectGoal ? 'over goal' : 'remaining'}` : 'Target length · set a project goal in Scene overview';
	}
}

export function dashboardHeader(parent: HTMLElement, s: StoryPacing, actions: DashboardActions): void {
	const header = parent.createDiv({ cls: 'saga-pacing-card saga-pacing-header' });
	const def = s.definition;
	renderIconTile(header, def ? structureIcon(def) : 'layers');
	const intro = header.createDiv({ cls: 'saga-pacing-intro' });
	const heading = intro.createDiv({ cls: 'saga-pacing-heading' });
	heading.createEl('strong', { text: def?.name ?? 'Story structure' });
	if (def) {
		heading.createSpan({ cls: 'saga-story-pill', text: `${def.points.length} beats` });
		heading.createSpan({ cls: 'saga-story-pill is-placement', text: def.id.startsWith('custom-') ? 'Custom' : 'Built-in' });
	}
	if (def?.description) intro.createDiv({ cls: 'saga-pacing-description', text: def.description });
	const counts = s.counts;
	if (counts) {
		const metrics = header.createDiv({ cls: 'saga-pacing-inventory' });
		stat(metrics, 'Developed', `${counts.developed}/${counts.expected}`);
		stat(metrics, 'Assigned', `${counts.assigned}/${counts.expected}`);
		if (counts.omitted) stat(metrics, 'Omitted', String(counts.omitted));
		if (counts.missing) stat(metrics, 'Missing cards', String(counts.missing));
	}
	const tools = header.createDiv({ cls: 'saga-pacing-actions' });
	button(tools, 'Open Beat Sheet', 'square-arrow-out-up-right', () => actions.openSheet(), 'mod-cta');
	const edit = button(tools, 'Edit targets & goals', 'target', () => {
		const menu = new Menu();
		menu.addItem(item => item.setTitle('Edit manuscript goal').setIcon('target').onClick(actions.editGoal));
		menu.addItem(item => item.setTitle('Edit beat targets in Beat Sheet').setIcon('diamond').onClick(() => actions.openSheet()));
		const rect = edit.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom });
	});
	edit.setAttribute('aria-haspopup', 'menu');
	const bar = parent.createDiv({ cls: 'saga-pacing-card saga-pacing-basis' });
	bar.createEl('strong', { text: 'Pacing basis' });
	const group = bar.createDiv({ cls: 'saga-pacing-switch', attr: { role: 'group', 'aria-label': 'Pacing basis' } });
	const planned = s.basis === 'planned' || s.basis === 'chapters';
	const choice = (group: HTMLElement, id: string, label: string, icon: string, basis: PacingBasis, active: boolean) => {
		const el = button(group, label, icon, () => actions.changeBasis(basis));
		el.dataset.basis = id;
		el.setAttribute('aria-pressed', String(active));
	};
	for (const key of Object.keys(bases) as (keyof typeof bases)[]) {
		const [label, icon] = bases[key];
		choice(group, key, label, icon, key === 'planned' ? actions.plannedBasis ?? key : key, key === 'planned' ? planned : key === s.basis);
	}
	if (planned) {
		const plans = bar.createDiv({ cls: 'saga-pacing-switch', attr: { role: 'group', 'aria-label': 'Planned pacing basis' } });
		choice(plans, 'scene-plan', 'Scene plan', 'file-text', 'planned', s.basis === 'planned');
		choice(plans, 'chapter-plan', 'Chapter plan', 'folder', 'chapters', s.basis === 'chapters');
	}
	const length = bar.createDiv({ cls: 'saga-pacing-length' });
	stat(length, 'Project goal', s.projectGoal?.toLocaleString() ?? 'Unset');
	stat(length, 'Current draft', s.totalWords.toLocaleString());
	const progress = sceneOverviewProgress(s.totalWords, s.projectGoal);
	const value = stat(length, 'Progress', progress ? `${progress.percent}%` : '—');
	if (progress) value.createEl('progress', { attr: { value: progress.fill, max: 100, 'aria-label': `${progress.percent}% of project goal` } });
}

export function chartHeading(parent: HTMLElement, s: StoryPacing): void {
	const head = parent.createDiv({ cls: 'saga-pacing-chart-head' });
	head.createEl('h4', { text: 'Tension & pacing' });
	if (!s.definition) return;
	const sections = beatSections(s.definition).filter(section => section.name);
	if (!sections.length) return;
	const strip = head.createDiv({ cls: 'saga-pacing-sections', attr: { 'aria-label': 'Framework sections in definition order' } });
	for (const section of sections) {
		const ranges = section.beats.flatMap(beat => beat.placement ? [beat.placement] : []);
		const bounds = ranges.length === section.beats.length ? { start: Math.min(...ranges.map(r => r.start)), end: Math.max(...ranges.map(r => r.end)) } : null;
		const extent = bounds ? formatBeatTarget(bounds) : '';
		const segment = strip.createDiv({ cls: 'saga-pacing-section', attr: { title: [
			extent && `Beat recommendations span ${extent}`, ...section.beats.map(b => b.label),
		].filter(Boolean).join(' · ') } });
		segment.setCssProps({ '--saga-section-weight': String(bounds && bounds.end > bounds.start ? bounds.end - bounds.start : section.beats.length) });
		segment.createEl('strong', { text: section.name });
		segment.createSpan({ text: extent || `${section.beats.length} ${section.beats.length === 1 ? 'beat' : 'beats'}` });
	}
}

function targetTitle(target: BeatTarget, length: number | null): string {
	const range = formatBeatTarget(target);
	if (!length) return range;
	const first = Math.round(target.start * length / 100).toLocaleString(), last = Math.round(target.end * length / 100).toLocaleString();
	return `${range} · ${first}${first === last ? '' : '–' + last} words`;
}

/** Compact separate lanes for guidance, author targets and Phase coverage. Overlapping ranges keep their own lane. */
export function chartLayers(chart: HTMLElement, s: StoryPacing, actions: DashboardActions, reveal: (marker: StoryPlotPointMarker) => void): void {
	const host = chart.createDiv({ cls: 'saga-pacing-layers' });
	const referenceLength = s.basis === 'planned' || s.basis === 'chapters' ? s.denominator : s.projectGoal;
	for (const layer of ['recommendation', 'personal', 'phase'] as const) {
		const items = s.rows.filter(row => row.status !== 'Omitted').flatMap(row => {
			const target = layer === 'personal' ? row.personal : row.beat.placement;
			if (layer === 'phase') return row.spans.map(span => ({ row, ...span, detail: pacingInterval(span.start, span.end) }));
			return target ? [{ row, start: target.start / 100, end: target.end / 100, detail: targetTitle(target, referenceLength) }] : [];
		}).sort((a, b) => a.start - b.start);
		if (!items.length) continue;
		const rail = host.createDiv({ cls: 'saga-pacing-rail' }), ends: number[] = [];
		for (const { row, start, end, detail } of items) {
			let lane = ends.findIndex(x => x + 0.009 * s.axisEnd < start);
			if (lane < 0) lane = ends.length;
			ends[lane] = end;
			const title = `${row.beat.label} · ${layer === 'phase' ? 'Phase coverage' : layer === 'personal' ? 'Personal target' : 'Recommendation'} · ${detail}`;
			const mark = rail.createEl('button', { cls: `saga-pacing-range is-${layer}${start === end ? ' is-point' : ''}`, attr: { type: 'button', title, 'aria-label': title } });
			mark.dataset.beat = row.beat.subtype;
			mark.setCssProps({ '--saga-range-start': `${start / s.axisEnd * 100}%`, '--saga-range-width': `${(end - start) / s.axisEnd * 100}%`,
				'--saga-range-lane': String(lane), '--saga-story-point-color': plotPointColor(row.beat.index, row.beat.count) ?? 'var(--interactive-accent)' });
			mark.addEventListener('click', () => {
				if (layer === 'phase' && row.markers[0]) reveal(row.markers[0]);
				else actions.openSheet(row.nodeId, row.beat);
			});
		}
		rail.setCssProps({ '--saga-range-lanes': String(ends.length) });
	}
}

export function chartLegend(chart: HTMLElement, s: StoryPacing): void {
	const legend = chart.createDiv({ cls: 'saga-pacing-legend' });
	const item = (kind: string, label: string) => {
		const el = legend.createSpan();
		el.createSpan({ cls: `saga-pacing-swatch is-${kind}` });
		el.createSpan({ text: label });
	};
	if (s.tension.length) item('tension', 'Tension');
	if (s.rows.some(r => r.beat.placement && r.status !== 'Omitted')) item('recommendation', 'Recommendation');
	if (s.rows.some(r => r.personal && r.status !== 'Omitted')) item('personal', 'Personal target');
	if (s.rows.some(r => r.spans.length)) item('phase', 'Phase coverage');
	if (s.rows.some(r => r.markers.length && r.beat.kind === 'Moment')) item('actual', 'Moment placement');
}

export function dashboardReview(parent: HTMLElement, s: StoryPacing, actions: DashboardActions,
	reveal: (marker: StoryPlotPointMarker) => void, openScene: (path: string, newTab: boolean) => void, showObject: (id: string) => void): void {
	const lower = parent.createDiv({ cls: 'saga-story-lower' });
	const tableCard = lower.createDiv({ cls: 'saga-pacing-card saga-pacing-table' });
	tableCard.createEl('h4', { text: s.counts ? `Beat placements (${s.rows.length})` : 'Beat placements' });
	if (s.plotPointNotice) tableCard.createDiv({ cls: 'saga-story-note', text: s.plotPointNotice });
	if (s.rows.length) {
		const scroll = tableCard.createDiv({ cls: 'saga-pacing-table-scroll' });
		const table = scroll.createEl('table');
		const head = table.createTHead().insertRow();
		for (const text of ['#', 'Beat', 'Type', 'Recommendation', 'Personal target', s.basis === 'chapters' ? 'Estimated placement' : 'Placement', 'Assigned to', 'Status']) head.createEl('th', { text, attr: { scope: 'col' } });
		const body = table.createTBody();
		for (const row of s.rows) {
			const tr = body.insertRow();
			tr.dataset.beat = row.beat.subtype;
			tr.createEl('td', { text: String(row.beat.index + 1) });
			const name = tr.createEl('td').createEl('button', { cls: 'saga-story-link', attr: { type: 'button', title: row.markers.length ? 'Reveal on Planning Canvas' : 'Open Beat Sheet' } });
			name.createSpan({ cls: 'saga-story-diamond' }).setCssProps({ '--saga-story-point-color': plotPointColor(row.beat.index, row.beat.count) ?? 'var(--interactive-accent)' });
			name.createSpan({ text: row.beat.label });
			name.addEventListener('click', () => row.markers[0] ? reveal(row.markers[0]) : actions.openSheet(row.nodeId, row.beat));
			tr.createEl('td', { text: row.beat.kind });
			const relevant = s.basis === 'planned' || s.basis === 'chapters' ? s.denominator : s.projectGoal;
			tr.createEl('td', { text: formatBeatTarget(row.beat.placement) || '—', attr: { title: row.beat.placement ? targetTitle(row.beat.placement, relevant) : row.beat.placementNote ?? '' } });
			const personal = tr.createEl('td');
			if (row.nodeId) {
				const target = personal.createEl('button', { cls: 'saga-story-link', text: formatBeatTarget(row.personal) || 'Set…', attr: { type: 'button',
					title: row.personal ? `${targetTitle(row.personal, relevant)} · Edit in Beat Sheet` : 'Set personal target in Beat Sheet' } });
				target.addEventListener('click', () => actions.openSheet(row.nodeId, row.beat));
			} else personal.setText('—');
			const placement = tr.createEl('td');
			if (row.spans.length) placement.setText(row.spans.map(span => pacingInterval(span.start, span.end)).join(', '));
			else if (row.markers.length) for (const m of row.markers) {
				const primary = primarySceneLabel(row, m);
				placement.createDiv({ text: `${m.start === m.end ? '≈' : ''}${pacingPosition(m.position)}${primary ? ' ★' : ''}`,
					attr: { title: `${m.target.name} · approximate midpoint${primary ? ` · ${primary}` : ''}` } });
			} else placement.setText('—');
			const assignments = tr.createEl('td');
			for (const a of row.assignments) {
				const link = assignments.createEl('button', { cls: 'saga-story-link', text: a.name, attr: { type: 'button', title: `${a.kind === 'scene' ? 'Open scene' : 'Reveal chapter'} · ${a.path}` } });
				link.addEventListener('click', () => a.kind === 'scene' ? openScene(a.path, false) : showObject(a.nodeId));
				if (a.kind === 'scene') {
					link.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); });
					link.addEventListener('auxclick', e => { if (e.button === 1) { e.preventDefault(); openScene(a.path, true); } });
				}
			}
			if (!row.assignments.length) assignments.setText('—');
			const status = tr.createEl('td').createSpan({ cls: 'saga-pacing-status', text: row.status });
			status.toggleClass('is-good', row.status === 'Within window');
			status.toggleClass('is-review', ['Before window', 'After window', 'Crosses window', 'Gap at window', 'Identity conflict'].includes(row.status));
			if (row.note) placement.createDiv({ cls: 'saga-pacing-detail', text: row.note });
		}
	}
	const side = lower.createDiv({ cls: 'saga-pacing-side' });
	const totals = side.createDiv({ cls: 'saga-pacing-card saga-pacing-totals' });
	stat(totals, 'Words', s.totalWords.toLocaleString());
	stat(totals, 'Scenes', String(s.sceneCount));
	stat(totals, 'Scenes with tension', String(s.tensionCount));
	stat(totals, 'Plot points', s.counts ? String(s.rows.filter(row => row.nodeId).length) : '—');
	const notes = side.createDiv({ cls: 'saga-pacing-card saga-pacing-observations' });
	const title = notes.createEl('h4');
	setIcon(title.createSpan(), 'chart-no-axes-column');
	title.createSpan({ text: 'Observations' });
	const note = (topic: string, detail: string, action?: [string, () => void]) => {
		const item = notes.createDiv({ cls: 'saga-pacing-observation' });
		setIcon(item.createSpan(), 'info');
		const copy = item.createDiv();
		copy.createEl('strong', { text: topic });
		copy.createDiv({ cls: 'saga-pacing-detail', text: detail });
		if (action) button(item, action[0], 'arrow-up-right', action[1]);
	};
	if (s.plotPointNotice) note('Planning Canvas', s.plotPointNotice);
	if (s.basis === 'target' && !s.projectGoal) note('Project goal unset', 'Set the finished manuscript length to position saved words on this basis.', ['Set goal', actions.editGoal]);
	if (s.basis === 'planned' && s.sceneCount > s.goalCount) note('Incomplete scene goals', `${s.goalCount} of ${s.sceneCount} scenes have a length goal. Full planned positions are unavailable.`);
	if (s.chapterCoverage) {
		if (!s.denominator) note('Incomplete chapter plan', 'Full planned ranges require a chapter budget for every scene and every empty chapter.');
		if (s.chapterCoverage.nestedGoals) note('Nested goals', 'The parent chapter goal covers its descendants and supplies their shared range.');
	}
	if (!s.totalWords && (s.basis === 'current' || s.basis === 'target')) note('No saved words', 'Scene order can place assignments in an unwritten manuscript.');
	if (s.shownTensionCount < s.tensionCount) note('Filtered tension', `${s.shownTensionCount} of ${s.tensionCount} scenes with tension match this Base. Placements use the full manuscript.`);
	const groups = new Map<string, PacingRow[]>();
	for (const row of s.rows) {
		if (row.status === 'Omitted') continue;
		const key = ['Placed', 'Within window', 'Multiple placements'].includes(row.status) ? row.note ? 'Placement details' : '' : row.status;
		if (!key) continue;
		const group = groups.get(key);
		if (group) group.push(row); else groups.set(key, [row]);
	}
	for (const [status, rows] of groups) {
		const first = rows[0]!;
		let detail = rows.map(r => r.beat.label).join(', ');
		if (['Before window', 'After window', 'Crosses window', 'Gap at window'].includes(status)) {
			const intended = first.personal ?? first.beat.placement;
			const primary = first.markers.find(m => isPrimaryMarker(first, m));
			const placed = first.beat.kind === 'Phase' ? first.spans.map(span => pacingInterval(span.start, span.end)).join(', ')
				: pacingPosition((primary ?? first.markers[0]!).position);
			detail = `${first.beat.label} at ${placed} · ${first.personal ? 'personal target' : 'recommendation'} ${formatBeatTarget(intended)}${rows.length > 1 ? ` · +${rows.length - 1} more` : ''}.`;
		}
		note(`${status} · ${rows.length}`, detail, ['Review', () => actions.openSheet(first.nodeId, first.beat)]);
	}
	if (!notes.querySelector('.saga-pacing-observation')) note('No observations on this basis',
		s.basis === 'order' || s.basis === 'current' ? 'Finished-length comparisons are available on the target and planned-length bases.' : 'Comparable placements fall inside their intended windows.');
}
