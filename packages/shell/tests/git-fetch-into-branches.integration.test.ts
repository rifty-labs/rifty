/** Where a remote's `fetch` lines put the server's branches among the local ones, beside the host's git. */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeGit, vfsToGitFs } from '@riftydev/git';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, load, native, older, root, save, state } from './_host-git.ts';

/**
 * Before: a clone of `main`, `side` and `branches`, then `setup`; the server's `main` and `side` go on;
 * then `lines`. `still`: the server stays as it was. `linked`: a branch another worktree is on.
 */
const LONG = 'x'.repeat(60);
const MAPS = (...lines: string[]) =>
  lines.map((line, at) => `config ${at ? '--add ' : ''}remote.origin.fetch ${line}`);
const TRACKED = '+refs/heads/*:refs/remotes/origin/*';
const MIRROR = '+refs/heads/*:refs/heads/*';
/** `work` with a commit no other ref has. */
const WORK = ['checkout -b work', 'commit --allow-empty -m mine', 'checkout main'];
interface Row {
  branches?: string[];
  /** On the server, before the clone and after its new commits. */
  first?: string[];
  later?: string[];
  linked?: string;
  /** Every ref here in `packed-refs`. */
  packed?: true;
  /** At the end of `.git/config`. */
  config?: string;
  setup: string[];
  still?: true;
  lines: string[];
}
const ROWS: Record<string, Row> = {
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
  'a branch into another without +, git told to look by a bare key': {
    setup: [...WORK, ...MAPS('refs/heads/main:refs/heads/work')],
    config: '[fetch]\n\tshowForcedUpdates\n',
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
  "branches into branches, the server's HEAD asked": {
    setup: ['commit --allow-empty -m mine', ...MAPS(MIRROR)],
    lines: ['fetch origin HEAD'],
  },
  "a branch into another by force, the server's HEAD asked": {
    setup: [...WORK, ...MAPS('+refs/heads/main:refs/heads/work')],
    lines: ['fetch origin HEAD', 'fetch --tags origin side'],
  },
  'branches into branches, another one asked with all tags': {
    setup: ['commit --allow-empty -m mine', ...MAPS(MIRROR)],
    lines: ['fetch --tags origin side'],
  },
  'one pair in two lines, the first without +': {
    setup: [
      ...WORK,
      ...MAPS('refs/heads/main:refs/heads/work', '+refs/heads/main:refs/heads/work'),
    ],
    lines: ['fetch'],
  },
  'one pair in two lines, the first with +': {
    setup: [
      ...WORK,
      ...MAPS('+refs/heads/main:refs/heads/work', 'refs/heads/main:refs/heads/work'),
    ],
    lines: ['fetch'],
  },
  'two branches into one': {
    setup: [
      ...WORK,
      ...MAPS('refs/heads/side:refs/heads/work', '+refs/heads/main:refs/heads/work'),
    ],
    lines: ['fetch'],
  },
  "the server's HEAD into a branch without +": {
    setup: [...WORK, ...MAPS(TRACKED, 'HEAD:refs/heads/work')],
    lines: ['fetch'],
  },
  'a short name on this side': {
    setup: [...WORK, ...MAPS('refs/heads/main:work')],
    lines: ['fetch'],
  },
  'pruned: a branch left out stays, the current one and another': {
    setup: [
      ...WORK,
      'branch gone',
      'commit --allow-empty -m mine2',
      ...MAPS(MIRROR, '^refs/heads/main', '^refs/heads/work'),
    ],
    lines: ['fetch --prune'],
  },
  'pruned: a tracked branch left out stays': {
    setup: MAPS(TRACKED, '^refs/heads/side'),
    lines: ['fetch --prune'],
  },
  'pruned: a ref of a pattern that one line of its own feeds stays': {
    setup: MAPS(TRACKED, '+refs/heads/main:refs/remotes/origin/trunk'),
    lines: ['fetch', 'fetch --prune'],
  },
  'pruned: a branch git would not move stays': {
    setup: [...WORK, 'checkout --detach', ...MAPS(MIRROR, 'refs/heads/main:refs/heads/work')],
    lines: ['fetch --prune'],
  },
  'a pattern on this side with no refs/': {
    setup: MAPS('+refs/heads/*:mirror/*'),
    lines: ['fetch'],
  },
  'pruned: every ref into its own name, the server has a tag': {
    first: ['tag v1'],
    setup: ['branch gone', 'tag mine', 'checkout --detach', ...MAPS('+refs/*:refs/*')],
    lines: ['fetch --prune'],
  },
  'pruned: tags by a line, not asked for': {
    first: ['tag v1'],
    setup: ['tag mine', ...MAPS(TRACKED, '+refs/tags/*:refs/tags/*')],
    lines: ['fetch --prune'],
  },
  'pruned: a tag the server has, under a line for some branches into tags': {
    first: ['tag v1'],
    setup: MAPS(TRACKED, '+refs/heads/v*:refs/tags/v*'),
    lines: ['fetch --prune'],
  },
  'pruned: a tag in the way of a branch, under a line for all branches into tags': {
    first: ['tag v1'],
    setup: MAPS('+refs/heads/*:refs/tags/*'),
    later: ['branch v1/x'],
    lines: ['fetch --prune --tags'],
  },
  'tags pruned: one a branch of the server feeds stays': {
    first: ['branch v1 HEAD'],
    setup: [...MAPS(TRACKED, '+refs/heads/v*:refs/tags/v*'), 'fetch'],
    packed: true,
    lines: ['fetch --prune --prune-tags'],
  },
  'pruned: the current branch where the server has none such': {
    setup: ['checkout -b feature', 'commit --allow-empty -m mine', ...MAPS(MIRROR)],
    lines: ['fetch --prune'],
  },
  'pruned: the branch another worktree is on where the server has none such': {
    linked: 'feature',
    setup: [
      'checkout -b feature',
      'commit --allow-empty -m mine',
      'checkout --detach main',
      ...MAPS(MIRROR),
    ],
    lines: ['fetch --prune'],
  },
  'a pattern whose name on this side is none: the current branch': {
    branches: ['pre/main'],
    setup: ['commit --allow-empty -m mine', ...MAPS('refs/heads/pre*:refs/heads/*')],
    lines: ['fetch'],
  },
  'a pattern whose name on this side is none: another branch': {
    branches: ['pre/work'],
    setup: [...WORK, ...MAPS('+refs/heads/pre*:refs/heads/*')],
    lines: ['fetch'],
  },
  'tags into branches, one is the current': {
    setup: [...WORK, ...MAPS('+refs/heads/side:refs/heads/work', 'refs/tags/*:refs/heads/*')],
    later: ['tag main'],
    lines: ['fetch'],
  },
  'a tag and a branch into one': {
    setup: [...WORK, ...MAPS('+refs/heads/side:refs/heads/work', 'refs/tags/*:refs/heads/*')],
    later: ['tag work'],
    lines: ['fetch'],
  },
  'a ref that is no branch of the server into the current branch': {
    first: ['update-ref refs/pull/7 HEAD'],
    setup: [
      'checkout -b pull/7',
      'commit --allow-empty -m mine',
      ...MAPS(TRACKED, 'refs/pull/*:refs/heads/pull/*'),
    ],
    lines: ['fetch --prune'],
  },
  'pruned: nothing where a line names a ref the server has not': {
    setup: [...WORK, 'checkout --detach', ...MAPS(MIRROR, 'refs/heads/none:refs/heads/work')],
    lines: ['fetch --prune'],
  },
  'pruned: nothing where a line without a name here does': {
    setup: [...WORK, 'checkout --detach', ...MAPS(MIRROR, 'refs/heads/none')],
    lines: ['fetch --prune'],
  },
  'a short name on the side of the server, one line with + after it': {
    setup: [...WORK, ...MAPS('main:refs/heads/work', '+refs/heads/main:refs/heads/work')],
    lines: ['fetch'],
  },
  'no name on the side of the server: its HEAD': {
    setup: [...WORK, ...MAPS(':refs/heads/work', '+HEAD:refs/heads/work')],
    lines: ['fetch'],
  },
  'the branch to merge left out': {
    setup: MAPS(MIRROR, '^refs/heads/main'),
    lines: ['fetch', 'pull'],
  },
  'a branch asked by name beside a line that leaves it out': {
    setup: ['commit --allow-empty -m mine', ...MAPS(MIRROR, '^refs/heads/main')],
    lines: ['fetch origin main'],
  },
  'pull with nothing new for the current branch': {
    setup: MAPS('+refs/*:refs/*'),
    still: true,
    lines: ['pull', 'pull origin heads/main'],
  },
  'a refusal of a fetch with a depth leaves the repository whole': {
    setup: MAPS(MIRROR),
    lines: [
      'fetch --depth 1',
      `config remote.origin.fetch ${TRACKED}`,
      'fetch',
      'merge origin/main',
    ],
  },
  'a branch into another without +, the way between beyond the depth': {
    setup: ['branch work', ...MAPS('refs/heads/main:refs/heads/work')],
    lines: ['fetch --depth 1'],
  },
  'a branch another worktree is on': {
    linked: 'work',
    setup: ['branch work', ...MAPS('+refs/heads/main:refs/heads/work')],
    lines: ['fetch'],
  },
  'a pull that moves a branch another worktree is on': {
    linked: 'work',
    setup: ['branch work', ...MAPS('+refs/heads/main:refs/heads/work')],
    lines: ['pull'],
  },
  ...Object.fromEntries(
    [50, 51].map((long) => [
      `the column beside a pair of ${long + 4} letters`,
      {
        branches: ['s'.repeat(long)],
        setup: [
          ...WORK,
          ...MAPS(
            'refs/heads/main:refs/heads/work',
            `refs/heads/${'s'.repeat(long)}:refs/heads/long`,
          ),
        ],
        lines: ['fetch', 'fetch'],
      },
    ]),
  ),
};

const encode = (text: string) => new TextEncoder().encode(text);

describe.runIf(gitHttpBackendAvailable())('fetch into local branches', () => {
  it.each(Object.entries(ROWS))(
    '%s',
    async (
      name,
      { branches = [], first = [], later = [], linked, config = '', setup, still, packed, lines },
    ) => {
      const at = `into${Object.keys(ROWS).indexOf(name)}`;
      const up = new Repo(join(root, at));
      up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
      up.git('commit', '-qm', 'one').git('branch', 'side');
      for (const branch of branches) up.git('branch', branch);
      for (const line of first) up.git(...line.split(' '));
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
        appendFileSync(join(host, '.git/config'), config);
        const ownConfig = syncMirror().readFileBytesSync('/r/.git/config');
        syncMirror().writeFileSync(
          '/r/.git/config',
          encode(new TextDecoder().decode(ownConfig) + config),
        );
        if (packed) {
          new Repo(host).git('pack-refs', '--all');
          // rifty has no `git pack-refs`: git packs a copy of its repository.
          save('/r', `${back}-packed`);
          new Repo(`${back}-packed`).git('pack-refs', '--all');
          syncMirror().rmSync('/r', { recursive: true });
          load(`${back}-packed`, '/r');
        }
        if (linked) {
          new Repo(host).git('worktree', 'add', '-q', `${host}-w`, linked);
          // rifty has no `git worktree`: what git's leaves here.
          const own = '/r/.git/worktrees/w';
          syncMirror().mkdirSync(own, { recursive: true });
          syncMirror().writeFileSync(`${own}/HEAD`, encode(`ref: refs/heads/${linked}\n`));
          syncMirror().writeFileSync(`${own}/gitdir`, encode('/r-w/.git\n'));
          syncMirror().writeFileSync(`${own}/commondir`, encode('../..\n'));
        }
        if (!still) {
          up.write('a', '2\n').git('commit', '-qam', 'two');
          up.git('checkout', '-q', 'side')
            .write('s', 's\n')
            .git('add', '.')
            .git('commit', '-qm', 's');
          for (const branch of branches) up.git('branch', '-f', branch);
          up.git('checkout', '-q', 'main');
        }
        for (const line of later) up.git(...line.split(' '));
        for (const line of lines) {
          const git = native(host, line.split(' '));
          const run = await shell.run(`git ${line}`);
          expect(run.exitCode, `${line}: ${run.stderr}`).toBe(git.code);
          // rifty tells no ref it brings: of git's lines, the refusals.
          const told = git.err
            .split('\n')
            .filter((said) => /^fatal|^ ! |^Your conf|^from the remote/.test(said))
            // Before 2.56 git pads the summary of a fetch with a rejected ref too.
            .map((said) => (older ? said.replace(/^( ! \[rejected\]) +/, '$1 ') : said));
          expect(run.stderr, line).toBe(
            told.map((said) => `${said.replace(host, '/r')}\n`).join(''),
          );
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
    },
  );

  it('an address by the API under a new name; refs isomorphic-git does not tell of', async () => {
    const up = new Repo(join(root, 'api'));
    up.mkdir('.').git('init', '-q', '-b', 'main').git('commit', '--allow-empty', '-qm', 'one');
    up.git('update-ref', 'refs/pull/7', 'HEAD');
    const { server, port } = await startGitServer(root);
    try {
      installMemoryFs();
      syncMirror().mkdirSync('/r', { recursive: true });
      const shell = new Shell({ cwd: '/r', env: ENV });
      await shell.run('git init -q');
      const url = `http://localhost:${port}/api/.git`;
      const g = makeGit({ fs: vfsToGitFs(syncMirror()), dir: '/r' });
      await g.fetch({ url, remote: 'origin' });
      const refs = await shell.run('git rev-parse origin/main origin/HEAD');
      expect(refs.stdout).toMatch(/^([0-9a-f]{40})\n\1\n$/);
      // The server has `refs/pull/7`; isomorphic-git does not tell of it.
      await shell.run(`git remote add origin ${url}`);
      await shell.run('git config --add remote.origin.fetch refs/pull/*:refs/heads/pull/*');
      await shell.run('git checkout -b pull/7 origin/main; git commit --allow-empty -m mine');
      const mine = await shell.run('git rev-parse HEAD');
      await shell.run('git checkout --detach');
      expect((await shell.run('git fetch --prune')).exitCode).toBe(0);
      expect((await shell.run('git rev-parse pull/7')).stdout).toBe(mine.stdout);
      const line = '+refs/pull/*/head:refs/remotes/origin/pr/*';
      await shell.run(`git config --add remote.origin.fetch ${line}`);
      const pulls = await shell.run('git fetch');
      expect([pulls.exitCode, pulls.stderr]).toEqual([
        128,
        `Not implemented: git.fetch.refspec (${line})\n`,
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
