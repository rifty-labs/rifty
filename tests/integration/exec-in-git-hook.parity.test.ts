import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { globalProcessManager } from '../../packages/kernel/src/index.ts';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { startGitServer } from '../../packages/shell/tests/_git-http-server.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';

/**
 * Ctrl-C on a git whose hook `exec`s a program that catches the key and ends with 0: git dies of
 * the key, and nothing is committed or pushed. Against the real git, its configuration its own.
 */
const HOOK = `process.on('SIGINT', () => { console.error('hook heard'); process.exit(0); });
setTimeout(() => process.exit(9), 5000); console.error('UP');`;
const ENV = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  ...{ GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b.c' },
  ...{ GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b.c' },
};
type Spawn = typeof nodeSpawn;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-exec-hook-')));
const fs = new MemoryFsSync();
const view = linkView(fs);
const served = join(root, 'served');
let server: Awaited<ReturnType<typeof startGitServer>>;
let riftySpawn: Spawn;
beforeAll(async () => {
  mkdirSync(served);
  server = await startGitServer(served);
  await import('../../packages/runtime-js/src/builtins/index.ts');
  await import('../../packages/runtime-js/src/module-loader/loader.ts');
  setSyncMirror(view);
  installChildCommandExecutor(createShellChildCommands({ fileSystem: () => view }));
  const { spawn } = await import('../../packages/runtime-js/src/builtins/child_process.ts');
  riftySpawn = spawn as unknown as Spawn;
});
afterAll(async () => {
  await new Promise((done) => server.server.close(done));
  rmSync(root, { recursive: true, force: true });
});
const host = (...args: string[]): string =>
  execFileSync('git', args, { env: ENV, encoding: 'utf8' }).trim();

function run(spawn: Spawn, cwd: string, args: readonly string[], key = false) {
  const child = spawn('git', args, { cwd, env: ENV, detached: spawn === nodeSpawn });
  child.stdin.end();
  let out = '';
  let sent = false;
  const read = (chunk: unknown): void => {
    out += chunk;
    if (!key || sent || !out.includes('UP')) return;
    sent = true;
    const pid = child.pid as number;
    if (spawn === nodeSpawn) process.kill(-pid, 'SIGINT');
    else globalProcessManager.signal(pid, 'SIGINT', true);
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  return new Promise<{ out: string; end: string }>((done) =>
    child.on('close', (code, signal) => done({ out, end: `${code} ${signal}` })),
  );
}

/** What is left: how git ended, whether the hook heard the key, the commits here and there. */
async function after(spawn: Spawn, dir: string, hook: string, shebang: string) {
  const put = (path: string, text: string, mode = 0o644): void => {
    if (spawn === nodeSpawn) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, { mode });
      return;
    }
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, new TextEncoder().encode(text), mode);
  };
  const git = async (...args: string[]): Promise<string> => {
    const { out, end } = await run(spawn, dir, args);
    if (end !== '0 null') throw new Error(`git ${args.join(' ')}: ${end}\n${out}`);
    return out.trim();
  };
  put(join(dir, 'h.cjs'), HOOK);
  put(join(dir, 'a'), 'a\n');
  await git('init', '-q', '-b', 'main');
  await git('add', 'a');
  await git('commit', '-q', '-m', 'first');
  const name = `${basename(dir)}-${spawn === nodeSpawn ? 'node' : 'rifty'}.git`;
  const bare = join(served, name);
  host('init', '-q', '--bare', '-b', 'main', bare);
  host('-C', bare, 'config', 'http.receivepack', 'true');
  // rifty's git pushes over HTTP alone, to a server of this realm.
  const url = spawn === nodeSpawn ? bare : `http://localhost:${server.port}/${name}`;
  await git('remote', 'add', 'origin', url);
  put(join(dir, 'a'), 'b\n');
  await git('add', 'a');
  put(join(dir, '.git/hooks', hook), `${shebang}\nexec node ${join(dir, 'h.cjs')}\n`, 0o755);
  const args =
    hook === 'pre-push' ? ['push', '-q', 'origin', 'main'] : ['commit', '-q', '-m', 'second'];
  const { out, end } = await run(spawn, dir, args, true);
  return {
    end,
    heard: out.includes('hook heard'),
    commits: (await git('log', '--format=%s')).split('\n'),
    pushed: host('-C', bare, 'for-each-ref'),
  };
}

it.each(
  ['pre-commit', 'commit-msg', 'pre-push'].flatMap((hook) =>
    ['#!/bin/bash', '#!/bin/sh', '#!/usr/bin/env bash'].map((shebang) => [hook, shebang] as const),
  ),
)('Ctrl-C while a %s of %s runs: nothing is written', async (hook, shebang) => {
  const dir = join(root, `${hook}-${shebang.replace(/\W+/gu, '-')}`);
  const real = await after(nodeSpawn, dir, hook, shebang);
  expect(real).toEqual({ end: 'null SIGINT', heard: true, commits: ['first'], pushed: '' });
  expect(await after(riftySpawn, dir, hook, shebang)).toEqual(real);
});
