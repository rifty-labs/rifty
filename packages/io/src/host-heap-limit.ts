import { hostGlobals } from './host-globals.ts';

// A Worker bootstrap and its entry can contain separate copies of io.
const PAGE_LIMIT = Symbol.for('rifty.host.page-heap-limit.v1');

function validLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** A raw Worker can also be started by an external host. */
export function inheritPageHeapSizeLimit(limit: unknown): void {
  if (validLimit(limit) && !Object.hasOwn(globalThis, PAGE_LIMIT))
    Object.defineProperty(globalThis, PAGE_LIMIT, { value: limit });
}

export function inheritedPageHeapSizeLimit(): number | undefined {
  return (globalThis as { [PAGE_LIMIT]?: number })[PAGE_LIMIT];
}

/** Forward the page snapshot, never the spawning realm's explicit engine reader. */
export function pageHeapSizeLimitForWorker(): number | undefined {
  const inherited = inheritedPageHeapSizeLimit();
  if (inherited !== undefined || hostGlobals().WorkerGlobalScope !== undefined) return inherited;
  const performance = globalThis.performance as
    | { memory?: { jsHeapSizeLimit?: unknown } }
    | undefined;
  const limit = performance?.memory?.jsHeapSizeLimit;
  return validLimit(limit) ? limit : undefined;
}
