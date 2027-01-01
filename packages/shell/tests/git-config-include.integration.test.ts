import { fileURLToPath } from 'node:url';
/** Files `[include]` and `[includeIf]` name, beside the host's git 2.53: what reads settings sees them. */
import { expect, it } from 'vitest';
import { NOBODY, type Repo, both, recordIn } from './_git-include-pair.ts';

recordIn(fileURLToPath(new URL('fixtures/git-config-include.json', import.meta.url)));

const READS = [
  ['config', 'user.name'],
  ['config', '--get-all', 'user.name'],
  ['config', '--show-origin', '--get', 'user.email'],
  ['config', '--show-origin', '--get-all', 'user.name'],
  ['config', '--list', '--show-origin'],
  ['config', '--list', '--show-origin', '--null'],
  ['config', '--get-regexp', '^user\\.'],
  ['config', '--local', '--list', '--show-origin'],
  ['config', 'a.only'],
];
const AUTHOR = ['log', '-1', '--format=%an <%ae> %cn <%ce>'];

it('a key only an included file sets: config, and the author of a commit', async () => {
  const { git, rifty } = await both({
    setup: (r) => r.git('config', 'include.path', 'extra'),
    files: { '.git/extra': '[user]\n\tname = Inc\n\temail = inc@example.com\n[a]\n\tonly = 1\n' },
    lines: [...READS, ['commit', '-q', '--allow-empty', '-m', 'two'], AUTHOR],
    env: NOBODY,
  });
  expect(rifty).toEqual(git);
});

it('an included file stands in place of its directive, nested and by each form of path', async () => {
  const { git, rifty } = await both({
    setup: (r) =>
      r
        .git('config', 'user.name', 'first')
        .git('config', 'include.path', 'extra')
        .git('config', 'a.after', 'x')
        .git('config', '--add', 'a.after', 'y'),
    files: {
      '.git/extra':
        '[user]\n\tname = extra\n[include]\n\tpath = ../deep\n\tpath = @R@/abs\n\tpath = ~/home\n[a]\n\tonly = extra\n',
      deep: '[user]\n\tname = deep\n\temail = deep@example.com\n[include]\n\tpath = missing\n',
      abs: '[user]\n\tname = abs\n[a "Sub.Sect"]\n\tx = 1\n',
      '~/home': '[user]\n\temail = home@example.com\n',
    },
    lines: [...READS, ['config', 'a.sub.sect.x'], ['config', 'a.Sub.Sect.x']],
    cwd: 'sub',
  });
  expect(rifty).toEqual(git);
});

it('a write goes to .git/config; the included file stays as it is', async () => {
  const { git, rifty } = await both({
    setup: (r) => r.git('config', 'include.path', 'extra'),
    files: { '.git/extra': '[user]\n\tname = extra\n[remote "fork"]\n\turl = /nowhere\n' },
    lines: [
      ['config', 'user.name', 'written'],
      ['config', '--add', 'user.name', 'added'],
      ['config', '--show-origin', '--get-all', 'user.name'],
      ['remote', 'add', 'other', '/elsewhere'],
      ['remote'],
      ['config', '--list', '--show-origin'],
    ],
  });
  expect(rifty).toEqual(git);
});

it('a cycle stops at the depth git stops at', async () => {
  const { git, rifty } = await both({
    setup: (r) => r.git('config', 'include.path', 'extra'),
    files: { '.git/extra': '[user]\n\tname = extra\n[include]\n\tpath = config\n' },
    lines: [
      ['config', 'user.name'],
      ['config', '--list'],
      ['config', '--local', 'user.name'],
      ['status', '-s'],
    ],
  });
  expect(rifty).toEqual(git);
});

it.each([
  'gitdir:**',
  'gitdir:.git',
  'gitdir:.git/',
  'gitdir:./',
  'gitdir:@R@/',
  'gitdir:@R@',
  'gitdir:@R@/.git',
  'gitdir:@R@/**',
  'gitdir:@R@/.GIT',
  'gitdir/i:@R@/.GIT',
  'gitdir/i:**/.GIT',
  'gitdir:**/.GIT',
  'gitdir:',
  'gitdir:*',
  'gitdir:*/.git',
  'gitdir:.g?t',
  'gitdir:[.]git',
  'gitdir:~/',
  'gitdir:elsewhere/',
  'GITDIR:**',
  'gitdir :**',
  'other:**',
])('[includeIf "%s"]', async (condition) => {
  const { git, rifty } = await both({
    files: {
      '.git/x': '[a]\n\tv = included\n',
      '.git/cond': `[includeIf "${condition}"]\n\tpath = x\n`,
    },
    setup: (r) => r.git('config', 'a.v', 'own').git('config', 'include.path', 'cond'),
    lines: [
      ['config', 'a.v'],
      ['config', '--show-origin', '--get-all', 'a.v'],
    ],
  });
  expect(rifty).toEqual(git);
});

it('gitdir: a pattern relative to the file it is in, and HOME', async () => {
  const { git, rifty } = await both({
    setup: (r) =>
      r.git('config', 'include.path', '../top').git('config', '--add', 'include.path', '~/h'),
    files: {
      top: '[includeIf "gitdir:./"]\n\tpath = .git/x\n[includeIf "gitdir:./.git"]\n\tpath = .git/y\n',
      '~/h':
        '[includeIf "gitdir:~/"]\n\tpath = @H@/no\n[includeIf "gitdir:@R@/"]\n\tpath = ~/yes\n',
      '.git/x': '[a]\n\tv = x\n',
      '.git/y': '[a]\n\tv = y\n',
      '~/yes': '[a]\n\tv = home\n',
    },
    lines: [['config', '--show-origin', '--get-all', 'a.v']],
  });
  expect(rifty).toEqual(git);
});

it('gitdir: through a link to the repository, by its own name and by the target', async () => {
  const { git, rifty } = await both({
    setup: (r) =>
      r
        .git('config', 'includeIf.gitdir:@L@/.path', 'x')
        .git('config', 'includeIf.gitdir:@R@/.path', 'y'),
    files: { '.git/x': '[a]\n\tv = link\n', '.git/y': '[a]\n\tv = target\n' },
    lines: [['config', '--get-all', 'a.v']],
    viaLink: true,
  });
  expect(rifty).toEqual(git);
});

const head = {
  main: (r: Repo) => r,
  'feat/x': (r: Repo) => r.git('checkout', '-qb', 'feat/x'),
  detached: (r: Repo) => r.git('checkout', '-q', '--detach'),
  'unborn newb': (r: Repo) => r.git('symbolic-ref', 'HEAD', 'refs/heads/newb'),
  'alias -> tgt': (r: Repo) =>
    r
      .git('branch', 'tgt')
      .git('symbolic-ref', 'refs/heads/alias', 'refs/heads/tgt')
      .git('symbolic-ref', 'HEAD', 'refs/heads/alias'),
};
it.each<[keyof typeof head, string]>([
  ['main', 'onbranch:main'],
  ['main', 'onbranch:ma*'],
  ['main', 'onbranch:'],
  ['main', 'onbranch:**'],
  ['main', 'onbranch:Main'],
  ['main', 'onbranch:main/'],
  ['feat/x', 'onbranch:feat/'],
  ['feat/x', 'onbranch:feat/*'],
  ['feat/x', 'onbranch:feat*'],
  ['feat/x', 'onbranch:*'],
  ['feat/x', 'onbranch:**'],
  ['feat/x', 'onbranch:feat/x/'],
  ['feat/x', 'onbranch:f[e]at/?'],
  ['detached', 'onbranch:*'],
  ['detached', 'onbranch:**'],
  ['detached', 'onbranch:HEAD'],
  ['unborn newb', 'onbranch:newb'],
  ['alias -> tgt', 'onbranch:tgt'],
  ['alias -> tgt', 'onbranch:alias'],
])('HEAD on %s, [includeIf "%s"]', async (at, condition) => {
  const { git, rifty } = await both({
    files: {
      '.git/x': '[a]\n\tv = included\n',
      '.git/cond': `[includeIf "${condition}"]\n\tpath = x\n`,
    },
    setup: (r) => head[at](r.git('config', 'a.v', 'own').git('config', 'include.path', 'cond')),
    lines: [
      ['config', 'a.v'],
      ['config', '--show-origin', '--get-all', 'a.v'],
    ],
  });
  expect(rifty).toEqual(git);
});

it('onbranch: the author of a commit on one branch and on another', async () => {
  const { git, rifty } = await both({
    setup: (r) => r.git('config', 'includeIf.onbranch:work/**.path', 'work'),
    files: { '.git/work': '[user]\n\tname = Work\n\temail = work@example.com\n' },
    lines: [
      ['checkout', '-b', 'work/a'],
      ['commit', '-q', '--allow-empty', '-m', 'two'],
      AUTHOR,
      ['config', '--list', '--show-origin'],
    ],
    env: NOBODY,
  });
  expect(rifty).toEqual(git);
});

const HAS = 'includeIf "hasconfig:remote.*.url';
it.each([
  [`[${HAS}:https://e.com/**"]\n\tpath = x\n[remote "o"]\n\turl = https://e.com/a/b\n`],
  [`[${HAS}:https://e.com/*"]\n\tpath = x\n[remote "o"]\n\turl = https://e.com/a/b\n`],
  [`[${HAS}:https://e.com/*"]\n\tpath = x\n[remote "o"]\n\turl = https://e.com/a\n`],
  [`[${HAS}:*e.com*"]\n\tpath = x\n[remote "o"]\n\turl = https://e.com/a\n`],
  [`[${HAS}:https://E.com/a"]\n\tpath = x\n[remote "o"]\n\turl = https://e.com/a\n`],
  [`[${HAS}:https://e.com/a"]\n\tpath = x\n[remote "o"]\n\tpushurl = https://e.com/a\n`],
  [
    `[${HAS}:https://e.com/a"]\n\tpath = x\n[remote "o"]\n\turl = https://z.com/b\n\turl = https://e.com/a\n`,
  ],
  [
    `[${HAS}:https://e.com/a"]\n\tpath = x\n[url "https://e.com/"]\n\tinsteadOf = gh:\n[remote "o"]\n\turl = gh:a\n`,
  ],
  [
    `[${HAS}:gh:a"]\n\tpath = x\n[url "https://e.com/"]\n\tinsteadOf = gh:\n[remote "o"]\n\turl = gh:a\n`,
  ],
  [`[include]\n\tpath = y\n[${HAS}:https://e.com/a"]\n\tpath = x\n`],
  [`[${HAS}:https://e.com/a"]\n\tpath = y\n`],
  [`[${HAS}:nothing"]\n\tpath = y\n`],
  [`[${HAS}:nothing"]\n\tpath = z\n`],
  [`[${HAS}:nothing"]\n\tpath = x\n[${HAS}:nothing"]\n\tpath = y\n`],
  [`[${HAS}:https://e.com/a"]\n\tpath = x\n[remote]\n\turl = https://e.com/a\n`],
  [
    `[includeIf "hasconfig:remote.o.url:https://e.com/a"]\n\tpath = x\n[remote "o"]\n\turl = https://e.com/a\n`,
  ],
  [`[include]\n\tpath = w\n[remote "o"]\n\turl = https://e.com/a\n`],
  [`[remote "o"]\n\turl = https://e.com/a\n[${HAS}:https://e.com/a"]\n\tpath = x\n`],
  [`[includeIf "gitdir:**"]\n\tpath = y\n[${HAS}:https://e.com/a"]\n\tpath = x\n`],
  [`[includeIf "gitdir:elsewhere/"]\n\tpath = y\n[${HAS}:https://e.com/a"]\n\tpath = x\n`],
  // Not here: a bare `url` beside one, where git 2.53 ends on a signal; rifty passes it over.
])('[includeIf "hasconfig:remote.*.url:…"]: %j', async (config) => {
  const { git, rifty } = await both({
    files: {
      '.git/x': '[a]\n\tv = included\n',
      '.git/y': '[remote "o"]\n\turl = https://e.com/a\n',
      '.git/z': '[include]\n\tpath = y\n',
      '.git/w': `[${HAS}:https://e.com/a"]\n\tpath = x\n`,
      '.git/more': config,
    },
    setup: (r) => r.git('config', 'a.v', 'own').git('config', 'include.path', 'more'),
    lines: [
      ['config', 'a.v'],
      ['config', '--list', '--show-origin'],
    ],
  });
  expect(rifty).toEqual(git);
});

it('status and branch -vv name an upstream a file [include] names', async () => {
  const { git, rifty } = await both({
    setup: (r) =>
      r
        .git('update-ref', 'refs/remotes/origin/main', 'HEAD')
        .git('config', 'remote.origin.url', '/nowhere')
        .git('config', 'include.path', 'extra'),
    files: { '.git/extra': '[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n' },
    lines: [['status', '-sb'], ['status'], ['branch', '-vv']],
  });
  expect(rifty).toEqual(git);
});
