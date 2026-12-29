/**
 * `process.memoryUsage()` (ADR-0639): the host's own reading where it installed one (the isolate
 * host: its isolate; the parity harness: `node:process`), else the browser tab's. `NaN` where the page has
 * no number: all of it on a page that cannot measure its tab; the buffers always, a measurement does not
 * tell them from the JavaScript heap.
 */
import { NotImplementedError, pageMemoryForWorker, readTabMemory, realmRecord } from '@riftydev/io';

export interface MemoryUsage {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
}

export type EngineMemoryReading = () => MemoryUsage | undefined;

// On the realm: a Worker bootstrap and its entry can hold separate copies of this module.
const ENGINE = Symbol.for('rifty.runtime-js.engine-memory-usage.v1');
const engineOf = (): EngineMemoryReading | null =>
  (realmRecord as { [ENGINE]?: EngineMemoryReading | null })[ENGINE] ?? null;

/** Install (or with `null` remove) the host's reading of the memory its guest uses; undefined: it has none. */
export function installEngineMemoryUsage(read: EngineMemoryReading | null): void {
  Object.defineProperty(realmRecord, ENGINE, { value: read, configurable: true, writable: true });
}

/** Whether the host reads its guest's memory for itself. */
export const hasEngineMemoryUsage = (): boolean => engineOf() !== null;

/** The tab's, or `NaN` in each field. */
export function tabMemoryUsage(): MemoryUsage {
  const tab = readTabMemory(pageMemoryForWorker()?.tab);
  const none = Number.NaN;
  const measured = typeof tab === 'string' ? { rss: none, heapTotal: none, heapUsed: none } : tab;
  return { ...measured, external: none, arrayBuffers: none };
}

function read(feature: string): MemoryUsage {
  const engine = engineOf();
  if (engine !== null) {
    const usage = engine();
    if (usage === undefined)
      throw new NotImplementedError(feature, 'this host gives no reading of its guest’s memory');
    const { rss, heapTotal, heapUsed, external, arrayBuffers } = usage;
    return { rss, heapTotal, heapUsed, external, arrayBuffers };
  }
  return tabMemoryUsage();
}

export function memoryUsage(): MemoryUsage {
  return read('process.memoryUsage');
}
memoryUsage.rss = function rss(): number {
  return read('process.memoryUsage.rss').rss;
};
