import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, base, native, root, session } from './_host-git.ts';

beforeAll(() => {
  const repo = new Repo(base).mkdir('.').git('init', '-qb', 'main');
  for (const name of ['first', 'second', 'third', 'last'])
    repo.write('a', name).git('add', '.').git('commit', '-qm', name);
});

it('fetch --deepen diagnoses bad depths before talking to a remote', async () => {
  const { git, rifty } = await session(() => {}, [
    ...['', 'bad', '-1', '1.2', '2147483648', '08'].map((n) => ['fetch', `--deepen=${n}`]),
    ['fetch', '--deepen'],
    ['fetch', '--deepen', '1', '--depth=2'],
  ]);
  expect(rifty.said).toEqual(git.said);
});

it.runIf(gitHttpBackendAvailable()).each([true, false])(
  'fetch --deepen from a shallow or complete clone (shallow %s)',
  async (shallow) => {
    const { server, port } = await startGitServer(root);
    try {
      const host = join(root, shallow ? 'shallow' : 'full');
      const depth = shallow ? ['--depth', '1'] : [];
      new Repo(base).git('clone', '-q', ...depth, `file://${base}`, host);
      installMemoryFs();
      const shell = new Shell({ cwd: '/', env: ENV });
      const run = async (args: string) => {
        const result = await shell.run(`git ${args}`);
        expect(result.exitCode, result.stderr).toBe(0);
        return result.stdout;
      };
      await run(`clone ${depth.join(' ')} http://localhost:${port}/base/.git r`);
      await shell.run('cd r');
      const steps = shallow
        ? ['', '--deepen=1', '--deepen 1', '--deepen=50']
        : ['--deepen=1', '--deepen 1'];
      for (const step of steps) {
        if (!shallow && step === '--deepen 1')
          new Repo(base).write('a', 'new').git('commit', '-qam', 'new');
        if (step) {
          new Repo(host).git('fetch', ...step.split(' '));
          await run(`fetch ${step}`);
        }
        for (const args of [
          ['log', '--format=%h:%p'],
          ['log', '--format=%H:%P', 'origin/main'],
          ['rev-parse', '--is-shallow-repository'],
        ])
          expect.soft(await run(args.join(' '))).toBe(native(host, args).out);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it.runIf(gitHttpBackendAvailable())('fetch --deepen takes away an empty shallow file', async () => {
  const { server, port } = await startGitServer(root);
  try {
    installMemoryFs();
    const shell = new Shell({ cwd: '/', env: ENV });
    await shell.run(`git clone http://localhost:${port}/base/.git r`);
    const asked = 'git rev-parse --is-shallow-repository';
    const res = await shell.run(
      `cd r && touch .git/shallow && ${asked} && git fetch --deepen=1 && ${asked}`,
    );
    expect([res.exitCode, res.stdout]).toEqual([0, 'true\nfalse\n']);
    const bad = await shell.run('echo bad >.git/shallow && git fetch --deepen=1');
    expect(bad).toMatchObject({
      exitCode: 128,
      stderr: expect.stringContaining('bad shallow line: bad\n'),
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.each(['', 'bad\n'])('rev-parse checks a shallow file containing %j', async (text) => {
  const { git, rifty } = await session(
    (r) => r.write('.git/shallow', text),
    [['rev-parse', '--is-shallow-repository']],
  );
  expect(rifty.said).toEqual(git.said);
});
