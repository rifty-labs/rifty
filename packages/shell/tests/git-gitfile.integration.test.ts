/**
 * In a submodule and in a linked worktree `.git` is a file. git works on the repository it names;
 * rifty refuses, and the repository around them stays as it was.
 */
import { cpSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, base, both, load, native, root, save } from './_host-git.ts';

beforeAll(() => {
  const lib = new Repo(join(root, 'lib-origin')).mkdir('.');
  lib.git('init', '-q', '-b', 'main').write('x', 'x\n').git('add', '.').git('commit', '-qm', 'lib');
  const r = new Repo(base).mkdir('.');
  r.git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.').git('commit', '-qm', 'one');
  r.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib.dir, 'lib');
  r.git('commit', '-qm', 'sub')
    .git('branch', 'merged')
    .git('worktree', 'add', '-q', 'wt', 'HEAD~1');
  r.mkdir('lib/deep').mkdir('wt/deep').write('a', 'edited\n').write('lib/x', 'edited\n');
  // git names a worktree's repository by an absolute path.
  r.write('wt/.git', 'gitdir: ../.git/worktrees/wt\n');
});

/** Every byte, link and mode under `dir`, the repository's own files too. */
function everything(dir: string, at = ''): string[] {
  return readdirSync(join(dir, at))
    .sort()
    .flatMap((name) => {
      const path = join(at, name);
      const stat = lstatSync(join(dir, path));
      if (stat.isDirectory()) return [`${path}/`, ...everything(dir, path)];
      const holds = stat.isSymbolicLink()
        ? `-> ${readlinkSync(join(dir, path))}`
        : `${stat.mode & 0o777} ${readFileSync(join(dir, path)).toString('hex')}`;
      return [`${path} ${holds}`];
    });
}

let serial = 0;
async function inside(cwd: string, line: string, from = base) {
  const back = join(root, `back${serial++}`);
  installMemoryFs();
  load(from, '/r');
  const { exitCode, stdout, stderr } = await new Shell({ cwd: join('/r', cwd), env: ENV }).run(
    line,
  );
  save('/r', back);
  return { exitCode, stdout, stderr, files: everything(back) };
}

const LINES = [
  ...['git status', 'git log --oneline', 'git branch -d merged', 'git branch new', 'git add .'],
  ...[
    'git commit -am x',
    'git reset --hard',
    'git checkout merged',
    'git checkout -- .',
    'git rm x',
  ],
  ...['git switch -c new', 'git restore .', 'git mv x y', 'git stash', 'git tag v1', 'git diff'],
  ...['git config user.name Z', 'git config user.name', 'git merge merged', 'git cherry-pick main'],
  ...[
    'git remote add o https://localhost/r',
    'git fetch',
    'git pull',
    'git push',
    'git revert HEAD',
  ],
  ...['git apply p', 'git show', 'git ls-remote'],
  ...[
    'git rev-parse --show-toplevel',
    'git rev-parse HEAD',
    'git rm --cached -r .',
    'git rm -rf x',
  ],
  ...['git reset', 'git reset HEAD x', 'git reset --soft main', 'git add -A', 'git add -u'],
];

describe.each([
  ['lib', LINES],
  ['wt', LINES],
  ['lib/deep', LINES.slice(0, 6)],
  ['wt/deep', LINES.slice(0, 6)],
])('in %s', (cwd, lines) => {
  it.each(lines)('%s is refused by name and changes nothing', async (line) => {
    const before = everything(base);
    const { files, ...said } = await inside(cwd, line);
    expect(said).toEqual({
      exitCode: 128,
      stdout: '',
      stderr: expect.stringMatching(/^Not implemented: git\.gitfile .*\/r\/(lib|wt)\/\.git/),
    });
    expect(files).toEqual(before);
  });

  it('git itself does not touch the repository around', () => {
    const host = join(root, `host${serial++}`);
    cpSync(base, host, { recursive: true, verbatimSymlinks: true });
    const outer = () => [native(host, ['branch']).out, native(host, ['ls-files', '-s']).out];
    const before = outer();
    // `merged` is a branch of the submodule's superproject, and of the worktree's own repository.
    const run = native(join(host, cwd), ['reset', '--hard', '-q']);
    expect(run).toMatchObject({ code: 0, err: '' });
    expect(outer()).toEqual(before);
    expect(readFileSync(join(host, 'a'), 'utf8')).toBe('edited\n');
  });
});

describe('git init where `.git` is a file', () => {
  const files: Record<string, [cwd: string, setup: (r: Repo) => unknown]> = {
    'a submodule': ['lib', () => {}],
    'a linked worktree': ['wt', () => {}],
    // `hop/..` is the parent of the link's target.
    'a submodule, through a link': [
      'lib',
      (r) => r.link('../.git/modules/lib/logs', 'lib/hop').write('lib/.git', 'gitdir: hop/..\n'),
    ],
    'a linked worktree, through a link': [
      'wt',
      (r) => r.link('worktrees/wt/logs', '.git/hop').write('wt/.git', 'gitdir: ../.git/hop/..\n'),
    ],
  };
  it.each(Object.entries(files))(
    'leaves the repository of %s as it is',
    async (_, [cwd, setup]) => {
      const host = join(root, `host${serial++}`);
      cpSync(base, host, { recursive: true, verbatimSymlinks: true });
      setup(new Repo(host));
      const before = everything(host);
      expect(native(join(host, cwd), ['init'])).toMatchObject({ code: 0 });
      expect(everything(host)).toEqual(before);
      const { files: after, ...said } = await inside(cwd, 'git init', host);
      expect(said).toMatchObject({ exitCode: 0, stderr: '' });
      expect(after).toEqual(before);
    },
  );

  it.each(['nothing', 'dummy', 'a'])(
    'is refused where the file names no repository: %s',
    async (name) => {
      const setup = (r: Repo) =>
        r.write('dummy/config', '').write('d/.git', `gitdir: ../${name}\n`);
      const { git, rifty } = await both(setup, 'init', 'd');
      const err = expect.stringMatching(/^Not implemented: git\.gitfile .*\/r\/d\/\.git/);
      expect(git).toMatchObject({ code: 128, err: expect.stringMatching(/repository/) });
      expect(rifty).toEqual({ ...git, err });
    },
  );

  it('is refused as git refuses it where the file names nothing', async () => {
    const setup = (r: Repo) => r.write('d/.git', 'hello');
    const { git, rifty } = await both(setup, 'init', 'd');
    expect(rifty).toEqual({ ...git, err: git.err.replace(/\/\S*\/host\//, '/r/') });
  });

  it.each([
    ['', 'init lib'],
    ['', 'init -b topic wt'],
    ['wt', 'init'],
    ['lib', 'init -q'],
    ['lib', 'init -b main new'],
    ['a-link', 'init .'],
  ])('says the repository it is in as git does: in %s %s', async (cwd, args) => {
    const { git, rifty } = await both((r) => r.link('lib', 'a-link'), args, cwd);
    // git puts its sample hooks into a new one.
    const { out, err, code, files: _files, ...left } = git;
    const said = { code, out: out.replace(/\/\S*\/host\//, '/r/'), err };
    expect({ code: rifty.code, out: rifty.out, err: rifty.err }).toEqual(said);
    expect(rifty).toMatchObject(left);
  });

  it('makes a repository below', async () => {
    const around = (files: string[]) => files.filter((file) => !file.startsWith('lib/deep/'));
    const below = await inside('lib/deep', 'git init && git branch --show-current');
    expect(below).toMatchObject({ exitCode: 0, stderr: '' });
    expect(around(below.files)).toEqual(around(everything(base)));
  });
});

it('the host is asked for no write to the repository around', async () => {
  installMemoryFs();
  load(base, '/r');
  const asked: unknown[] = [];
  const shell = new Shell({
    cwd: '/r/lib',
    env: ENV,
    mutationGuard: async (intents, apply) => {
      asked.push(intents);
      return apply(async () => {});
    },
  });
  for (const line of ['git branch -d merged', 'git add .', 'git reset --hard', 'git pull'])
    expect(await shell.run(line)).toMatchObject({ exitCode: 128, stdout: '' });
  expect(asked).toEqual([]);
});

it.runIf(gitHttpBackendAvailable())('ls-remote with an address needs no repository', async () => {
  const { server, port } = await startGitServer(root);
  try {
    const { out } = native(base, ['ls-remote', join(root, 'lib-origin/.git')]);
    const line = `git ls-remote http://localhost:${port}/lib-origin/.git`;
    for (const cwd of ['lib', 'wt/deep'])
      expect(await inside(cwd, line)).toMatchObject({ exitCode: 0, stdout: out, stderr: '' });
  } finally {
    server.close();
  }
});

describe('a .git that names no repository is as git has it', () => {
  const rows: Record<string, (r: Repo) => unknown> = {
    'other text': (r) => r.write('d/.git', 'hello'),
    empty: (r) => r.write('d/.git', ''),
    'no space': (r) => r.write('d/.git', 'gitdir:../lib/.git\n'),
    'capital letters': (r) => r.write('d/.git', 'GITDIR: ../.git\n'),
    'no path': (r) => r.write('d/.git', 'gitdir: '),
    'no path, a line end': (r) => r.write('d/.git', 'gitdir: \r\n'),
    'a link to a file': (r) => r.mkdir('d').link('../a', 'd/.git'),
    'a link to nothing': (r) => r.mkdir('d').link('../nothing', 'd/.git'),
    'an empty directory': (r) => r.mkdir('d/.git'),
    'a link to the repository': (r) => r.mkdir('d').link('../.git', 'd/.git'),
  };
  it.each(Object.entries(rows))('%s', async (_, setup) => {
    for (const args of ['branch -d merged', 'config user.name Z']) {
      for (const cwd of ['d', 'd/deep']) {
        const { git, rifty } = await both(
          (r) => {
            setup(r);
            r.mkdir('d/deep');
          },
          args,
          cwd,
        );
        const said = { ...git, err: git.err.replace(/\/\S*\/host\//g, '/r/') };
        expect(rifty, `${args} in ${cwd}`).toEqual(said);
      }
    }
  });
});
