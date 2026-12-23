import { NotImplementedError } from '@riftydev/io';
import { afterEach, describe, expect, it } from 'vitest';
import { loadBuiltin } from './index.ts';
import { installEngineMemoryUsage } from './memory-usage.ts';
import { NodeProcess } from './process.ts';

type MemoryUsage = NodeJS.MemoryUsageFn;
const guest = () => (loadBuiltin('node:process') as { memoryUsage: MemoryUsage }).memoryUsage;

function gap(call: () => unknown): NotImplementedError {
  try {
    call();
  } catch (error) {
    if (error instanceof NotImplementedError) return error;
    throw error;
  }
  throw new Error('returned a value');
}

afterEach(() => installEngineMemoryUsage(null));

describe('process.memoryUsage without a reading', () => {
  it('names the call, the reason and the way out; bound and kernel-seeded forms too', () => {
    const memoryUsage = guest();
    for (const [call, feature] of [
      [memoryUsage, 'process.memoryUsage'],
      [memoryUsage.bind({}), 'process.memoryUsage'],
      [new NodeProcess().memoryUsage, 'process.memoryUsage'],
      [Reflect.get(memoryUsage, 'rss') as () => number, 'process.memoryUsage.rss'],
    ] as const) {
      const error = gap(call);
      expect(error.feature).toBe(feature);
      expect(error.message).toMatch(/cross-origin isolated page.*COOP and COEP/);
    }
  });

  it('a host that reads none of its guest memory says so', () => {
    installEngineMemoryUsage(() => undefined);
    expect(gap(guest()).message).toContain('this host gives no reading');
  });
});
