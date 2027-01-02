import { spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { globalProcessManager } from '../../packages/kernel/src/index.ts';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { startGitServer } from '../../packages/shell/tests/_git-http-server.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';
import {
  PLAIN,
  type Side,
  UNDER_A_TRAP,
  after,
  env,
  host,
  rows,
} from '../fixtures/real-tools/git-hooks.ts';
import { reference } from '../fixtures/real-tools/index.ts';

/** Ctrl-C while a git's hook runs writes nothing (`git-hooks.ts`), as git 2.53. */
const real = reference('git-hooks', rows);
const CGI = [
  ...['GIT_PROJECT_ROOT', 'GIT_HTTP_EXPORT_ALL', 'GIT_PROTOCOL', 'PATH_INFO', 'QUERY_STRING'],
  ...['REQUEST_METHOD', 'CONTENT_TYPE', 'CONTENT_LENGTH'],
];

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-exec-hook-')));
const fs = new MemoryFsSync();
const view = linkView(fs);
const served = join(root, 'served');
let server: Awaited<ReturnType<typeof startGitServer>>;
let rifty: Side;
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
  rifty = {
    spawn: spawn as unknown as typeof nodeSpawn,
    write(path, text, mode) {
      fs.mkdirSync(dirname(path), { recursive: true });
      fs.writeFileSync(path, new TextEncoder().encode(text), mode);
    },
    key: (pid) => globalProcessManager.signal(pid, 'SIGINT', true),
    // rifty's git pushes over HTTP alone, to a server of this realm.
    url: (bare) => `http://localhost:${server.port}/${basename(bare)}`,
  };
});
afterAll(async () => {
  await new Promise((done) => server.server.close(done));
  rmSync(root, { recursive: true, force: true });
});
const dirOf = (row: string): string => join(root, row.replace(/\W+/gu, '-'));

it.each([...PLAIN, ...UNDER_A_TRAP])('Ctrl-C while a %s runs: nothing is written', async (row) => {
  expect(await after(rifty, dirOf(row), served, row)).toEqual(await real(row));
});

// Where git looks for a configuration or a repository; a push asks the git server too. No row for
// /etc/gitconfig, which GIT_CONFIG_NOSYSTEM shuts out: a test cannot write there.
it.each(['GIT_DIR', 'GIT_CONFIG_COUNT', '~/.gitconfig', 'the working directory'])(
  'no git here reads what the runner has in %s',
  async (source) => {
    const foreign = dirOf(`foreign ${source}`);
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
      const row = 'pre-push of #!/bin/sh';
      expect(await after(rifty, `${foreign}-push`, served, row)).toEqual(await real(row));
      // The installed git's own run, of any version: the record may have stood for it above.
      expect((await rows[row]?.())?.heard).toBe(true);
    } finally {
      process.chdir(cwd);
      vi.unstubAllEnvs();
    }
  },
);
