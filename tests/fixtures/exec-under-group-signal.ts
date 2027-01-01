// A signal to the group of a program whose `sh` `exec`ed another: declared, compat process.md
// (backlog: kernel/exec-status-under-group-signal). Node's side is read live.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** It hears each signal and tells how the `sh` of its child ended; the child catches and exits 4. */
export const REPLACED = `const { spawn } = require('node:child_process');
const child = process.argv[2] === 'child';
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child && process.exit(4));
if (child) {
  setInterval(() => {}, 1e3);
  console.log('child RD');
} else
  spawn('sh', ['-c', 'exec node replaced.cjs child'], { stdio: 'inherit' }).on('exit', (code, signal) =>
    console.log('sh ended ' + code + ' ' + signal));
`;

/** The stdout of `argv` on Node, in a group of its own; `key`: SIGINT to that group at 'child RD'. */
export async function replacedOnNode(argv: readonly string[], key: boolean): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-exec-group-'));
  try {
    await writeFile(join(cwd, 'replaced.cjs'), REPLACED);
    const [file, ...args] = argv;
    const child = spawn(file as string, args, {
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
      process.kill(-(child.pid as number), 'SIGINT');
    });
    await new Promise((done) => child.on('close', done));
    return out;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
