import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, base, native, root } from './_host-git.ts';

beforeAll(() => {
  const repo = new Repo(base).mkdir('.').git('init', '-qb', 'main');
  repo
    .write('item', 'base\n')
    .write('.gitmodules', '# no links\n')
    .git('add', '.')
    .git('commit', '-qm', 'base');
  const oid = native(base, ['rev-parse', 'HEAD']).out.trim();
  repo
    .git('tag', 'topic')
    .git('tag', 'v1.2.3')
    .git('checkout', '-qb', 'with-link')
    .git('update-index', '--add', '--cacheinfo', `160000,${oid},nested/child`)
    .git('commit', '-qm', 'link')
    .git('checkout', '-qb', 'topic', 'main')
    .write('item', 'topic\n')
    .git('commit', '-qam', 'tip')
    .git('checkout', '-q', 'main');
});

it.runIf(gitHttpBackendAvailable())(
  'recursive clones without gitlinks agree with Git, including the selected branch',
  async () => {
    const { server, port } = await startGitServer(root);
    try {
      const flags = [
        ['--recursive', '--depth=1', '--quiet'],
        ['-b', 'topic', '--recurse-submodules', '--depth=1'],
        ['-b', 'topic', '--recursive'],
        ['--recurse-submodules', '--no-checkout'],
        ['--recursive', '--no-recurse-submodules'],
      ];
      for (const [i, args] of flags.entries()) {
        const host = join(root, `clone-${i}`);
        const result = native(root, ['clone', ...args, `file://${base}`, host]);
        expect(result.code, result.err).toBe(0);
        installMemoryFs();
        const shell = new Shell({ cwd: '/', env: ENV });
        const clone = await shell.run(
          `git clone ${args.join(' ')} http://localhost:${port}/base/.git r`,
        );
        expect(clone.exitCode, clone.stderr).toBe(0);
        if (args.includes('--quiet')) expect(clone.stderr).toBe('');
        if (args.includes('--no-checkout'))
          expect((await shell.run('test ! -e r/item && test ! -e r/.git/index')).exitCode).toBe(0);
        for (const line of [
          'config submodule.active',
          'rev-parse HEAD',
          'branch --show-current',
          'rev-parse --is-shallow-repository',
          'status --porcelain',
        ]) {
          const oracle = native(host, line.split(' '));
          const actual = await shell.run(`git -C r ${line}`);
          expect([actual.exitCode, actual.stdout, actual.stderr], `${args}: ${line}`).toEqual([
            oracle.code,
            oracle.out,
            oracle.err,
          ]);
        }
        if (!args.includes('--no-checkout')) {
          const edit = await shell.run(
            'cd r && echo next > item && git add item && git commit -qm edit && git status --porcelain',
          );
          expect([edit.exitCode, edit.stdout], edit.stderr).toEqual([0, '']);
        }
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it.runIf(gitHttpBackendAvailable())(
  'a nested gitlink refuses recursion before checkout even with -n, keeping a caller directory',
  async () => {
    const { server, port } = await startGitServer(root);
    try {
      installMemoryFs();
      const shell = new Shell({ cwd: '/', env: ENV });
      await shell.run('mkdir existing');
      for (const [flags, target] of [
        ['--recursive', 'new'],
        ['-n --recurse-submodules --depth 1', 'existing'],
      ]) {
        const clone = await shell.run(
          `git clone ${flags} -b with-link http://localhost:${port}/base/.git ${target}`,
        );
        expect(clone.exitCode).toBe(128);
        expect(clone.stderr).toContain('Not implemented: git.clone.recurse-submodules');
      }
      for (const branch of ['missing', 'v1.2.3']) {
        const result = await shell.run(
          `git clone -q -b ${branch} http://localhost:${port}/base/.git new`,
        );
        expect(result.exitCode).toBe(128);
        if (branch === 'missing')
          expect
            .soft(result.stderr)
            .toBe('fatal: Remote branch missing not found in upstream origin\n');
        else expect.soft(result.stderr).toMatch(/Not implemented: git.clone.branch.*tag/);
      }
      const left = await shell.run('test ! -e new && test -d existing && ls -A existing');
      expect([left.exitCode, left.stdout]).toEqual([0, '']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it('refuses a submodule pathspec before the first request', async () => {
  installMemoryFs();
  const shell = new Shell({ cwd: '/', env: ENV });
  const run = await shell.run('git clone --recurse-submodules=some http://localhost:1/r x');
  expect(run.exitCode).toBe(128);
  expect(run.stderr).toContain('Not implemented: git.clone.recurse-submodules');
});
