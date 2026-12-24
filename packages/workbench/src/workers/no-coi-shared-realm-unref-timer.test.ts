/**
 * #935 on the no-COI shared realm (SDK `runBin`, project commands): a program run from a file holds
 * the realm's loop through its entry import (ADR-0594 §7) and releases it in a job after its code
 * ran: the loop's last release. The unref'd timer is due 20 ms after it; the drain's host turns are
 * delayed 30 ms (the host timer, a supplied moment), so it comes due while rifty still confirms the
 * loop idle, after a program whose last work was I/O on the same realm. Node v24.16.0 never runs it
 * (30 of 30). One due before that release (work past its due
 * time in the program) runs as on `main`: `backlog/runtime-js/unref-timer-release-pass`. Own file:
 * the realm mark is sticky. This harness installs no runtime globals: `node:timers` is rifty's.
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
  fs.loadFixture({
    '/project/p.cjs': source,
    // I/O last: an earlier program's host turn on the realm.
    '/project/io.cjs': "require('fs').readFile('/project/io.cjs', () => {})",
  });
  setSyncMirror(fs);
  Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
  const command = (line: string) =>
    runNoCoiProjectCommand(
      { project: { root: '/project' }, command: line, cwd: '/project', env: {} },
      new AbortController().signal,
      { fs, flush: async () => 'memory', effects: () => 'unknown', onOutput() {} },
    );
  await command('node io.cjs');
  const result = await command('node p.cjs');
  let escaped = fs.existsSync('/project/escaped.txt');
  await command('sleep 0.05');
  escaped ||= fs.existsSync('/project/escaped.txt');
  return { exitCode: result.exitCode, escaped };
}

const PROGRAM = `const { setTimeout } = require('node:timers');
setTimeout(() => require('node:fs').writeFileSync('/project/escaped.txt', 'U'), 20).unref();
`;

/** The keepalive's host timer (the drain's turns): each turn 30 ms later. */
const keepalive = (globalThis as unknown as Record<symbol, { hostSetTimeout: typeof setTimeout }>)[
  Symbol.for('rifty.runtime-js.event-loop-keepalive.v1')
]!;

describe('an unref timer from a file program on the shared realm (#935)', () => {
  it("due 20 ms after the loop's last release, the drain's turns 30 ms apart, 20 runs: it never runs", async () => {
    const host = keepalive.hostSetTimeout;
    const real = globalThis.setTimeout.bind(globalThis);
    keepalive.hostSetTimeout = ((tick: () => void, ms?: number) =>
      real(tick, (ms ?? 0) + 30)) as typeof setTimeout;
    try {
      for (let i = 0; i < 20; i++)
        expect(await run(PROGRAM)).toEqual({ exitCode: 0, escaped: false });
    } finally {
      keepalive.hostSetTimeout = host;
    }
  });
});
