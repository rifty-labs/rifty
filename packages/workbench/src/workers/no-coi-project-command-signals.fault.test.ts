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
// - a supervisor that starts its child again unless it is stopping: its listener first, status 0;
// - a listener that signals the child from a promise job, a tick, an immediate or a 0 ms timer finds it: `kill` true,
//   status 0 (21 runs of 21 each);
// - a child the parent's listener starts did not get it: it finishes, status 6;
// - a `detached` child is in a group of its own: it finishes, status 6 (the child's).
// Concurrency faults at the Stop boundary: Stop races the child's listener and the child's end.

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
// A child Stop does not reach says so and ends: the row is red on that, not on a hang.
const UNHEARD = `setTimeout(() => { console.log('child: no SIGINT'); process.exit(9); }, 3000);`;
const CHILD = `process.on('SIGINT', () => { console.log('child: SIGINT'); require('node:fs').writeFileSync('/project/cleanup.txt', 'by the child'); process.exit(5); });
${UNHEARD} console.log('child up');`;
const PARENT = `const c = require('node:child_process').spawn('node', ['child.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => console.log('parent: SIGINT'));
c.on('exit', (code) => { console.log('parent: child exit ' + code); process.exitCode = code; });`;
const LATE_CHILD = `console.log('child up'); setTimeout(() => process.on('SIGINT', () => process.exit(5)), 2000); ${UNHEARD}`;
const LATE_PARENT = `const c = require('node:child_process').spawn('node', ['late-child.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => console.log('parent: SIGINT'));
c.on('exit', (code, signal) => { console.log('parent: child exit ' + code + ' ' + signal); process.exitCode = 4; });`;
const GONE_PARENT = `${T} const c = require('node:child_process').spawn('node', ['quick.cjs'], { stdio: 'inherit' });
const t = setInterval(() => {}, 1000);
process.on('SIGINT', () => { console.log('parent: SIGINT'); process.exitCode = 3; clearInterval(t); });
c.on('exit', (code) => console.log('child exit ' + code));`;
const SUPERVISOR = `const { spawn } = require('node:child_process'); let stopping = false; let starts = 0;
const start = () => { starts += 1; const c = spawn('node', ['plain.cjs'], { stdio: 'inherit' });
  c.on('exit', (code, signal) => { if (stopping) return console.log('stopped ' + signal); console.log('crashed ' + signal); if (starts < 3) start(); }); return c; };
const c = start(); process.on('SIGINT', () => { console.log('parent: SIGINT'); stopping = true; c.kill('SIGINT'); });`;
const LATER = (
  body: string,
) => `const c = require('node:child_process').spawn('node', ['plain.cjs'], { stdio: 'inherit' });
const forward = () => console.log('sent ' + process.kill(c.pid, 'SIGINT'));
process.on('SIGINT', ${body}); c.on('exit', (code, signal) => console.log('child ' + code + ' ' + signal));`;
const DETACHING = `const c = require('node:child_process').spawn('node', ['finishes.cjs'], { stdio: 'inherit', detached: true });
process.on('SIGINT', () => console.log('parent: SIGINT'));
c.on('exit', (code) => { process.exitCode = code; });`;
const CLEANING = `const { spawn } = require('node:child_process');
const c = spawn('node', ['plain.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => spawn('node', ['finishes.cjs'], { stdio: 'inherit' }).on('exit', (code, signal) => { console.log('helper ' + code + ' ' + signal); process.exitCode = code; }));`;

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
    '/project/plain.cjs': `console.log('child up'); ${UNHEARD}`,
    '/project/supervisor.cjs': SUPERVISOR,
    '/project/later-await.cjs': LATER('async () => { await 0; await 0; forward(); }'),
    '/project/later-tick.cjs': LATER('() => process.nextTick(forward)'),
    '/project/later-immediate.cjs': LATER('() => setImmediate(forward)'),
    '/project/later-timer.cjs': LATER("() => require('node:timers').setTimeout(forward, 0)"),
    '/project/finishes.cjs': "console.log('child up'); setTimeout(() => process.exit(6), 200);",
    '/project/detaching.cjs': DETACHING,
    '/project/cleaning.cjs': CLEANING,
    '/project/term-child.cjs': `for (const s of ['SIGTERM', 'SIGCONT']) process.on(s, () => console.log(s)); setTimeout(() => process.exit(0), 600);`,
    '/project/term-parent.cjs': `require('node:child_process').spawn('node', ['term-child.cjs'], { stdio: 'inherit' }); process.on('SIGTERM', () => {});`,
  });
  setSyncMirror(fs);
  // Writable: a child's callbacks run as its parent (`child_process-owner.ts`).
  Object.defineProperty(globalThis, 'process', {
    configurable: true,
    writable: true,
    value: riftyProcess,
  });
  /** Stopped once its stdout has `at`. */
  const run = async (command: string, at?: string) => {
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
          if (at && !before.includes(at) && stdout.includes(at)) hostTimeout(() => stop.abort(), 0);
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
    expect(end).toEqual({
      status: 'cancelled',
      exitCode: 4,
      stdout: 'child up\nparent: SIGINT\nparent: child exit null SIGINT\n',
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

  it('a supervisor hears it before it sees its child end', { timeout: 10_000 }, async () => {
    const { run } = fixture();
    expect(await run('node supervisor.cjs', 'child up')).toEqual({
      status: 'cancelled',
      exitCode: 0,
      stdout: 'child up\nparent: SIGINT\nstopped SIGINT\n',
    });
  });

  for (const jobs of ['await', 'tick', 'immediate', 'timer'])
    it(
      `the listener's jobs (${jobs}) signal a child that is still there`,
      { timeout: 10_000 },
      async () => {
        const { run } = fixture();
        expect(await run(`node later-${jobs}.cjs`, 'child up')).toEqual({
          status: 'cancelled',
          exitCode: 0,
          stdout: 'child up\nsent true\nchild null SIGINT\n',
        });
      },
    );

  it('a child its listener starts came after it', { timeout: 10_000 }, async () => {
    const { run } = fixture();
    expect(await run('node cleaning.cjs', 'child up')).toEqual({
      status: 'cancelled',
      exitCode: 6,
      stdout: 'child up\nchild up\nhelper 6 null\n',
    });
  });

  it('a detached child is not in the group', { timeout: 10_000 }, async () => {
    const { run } = fixture();
    expect(await run('node detaching.cjs', 'child up')).toEqual({
      status: 'cancelled',
      exitCode: 6,
      stdout: 'child up\nparent: SIGINT\n',
    });
  });
});

it('signals sent in a row reach a child in that order (`timeout`: SIGTERM, then SIGCONT)', async () => {
  const { run } = fixture();
  expect((await run('timeout 0.2 node term-parent.cjs')).stdout).toBe('SIGTERM\nSIGCONT\n');
});
