import { describe, expect, it } from 'vitest';
import { startRuntimeWorker } from './runtime-worker.ts';

describe('startRuntimeWorker', () => {
  it('throws when called with no argument: a zero-argument host must not run in memory unannounced', () => {
    const untyped = startRuntimeWorker as unknown as () => unknown;
    expect(untyped).toThrow(
      new TypeError(
        "startRuntimeWorker(opfs): hand `opfsStorage` from '@riftydev/vfs/internal/opfs', or undefined to leave OPFS out",
      ),
    );
  });

  it('throws when called without its fetch: a host written for `startRuntimeWorker(opfs)` is told what to hand', () => {
    const untyped = startRuntimeWorker as unknown as (opfs: undefined) => unknown;
    expect(() => untyped(undefined)).toThrow(
      new TypeError(
        "startRuntimeWorker(opfs, fetch): hand `nodeFetch` from '@riftydev/runtime-js/internal/worker-realm', or `fetchAbsent` from '@riftydev/io' to leave Node's fetch out",
      ),
    );
  });
});
