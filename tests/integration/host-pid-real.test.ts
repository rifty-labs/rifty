// B47 on the real reading: the host's own `process.pid`, which the table's count is brought to with
// `startPidsAt`. The rows with a supplied reading: host-pid-collision.test.ts.
//
// It runs in the machine's pid namespace, where a virtual number is some real process's too. Safe by
// construction: `no-real-signal.mjs` stubs the host's ways to a real signal (`process.kill`, `_kill`,
// `_debugProcess`, `ChildProcess.kill`; rifty's sources import no other), so none leaves whatever the
// product does, and a call is a line on stderr: red. rifty makes none: on main 40d2bcfe0f, in a pid
// namespace of its own, no witness process and not the host got one.
// Red with `real signal: …`: rifty signals a real process by a virtual number. Fix that first, and try it
// only under `unshare -rpm --fork --kill-child --mount-proc`.
import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { PUBLIC_HOST } from './fixtures/host-pid/run.ts';

let host: ChildProcess | undefined;
afterEach(() => {
  // The process this row started, by its handle: nothing once it has ended. It has no child of the OS.
  host?.kill('SIGKILL');
});

it("public export, the host's real pid: the table skips it, the long guest lives on", async () => {
  const noSignal = './tests/integration/fixtures/host-pid/no-real-signal.mjs';
  const args = ['--import', noSignal, '--import', 'tsx', PUBLIC_HOST, 'bare', '5', 'near'];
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
    // The long guest: pid - 3.
    ...[-2, -1, 1, 2, 3].map((n) => `short ${pid + n} exit 0 null: ${pid + n} ppid ${pid}`),
    `long ${pid - 3} exit 7 null`,
    'host exits',
  ]);
  expect(end).toEqual([0, null]);
}, 60_000);
