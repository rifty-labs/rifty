/**
 * The tab's memory, measured by the page and read synchronously in any of its Workers (ADR-0639).
 * Only `measureUserAgentSpecificMemory()` sees a Worker's memory; only a cross-origin isolated
 * page has it, and one measurement takes 10–20 s. So the page shares one buffer with every
 * Worker: a reader takes the last result and asks for the next. No reader, no measurement.
 */

import { isWorker } from './browser-globals.ts';
import { realmRecord } from './realm-record.ts';

export type TabMemoryBuffer = SharedArrayBuffer;

export interface TabMemory {
  readonly rss: number;
  readonly heapTotal: number;
  readonly heapUsed: number;
}

interface AgentMemory {
  readonly bytes: number;
  readonly breakdown: readonly { readonly bytes: number; readonly types: readonly string[] }[];
}
interface PagePerformance {
  readonly memory?: { readonly totalJSHeapSize: number; readonly usedJSHeapSize: number };
  measureUserAgentSpecificMemory?(): Promise<AgentMemory>;
}
interface AtomicsWaitAsync {
  waitAsync(cells: Int32Array, index: number, value: number): { readonly value: unknown };
}

/** A result is not measured again for this long. */
const FRESH_MS = 10_000;

// Int32 cells, then readings of three Float64: the page's own heap, and the last two measurements
// (the next one is written beside the one readers may be taking).
const ASKED = 0;
const CURRENT = 1;
const PAGE_HEAP = 0;
const CELL_BYTES = 8;
const FIELDS = 3;
const READINGS = 3;

const cellsOf = (tab: TabMemoryBuffer): Int32Array => new Int32Array(tab, 0, 2);
const readingAt = (tab: TabMemoryBuffer, index: number): Float64Array =>
  new Float64Array(tab, CELL_BYTES + index * FIELDS * 8, FIELDS);

const PAGE_TAB = Symbol.for('rifty.host.page-tab-memory.v1');

/** Page only: this page's buffer, served from the first call on; none where it cannot measure. */
export function pageTabMemory(): TabMemoryBuffer | undefined {
  const page = realmRecord as { [PAGE_TAB]?: () => TabMemoryBuffer };
  const held = page[PAGE_TAB]?.();
  if (held !== undefined) return held;
  const performance = globalThis.performance as PagePerformance | undefined;
  if (
    isWorker() ||
    globalThis.crossOriginIsolated !== true ||
    typeof performance?.measureUserAgentSpecificMemory !== 'function' ||
    performance.memory === undefined ||
    typeof (Atomics as { waitAsync?: unknown }).waitAsync !== 'function'
  )
    return undefined;
  const tab = new SharedArrayBuffer(CELL_BYTES + READINGS * FIELDS * 8);
  Object.defineProperty(page, PAGE_TAB, { value: () => tab, configurable: true });
  writePageHeap(tab, performance);
  void serve(tab, performance);
  return tab;
}

function writePageHeap(tab: TabMemoryBuffer, { memory }: PagePerformance): void {
  if (memory === undefined) return;
  readingAt(tab, PAGE_HEAP).set([
    memory.totalJSHeapSize,
    memory.totalJSHeapSize,
    memory.usedJSHeapSize,
  ]);
}

async function serve(tab: TabMemoryBuffer, performance: PagePerformance): Promise<void> {
  if (typeof (Atomics as { waitAsync?: unknown }).waitAsync !== 'function') return;
  const cells = cellsOf(tab);
  for (;;) {
    await (Atomics as unknown as AtomicsWaitAsync).waitAsync(cells, ASKED, 0).value;
    writePageHeap(tab, performance);
    let measured: AgentMemory | undefined;
    try {
      measured = await performance.measureUserAgentSpecificMemory?.();
    } catch {
      // No site isolation: this browser never measures the tab, the page's own heap stands.
    }
    if (measured !== undefined) {
      // Live bytes right after a GC; the committed heap is not reported, so it is at least the used one.
      let heap = 0;
      for (const { bytes, types } of measured.breakdown)
        if (types.includes('JavaScript')) heap += bytes;
      const next = Atomics.load(cells, CURRENT) === 1 ? 2 : 1;
      readingAt(tab, next).set([measured.bytes, heap, heap]);
      Atomics.store(cells, CURRENT, next);
    }
    // biome-ignore lint/style/noRestrictedGlobals: the tab's page, where no program runs.
    await new Promise((resolve) => setTimeout(resolve, FRESH_MS));
    Atomics.store(cells, ASKED, 0);
  }
}

/**
 * The last measurement, or why there is none. Until the first one, and always where the browser
 * refuses: the page's own heap, without the programs' Workers.
 */
export function readTabMemory(tab: TabMemoryBuffer | undefined): TabMemory | string {
  if (tab === undefined)
    return 'only Chromium measures a tab, and only from a cross-origin isolated page: serve the page with COOP and COEP headers';
  const cells = cellsOf(tab);
  if (Atomics.compareExchange(cells, ASKED, 0, 1) === 0) Atomics.notify(cells, ASKED);
  const [rss = 0, heapTotal = 0, heapUsed = 0] = readingAt(tab, Atomics.load(cells, CURRENT));
  return { rss, heapTotal, heapUsed };
}
