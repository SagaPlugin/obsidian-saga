import { TFile, TFolder, type Vault } from 'obsidian';
import { resolveEffectivePlanningScope, validateProjectRoots, type SagaProject, type SagaSeries } from '../core/projects';

/** Called inside the existing serialized configuration transaction, after the root is durable. */
export async function ensurePrimaryPlanningCanvases(vault: Vault, projects: SagaProject[], series: SagaSeries[],
	commit: (projects: SagaProject[]) => Promise<void>): Promise<void> {
	let current = projects;
	const kind = (path: string) => { const item = vault.getAbstractFileByPath(path);
		return item instanceof TFolder ? 'folder' as const : item instanceof TFile ? 'file' as const : 'missing' as const; };
	const errors: string[] = [];
	for (const project of projects) {
		const scope = resolveEffectivePlanningScope({ projects: current, series }, project.id, kind);
		if (!scope.root || scope.status === 'ready') continue;
		if (scope.root !== '/' && kind(scope.root) !== 'folder') continue;
		if (scope.status !== 'unregistered') continue; // Conflicting configuration requires an explicit Settings choice.
		try {
			const stem = Array.from(project.name, char => char.charCodeAt(0) < 32 ? '_' : char).join('')
				.replace(/[<>:"/\\|?*]/gu, '_').trim().replace(/[. ]+$/u, '') || 'Planning';
			const safeStem = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(stem) ? `_${stem}` : stem;
			let path = '', selected: TFile | null = null;
			for (let number = 0; ; number++) {
				path = `${scope.root === '/' ? '' : `${scope.root}/`}${safeStem}${number ? ` (${number})` : ''}.canvas`;
				const existing = vault.getAbstractFileByPath(path);
				if (!existing) break;
				if (!(existing instanceof TFile) || current.some(item => item.planningCanvas === path)) continue;
				try {
					const data = JSON.parse(await vault.read(existing)) as { nodes?: unknown; edges?: unknown; saga?: { kind?: unknown; projectId?: unknown } };
					if (Array.isArray(data.nodes) && Array.isArray(data.edges) && data.saga?.kind === 'primary-canvas'
						&& data.saga.projectId === project.id) { selected = existing; break; }
				} catch { /* Unrelated/invalid content is never adopted or overwritten. */ }
			}
			if (!selected) selected = await vault.create(path, JSON.stringify({ nodes: [], edges: [], saga: { kind: 'primary-canvas', projectId: project.id } }, null, 2));
			if (!(selected instanceof TFile) || vault.getAbstractFileByPath(path) !== selected) throw new Error('Canvas creation did not produce a file.');
			const next = current.map(item => item.id === project.id ? { ...item, planningCanvas: path } : item);
			const issue = validateProjectRoots(next, kind, series)[0]; if (issue) throw new Error(issue.message);
			await commit(next); current = next;
		} catch (error) { errors.push(`${project.name}: ${error instanceof Error ? error.message : String(error)}`); }
	}
	if (errors.length) throw new Error(`Planning root saved, but Canvas setup needs attention. Existing files were preserved. ${errors.join(' ')}`);
}
