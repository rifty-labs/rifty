// B47 on the real reading: the host's own `process.pid`, which the table's count is brought to with
// `startPidsAt`; a guest's child would get it. The rows with a supplied reading: host-pid-collision.test.ts.
//
// It runs in the machine's pid namespace, where a virtual number is some real process's too. So
// `no-real-signal.mjs` stubs `process.kill`, `_kill`, `_debugProcess` and `ChildProcess.kill` in the host: a
// call sends nothing and is a line on stderr, red. Safe while rifty's sources have no other way to a real
// signal: they import no value of `node:child_process`, and this host starts no thread (a thread has a
// `process` of its own). rifty makes no such call: on main 40d2bcfe0f, in a pid namespace of its own, no
// witness process and not the host got a signal.
// Red with `real signal: …`: rifty signals a real process by a virtual number. Fix that first, and try it
// only under `unshare -rpm --fork --kill-child --mount-proc`.
import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { PUBLIC_HOST } from './fixtures/host-pid/run.ts';

let host: ChildProcess | undefined;
afterEach(() => {
  // The process this row started, by its handle: nothing once it has ended. Its one possible child of the
  // OS, tsx's esbuild on a cold cache, ends with its stdin.
  host?.kill('SIGKILL');
});

it("public export, the host's real pid: the table skips it, the long guest lives on", async () => {
  const noSignal = './tests/integration/fixtures/host-pid/no-real-signal.mjs';
  const args = ['--import', noSignal, '--import', 'tsx', PUBLIC_HOST, 'near', '5'];
  const child = spawn(process.execPath, args, {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  host = child;
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  const end = await new Promise((done) => child.on('close', (...how) => done(how)));
  const pid = child.pid as number;
  expect(stderr).toBe('');
  expect(stdout.trim().split('\n')).toEqual([
    `host ${pid}`,
    // The long guest: pid - 3; the starter: pid - 2.
    ...[-1, 1, 2, 3, 4].map((n) => `short ${pid + n} exit 0 null: ${pid + n} ppid ${pid - 2}`),
    `starter ${pid - 2} exit 0 null`,
    `long ${pid - 3} exit 7 null`,
    'host exits',
  ]);
  expect(end).toEqual([0, null]);
}, 60_000);
