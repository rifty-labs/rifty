/** Whose a signal by pid is after `exec`, of `env` and of `timeout`: each program, sent each signal. */
import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Rows } from './index.ts';

export const SIGNALS = ['TERM', 'HUP', 'INT', 'QUIT', 'USR1', 'USR2', 'PIPE', 'ALRM'] as const;
// Not `once`: GNU's `timeout` signals its program and then its group, the program twice.
export const PROGRAM = `for (const signal of ${JSON.stringify(SIGNALS)})
  process.on('SIG' + signal, (name) => { console.log('heard ' + name); process.exit(4); });
setTimeout(() => { console.log('unheard'); process.exit(9); }, 5000); console.log('UP');`;
export const LAUNCHES: Readonly<Record<string, readonly string[]>> = {
  "sh -c 'exec node'": ['sh', '-c', 'exec node k.cjs'],
  'env node': ['env', 'node', 'k.cjs'],
  timeout: ['timeout', '20', 'node', 'k.cjs'],
  "sh -c 'exec timeout'": ['sh', '-c', 'exec timeout 20 node k.cjs'],
  'timeout -s USR2': ['timeout', '-s', 'USR2', '20', 'node', 'k.cjs'],
};
export type Spawn = typeof nodeSpawn;

/** What the program said and how the child ended, sent the signal by its pid when it is up. */
export function sent(spawn: Spawn, cwd: string, launch: string, signal: string): Promise<string> {
  const [file, ...args] = LAUNCHES[launch] as readonly string[];
  const child = spawn(file as string, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  let end = '';
  child.stdout?.on('data', (chunk: unknown) => {
    if (out === '') child.kill(`SIG${signal}` as NodeJS.Signals);
    out += chunk;
  });
  child.on('exit', (code, by) => {
    end = `${code} ${by}`;
  });
  return new Promise((done) => child.on('close', () => done(`${out}${end}`)));
}

async function onNode(launch: string, signal: string): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-by-pid-'));
  try {
    await writeFile(join(cwd, 'k.cjs'), PROGRAM);
    return await sent(nodeSpawn, cwd, launch, signal);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export const rows: Rows<string> = Object.fromEntries(
  Object.keys(LAUNCHES).flatMap((launch) =>
    (launch === 'timeout -s USR2' ? ['USR2'] : SIGNALS).map((signal) => [
      `${launch}, ${signal}`,
      () => onNode(launch, signal),
    ]),
  ),
);
