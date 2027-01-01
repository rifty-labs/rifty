import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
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
/** Made at each start, so that the rows on what the runner has see it. */
const env = (): Record<string, string> => ({
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  ...{ GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b.c' },
  ...{ GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b.c' },
});
const CGI = [
  ...['GIT_PROJECT_ROOT', 'GIT_HTTP_EXPORT_ALL', 'GIT_PROTOCOL', 'PATH_INFO', 'QUERY_STRING'],
  ...['REQUEST_METHOD', 'CONTENT_TYPE', 'CONTENT_LENGTH'],
];
type Spawn = typeof nodeSpawn;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-exec-hook-')));
const fs = new MemoryFsSync();
const view = linkView(fs);
const served = join(root, 'served');
let server: Awaited<ReturnType<typeof startGitServer>>;
let riftySpawn: Spawn;
beforeAll(async () => {
  mkdirSync(served);
  // Of the runner nothing: its git configuration and the repository it runs in are not the test's.
  server = await startGitServer(served, (asked) => ({
    cgi: nodeSpawn('git', ['http-backend'], {
      cwd: served,
      env: { ...Object.fromEntries(CGI.map((name) => [name, asked[name]])), ...env() },
    }),
  }));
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
  execFileSync('git', args, { env: env(), encoding: 'utf8' }).trim();

function run(spawn: Spawn, cwd: string, args: readonly string[], key = false, file = 'git') {
  const child = spawn(file, args, { cwd, env: env(), detached: spawn === nodeSpawn });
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
async function after(spawn: Spawn, dir: string, hook: string, shebang: string, trapped = false) {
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
  put(join(dir, '.git/hooks', hook), `${shebang}\nexec node h.cjs\n`, 0o755);
  const args =
    hook === 'pre-push' ? ['push', '-q', 'origin', 'main'] : ['commit', '-q', '-m', 'second'];
  // A shell that catches the key lives on above its git.
  const line = `trap 'echo trapped' INT; git ${args.join(' ')}; echo on`;
  const { out, end } = trapped
    ? await run(spawn, dir, ['-c', line], true, 'sh')
    : await run(spawn, dir, args, true);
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

it.each(['pre-commit', 'commit-msg', 'pre-push'])(
  'Ctrl-C while a %s of #!/bin/sh runs under a sh that catches it: nothing is written',
  async (hook) => {
    const dir = join(root, `trapped-${hook}`);
    const real = await after(nodeSpawn, dir, hook, '#!/bin/sh', true);
    expect(real).toEqual({ end: '0 null', heard: true, commits: ['first'], pushed: '' });
    expect(await after(riftySpawn, dir, hook, '#!/bin/sh', true)).toEqual(real);
  },
);

// Where git looks for a configuration or a repository; a push asks the git server too. No row for
// /etc/gitconfig, which GIT_CONFIG_NOSYSTEM shuts out: a test cannot write there.
it.each(['GIT_DIR', 'GIT_CONFIG_COUNT', '~/.gitconfig', 'the working directory'])(
  'no git here reads what the runner has in %s',
  async (source) => {
    const foreign = join(root, `foreign-${source.replace(/\W+/gu, '-')}`);
    host('init', '-q', foreign);
    for (const file of ['.gitconfig', '.git/config']) writeFileSync(join(foreign, file), '[broken');
    const cwd = process.cwd();
    if (source === 'GIT_DIR') vi.stubEnv('GIT_DIR', join(foreign, '.git'));
    if (source === '~/.gitconfig') vi.stubEnv('HOME', foreign);
    if (source === 'the working directory') process.chdir(foreign);
    if (source === 'GIT_CONFIG_COUNT') {
      vi.stubEnv('GIT_CONFIG_COUNT', '1');
      vi.stubEnv('GIT_CONFIG_KEY_0', 'http.receivepack');
      vi.stubEnv('GIT_CONFIG_VALUE_0', 'false');
    }
    try {
      const dir = `${foreign}-push`;
      const real = await after(nodeSpawn, dir, 'pre-push', '#!/bin/sh');
      expect(real).toEqual({ end: 'null SIGINT', heard: true, commits: ['first'], pushed: '' });
      expect(await after(riftySpawn, dir, 'pre-push', '#!/bin/sh')).toEqual(real);
    } finally {
      process.chdir(cwd);
      vi.unstubAllEnvs();
    }
  },
);
