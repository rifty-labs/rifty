// A program `exec` put in its `sh`'s place is that process (B43): a signal to the group ends it as
// it ends the program — the program's status when it catches the signal, the signal when it does not.
// Node's side is read live: each parent in a group of its own, as a terminal's foreground job.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** A machine whose `timeout` is not GNU's keeps that under this name. */
const GNU_TIMEOUT = '/usr/bin/gnutimeout';
export const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGQUIT', 'SIGHUP'] as const;
export type Signal = (typeof SIGNALS)[number];
const EACH = `for (const s of ${JSON.stringify(SIGNALS)})`;

/** Each parent hears every signal and prints how its child ended: `sh <code> <signal>`. */
const parent = (file: string, args: readonly string[]) =>
  `const c = require('node:child_process').spawn(${JSON.stringify(file)}, ${JSON.stringify(args)}, { stdio: 'inherit' });
${EACH} process.on(s, () => {});
c.on('exit', (code, signal) => { console.log('sh ' + code + ' ' + signal); process.exitCode = code ?? 8; });`;
const sh = (line: string) => parent('sh', ['-c', line]);

/** A child of `sh`, under each `exec` or none. */
const cases: Readonly<Record<string, string>> = {
  exec: sh('exec node k.cjs'),
  'no-exec': sh('node k.cjs'),
  'exec-plain': sh('exec node plain.cjs'),
  'exec-ignores': sh('exec node ignores.cjs'),
  'exec-exec': sh(`exec sh -c 'exec node k.cjs'`),
  'exec-exec-plain': sh(`exec sh -c 'exec node plain.cjs'`),
  'exec-sleep': sh('echo child up; exec sleep 5'),
  'exec-trap-sh': sh(`exec sh -c 'trap "exit 4" INT; echo child up; sleep 5; exit 9'`),
  'npm-exec': parent('npm', ['run', '-s', 'k']),
  'npm-no-exec': parent('npm', ['run', '-s', 'k-plain']),
  'bin-shim': parent('node_modules/.bin/kbin', []),
  'sh-above-trap': sh(`trap 'echo outer trapped' INT; sh -c 'exec node k.cjs'; echo st=$?`),
  'sh-above-trap-no-exec': sh(`trap 'echo outer trapped' INT; sh -c 'node k.cjs'; echo st=$?`),
  'sh-above': sh(`sh -c 'exec node k.cjs'; echo st=$?`),
  grandchild: sh('exec node grand.cjs'),
  /** Not the `sh`'s own `exec`: a pipeline's stage gives its place, a nested bash its own; the `sh` ends by the signal. */
  'stage-function': sh('f() { exec node k.cjs; }; echo t | f; echo st=$?'),
  'nested-bash': sh(`bash -c 'exec node k.cjs'; echo st=$?`),
  /** A `sh` file is a process of the machine's; with a redirect its program starts below it. */
  'sh-file': parent('sh', ['start.sh']),
  'sh-file-plain': parent('sh', ['plain.sh']),
  'sh-file-exec-sh': parent('sh', ['twice.sh']),
};
export const CASES = Object.keys(cases);
/** COI: declared (compat process.md), the root ledger is not told of a `timeout` in a `sh` file's place. */
export const SH_FILE_TIMEOUT = 'sh-file-timeout';

/** Each signals by the pid of the `sh` that `exec` replaced; no group signal. */
export const BY_PID = ['old-pid', 'during', 'shell-kill'] as const;

export const files: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(cases).map(([name, source]) => [`p-${name}.cjs`, source])),
  [`p-${SH_FILE_TIMEOUT}.cjs`]: parent('sh', ['timed.sh']),
  /** Its parent sleeps in a synchronous call, which tells the program's end too. */
  'sync.cjs': `${EACH} process.on(s, () => {});
const { status, signal } = require('node:child_process').spawnSync('sh', ['-c', 'exec node k.cjs'], { stdio: 'inherit' });
console.log('sh ' + status + ' ' + signal);`,
  'timed.sh': 'exec timeout --foreground 20 node k.cjs\n',
  'timed-usr2.sh': 'exec timeout --foreground 20 node usr2.cjs\n',
  'usr2.cjs': `process.on('SIGUSR2', () => { console.log('usr2'); process.exit(4); });
setTimeout(() => process.exit(9), 2000); console.log('child up');`,
  /** By the pid of a `sh` file's `timeout`, a signal that one does not catch. */
  'timed-pid.cjs': `const c = require('node:child_process').spawn('sh', ['timed-usr2.sh'], { stdio: ['inherit', 'pipe', 'inherit'] });
c.stdout.on('data', (d) => { process.stdout.write(d); if (String(d).includes('child up')) c.kill('SIGUSR2'); });
c.on('exit', (code, signal) => { console.log('sh ' + code + ' ' + signal); process.exit(0); });`,
  'k.cjs': `${EACH} process.on(s, () => { console.log('k: ' + s); process.exit(4); });
setInterval(() => {}, 1000); console.log('child up');`,
  'plain.cjs': `setInterval(() => {}, 1000); console.log('child up');`,
  /** Lives on: its own end, 600 ms after the signal. */
  'ignores.cjs': `let end; ${EACH} process.on(s, () => { console.log('ignores ' + s); end ??= setTimeout(() => process.exit(7), 600); });
setInterval(() => {}, 1000); console.log('child up');`,
  /** Waits for its own child, which catches, and ends with its status. */
  'grand.cjs': `const g = require('node:child_process').spawn('node', ['g.cjs'], { stdio: 'inherit' });
${EACH} process.on(s, () => {});
g.on('exit', (code, signal) => { console.log('g ' + code + ' ' + signal); process.exit(code ?? 9); });`,
  'g.cjs': `${EACH} process.on(s, () => process.exit(5)); setInterval(() => {}, 1000); console.log('child up');`,
  'package.json': JSON.stringify({
    name: 'p',
    scripts: { k: 'exec node k.cjs', 'k-plain': 'node k.cjs' },
  }),
  '.npmrc': 'update-notifier=false\naudit=false\nfund=false\nprogress=false\n',
  /** pnpm's kind of bin: a sh file that `exec`s node. */
  'node_modules/.bin/kbin': `#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/../../k.cjs" "$@"\n`,
  'start.sh': 'exec node k.cjs 2>&1\n',
  'plain.sh': 'exec node plain.cjs 2>&1\n',
  'twice.sh': `exec sh -c 'exec node k.cjs'\n`,
  'old-pid.cjs': `const c = require('node:child_process').spawn('sh', ['-c', 'exec node k.cjs'], { stdio: ['inherit', 'pipe', 'inherit'] });
c.stdout.on('data', (d) => { process.stdout.write(d); if (!String(d).includes('child up')) return; console.log('alive ' + process.kill(c.pid, 0)); console.log('sent ' + c.kill('SIGTERM')); });
c.on('exit', (code, signal) => { console.log('sh ' + code + ' ' + signal); try { process.kill(c.pid, 0); console.log('still there'); } catch (e) { console.log('gone ' + e.code); } });`,
  /** The group's signal while `sh` is still becoming the program. */
  'during-group.cjs': `${sh('exec node k.cjs')}
console.log('P up');`,
  /** While `sh` is still becoming the program. */
  'during.cjs': `const c = require('node:child_process').spawn('sh', ['-c', 'exec node k.cjs'], { stdio: 'inherit' });
console.log('sent ' + c.kill('SIGTERM')); c.on('exit', (code, signal) => console.log('sh ' + code + ' ' + signal));`,
  /** A shell's `kill` by that pid. */
  'shell-kill.cjs': `const { spawn } = require('node:child_process');
const c = spawn('sh', ['-c', 'exec node k.cjs'], { stdio: ['inherit', 'pipe', 'inherit'] });
c.stdout.on('data', (d) => { process.stdout.write(d); if (String(d).includes('child up')) spawn('sh', ['-c', 'kill -0 ' + c.pid + ' && echo alive; kill -TERM ' + c.pid + '; echo st=$?'], { stdio: 'inherit' }); });
c.on('exit', (code, signal) => console.log('sh ' + code + ' ' + signal));`,
};

export interface End {
  /** Its stdout's lines, sorted: two processes of one group print in either order. */
  readonly lines: readonly string[];
  readonly exit: { readonly code: number | null; readonly signal: string | null };
}

export const linesOf = (text: string): string[] =>
  text
    .replaceAll('\r', '')
    .split('\n')
    .filter((line) => line !== '')
    .sort();

/** `argv` on Node in a group of its own; `signal` to the group `after` ms (150) past the first `at`. */
export async function onNode(
  argv: readonly string[],
  key?: { readonly signal: Signal; readonly at: string; readonly after?: number },
): Promise<End> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-exec-signals-'));
  try {
    for (const [name, source] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, name)), { recursive: true });
      await writeFile(join(cwd, name), source);
    }
    await chmod(join(cwd, 'node_modules/.bin/kbin'), 0o755);
    await mkdir(join(cwd, 'gnu'));
    if (existsSync(GNU_TIMEOUT)) await symlink(GNU_TIMEOUT, join(cwd, 'gnu/timeout'));
    const [file, ...args] = argv.map((arg) => (arg === 'node' ? process.execPath : arg));
    const child = spawn(file as string, args, {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, PATH: `${cwd}/gnu:${dirname(process.execPath)}:${process.env.PATH}` },
    });
    let out = '';
    let sent = false;
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (sent || !key || !out.includes(key.at)) return;
      sent = true;
      setTimeout(() => process.kill(-(child.pid as number), key.signal), key.after ?? 150);
    });
    const exit = await new Promise<End['exit']>((done) =>
      child.on('close', (code, signal) => done({ code, signal })),
    );
    return { lines: linesOf(out), exit };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** At most `n` at once: Node's side starts many processes. */
export async function limited<T, R>(
  items: readonly T[],
  n: number,
  each: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const at = next++;
        out[at] = await each(items[at] as T);
      }
    }),
  );
  return out;
}
