import { NotImplementedError } from '@riftydev/io';
import { afterEach, expect, it } from 'vitest';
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

it('without a reading names the call, the reason and the way out; bound and kernel-seeded forms too', () => {
  const memoryUsage = guest();
  const isolated = /cross-origin isolated page.*COOP and COEP/;
  expectGap(memoryUsage, 'process.memoryUsage', isolated);
  expectGap(memoryUsage.bind({}), 'process.memoryUsage', isolated);
  expectGap(new NodeProcess().memoryUsage, 'process.memoryUsage', isolated);
  expectGap(() => memoryUsage.rss(), 'process.memoryUsage.rss', isolated);
});

it('a host that reads none of its guest memory says so', () => {
  installEngineMemoryUsage(() => undefined);
  expectGap(guest(), 'process.memoryUsage', /this host gives no reading/);
});
