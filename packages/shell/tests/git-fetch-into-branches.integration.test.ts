/** Where a remote's `fetch` lines put the server's branches among the local ones, beside the host's git. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, native, older, root, save, state } from './_host-git.ts';

/**
 * Before: a clone of `main`, `side` and `branches`, then `setup`; the server's `main` and `side` go on;
 * then `lines`.
 */
const LONG = 'x'.repeat(60);
const ROWS: Record<string, { branches?: string[]; setup: string[]; lines: string[] }> = {
  'every ref into its own name: the current branch is one': {
    setup: ['commit --allow-empty -m mine', 'config remote.origin.fetch +refs/*:refs/*'],
    lines: ['fetch'],
  },
  'branches into branches, the current one asked by heads/': {
    setup: [
      'commit --allow-empty -m mine',
      'config remote.origin.fetch +refs/heads/*:refs/heads/*',
    ],
    lines: ['fetch origin heads/main'],
  },
  'a branch into another without +, that one ahead': {
    setup: [
      'checkout -b work',
      'commit --allow-empty -m mine',
      'checkout main',
      'config remote.origin.fetch refs/heads/main:refs/heads/work',
      'config --add remote.origin.fetch refs/heads/side:refs/heads/side2',
    ],
    lines: ['fetch', 'pull'],
  },
  'a branch into another without +, that one ahead, beside long names': {
    branches: ['side-of-a-longer-name', LONG],
    setup: [
      'checkout -b work',
      'commit --allow-empty -m mine',
      'checkout main',
      'config remote.origin.fetch refs/heads/main:refs/heads/work',
      'config --add remote.origin.fetch refs/heads/side-of-a-longer-name:refs/heads/a',
      `config --add remote.origin.fetch refs/heads/${LONG}:refs/heads/b`,
    ],
    lines: ['fetch'],
  },
  'a branch into another without +, that one behind': {
    setup: [
      'branch work',
      'config remote.origin.fetch refs/heads/main:refs/heads/work',
      'config --add remote.origin.fetch refs/heads/side:refs/heads/side2',
    ],
    lines: ['fetch'],
  },
  'a branch into another without +, git told not to look': {
    setup: [
      'checkout -b work',
      'commit --allow-empty -m mine',
      'checkout main',
      'config remote.origin.fetch refs/heads/main:refs/heads/work',
      'config fetch.showForcedUpdates false',
    ],
    lines: ['fetch'],
  },
  'branches into branches, the current one left out': {
    setup: [
      'commit --allow-empty -m mine',
      'config remote.origin.fetch +refs/heads/*:refs/heads/*',
      'config --add remote.origin.fetch ^refs/heads/main',
    ],
    lines: ['fetch'],
  },
  "another branch into the current one, the server's HEAD asked": {
    setup: [
      'commit --allow-empty -m mine',
      'config remote.origin.fetch refs/heads/side:refs/heads/main',
    ],
    lines: ['fetch origin HEAD'],
  },
};

describe.runIf(gitHttpBackendAvailable())('fetch into local branches', () => {
  it.each(Object.entries(ROWS))('%s', async (name, { branches = [], setup, lines }) => {
    const at = `into${Object.keys(ROWS).indexOf(name)}`;
    const up = new Repo(join(root, at));
    up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
    up.git('commit', '-qm', 'one').git('branch', 'side');
    for (const branch of branches) up.git('branch', branch);
    const { server, port } = await startGitServer(root);
    try {
      const [host, back] = [join(root, `${at}-host`), join(root, `${at}-back`)];
      installMemoryFs();
      syncMirror().mkdirSync('/r', { recursive: true });
      const shell = new Shell({ cwd: '/r', env: ENV });
      mkdirSync(host);
      new Repo(host).git('clone', '-q', `file://${root}/${at}/.git`, '.');
      const clone = await shell.run(`git clone -q http://localhost:${port}/${at}/.git .`);
      expect(clone.exitCode, clone.stderr).toBe(0);
      for (const line of setup) {
        new Repo(host).git(...line.split(' '));
        const run = await shell.run(`git ${line}`);
        expect(run.exitCode, `${line}: ${run.stderr}`).toBe(0);
      }
      new Repo(host).git('config', 'pull.rebase', 'false');
      up.write('a', '2\n').git('commit', '-qam', 'two');
      up.git('checkout', '-q', 'side').write('s', 's\n').git('add', '.').git('commit', '-qm', 's');
      up.git('checkout', '-q', 'main');
      for (const line of lines) {
        const git = native(host, line.split(' '));
        const run = await shell.run(`git ${line}`);
        expect(run.exitCode, `${line}: ${run.stderr}`).toBe(git.code);
        // rifty tells no ref it brings: of git's lines, the refusals.
        const told = git.err
          .split('\n')
          .filter((said) => /^fatal|^ ! /.test(said))
          // Before 2.56 git pads the summary of a fetch with a rejected ref too.
          .map((said) => (older ? said.replace(/^( ! \[rejected\]) +/, '$1 ') : said));
        expect(run.stderr, line).toBe(told.map((said) => `${said.replace(host, '/r')}\n`).join(''));
      }
      save('/r', back);
      const ours = state(back);
      const is = state(host);
      // `refs/remotes/origin/HEAD` is another's: isomorphic-git points it by these lines.
      const refs = (text: string) => text.replace(/^refs\/remotes\/origin\/HEAD .*\n/m, '');
      expect({ ...ours, refs: refs(ours.refs), config: '' }).toEqual({
        ...is,
        refs: refs(is.refs),
        config: '',
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
