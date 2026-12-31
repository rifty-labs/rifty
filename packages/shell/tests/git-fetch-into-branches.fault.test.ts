/** A server whose refs change between two of rifty's reads of them. */
import { join } from 'node:path';
import { makeGit, vfsToGitFs } from '@riftydev/git';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackend, gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, root } from './_host-git.ts';

it.runIf(gitHttpBackendAvailable())(
  '[fault: provenance-lie] a branch the server gets after one read of its refs never takes the current branch',
  async () => {
    const up = new Repo(join(root, 'late'));
    up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
    up.git('commit', '-qm', 'one');
    let reads = 0;
    // Before the second advertisement of the refs: `new` is there from then on.
    const { server, port } = await startGitServer(root, (env) => {
      if (env.REQUEST_METHOD === 'GET' && reads++ === 1) up.git('branch', 'new');
      return gitHttpBackend(env);
    });
    try {
      installMemoryFs();
      syncMirror().mkdirSync('/r', { recursive: true });
      const shell = new Shell({ cwd: '/r', env: ENV });
      await shell.run(`git clone -q http://localhost:${port}/late/.git .`);
      reads = 0;
      const mine = 'git checkout -b new; git commit --allow-empty -m mine; git rev-parse HEAD';
      const tip = (await shell.run(mine)).stdout.trim().split('\n').at(-1);
      await shell.run('git config remote.origin.fetch +refs/heads/*:refs/heads/*');
      // As git with one read: before `new` only `main` to write, after it a refusal.
      const first = await shell.run('git fetch');
      expect((await shell.run('git rev-parse new')).stdout.trim()).toBe(tip);
      expect(first.exitCode, first.stderr).toBe(0);
      const second = await shell.run('git fetch');
      expect(second.exitCode).toBe(128);
      expect(second.stderr).toBe(
        "fatal: refusing to fetch into branch 'refs/heads/new' checked out at '/r'\n",
      );
      expect((await shell.run('git rev-parse new')).stdout.trim()).toBe(tip);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it.runIf(gitHttpBackendAvailable())(
  '[fault: provenance-lie] a branch another terminal goes to after the refs were mapped is not written',
  async () => {
    const up = new Repo(join(root, 'switch'));
    up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
    up.git('commit', '-qm', 'one');
    const { server, port } = await startGitServer(root);
    try {
      installMemoryFs();
      syncMirror().mkdirSync('/r', { recursive: true });
      const shell = new Shell({ cwd: '/r', env: ENV });
      await shell.run(`git clone -q http://localhost:${port}/switch/.git .`);
      await shell.run('git branch work');
      await shell.run('git config remote.origin.fetch +refs/heads/main:refs/heads/work');
      const tip = (await shell.run('git rev-parse work')).stdout;
      up.write('a', '2\n').git('commit', '-qam', 'two');
      const { promises } = vfsToGitFs(syncMirror());
      const switched: number[] = [];
      // The index of the pack: after the map, before the refs.
      const writeFile: typeof promises.writeFile = async (at, ...rest) => {
        if (at.endsWith('.idx')) switched.push((await shell.run('git checkout work')).exitCode);
        return promises.writeFile(at, ...rest);
      };
      const fs = { promises: Object.assign(Object.create(promises), { writeFile }) };
      await expect(makeGit({ fs, dir: '/r' }).fetch()).rejects.toThrow(
        "refusing to fetch into branch 'refs/heads/work' checked out at '/r'",
      );
      expect(switched).toEqual([0]);
      expect((await shell.run('git rev-parse work')).stdout).toBe(tip);
      expect((await shell.run('git status --short')).stdout).toBe('');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
