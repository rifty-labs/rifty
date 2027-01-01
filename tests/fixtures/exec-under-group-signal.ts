// A signal to the group of a program started by an `exec`: declared, compat process.md
// (backlog: kernel/exec-status-under-group-signal). Node's side is read live.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** It starts its arguments and tells how that ended, whatever signal comes; `child` catches one and exits 4. */
export const REPLACED = `const { spawn } = require('node:child_process');
const [file, ...args] = process.argv.slice(2);
const child = file === 'child';
for (const signal of ['SIGINT', 'SIGTERM', 'SIGQUIT'])
  process.on(signal, () => {
    if (!child) return;
    console.log('child heard ' + signal);
    process.exit(4);
  });
if (child) {
  setTimeout(() => process.exit(9), 60e3); // no signal came: nothing is left behind
  console.log('child RD');
} else
  spawn(file, args, { stdio: 'inherit' }).on('exit', (code, signal) =>
    console.log('ended ' + code + ' ' + signal));
`;
export const BY_EXEC = `node replaced.cjs sh -c 'exec node replaced.cjs child'`;
export const BY_ENV = 'node replaced.cjs env node replaced.cjs child';

/** The stdout of `line` on Node, in a group of its own; `key`: that signal to the group at 'child RD'. */
export async function replacedOnNode(line: string, key?: NodeJS.Signals): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-exec-group-'));
  try {
    await writeFile(join(cwd, 'replaced.cjs'), REPLACED);
    const child = spawn('sh', ['-c', `exec ${line}`], {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    let sent = false;
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (!key || sent || !out.includes('child RD')) return;
      sent = true;
      process.kill(-(child.pid as number), key);
    });
    await new Promise((done) => child.on('close', done));
    return out;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
