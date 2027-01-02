/**
 * Ctrl-C on a git whose hook `exec`s a program that catches the key and ends with 0: git dies of
 * the key, and nothing is committed or pushed. git's configuration is the test's own.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Rows } from './index.ts';

const HOOK = `process.on('SIGINT', () => { console.error('hook heard'); process.exit(0); });
setTimeout(() => process.exit(9), 5000); console.error('UP');`;
/** Made at each start, so that the rows on what the runner has see it. */
export const env = (): Record<string, string> => ({
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  ...{ GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b.c' },
  ...{ GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b.c' },
});
/** The git installed here, whatever its version: it keeps and reads what was pushed. */
export const host = (...args: string[]): string =>
  execFileSync('git', args, { env: env(), encoding: 'utf8' }).trim();

/** Where the git under test runs. */
export interface Side {
  readonly spawn: typeof spawn;
  readonly write: (path: string, text: string, mode: number) => void;
  /** The key: SIGINT to the group of `pid`. */
  readonly key: (pid: number) => void;
  /** How it reaches a repository under `served`. */
  readonly url: (bare: string) => string;
}
const onHost: Side = {
  spawn,
  write(path, text, mode) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode });
  },
  key: (pid) => process.kill(-pid, 'SIGINT'),
  url: (bare) => bare,
};

function run(side: Side, cwd: string, args: readonly string[], key = false, file = 'git') {
  const child = side.spawn(file, args, { cwd, env: env(), detached: side === onHost });
  child.stdin.end();
  let out = '';
  let sent = false;
  const read = (chunk: unknown): void => {
    out += chunk;
    if (!key || sent || !out.includes('UP')) return;
    sent = true;
    side.key(child.pid as number);
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  return new Promise<{ out: string; end: string }>((done) =>
    child.on('close', (code, signal) => done({ out, end: `${code} ${signal}` })),
  );
}

/** What is left: how git ended, whether the hook heard the key, the commits here and there. */
export interface Left {
  readonly end: string;
  readonly heard: boolean;
  readonly commits: string;
  readonly pushed: string;
}
const TRAPPED = ' under a sh that catches it';

/** `row`: `<hook> of <shebang>`, with `TRAPPED` a shell that catches the key lives on above git. */
export async function after(side: Side, dir: string, served: string, row: string): Promise<Left> {
  const trapped = row.endsWith(TRAPPED);
  const [hook, shebang] = row.replace(TRAPPED, '').split(' of ') as [string, string];
  const git = async (...args: string[]): Promise<string> => {
    const { out, end } = await run(side, dir, args);
    if (end !== '0 null') throw new Error(`git ${args.join(' ')}: ${end}\n${out}`);
    return out.trim();
  };
  side.write(join(dir, 'h.cjs'), HOOK, 0o644);
  side.write(join(dir, 'a'), 'a\n', 0o644);
  await git('init', '-q', '-b', 'main');
  await git('add', 'a');
  await git('commit', '-q', '-m', 'first');
  const bare = join(served, `${basename(dir)}.git`);
  host('init', '-q', '--bare', '-b', 'main', bare);
  host('-C', bare, 'config', 'http.receivepack', 'true');
  await git('remote', 'add', 'origin', side.url(bare));
  side.write(join(dir, 'a'), 'b\n', 0o644);
  await git('add', 'a');
  side.write(join(dir, '.git/hooks', hook), `${shebang}\nexec node h.cjs\n`, 0o755);
  const args =
    hook === 'pre-push' ? ['push', '-q', 'origin', 'main'] : ['commit', '-q', '-m', 'second'];
  const line = `trap 'echo trapped' INT; git ${args.join(' ')}; echo on`;
  const { out, end } = trapped
    ? await run(side, dir, ['-c', line], true, 'sh')
    : await run(side, dir, args, true);
  return {
    end,
    heard: out.includes('hook heard'),
    commits: await git('log', '--format=%s'),
    pushed: host('-C', bare, 'for-each-ref'),
  };
}

async function real(row: string): Promise<Left> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-exec-hook-')));
  try {
    mkdirSync(join(root, 'served'));
    return await after(onHost, join(root, 'repo'), join(root, 'served'), row);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const HOOKS = ['pre-commit', 'commit-msg', 'pre-push'];
export const PLAIN = HOOKS.flatMap((hook) =>
  ['#!/bin/bash', '#!/bin/sh', '#!/usr/bin/env bash'].map((shebang) => `${hook} of ${shebang}`),
);
export const UNDER_A_TRAP = HOOKS.map((hook) => `${hook} of #!/bin/sh${TRAPPED}`);
export const rows: Rows<Left> = Object.fromEntries(
  [...PLAIN, ...UNDER_A_TRAP].map((row) => [row, () => real(row)]),
);
