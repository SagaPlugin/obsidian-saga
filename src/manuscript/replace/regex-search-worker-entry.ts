import { searchRegex, type RegexSearchRequest } from './replace-text';

/** No vault, editor or network access: run one bounded regular-expression search over the texts it is sent. */
self.onmessage = (event: MessageEvent<{ id: number; request: RegexSearchRequest }>) => {
	const { id, request } = event.data;
	try { self.postMessage({ id, result: searchRegex(request) }); }
	catch (error) { self.postMessage({ id, error: error instanceof Error ? error.message : 'Invalid regular expression.' }); }
};
