/**
 * `process.memoryUsage()` (ADR-0639): the host's own reading where it installed one (the isolate
 * host: its isolate; the parity harness: `node:process`), else the browser tab's. The tab's
 * measurement does not tell buffers from the JavaScript heap, so those fields are `NaN`.
 */
import { NotImplementedError, pageMemoryForWorker, readTabMemory } from '@riftydev/io';

export interface MemoryUsage {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
}

export type EngineMemoryReading = () => MemoryUsage | undefined;

let engine: EngineMemoryReading | null = null;

/** Install (or with `null` remove) the host's reading of the memory its guest uses; undefined: it has none. */
export function installEngineMemoryUsage(read: EngineMemoryReading | null): void {
  engine = read;
}

function read(feature: string): MemoryUsage {
  if (engine !== null) {
    const usage = engine();
    if (usage === undefined)
      throw new NotImplementedError(feature, 'this host gives no reading of its guest’s memory');
    const { rss, heapTotal, heapUsed, external, arrayBuffers } = usage;
    return { rss, heapTotal, heapUsed, external, arrayBuffers };
  }
  const tab = readTabMemory(pageMemoryForWorker()?.tab);
  if (typeof tab === 'string') throw new NotImplementedError(feature, tab);
  return { ...tab, external: Number.NaN, arrayBuffers: Number.NaN };
}

export function memoryUsage(): MemoryUsage {
  return read('process.memoryUsage');
}
memoryUsage.rss = function rss(): number {
  return read('process.memoryUsage.rss').rss;
};
