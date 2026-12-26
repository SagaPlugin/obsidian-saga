import { FollowWork } from './maps-follow-work';

export type FollowRequest = { id: number } & ({ kind: 'begin'; content: string } | { kind: 'take'; objectId: string; content: string; paths: { parent: string; child: string }; expand: boolean });
const work = new FollowWork();
/** No vault access, network or writes: both maps arrive as text and go back as text. */
self.onmessage = (event: MessageEvent<FollowRequest>) => {
	const request = event.data;
	try { self.postMessage({ id: request.id, result: request.kind === 'begin' ? work.begin(request.content) : work.take(request.objectId, request.content, request.paths, request.expand) }); }
	catch (error) { self.postMessage({ id: request.id, error: error instanceof Error ? error.message : 'The maps could not be compared.' }); }
};
