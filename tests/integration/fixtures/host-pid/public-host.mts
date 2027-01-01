import { spawn } from '@riftydev/runtime-js/builtins/child_process';
import { installNodeProcessShim } from '@riftydev/runtime-js/install-process';
import { syncMirror } from '@riftydev/vfs';
// A Node host on public exports alone (B47): `@riftydev/runtime-js/builtins/child_process`, files in
// `@riftydev/vfs`'s `syncMirror()`, no shell; argv[2] `shim`: `installNodeProcessShim` first (pid 1, ppid 0). A long guest beside
// `argv[3]` short ones, one after another; argv[4] `near`: the table counts from the host's number - 3
// (`startPidsAt`, as a stored project's does). One line per event on stdout, `host exits` last.
import { globalProcessManager } from '../../../../packages/kernel/src/index.ts';

// The OS's stdout: after the shim, `process` is the shim's.
const { stdout } = process;
const say = (line: string) => stdout.write(`${line}\n`);
const shortOnes = Number(process.argv[3]);
say(`host ${process.pid}`);
if (process.argv[4] === 'near') {
  globalProcessManager.startPidsAt(Date.UTC(2026, 0, 1) + (process.pid - 5) * 100);
}
const fs = syncMirror();
fs.mkdirSync('/w', { recursive: true });
fs.writeFileSync(
  '/w/long.cjs',
  `process.stdin.on('end', () => process.exit(7)); process.stdin.resume();`,
);
fs.writeFileSync('/w/short.cjs', `console.log(process.pid + ' ppid ' + process.ppid);`);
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
