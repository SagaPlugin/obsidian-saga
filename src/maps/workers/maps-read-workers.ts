import { parseStoredMap } from '../atlas/maps-atlas-model';
import { freezeRead, summarizeStored, type AtlasSummary, type MapSummary } from '../storage/maps-storage-summary';
import { MAPS_READ_WORKER_SOURCE } from './maps-read-worker-source';

interface Job { id: number; path: string; content: string; resolve(value: MapSummary | AtlasSummary): void; reject(error: Error): void; }
interface Slot { worker: Worker; job?: Job; }
/** One store's bounded cold-read work. Warm catalogs create no workers; the last preflight releases every worker/URL. */
export class MapsReadWorkers {
  private users = 0;
  private sequence = 0;
  private url = '';
  private slots: Slot[] = [];
  private pending: Job[] = [];
  private disposed = false;
  private unavailable = false;
  readonly metrics = { completed: 0, milliseconds: 0, longest: 0, fallbacks: 0, failure: '' };
  get usable(): boolean { return !this.disposed && !this.unavailable && !!MAPS_READ_WORKER_SOURCE && typeof Worker === 'function' && typeof URL.createObjectURL === 'function'; }
  get active(): number { return this.slots.length; }
  retain(): void { this.users++; }
  release(): void { this.users--; this.idle(); }
  read(path: string, content: string): Promise<MapSummary | AtlasSummary> {
    if (this.disposed) return Promise.reject(new Error('Maps is closed.'));
    return new Promise((resolve, reject) => { this.pending.push({ id: ++this.sequence, path, content, resolve, reject }); this.pump(); });
  }
  private main(job: Job): void {
    this.metrics.fallbacks++;
    try { job.resolve(summarizeStored({ path: job.path, document: parseStoredMap(job.content), stale: false })); }
    catch (error) { job.reject(error instanceof Error ? error : new Error('Invalid map.')); }
  }
  private pump(): void {
    if (this.disposed) return;
    if (!this.usable) { for (const job of this.pending.splice(0)) this.main(job); return; }
    while (this.pending.length) {
      let slot = this.slots.find(item => !item.job);
      if (!slot && this.slots.length < 2) {
        try {
          this.url ||= URL.createObjectURL(new Blob([MAPS_READ_WORKER_SOURCE!], { type: 'text/javascript' }));
          const worker = new Worker(this.url); slot = { worker }; this.slots.push(slot);
          const held = slot;
          worker.onmessage = (event: MessageEvent<{ id: number; summary?: MapSummary | AtlasSummary; error?: string; milliseconds?: number }>) => {
            const job = held.job, result = event.data;
            if (!job || this.disposed) return;
            if (result.id !== job.id || !result.summary && typeof result.error !== 'string' || result.summary && result.summary.path !== job.path) { this.failed('Invalid Maps read worker response.'); return; }
            held.job = undefined;
            if (result.summary) { this.metrics.completed++; const ms = result.milliseconds ?? 0; this.metrics.milliseconds += ms; this.metrics.longest = Math.max(this.metrics.longest, ms); job.resolve(freezeRead(result.summary)); }
            else job.reject(new Error(result.error));
            this.pump(); this.idle();
          };
          worker.onerror = event => { event.preventDefault?.(); this.failed(event.message); };
        } catch (error) { this.failed(String(error)); return; }
      }
      if (!slot) return;
      const job = this.pending.shift()!; slot.job = job;
      try { slot.worker.postMessage({ id: job.id, path: job.path, content: job.content }); }
      catch (error) { this.failed(String(error)); return; }
    }
  }
  private failed(message: string): void {
    this.metrics.failure = message;
    this.unavailable = true;
    const jobs = [...this.slots.flatMap(slot => slot.job ? [slot.job] : []), ...this.pending.splice(0)];
    this.stop();
    for (const job of jobs) this.main(job);
  }
  private idle(): void { if (!this.users && !this.pending.length && this.slots.every(slot => !slot.job)) this.stop(); }
  private stop(): void {
    for (const { worker } of this.slots) { worker.onmessage = null; worker.onerror = null; worker.terminate(); }
    this.slots = [];
    if (this.url) URL.revokeObjectURL(this.url); this.url = '';
  }
  dispose(): void {
    this.disposed = true;
    for (const job of [...this.slots.flatMap(slot => slot.job ? [slot.job] : []), ...this.pending.splice(0)]) job.reject(new Error('Maps is closed.'));
    this.stop();
  }
}
