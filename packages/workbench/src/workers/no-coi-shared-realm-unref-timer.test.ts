/**
 * #935 on the no-COI shared realm (SDK `runBin`, project commands): a program run from a file holds
 * the realm's loop through its entry import (ADR-0594 §7) and releases it in a job after its code
 * ran. Node v24.16.0 runs none of these unref'd timers (30 of 30 runs each). Own file: the realm
 * mark is sticky. This harness installs no runtime globals: `node:timers` is rifty's.
 */
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { markSharedRealm } from '@riftydev/runtime-js/internal';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import '@riftydev/runtime-js';

const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');

beforeAll(() => markSharedRealm());

afterEach(() => {
  if (nativeProcess) Object.defineProperty(globalThis, 'process', nativeProcess);
  resetSyncMirror();
});

async function run(source: string): Promise<{ exitCode: unknown; escaped: boolean }> {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  fs.loadFixture({ '/project/p.cjs': source });
  setSyncMirror(fs);
  Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
  const command = (line: string) =>
    runNoCoiProjectCommand(
      { project: { root: '/project' }, command: line, cwd: '/project', env: {} },
      new AbortController().signal,
      { fs, flush: async () => 'memory', effects: () => 'unknown', onOutput() {} },
    );
  const result = await command('node p.cjs');
  let escaped = fs.existsSync('/project/escaped.txt');
  await command('sleep 0.05');
  escaped ||= fs.existsSync('/project/escaped.txt');
  return { exitCode: result.exitCode, escaped };
}

const PRELUDE = `const { setTimeout } = require('node:timers');
const busy = (ms) => { const end = performance.now() + ms; while (performance.now() < end); };
setTimeout(() => require('node:fs').writeFileSync('/project/escaped.txt', 'U'), 1).unref();
`;

describe('an unref timer from a file program on the shared realm (#935)', () => {
  it.each([
    ['in the program', 'busy(20);'],
    ['in a promise job', 'Promise.resolve().then(() => busy(20));'],
    ['in a nextTick', 'process.nextTick(() => busy(20));'],
  ])('20 ms of work %s, past its due time: it never runs', async (_, work) => {
    expect(await run(PRELUDE + work)).toEqual({ exitCode: 0, escaped: false });
  });

  it('no work, 20 runs: it never runs', async () => {
    for (let i = 0; i < 20; i++)
      expect(await run(PRELUDE)).toEqual({ exitCode: 0, escaped: false });
  });
});
