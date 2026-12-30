import { setTimeout as hostTimeout } from 'node:timers';
import { realmRecord } from '@riftydev/io';
import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import '@riftydev/runtime-js';

// Stop is a terminal's Ctrl-C: SIGINT to the command's whole group, each process with its own
// listeners. Node v24.16.0, `process.kill(-pid, 'SIGINT')` on a detached `node <file>`:
// - parent catching SIGINT, waiting for a child that catches it: both hear it, the child's
//   cleanup runs, status 5 (the child's);
// - Stop before the child listens: the child dies of SIGINT (`exit` null 'SIGINT'), status 4;
// - Stop after the child ended: the parent's listener alone, status 3;
// - a process sees no other process's SIGINT listener: count 0, status 130.
// Concurrency faults at the Stop boundary: Stop races the child's listener, the child's end, and
// a listener the page (same realm) holds.

const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');

beforeAll(() => {
  installProcessGlobals();
});

afterEach(() => {
  if (nativeProcess) Object.defineProperty(globalThis, 'process', nativeProcess);
  resetSyncMirror();
  Reflect.deleteProperty(realmRecord, '__riftyGuestDeath__');
});

// In place, the realm's timers (Node: `node:timers` is its globals); a same-realm child has them.
const T = "const { setInterval, setTimeout, clearInterval } = require('node:timers');";
const CHILD = `process.on('SIGINT', () => { console.log('child: SIGINT'); require('node:fs').writeFileSync('/project/cleanup.txt', 'by the child'); process.exit(5); });
setInterval(() => {}, 1000); console.log('child up');`;
const PARENT = `const c = require('node:child_process').spawn('node', ['child.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => console.log('parent: SIGINT'));
c.on('exit', (code) => { console.log('parent: child exit ' + code); process.exitCode = code; });`;
const LATE_CHILD = `console.log('child up'); setTimeout(() => process.on('SIGINT', () => process.exit(5)), 2000); setInterval(() => {}, 1000);`;
const LATE_PARENT = `const c = require('node:child_process').spawn('node', ['late-child.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => console.log('parent: SIGINT'));
c.on('exit', (code, signal) => { console.log('parent: child exit ' + code + ' ' + signal); process.exitCode = 4; });`;
const GONE_PARENT = `${T} const c = require('node:child_process').spawn('node', ['quick.cjs'], { stdio: 'inherit' });
const t = setInterval(() => {}, 1000);
process.on('SIGINT', () => { console.log('parent: SIGINT'); process.exitCode = 3; clearInterval(t); });
c.on('exit', (code) => console.log('child exit ' + code));`;
const COUNT = `${T} console.log(process.listenerCount('SIGINT')); setInterval(() => {}, 1000); console.log('up');`;
const OWN = `${T} const t = setInterval(() => {}, 1000);
process.on('SIGINT', () => { process.exitCode = 5; clearInterval(t); }); console.log('up');`;

function fixture() {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  fs.loadFixture({
    '/project/child.cjs': CHILD,
    '/project/parent.cjs': PARENT,
    '/project/late-child.cjs': LATE_CHILD,
    '/project/late-parent.cjs': LATE_PARENT,
    '/project/quick.cjs': '',
    '/project/gone-parent.cjs': GONE_PARENT,
    '/project/count.cjs': COUNT,
    '/project/own.cjs': OWN,
  });
  setSyncMirror(fs);
  // Writable: a child's callbacks run as its parent (`child_process-owner.ts`).
  Object.defineProperty(globalThis, 'process', {
    configurable: true,
    writable: true,
    value: riftyProcess,
  });
  /** Stopped once its stdout has `at`. */
  const run = async (command: string, at: string) => {
    let stdout = '';
    const stop = new AbortController();
    const result = await runNoCoiProjectCommand(
      { project: { root: '/project' }, command, cwd: '/project', env: {} },
      stop.signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'unknown',
        onOutput(chunk, stream) {
          if (stream !== 'stdout') return;
          const before = stdout;
          stdout += chunk;
          if (!before.includes(at) && stdout.includes(at)) hostTimeout(() => stop.abort(), 0);
        },
      },
    );
    return { status: result.status, exitCode: result.exitCode, stdout };
  };
  return { fs, run };
}

const lines = (text: string) => text.trim().split('\n').sort();

describe('no-COI Stop: SIGINT to the command group (fault: Stop races its processes)', () => {
  it(
    'reaches a child whose parent catches SIGINT and waits for it',
    { timeout: 10_000 },
    async () => {
      const { fs, run } = fixture();
      const end = await run('node parent.cjs', 'child up');
      expect({ ...end, stdout: lines(end.stdout) }).toEqual({
        status: 'cancelled',
        exitCode: 5,
        stdout: lines('child up\nchild: SIGINT\nparent: SIGINT\nparent: child exit 5'),
      });
      expect(new TextDecoder().decode(fs.readFileBytesSync('/project/cleanup.txt'))).toBe(
        'by the child',
      );
    },
  );

  it('a child not listening yet dies of it', { timeout: 10_000 }, async () => {
    const { run } = fixture();
    const end = await run('node late-parent.cjs', 'child up');
    expect({ ...end, stdout: lines(end.stdout) }).toEqual({
      status: 'cancelled',
      exitCode: 4,
      stdout: lines('child up\nparent: SIGINT\nparent: child exit null SIGINT'),
    });
  });

  it('a child already ended: the parent alone hears it', { timeout: 10_000 }, async () => {
    const { run } = fixture();
    expect(await run('node gone-parent.cjs', 'child exit')).toEqual({
      status: 'cancelled',
      exitCode: 3,
      stdout: 'child exit 0\nparent: SIGINT\n',
    });
  });

  it(
    "the page's SIGINT listener is not the command's, nor the command's the page's",
    {
      timeout: 10_000,
    },
    async () => {
      const { run } = fixture();
      const heard: string[] = [];
      const page = (): void => {
        heard.push('page');
        riftyProcess.exitCode = 9;
      };
      riftyProcess.on('SIGINT', page);
      try {
        expect(await run('node count.cjs', 'up')).toEqual({
          status: 'cancelled',
          exitCode: 130,
          stdout: '0\nup\n',
        });
        expect(await run('node own.cjs', 'up')).toMatchObject({ status: 'cancelled', exitCode: 5 });
        expect(heard).toEqual([]);
        expect(riftyProcess.listeners('SIGINT')).toEqual([page]);
      } finally {
        riftyProcess.off('SIGINT', page);
      }
    },
  );
});
