import { NotImplementedError } from '@riftydev/io';
import { afterEach, expect, it, vi } from 'vitest';
import { loadBuiltin } from './index.ts';
import { installEngineMemoryUsage } from './memory-usage.ts';
import { NodeProcess } from './process.ts';

const guest = () =>
  (loadBuiltin('node:process') as { memoryUsage: NodeJS.MemoryUsageFn }).memoryUsage;

function expectGap(call: () => unknown, feature: string, reason: RegExp): void {
  let thrown: unknown;
  try {
    call();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(NotImplementedError);
  expect(thrown).toMatchObject({ feature, message: expect.stringMatching(reason) });
}

afterEach(() => installEngineMemoryUsage(null));

it('without a reading every number is NaN; bound and kernel-seeded forms too', () => {
  const memoryUsage = guest();
  const none = {
    rss: Number.NaN,
    heapTotal: Number.NaN,
    heapUsed: Number.NaN,
    external: Number.NaN,
    arrayBuffers: Number.NaN,
  };
  for (const read of [memoryUsage, memoryUsage.bind({} as never), new NodeProcess().memoryUsage])
    expect(read()).toEqual(none);
  expect(Object.keys(memoryUsage())).toEqual(Object.keys(none));
  expect(memoryUsage.rss()).toBeNaN();
});

it('a host that reads none of its guest memory says so', () => {
  installEngineMemoryUsage(() => undefined);
  expectGap(guest(), 'process.memoryUsage', /this host gives no reading/);
});

it('a reading installed by one copy of the module is every copy’s of the realm', async () => {
  const usage = { rss: 5, heapTotal: 4, heapUsed: 3, external: 2, arrayBuffers: 1 };
  installEngineMemoryUsage(() => usage);
  vi.resetModules();
  const other = await import('./memory-usage.ts');
  expect(other.installEngineMemoryUsage).not.toBe(installEngineMemoryUsage);
  expect([other.memoryUsage(), other.hasEngineMemoryUsage()]).toEqual([usage, true]);
});
