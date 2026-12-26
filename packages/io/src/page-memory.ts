import { isWorker } from './browser-globals.ts';
import { realmRecord } from './realm-record.ts';
import { type TabMemoryBuffer, pageTabMemory } from './tab-memory.ts';

/** What a page reads about memory for its Workers, which have no such API. */
export interface PageMemory {
  readonly heapSizeLimit?: number;
  readonly tab?: TabMemoryBuffer;
}

// A Worker bootstrap and its entry can contain separate copies of io. A function: no walk of a
// realm's objects reaches the shared buffer.
const PAGE_MEMORY = Symbol.for('rifty.host.page-memory.v1');

function validLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** A raw Worker can also be started by an external host. */
export function inheritPageMemory(memory: unknown): void {
  if (typeof memory !== 'object' || memory === null || Object.hasOwn(realmRecord, PAGE_MEMORY))
    return;
  const { heapSizeLimit, tab } = memory as { [K in keyof PageMemory]: unknown };
  const value: PageMemory = {
    ...(validLimit(heapSizeLimit) ? { heapSizeLimit } : {}),
    ...(typeof SharedArrayBuffer !== 'undefined' && tab instanceof SharedArrayBuffer
      ? { tab }
      : {}),
  };
  Object.defineProperty(realmRecord, PAGE_MEMORY, { value: () => value });
}

export function inheritedPageMemory(): PageMemory | undefined {
  return (realmRecord as { [PAGE_MEMORY]?: () => PageMemory })[PAGE_MEMORY]?.();
}

/** Forward the page's reading, never the spawning realm's explicit engine reader. */
export function pageMemoryForWorker(): PageMemory | undefined {
  const inherited = inheritedPageMemory();
  if (inherited !== undefined || isWorker()) return inherited;
  const performance = globalThis.performance as
    | { memory?: { jsHeapSizeLimit?: unknown } }
    | undefined;
  const heapSizeLimit = performance?.memory?.jsHeapSizeLimit;
  const tab = pageTabMemory();
  if (!validLimit(heapSizeLimit) && tab === undefined) return undefined;
  return {
    ...(validLimit(heapSizeLimit) ? { heapSizeLimit } : {}),
    ...(tab === undefined ? {} : { tab }),
  };
}
