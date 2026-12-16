import { parseStoredMap } from '../atlas/maps-atlas-model';
import { summarizeStored } from '../storage/maps-storage-summary';

/** No vault access, network or writes: validate every byte before deriving the ordinary catalog summary. */
self.onmessage = (event: MessageEvent<{ id: number; path: string; content: string }>) => {
  const { id, path, content } = event.data;
  try {
    const started = performance.now(), document = parseStoredMap(content);
    const summary = summarizeStored({ path, document, stale: false });
    self.postMessage({ id, summary, milliseconds: performance.now() - started });
  } catch (error) { self.postMessage({ id, error: error instanceof Error ? error.message : 'Invalid map.' }); }
};
