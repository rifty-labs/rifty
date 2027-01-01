// A Node host on public exports (B47): `@riftydev/runtime-js/builtins/child_process`, files in
// `@riftydev/vfs`'s `syncMirror()`, no shell. A long guest beside `argv[3]` short ones, one after another.
// argv[2]: `bare`; `shim`: `installNodeProcessShim` first (pid 1, ppid 0); `near`: the table counts from
// the host's number - 3 (`globalProcessManager.startPidsAt`), and a guest, not the host, starts the short
// ones. One line per event on stdout, `host exits` last.
import './no-real-signal.mjs';
import { spawn } from '@riftydev/runtime-js/builtins/child_process';
import { installNodeProcessShim } from '@riftydev/runtime-js/install-process';
import { syncMirror } from '@riftydev/vfs';
import { globalProcessManager } from '../../../../packages/kernel/src/index.ts';

// The OS's stdout: after the shim, `process` is the shim's.
const { stdout } = process;
const say = (line: string) => stdout.write(`${line}\n`);
const shortOnes = Number(process.argv[3]);
say(`host ${process.pid}`);
if (process.argv[2] === 'near') {
  globalProcessManager.startPidsAt(Date.UTC(2026, 0, 1) + (process.pid - 5) * 100);
}
const fs = syncMirror();
fs.mkdirSync('/w', { recursive: true });
fs.writeFileSync(
  '/w/long.cjs',
  `process.stdin.on('end', () => process.exit(7)); process.stdin.resume();`,
);
fs.writeFileSync('/w/short.cjs', `console.log(process.pid + ' ppid ' + process.ppid);`);
fs.writeFileSync(
  '/w/starter.cjs',
  `const { spawn } = require('node:child_process'); let n = 0;
const next = () => {
  if (n++ >= ${shortOnes}) return;
  const c = spawn('node', ['short.cjs'], { stdio: ['ignore', 'pipe', 'inherit'] }); let out = '';
  c.stdout.on('data', (d) => { out += d; });
  c.on('close', (code, signal) => { console.log('short ' + c.pid + ' exit ' + code + ' ' + signal + ': ' + out.trim()); next(); });
};
next();`,
);
if (process.argv[2] === 'shim') {
  const drop = { postMessage() {}, start() {}, close() {}, addEventListener() {} };
  installNodeProcessShim({
    pid: 1, // the table's host (`run-in-rifty.ts`: 2 is its first child's)
    ppid: 0,
    argv: ['node', '/host.js'],
    env: {},
    cwd: '/w',
    stdio: {
      stdout: { write: () => {} },
      stderr: { write: () => {} },
      stdin: drop as never,
      ipc: drop as never,
    },
  });
}
const ended = (child: ReturnType<typeof spawn>) =>
  new Promise<string>((done) => child.on('close', (code, signal) => done(`${code} ${signal}`)));
const long = spawn('node', ['long.cjs'], {
  cwd: '/w',
  stdio: ['pipe', 'ignore', 'ignore'],
});
const longEnd = ended(long);
if (process.argv[2] === 'near') {
  const starter = spawn('node', ['starter.cjs'], {
    cwd: '/w',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  starter.stdout?.on('data', (chunk: unknown) => stdout.write(String(chunk)));
  say(`starter ${starter.pid} exit ${await ended(starter)}`);
} else
  for (let i = 0; i < shortOnes; i++) {
    const short = spawn('node', ['short.cjs'], {
      cwd: '/w',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    short.stdout?.on('data', (chunk: unknown) => {
      out += String(chunk);
    });
    const end = await ended(short);
    say(`short ${short.pid} exit ${end}: ${out.trim()}`);
  }
long.stdin?.end();
say(`long ${long.pid} exit ${await longEnd}`);
say('host exits');
