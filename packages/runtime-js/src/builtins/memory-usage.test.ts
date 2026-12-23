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
    for (const call of [memoryUsage, memoryUsage.bind({}), new NodeProcess().memoryUsage]) {
      const error = gap(call);
      expect(error.feature).toBe('process.memoryUsage');
      expect(error.message).toMatch(/cross-origin isolated page.*COOP and COEP/);
    }
    expect(gap(() => memoryUsage.rss()).feature).toBe('process.memoryUsage.rss');
  });

  it('a host that reads none of its guest memory says so', () => {
    installEngineMemoryUsage(() => undefined);
    expect(gap(guest()).message).toContain('this host gives no reading');
  });
});
