/** `checkout -- <path>`, `restore`, `reset` and `rm` beside the host's git, whatever stands in the way. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { type Repo, indexOf, pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

const run = async (repo: Repo, command: string) => {
  const args = command.split(' ');
  const text = ({
    status,
    stdout,
    stderr,
  }: { status: unknown; stdout: string; stderr: string }) => ({
    status,
    // The two repositories have commits of their own; an unlinked directory is not told of.
    stdout: stdout.replace(/HEAD is now at \w+/, 'HEAD is now at'),
    // Nor of how many paths `checkout <path>` updated (`docs/public/compat/git.md`).
    stderr: stderr.replace(
      /^(warning: unable to (unlink|rmdir)|Updated \d+ paths? from) .*\n/gm,
      '',
    ),
  });
  const [real, mine] = [text(repo.oracle(...args)), text(await repo.rifty(...args))];
  return { real, mine };
};
const same = (repo: Repo, said: string) => {
  expect(repo.files(), said).toEqual(repo.hostFiles());
  expect(indexOf(repo), said).toBe(repo.oracle('ls-files', '-s').stdout);
};

const states: Record<string, (r: Repo) => Promise<void> | void> = {
  'a link to another directory for a directory': (r) => {
    r.remove('p/q');
    r.link('../o', 'p/q');
  },
  'a link for the directory above': (r) => {
    r.remove('p');
    r.link('mirror', 'p');
  },
  'a link to an untracked directory': (r) => {
    r.write('u/f', 'in no commit\n');
    r.remove('p/q');
    r.link('../u', 'p/q');
  },
  'a link to an empty directory for a directory': (r) => {
    r.mkdir('empty');
    r.remove('p/q');
    r.link('../empty', 'p/q');
  },
  'a link to nothing for a directory': (r) => {
    r.remove('p/q');
    r.link('nowhere', 'p/q');
  },
  'a link to a file for a directory': (r) => {
    r.remove('p/q');
    r.link('../a', 'p/q');
  },
  'a staged link for a directory': async (r) => {
    r.remove('p/q');
    r.link('../o', 'p/q');
    await r.both('add', '-A');
  },
  'a file for a directory': (r) => {
    r.remove('p/q');
    r.write('p/q', 'a file\n');
  },
  'a staged file for a directory': async (r) => {
    r.remove('p/q');
    r.write('p/q', 'a file\n');
    await r.both('add', '-A');
  },
  'an empty directory for a file': (r) => {
    r.remove('a');
    r.mkdir('a');
  },
  'a full directory for a file': (r) => {
    r.remove('a');
    r.write('a/x/y', 'untracked\n');
    r.link('../o', 'a/l');
  },
  'a staged directory for a file': async (r) => {
    r.remove('a');
    r.write('a/x', 'staged\n');
    await r.both('add', '-A');
  },
  'a link to a directory for a file': (r) => {
    r.remove('a');
    r.link('o', 'a');
  },
  'a directory for a link': (r) => {
    r.remove('ln');
    r.write('ln/x', 'untracked\n');
  },
};
const commands = [
  'checkout -- .',
  'checkout HEAD -- p/q/f a',
  'checkout HEAD~1 -- a',
  'restore p/q/f',
  'restore --source HEAD p/q ln',
  'restore --source HEAD~1 .',
  'restore --staged --worktree .',
  'reset --hard',
  'reset --hard HEAD~1',
  'rm -r p',
  'rm a ln',
  'rm -f ln a',
];

async function prepared() {
  const repo = await pair();
  for (const name of ['f', 'g']) {
    repo.write(`p/q/${name}`, `p ${name}\n`);
    repo.write(`o/${name}`, `o ${name}\n`);
    repo.write(`mirror/q/${name}`, `m ${name}\n`);
  }
  repo.link('a', 'ln');
  repo.write('a', 'second\n');
  await repo.both('add', '-A');
  await repo.both('commit', '-m', 'more');
  return repo;
}

describe.each(Object.entries(states))('%s', (_, prepare) => {
  it.each(commands)('git %s ends as git ends it', async (command) => {
    const repo = await prepared();
    await prepare(repo);
    const { real, mine } = await run(repo, command);
    expect(mine).toEqual(real);
    same(repo, command);
  });
});

// Only a command that names the path and takes the worktree may delete what no commit has.
describe.each<[string, string, (r: Repo) => Promise<void> | void]>([
  ['a full directory for a file', 'a', (r) => states['a full directory for a file']?.(r)],
  [
    'a full directory for a file the index has not',
    'a',
    async (r) => {
      await r.both('rm', 'a');
      r.write('a/x/y', 'untracked\n');
    },
  ],
  [
    'a directory with a staged file and another for a file',
    'a',
    async (r) => {
      await states['a staged directory for a file']?.(r);
      r.write('a/y', 'untracked\n');
    },
  ],
  ['a file for a directory', 'p/q', (r) => states['a file for a directory']?.(r)],
  ['a staged file for a directory', 'p/q', (r) => states['a staged file for a directory']?.(r)],
  [
    'an untracked file of a commit',
    'a',
    async (r) => {
      await r.both('rm', '--cached', 'a');
      r.write('a', 'untracked\n');
    },
  ],
])('%s, named', (_, path, prepare) => {
  it.each([
    'restore --staged',
    'restore --staged --',
    'restore',
    'checkout --',
    'checkout',
    'checkout HEAD --',
    'restore --source HEAD',
    'restore --staged --worktree --',
  ])('git %s', async (command) => {
    const repo = await prepared();
    await prepare(repo);
    const { real, mine } = await run(repo, `${command} ${path}`);
    expect(mine).toEqual(real);
    same(repo, command);
    if (command.startsWith('restore --staged') && !command.includes('--worktree')) {
      const kept = Object.keys(repo.files()).filter((name) => name.startsWith(path));
      expect(kept).not.toEqual([]);
    }
  });
});

describe.each(['', 'node_modules\n'])(
  'links an install made stay, none of them tracked (.gitignore: %j)',
  (ignored) => {
    it.each([
      'checkout -- .',
      'checkout HEAD~1 -- .',
      'restore .',
      'restore --source HEAD~1 .',
      'restore --staged --worktree .',
      'reset --hard',
      'reset --hard HEAD~1',
      'rm -r -f app lib',
    ])('git %s', async (command) => {
      const repo = await pair();
      const { both, write, link, mkdir, files, hostFiles } = repo;
      write('.gitignore', ignored);
      write('lib/index.js', 'lib\n');
      await both('add', '-A');
      await both('commit', '-m', 'lib');
      write('app/index.js', 'app\n');
      write('lib/index.js', 'lib 2\n');
      await both('add', '-A');
      await both('commit', '-m', 'app');
      // pnpm: a store and links into it; a workspace: links to its packages; one link for them all.
      write('node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js', 'ms\n');
      link('.pnpm/ms@2.1.3/node_modules/ms', 'node_modules/ms');
      mkdir('node_modules/@scope');
      link('../../lib', 'node_modules/@scope/lib');
      mkdir('app/node_modules');
      link('../../lib', 'app/node_modules/lib');
      link('../node_modules', 'lib/node_modules');
      write('app/index.js', 'edited\n');
      write('lib/index.js', 'edited\n');
      const { real, mine } = await run(repo, command);
      expect(mine).toEqual(real);
      same(repo, command);
      const links = Object.entries(files()).filter(([, content]) => content.startsWith('-> '));
      expect(links.length).toBe(4);
      expect(hostFiles()['node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js']).toBe('ms\n');
    });
  },
);

const moved = (r: Repo): void => {
  for (const name of ['f', 'g']) r.write(`mine/q/${name}`, `p ${name}\n`);
  r.remove('p');
  r.link('mine', 'p');
};
const loop = (r: Repo): void => {
  r.remove('p');
  r.link('p', 'p');
};
it.each<[string, string, (r: Repo) => Promise<void> | void]>([
  ['a link to where the directory went', 'p/q/f', moved],
  [
    'the same, both staged',
    'p/q/f',
    async (r) => {
      moved(r);
      await r.both('add', 'mine');
    },
  ],
  [
    'the same, the file staged before',
    'p/q/f',
    async (r) => {
      r.write('p/q/f', 'p staged\n');
      await r.both('add', 'p');
      r.write('mine/q/f', 'p staged\n');
      r.remove('p');
      r.link('mine', 'p');
    },
  ],
  ['a link to itself', 'p/q/f', loop],
  ['a link to itself, another file first', 'a p/q/f', loop],
  ['an empty directory', 'a', (r) => states['an empty directory for a file']?.(r)],
  [
    'a file that is gone, then a directory',
    'a b',
    (r) => {
      r.remove('a');
      r.remove('b');
      r.write('b/x', 'untracked\n');
    },
  ],
])('git rm at %s', async (_, paths, prepare) => {
  for (const command of ['rm', 'rm --cached', 'rm -f']) {
    const repo = await prepared();
    await prepare(repo);
    const real = repo.oracle(...`${command} ${paths}`.split(' '));
    // git warns of a link to itself.
    const stderr = real.stderr.replace(/^warning: .*\n/, '');
    expect(await repo.rifty(...`${command} ${paths}`.split(' ')), command).toEqual({
      ...real,
      stderr,
    });
    same(repo, command);
    const { disk, cwd } = repo;
    for (const at of ['a', 'mine/q'])
      expect(disk.existsSync(`/r/${at}`), at).toBe(existsSync(join(cwd, at)));
  }
});

describe.each<[string, (r: Repo) => Promise<void> | void]>([
  ['an edited file', (r) => r.write('a', 'edited\n')],
  ['a full directory for a file', (r) => states['a full directory for a file']?.(r)],
])('a name that ends as the name of a directory is no file: %s', (state, prepare) => {
  const names = ['a/', 'a/.', 'a//', 'nothing/', 'p/'];
  const all = ['checkout --', 'checkout HEAD --', 'restore', 'restore --staged', 'rm -r -f'];
  it.each([...all, 'restore --source HEAD~1', 'restore -S -W', 'rm --cached -r', 'reset --'])(
    'git %s',
    async (command) => {
      for (const name of names) {
        const repo = await prepared();
        await prepare(repo);
        const { real, mine } = await run(repo, `${command} ${name}`);
        // It says the name without its end (`shell/git-add-paths`), and `D` for this `T`
        // (`shell/git-switch-says-less`).
        const stdout = real.stdout.replace(/^T\ta$/m, 'D\ta');
        if (name === 'a/' || name === 'p/') expect(mine, name).toEqual({ ...real, stdout });
        expect(mine.status, name).toBe(real.status);
        same(repo, name);
      }
    },
  );

  it.each([...all, 'add', 'reset --'])('git %s . in it', async (command) => {
    if (state === 'an edited file') return;
    const repo = await prepared();
    await prepare(repo);
    const args = [...command.split(' '), '.'];
    const { ctx } = makeCtx({ cwd: '/r/a', env: repo.env });
    expect(await git(args, ctx)).toBe(repo.oracle('-C', 'a', ...args).status);
    same(repo, command);
  });
});

/** A submodule in the index and in HEAD, as a clone without `--recurse-submodules` has it. */
const submodule = async (r: Repo, place: 'file' | 'link' | 'directory' | 'nothing') => {
  // One id for both: the repositories have commits of their own.
  const id = '1'.repeat(40);
  r.oracle('update-index', '--add', '--cacheinfo', `160000,${id},s`);
  r.oracle('commit', '-m', 'sub');
  r.takeOver();
  if (place === 'file') r.write('s', 'mine\n');
  if (place === 'link') r.link('o', 's');
  if (place === 'directory') r.write('s/x', 'mine\n');
};
describe.each(['file', 'link', 'directory', 'nothing'] as const)(
  'a submodule has a %s',
  (place) => {
    it.each([
      'restore .',
      'restore s',
      'restore s/',
      'restore --source HEAD .',
      'restore --source HEAD~1 .',
      'restore -S -W .',
      'restore --staged s/',
      'checkout -- .',
      'checkout -- s',
      'checkout HEAD -- .',
      'checkout s/',
      'reset --hard',
      'reset --hard HEAD~1',
      'reset HEAD~1 --',
      'rm --cached s/',
    ])('git %s', async (command) => {
      const repo = await prepared();
      await submodule(repo, place);
      const { real, mine } = await run(repo, command);
      expect(mine).toEqual(real);
      same(repo, command);
      const { disk, cwd } = repo;
      expect(disk.existsSync('/r/s'), 's').toBe(existsSync(join(cwd, 's')));
    });
  },
);

it.each([
  'restore a',
  'restore .',
  'checkout -- a',
  'restore --source HEAD~1 a',
  'checkout HEAD -- a',
])('a conflict in the index: git %s', async (command) => {
  for (const over of [false, true]) {
    const repo = await prepared();
    const { oracle, write } = repo;
    oracle('checkout', '-b', 'side');
    write('a', 'side\n');
    oracle('commit', '-am', 'side');
    oracle('checkout', 'main');
    write('a', 'main\n');
    oracle('commit', '-am', 'main');
    oracle('merge', 'side');
    repo.takeOver();
    if (over) states['a full directory for a file']?.(repo);
    const { real, mine } = await run(repo, command);
    expect(mine).toEqual(real);
    same(repo, command);
  }
});

describe.each(['restore .', 'restore s', 'restore s/', 'checkout -f', 'reset --hard'])(
  'files where a commit has a submodule: git %s',
  (command) => {
    const from = (): string[] => {
      const [verb, ...rest] = command.split(' ') as [string, ...string[]];
      return verb === 'restore'
        ? ['restore', '--source', 'HEAD~1', ...rest]
        : [verb, ...rest, 'HEAD~1'];
    };
    it.each(['HEAD~1', 'HEAD'])('of %s', async (commit) => {
      const repo = await prepared();
      await submodule(repo, 'nothing');
      repo.oracle('rm', '--cached', 's');
      repo.takeOver();
      repo.write('s/t', 'tracked\n');
      repo.write('s/deep/u', 'tracked\n');
      await repo.both('add', '-A');
      if (commit === 'HEAD~1') await repo.both('commit', '-m', 'files');
      repo.write('s/t', 'edited\n');
      const args =
        commit === 'HEAD~1' ? from() : command.replace('restore', 'restore -S -W').split(' ');
      const { real, mine } = await run(repo, args.join(' '));
      expect(mine).toEqual(real);
      same(repo, command);
    });
  },
);

it.each([
  ['nothing', 's'],
  ['an empty directory', 's'],
  ['an empty directory', 'a s'],
  ['a file', 's'],
  ['a link', 's'],
  ['a link', 'a s'],
])('git rm -f of a submodule that has %s: %s', async (place, paths) => {
  const repo = await prepared();
  await submodule(repo, 'nothing');
  if (place === 'an empty directory') repo.mkdir('s');
  if (place === 'a file') repo.write('s', 'mine\n');
  if (place === 'a link') repo.link('o', 's');
  const { real, mine } = await run(repo, `rm -f ${paths}`);
  // git says `rm 's'` first, and then that it could not.
  expect(mine).toEqual(place === 'a file' ? { ...real, stdout: '' } : real);
  same(repo, place);
  expect(repo.disk.existsSync('/r/s')).toBe(existsSync(join(repo.cwd, 's')));
});

it('git rm of files that are gone takes the empty directories too', async () => {
  const repo = await prepared();
  for (const name of ['p/q/f', 'p/q/g']) repo.remove(name);
  const { real, mine } = await run(repo, 'rm -r p');
  expect(mine).toEqual(real);
  same(repo, 'rm');
  expect(repo.disk.existsSync('/r/p')).toBe(existsSync(join(repo.cwd, 'p')));
});

it.each([
  'restore --source side s',
  'restore --source side s/',
  'restore --source side .',
  'restore --source side s s/t',
  'restore --source side s/t',
  'restore --source main~1 s',
  'restore -S -W .',
])('a conflict below a submodule of the commit: git %s', async (command) => {
  const repo = await prepared();
  const { oracle, write } = repo;
  write('s/t', 'base\n');
  write('s/u', 'base\n');
  oracle('add', '-A');
  oracle('commit', '-m', 'files');
  oracle('checkout', '-b', 'theirs');
  write('s/t', 'theirs\n');
  oracle('commit', '-am', 'theirs');
  oracle('checkout', 'main');
  write('s/t', 'ours\n');
  oracle('commit', '-am', 'ours');
  oracle('checkout', '-b', 'side');
  oracle('rm', '-r', '--cached', 's');
  oracle('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},s`);
  oracle('commit', '-m', 'sub');
  oracle('checkout', '-f', 'main');
  write('s/t', 'ours\n');
  write('s/u', 'base\n');
  oracle('reset', '--hard');
  expect(oracle('merge', 'theirs').status).toBe(1);
  // `-S -W` takes HEAD: there the submodule is in it.
  if (command.includes('-S')) oracle('symbolic-ref', 'HEAD', 'refs/heads/side');
  repo.takeOver();
  write('s/u', 'edited\n');
  const { real, mine } = await run(repo, command);
  expect(mine).toEqual(real);
  same(repo, command);
});

it.each([
  ['a link for the directory of a file it brings back', 'd/e'],
  ['directories it empties', 'x/y/z'],
])('git revert: %s', async (state, path) => {
  const repo = await pair();
  repo.write('.gitignore', 'd\nother/\n');
  await repo.both('add', '-A');
  await repo.both('commit', '-m', 'ignore');
  repo.write('a', 'second\n');
  if (path === 'd/e') repo.remove('d');
  else repo.write(path, 'new\n');
  await repo.both('add', '-A');
  await repo.both('commit', '-m', state);
  if (path === 'd/e') {
    repo.write('other/e', 'mine\n');
    repo.link('other', 'd');
  }
  const [real, mine] = [
    repo.oracle('revert', '--no-edit', 'HEAD'),
    await repo.rifty('revert', 'HEAD'),
  ];
  expect(mine.stderr).toBe(real.stderr);
  expect(mine.status).toBe(real.status);
  same(repo, state);
  expect(repo.disk.existsSync('/r/x')).toBe(existsSync(join(repo.cwd, 'x')));
});
