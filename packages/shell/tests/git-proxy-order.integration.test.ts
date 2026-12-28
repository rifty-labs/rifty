/** Which proxy a network command takes: the variable's, that of `-c`, the repository's, the realm's. */
import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackend, gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, base, load, root } from './_host-git.ts';

const AVAILABLE = gitHttpBackendAvailable();
if (!AVAILABLE) console.warn('[git proxy order] SKIPPED: git-http-backend unavailable');

/** The proxies asked, by name; `direct`: the server itself. */
let asked: string[] = [];
let served: Awaited<ReturnType<typeof startGitServer>>;
let at = '';
beforeAll(async () => {
  // `/<proxy>/<host>/up.git/…` is the server behind a proxy.
  served = await startGitServer(root, (env) => {
    const [, proxy = 'direct', path] =
      /^(?:\/(\w+)\/localhost:\d+)?(\/up\.git\/.*)$/.exec(env.PATH_INFO ?? '') ?? [];
    asked.push(proxy);
    return gitHttpBackend({ ...env, PATH_INFO: path });
  });
  at = `http://localhost:${served.port}`;
  new Repo(base)
    .mkdir('.')
    .git('init', '-q', '-b', 'main')
    .write('a', '1\n')
    .git('add', '.')
    .git('commit', '-qm', 'one')
    .git('clone', '-q', '--bare', '.', '../up.git')
    .git('remote', 'add', 'origin', `${at}/up.git`);
  new Repo(join(root, 'up.git')).git('config', 'http.receivepack', 'true');
});
afterAll(() => new Promise<void>((resolve) => served.server.close(() => resolve())));

const VERBS = {
  clone: 'clone UP new',
  fetch: 'fetch',
  'fetch of an address': 'fetch UP main',
  pull: 'pull origin main',
  push: 'push origin main:refs/heads/NEXT',
  'ls-remote': 'ls-remote origin',
  'ls-remote of an address': 'ls-remote UP',
};
let serial = 0;

/** Every proxy of `from` is set at its place; the one the command asked. */
async function proxyOf(
  verb: string,
  from: { env?: string; c?: string; count?: string; file?: string; realm?: string },
) {
  installMemoryFs();
  load(base, '/r');
  const proxy = (name: string) => name && `${at}/${name}`;
  const shell = new Shell({ cwd: '/r', env: ENV });
  if (from.file !== undefined)
    expect((await shell.run(`git config http.corsProxy '${proxy(from.file)}'`)).exitCode).toBe(0);
  const config = async () => (await shell.run('cat /r/.git/config')).stdout;
  const before = await config();
  expect(before).toContain('[core]');
  vi.stubGlobal('__RIFTY_GIT_CORS_PROXY__', proxy(from.realm ?? ''));
  asked = [];
  try {
    const env = [
      ...(from.env === undefined ? [] : [`RIFTY_GIT_CORS_PROXY='${proxy(from.env)}'`]),
      ...(from.count === undefined
        ? []
        : [
            'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.corsProxy',
            `GIT_CONFIG_VALUE_0='${proxy(from.count)}'`,
          ]),
    ];
    const c = from.c === undefined ? '' : `-c http.corsProxy='${proxy(from.c)}'`;
    const rest = verb.replace('UP', `${at}/up.git`).replace('NEXT', `n${serial++}`);
    const run = await shell.run(`${env.join(' ')} git ${c} ${rest}`);
    expect(run.exitCode, run.stderr).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(await config()).toBe(before);
  expect(asked.length).toBeGreaterThan(0);
  return [...new Set(asked)].join();
}

describe.skipIf(!AVAILABLE)('the proxy of a network command', () => {
  it.each(Object.entries(VERBS))('%s', async (name, verb) => {
    const all = { env: 'env', c: 'dash', file: 'file', realm: 'realm' };
    expect(await proxyOf(verb, all)).toBe('env');
    expect(await proxyOf(verb, { ...all, env: undefined })).toBe('dash');
    expect(await proxyOf(verb, { count: 'count', file: 'file', realm: 'realm' })).toBe('count');
    // A new repository has no file yet, and that of the one around it is not its own.
    const own = name === 'clone' ? 'realm' : 'file';
    expect(await proxyOf(verb, { file: 'file', realm: 'realm' })).toBe(own);
    expect(await proxyOf(verb, { realm: 'realm' })).toBe('realm');
    // An empty one is the word for none.
    expect(await proxyOf(verb, { ...all, env: '' })).toBe('direct');
    expect(await proxyOf(verb, { ...all, env: undefined, c: '' })).toBe('direct');
  });

  it('that of -c stays out of the files, and its login out of the words', async () => {
    installMemoryFs();
    const shell = new Shell({ cwd: '/', env: ENV });
    const run = (line: string) => shell.run(line);
    expect((await run(`git -c http.corsProxy=${at}/dash clone ${at}/up.git new`)).exitCode).toBe(0);
    expect((await run('cat new/.git/config')).stdout).not.toMatch(/proxy|dash/i);

    const login = `http://private:secret@localhost:${served.port}/no-one`;
    for (const verb of [`clone ${at}/up.git b`, `ls-remote ${at}/up.git`, '-C new fetch']) {
      const { exitCode, stdout, stderr } = await run(`git -c http.corsProxy=${login} ${verb}`);
      expect(exitCode).toBe(128);
      expect(stdout + stderr).not.toMatch(/private|secret/);
    }
    const bare = await run('git -C new -c http.corsProxy fetch');
    expect([bare.exitCode, bare.stderr]).toEqual([
      128,
      "error: missing value for 'http.corsproxy'\nfatal: unable to parse 'http.corsproxy' from command-line config\n",
    ]);
  });
});
