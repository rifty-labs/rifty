/**
 * Rifty ceiling contract, not Node parity (Node returns host disk/child
 * values the browser realm cannot supply): the Node-own members vitest 4.1.11
 * links at load — `fs.statfsSync` — throw a named `NotImplementedError` when called, never a fabricated value. Their shape is
 * parity-pinned by `modules/builtin-loud-members-link` and
 * `child_process/pool-worker-loud-members`.
 */
import { describe, expect, it } from 'vitest';
import { exposesGc } from '../internal/v8-flags.ts';
import { spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { writeFileSync } from './fs.ts';
import { ensureRuntimeJsBuiltinsRegistered, loadBuiltin } from './index.ts';

type Callable = (...args: unknown[]) => unknown;

function member(owner: unknown, key: string): Callable {
  const value = (owner as Record<string, unknown>)[key];
  if (typeof value !== 'function') {
    throw new TypeError(`expected ${key} to be a function, got ${typeof value}`);
  }
  return value as Callable;
}

function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  return undefined;
}

function expectNamedThrow(call: () => unknown, feature: string): void {
  const error = thrownBy(call);
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({ name: 'NotImplementedError', feature });
  expect((error as Error).message.startsWith(`Not implemented: ${feature}`)).toBe(true);
}

describe('browser-unsuppliable Node members are named loud throws', () => {
  ensureRuntimeJsBuiltinsRegistered();

  it('fs.statfsSync throws NotImplementedError("fs.statfsSync")', () => {
    const statfsSync = member(loadBuiltin('node:fs'), 'statfsSync');
    expectNamedThrow(() => statfsSync('/tmp'), 'fs.statfsSync');
  });

  it('util.transferableAbortSignal checks its argument as Node, then both throw by name', () => {
    const util = loadBuiltin('node:util');
    const transferable = member(util, 'transferableAbortSignal');
    expect(() => transferable({})).toThrow(
      'The "signal" argument must be an instance of AbortSignal. Received an instance of Object',
    );
    const { signal } = new AbortController();
    expectNamedThrow(() => transferable(signal), 'util.transferableAbortSignal');
    const make = member(util, 'transferableAbortController');
    expectNamedThrow(() => make(), 'util.transferableAbortController');
    expect([transferable.name, transferable.length, make.length]).toEqual([
      'transferableAbortSignal',
      1,
      0,
    ]);
  });

  it('process.cpuUsage and v8.getHeapSpaceStatistics throw by name', () => {
    expectNamedThrow(member(loadBuiltin('node:process'), 'cpuUsage'), 'process.cpuUsage');
    const heapSpaces = member(loadBuiltin('node:v8'), 'getHeapSpaceStatistics');
    expectNamedThrow(heapSpaces, 'v8.getHeapSpaceStatistics');
    // prom-client 15.1.3 leaves its heap-space metric out by this name (`cpu-usage.spec.ts`).
    expect(thrownBy(heapSpaces)).toMatchObject({ code: 'ERR_NOT_IMPLEMENTED' });
  });

  it('process.resourceUsage and threadCpuUsage throw by name', () => {
    const process = loadBuiltin('node:process') as Record<string, unknown>;
    expectNamedThrow(member(process, 'resourceUsage'), 'process.resourceUsage');
    expectNamedThrow(member(process, 'threadCpuUsage'), 'process.threadCpuUsage');
    // Yarn 4 and others go on without a report where there is none, and would die of a refusal.
    expect('report' in process).toBe(false);
  });

  it('v8.setFlagsFromString throws by name for a flag a page has no way to, and sets none beside it', () => {
    const setFlags = member(loadBuiltin('node:v8'), 'setFlagsFromString');
    for (const flags of [
      '--foo',
      '--constructor',
      '--jitless',
      '--watch',
      '--allow-addons',
      '--no-stack-trace-limit',
      '--expose_gc --lite-mode',
    ])
      expectNamedThrow(() => setFlags(flags), 'v8.setFlagsFromString');
    for (const flags of ['--no-jitless', '--nolite_mode --no-opt', '--stack-size=2000'])
      expect(() => setFlags(flags)).not.toThrow();
    expect(exposesGc()).toBe(false);
  });

  it('gc() writes no snapshot: that type is refused by name', () => {
    member(loadBuiltin('node:v8'), 'setFlagsFromString')('--expose-gc');
    try {
      const gc = (loadBuiltin('node:vm') as unknown as typeof import('node:vm')).runInNewContext(
        'gc',
      );
      expectNamedThrow(() => gc({ type: 'major-snapshot' }), 'gc.major-snapshot');
    } finally {
      member(loadBuiltin('node:v8'), 'setFlagsFromString')('--no-expose-gc');
    }
  });

  it("v8.getHeapSnapshot's stream tells who reads it", async () => {
    const snapshot = member(loadBuiltin('node:v8'), 'getHeapSnapshot')() as AsyncIterable<unknown>;
    const read = (async () => {
      for await (const _ of snapshot);
    })();
    await expect(read).rejects.toMatchObject({ feature: 'v8.getHeapSnapshot' });
  });

  it('a same-realm child process carries them too', async () => {
    writeFileSync(
      '/loud.js',
      `process.stdout.write(process.memoryUsage().rss + ';');
      try { process.cpuUsage(); } catch (error) { process.stdout.write(error.feature + ';'); }`,
    );
    const child = spawn('node', ['/loud.js']);
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    await new Promise((resolve) => child.once('close', resolve));
    resetSyncMirror();
    expect(stdout).toBe('NaN;process.cpuUsage;');
  });
});
