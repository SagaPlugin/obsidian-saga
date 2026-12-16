import { projectReferenceValue, type SagaProject } from '../core/projects';

const VALID_ID = /^[a-z0-9][a-z0-9_-]*$/iu;

/** The suffix is the identity; the human-readable prefix is descriptive only. */
export function parseSagaBookValue(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	if (VALID_ID.test(value) && !value.includes('--')) return value;
	const separator = value.lastIndexOf('--');
	if (separator < 1) return VALID_ID.test(value) ? value : null;
	const id = value.slice(separator + 2);
	return id && VALID_ID.test(id) ? id : null;
}

export function formatSagaBookValue(project: Pick<SagaProject, 'name' | 'id'>): string {
	if (!VALID_ID.test(project.id)) throw new Error('The project ID is invalid.');
	return projectReferenceValue(project.name, project.id);
}
