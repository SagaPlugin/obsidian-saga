import { orderBinderPaths } from '../../binder/binder-selection';

interface WordRange { start: number; end: number }

/** The nearest registered Chapter at or above a physical path. */
function enclosing<T>(path: string, chapters: ReadonlyMap<string, T>): T | undefined {
	for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) {
		const value = chapters.get(path.slice(0, end));
		if (value !== undefined) return value;
	}
	return undefined;
}

/** Chapter budgets cover descendants. A funded ancestor owns its entire interval, including any nested goals. */
export function chapterPlan(scenes: readonly { path: string }[], chapters: ReadonlyMap<string, number | null>) {
	const budgets = new Map<string, WordRange>(), chapterPaths = new Map<string, string>();
	const containers = new Set<string>(), missing = new Set<string>();
	const parents = new Map<string, string>();
	let total = 0, outside = 0, nestedGoals = 0;
	for (const path of orderBinderPaths([...chapters.keys()])) {
		const parentPath = path.substring(0, path.lastIndexOf('/'));
		const parent = enclosing(parentPath, chapterPaths);
		if (parent) { containers.add(parent); parents.set(path, parent); }
		chapterPaths.set(path, path);
		const goal = chapters.get(path);
		if (!goal) continue;
		if (enclosing(parentPath, budgets)) { nestedGoals++; continue; }
		budgets.set(path, { start: total, end: total + goal });
		total += goal;
	}
	// Empty leaf Chapters need goals too. An unfunded container can be fully planned by its children.
	for (const path of chapterPaths.keys()) {
		if (!containers.has(path) && !enclosing(path, budgets)) missing.add(path);
	}
	const scenesByBudget = new Map<WordRange, string[]>();
	for (const { path } of scenes) {
		const range = enclosing(path, budgets);
		if (range) {
			const members = scenesByBudget.get(range);
			if (members) members.push(path); else scenesByBudget.set(range, [path]);
		} else {
			const chapter = enclosing(path, chapterPaths);
			if (chapter) missing.add(chapter);
			else outside++;
		}
	}
	const sceneRanges = new Map<string, WordRange>(), chapterRanges = new Map<string, WordRange[]>();
	const include = (path: string, range: WordRange) => {
		const spans = chapterRanges.get(path) ?? [];
		const last = spans.at(-1);
		if (last?.end === range.start) last.end = range.end;
		else spans.push({ ...range });
		chapterRanges.set(path, spans);
	};
	for (const [path, range] of budgets) {
		// Whole-budget assignments include empty planned chapters. Containers can cover disjoint budgets.
		for (let chapter: string | undefined = path; chapter; chapter = parents.get(chapter)) include(chapter, range);
		const members = scenesByBudget.get(range) ?? [];
		// Equal shares express scene order inside this budget. They are never written as scene goals.
		const boundary = (index: number) => range.start + (range.end - range.start) * (index / members.length);
		members.forEach((scene, index) => {
			const slot = { start: boundary(index), end: boundary(index + 1) };
			sceneRanges.set(scene, slot);
			for (let nested = enclosing(scene, chapterPaths); nested && nested !== path; nested = parents.get(nested)) include(nested, slot);
		});
	}
	return { denominator: !missing.size && !outside && total > 0 ? total : null, sceneRanges, chapterRanges,
		coverage: { goaled: budgets.size, required: budgets.size + missing.size, outside, nestedGoals } };
}
