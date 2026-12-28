/**
 * Rifty ceiling contract, not Node parity (Node returns host disk/child
 * values the browser realm cannot supply): the Node-own members vitest 4.1.11
 * links at load — `fs.statfsSync` — throw a named `NotImplementedError` when called, never a fabricated value. Their shape is
 * parity-pinned by `modules/builtin-loud-members-link` and
 * `child_process/pool-worker-loud-members`.
 */
import { describe, expect, it } from 'vitest';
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

  it('process.cpuUsage and v8.getHeapSpaceStatistics throw by name', () => {
    expectNamedThrow(member(loadBuiltin('node:process'), 'cpuUsage'), 'process.cpuUsage');
    const heapSpaces = member(loadBuiltin('node:v8'), 'getHeapSpaceStatistics');
    expectNamedThrow(heapSpaces, 'v8.getHeapSpaceStatistics');
    // prom-client 15.1.3 leaves its heap-space metric out by this name (`cpu-usage.spec.ts`).
    expect(thrownBy(heapSpaces)).toMatchObject({ code: 'ERR_NOT_IMPLEMENTED' });
  });

  // detect-libc, napi-rs loaders and Next read `process.report` before they call it.
  it('process.resourceUsage, threadCpuUsage and a diagnostic report throw by name', () => {
    const process = loadBuiltin('node:process') as Record<string, unknown>;
    expectNamedThrow(member(process, 'resourceUsage'), 'process.resourceUsage');
    expectNamedThrow(member(process, 'threadCpuUsage'), 'process.threadCpuUsage');
    const report = process.report as Record<string, unknown>;
    expectNamedThrow(member(report, 'getReport'), 'process.report.getReport');
    expectNamedThrow(member(report, 'writeReport'), 'process.report.writeReport');
    for (const key of ['reportOnFatalError', 'reportOnSignal', 'reportOnUncaughtException']) {
      expectNamedThrow(() => {
        report[key] = true;
      }, `process.report.${key}`);
      expect(report[key]).toBe(false);
    }
  });

  it('v8.setFlagsFromString throws by name for any flag', () => {
    const setFlags = member(loadBuiltin('node:v8'), 'setFlagsFromString');
    for (const flags of ['--expose_gc', '--no-opt', '--foo', ''])
      expectNamedThrow(() => setFlags(flags), 'v8.setFlagsFromString');
  });

  it('a same-realm child process carries them too', async () => {
    writeFileSync(
      '/loud.js',
      `for (const key of ['memoryUsage', 'cpuUsage'])
        try { process[key](); } catch (error) { process.stdout.write(error.feature + ';'); }`,
    );
    const child = spawn('node', ['/loud.js']);
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    await new Promise((resolve) => child.once('close', resolve));
    resetSyncMirror();
    expect(stdout).toBe('process.memoryUsage;process.cpuUsage;');
  });
});
