import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { realmRecord } from './realm-record.ts';

type Measured = {
  bytes: number;
  breakdown: { bytes: number; types: string[]; attribution: unknown[] }[];
};
const MiB = 2 ** 20;
const tabOf = (workers: number): Measured => ({
  bytes: (workers + 6) * MiB,
  breakdown: [
    { bytes: workers * MiB, types: ['JavaScript'], attribution: [] },
    { bytes: 5 * MiB, types: ['JavaScript'], attribution: [] },
    { bytes: MiB, types: ['DOM'], attribution: [] },
  ],
});

/** A cross-origin isolated Chromium page: only the browser's two readings are supplied. */
async function page(measure: () => Promise<Measured>, isolated = true) {
  vi.stubGlobal('crossOriginIsolated', isolated);
  const memory = { jsHeapSizeLimit: 4096 * MiB, totalJSHeapSize: 8 * MiB, usedJSHeapSize: 3 * MiB };
  vi.stubGlobal('performance', { memory, measureUserAgentSpecificMemory: measure });
  const { pageTabMemory, readTabMemory } = await import('./tab-memory.ts');
  const tab = pageTabMemory();
  return { tab, memory, read: () => readTabMemory(tab), again: pageTabMemory };
}
const PAGE = Symbol.for('rifty.host.page-tab-memory.v1');

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(realmRecord, PAGE);
});

it('measures only once a program asked, and again only for a result over 10 s old', async () => {
  let live = 100;
  const measure = vi.fn(async () => tabOf(live));
  const { read, tab, again } = await page(measure);
  expect(again()).toBe(tab);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(measure).not.toHaveBeenCalled();

  // Until the first result: the page's own heap.
  expect(read()).toEqual({ rss: 8 * MiB, heapTotal: 8 * MiB, heapUsed: 3 * MiB });
  read();
  await vi.waitFor(() =>
    expect(read()).toEqual({ rss: 106 * MiB, heapTotal: 105 * MiB, heapUsed: 105 * MiB }),
  );
  live = 300;
  await vi.advanceTimersByTimeAsync(9_000);
  read();
  expect(measure).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(measure).toHaveBeenCalledTimes(1);
  read();
  await vi.waitFor(() => expect(read()).toMatchObject({ rss: 306 * MiB }));
  expect(measure).toHaveBeenCalledTimes(2);
});

it('a browser that refuses to measure: the page’s own heap stands, read again, never a refusal', async () => {
  const measure = vi.fn(() => Promise.reject(new DOMException('no', 'SecurityError')));
  const { read, memory } = await page(measure);
  expect(read()).toEqual({ rss: 8 * MiB, heapTotal: 8 * MiB, heapUsed: 3 * MiB });
  await vi.waitFor(() => expect(measure).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(0);
  expect(read()).toEqual({ rss: 8 * MiB, heapTotal: 8 * MiB, heapUsed: 3 * MiB });
  memory.usedJSHeapSize = 5 * MiB;
  await vi.advanceTimersByTimeAsync(10_000);
  read();
  await vi.waitFor(() =>
    expect(read()).toEqual({ rss: 8 * MiB, heapTotal: 8 * MiB, heapUsed: 5 * MiB }),
  );
});

it('a page that is not cross-origin isolated shares no reading, its own heap included', async () => {
  const { tab, read } = await page(async () => tabOf(1), false);
  expect(tab).toBeUndefined();
  expect(read()).toMatch(/COOP and COEP/);
});
