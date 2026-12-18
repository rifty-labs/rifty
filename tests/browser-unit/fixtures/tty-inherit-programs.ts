import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** Parity `tty-keys` step marker: the program is ready for the next step. */
export const TTY_STEP = '__RIFTY_TTY_STEP__';

/**
 * Prints its terminal shape, then by mode: `exit`/`kill`/`term` raw, one key, then exit or
 * ask for SIGKILL/SIGTERM; `cooked` setRawMode(false) without having set raw (libuv: a no-op), one
 * chunk; `toggle` raw then cooked (libuv: back to the mode before raw), one chunk; `late`
 * leaves the mode alone and exits once its parent went raw; `resize` its size after the
 * next resize.
 *
 * `!!x.isTTY`: a non-TTY stdio stream has no `isTTY` in Node 24.16.0 (undefined; rifty: own
 * false, `backlog/runtime-js/stdin-istty-false-not-undefined`). Tighten to `x.isTTY` when it
 * closes; `tty.isatty` reads every fd as is.
 */
const CHILD = `const tty = require('node:tty');
const mode = process.argv[2];
const s = process.stdin;
console.log('C ' + JSON.stringify([!!s.isTTY, !!process.stdout.isTTY, !!process.stderr.isTTY,
  process.stdout.columns, process.stdout.rows, s instanceof tty.ReadStream,
  typeof s.setRawMode, [0, 1, 2].map((fd) => tty.isatty(fd))]));
if (mode === 'late') {
  require('node:fs').writeFileSync('late.ready', '');
  const wait = setInterval(() => {
    if (require('node:fs').existsSync('late.go')) clearInterval(wait);
  }, 10);
} else if (mode === 'resize') {
  const hold = setInterval(() => {}, 1000);
  process.stdout.once('resize', () => {
    console.log('C resize ' + process.stdout.columns + 'x' + process.stdout.rows);
    clearInterval(hold);
  });
  process.stdout.write('${TTY_STEP}\\n');
} else if (mode !== 'shape') {
  s.setRawMode(mode !== 'cooked');
  if (mode === 'toggle') s.setRawMode(false);
  s.once('data', (c) => {
    process.stdout.write('C key ' + c.toString('hex') + '\\n');
    if (mode === 'kill' || mode === 'term') process.send('raw');
    else process.exit(0);
  });
  process.stdout.write('${TTY_STEP}\\n');
}
`;

/**
 * `node parent.cjs <via> <mode>`: child.cjs on the inherited terminal (`sh`: through
 * sh -c; `sh-pipe`: sh -c with the child's stdout into `cat`; `sh-out-pipe`/`sh-err-pipe`:
 * sh's fd 1/2 piped; `pipe-in`: fd 0 piped; `ipc`: forked, SIGKILL (`term`: SIGTERM) on its
 * message;
 * `raw-parent`: this process raw first). A `late` child: this process goes raw once the
 * child is up. After an `exit`/`kill`/`term`/`late` child it reads one chunk itself.
 */
const PARENT = `const fs = require('node:fs');
const { fork, spawn } = require('node:child_process');
const [via, mode] = process.argv.slice(2);
if (via === 'raw-parent') process.stdin.setRawMode(true);
fs.rmSync('late.ready', { force: true });
fs.rmSync('late.go', { force: true });
const stdio = via === 'pipe-in' ? ['pipe', 'inherit', 'inherit']
  : via === 'sh-out-pipe' ? ['inherit', 'pipe', 'inherit']
  : via === 'sh-err-pipe' ? ['inherit', 'inherit', 'pipe'] : 'inherit';
const child = via.startsWith('sh')
  ? spawn('sh', ['-c', 'node child.cjs ' + mode + (via === 'sh-pipe' ? ' | cat' : '')], { stdio })
  : via === 'ipc' ? fork('child.cjs', [mode])
  : spawn('node', ['child.cjs', mode], { stdio });
if (via === 'pipe-in') child.stdin.end();
if (via === 'sh-out-pipe') child.stdout.pipe(process.stdout);
if (via === 'ipc') child.on('message', () => child.kill(mode === 'term' ? 'SIGTERM' : 'SIGKILL'));
if (mode === 'late') {
  const wait = setInterval(() => {
    if (!fs.existsSync('late.ready')) return;
    clearInterval(wait);
    process.stdin.setRawMode(true);
    fs.writeFileSync('late.go', '');
  }, 10);
}
child.on('exit', (code, signal) => {
  console.log('P exit ' + code + ' ' + signal + ' isRaw=' + process.stdin.isRaw);
  if (via === 'raw-parent') return void process.stdin.pause();
  if (!['exit', 'kill', 'term', 'late'].includes(mode)) return;
  process.stdin.once('data', (d) => {
    console.log('P got ' + d.toString('hex'));
    process.stdin.pause();
  });
  process.stdout.write('${TTY_STEP}\\n');
});
`;

export const TTY_INHERIT_FILES: Readonly<Record<string, string>> = {
  'parent.cjs': PARENT,
  'child.cjs': CHILD,
};

/** A key typed, or the terminal resized, once the output since the last step shows `after`. */
export type PtyStep =
  | { readonly after: string; readonly key: string }
  | { readonly after: string; readonly resize: readonly [cols: number, rows: number] };

export interface TtyInheritRow {
  /** `node parent.cjs <argv>`. */
  readonly argv: string;
  readonly steps: readonly PtyStep[];
}

const keys = (...typed: string[]): PtyStep[] => typed.map((key) => ({ after: TTY_STEP, key }));

export const TTY_INHERIT_ROWS: readonly TtyInheritRow[] = [
  // A child with stdio 'inherit' is on the terminal: TTY fds, its size.
  { argv: 'direct shape', steps: [] },
  // So is a grandchild through sh -c.
  { argv: 'sh shape', steps: [] },
  // Child raw, one key unechoed, normal exit: the terminal is cooked again (echo, ICRNL).
  { argv: 'direct exit', steps: keys('k', 'ab\r') },
  // The same for a grandchild through sh -c.
  { argv: 'sh exit', steps: keys('k', 'ab\r') },
  // Child raw, SIGKILL by the parent: the terminal stays raw, the parent's isRaw stays false.
  { argv: 'ipc kill', steps: keys('k', 'x') },
  // Child raw, SIGTERM: Node's handler restores the mode from its start, cooked.
  { argv: 'ipc term', steps: keys('k', 'ab\r') },
  // A piped fd 0 is not a TTY; inherited fds 1/2 still are.
  { argv: 'pipe-in shape', steps: [] },
  // Under a raw parent, a child's setRawMode(false) is a no-op: its key arrives raw.
  { argv: 'raw-parent cooked', steps: keys('k\r') },
  // Raw then cooked under a raw parent: back to the mode before its raw, raw (libuv).
  { argv: 'raw-parent toggle', steps: keys('k\r') },
  // The parent goes raw while its child runs; the child's exit restores the mode from its
  // start, cooked (Node's ResetStdio), though the child never changed it: the parent's key
  // is echoed and cooked. Through sh -c, and through a child's TTY fd 1/2 only.
  { argv: 'direct late', steps: keys('ab\r') },
  { argv: 'sh late', steps: keys('ab\r') },
  { argv: 'pipe-in late', steps: keys('ab\r') },
  // Through sh, fd 2 is the terminal whatever fd 1 is, and fd 1 whatever fd 2 is.
  { argv: 'sh-pipe shape', steps: [] },
  { argv: 'sh-out-pipe shape', steps: [] },
  { argv: 'sh-err-pipe shape', steps: [] },
  // A resize reaches the inheriting child (one axis: one SIGWINCH), through sh -c too.
  { argv: 'sh resize', steps: [{ after: TTY_STEP, resize: [100, 24] }] },
  { argv: 'direct resize', steps: [{ after: TTY_STEP, resize: [100, 24] }] },
];

/** Both sides: CRLF (ONLCR, echoed Enter) folded, step markers removed (parity `tty-keys`). */
export function ttyTranscript(raw: string): string {
  return raw.replace(/\r\n/gu, '\n').replaceAll(`${TTY_STEP}\n`, '');
}

/** The slave PTY of script(1)'s child, for `stty -F` (a resize as the terminal emulator's). */
function ptyOf(scriptPid: number): string {
  const children = readFileSync(`/proc/${scriptPid}/task/${scriptPid}/children`, 'utf8');
  const child = children.trim().split(/\s+/u)[0];
  if (!child) throw new Error('script(1) has no child yet');
  return readlinkSync(`/proc/${child}/fd/0`);
}

/**
 * `command` under script(1)'s PTY (80x24, IUTF8, as a UTF-8 terminal emulator's);
 * each step taken once the output since the previous step shows its `after`.
 */
export function runUnderPty(
  cwd: string,
  command: string,
  env: NodeJS.ProcessEnv,
  steps: readonly PtyStep[],
  timeoutMs = 30_000,
): Promise<{ readonly status: number | null; readonly out: string }> {
  if (process.platform !== 'linux') throw new Error('the PTY oracle needs Linux script(1)');
  return new Promise((resolve, reject) => {
    const child = spawn(
      'script',
      ['-q', '-e', '-c', `stty iutf8 cols 80 rows 24; exec ${command}`, '/dev/null'],
      { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let cursor = 0;
    let sent = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const drive = (chunk: string): void => {
      out += chunk;
      for (let step = steps[sent]; step !== undefined; step = steps[sent]) {
        const at = out.indexOf(step.after, cursor);
        if (at === -1) break;
        cursor = at + step.after.length;
        sent++;
        if ('key' in step) child.stdin.write(step.key);
        else {
          const [cols, rows] = step.resize;
          const pty = ptyOf(child.pid as number);
          execFileSync('stty', ['-F', pty, 'cols', String(cols), 'rows', String(rows)]);
        }
      }
    };
    child.stdout.setEncoding('utf8').on('data', drive);
    child.stderr.setEncoding('utf8').on('data', drive);
    child.once('error', reject);
    child.once('close', (status) => {
      clearTimeout(timer);
      resolve({ status, out });
    });
  });
}

/** Node 24.16.0 on the rows' files under a PTY. */
export async function runTtyInheritOracle(
  row: TtyInheritRow,
): Promise<{ readonly version: string; readonly status: number | null; readonly out: string }> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'rifty-tty-inherit-')));
  try {
    for (const [name, text] of Object.entries(TTY_INHERIT_FILES))
      await writeFile(join(dir, name), text);
    const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, NO_COLOR: '1' };
    const run = await runUnderPty(dir, `node parent.cjs ${row.argv}`, env, row.steps);
    return { version: process.version, status: run.status, out: ttyTranscript(run.out) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
