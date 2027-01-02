import { renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
/** Files `[include]` and `[includeIf]` name, beside the host's git 2.53: what reads settings sees them. */
import { expect, it } from 'vitest';
import { type Case, NOBODY, type Repo, type Said, both, recordIn } from './_git-include-pair.ts';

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

/** HEAD at the last of `length` names, each a symbolic ref to the one before. */
const chain = (r: Repo, length: number) => {
  for (let n = 1; n <= length; n++)
    r.git('symbolic-ref', `refs/heads/r${n}`, `refs/heads/${n === 1 ? 'main' : `r${n - 1}`}`);
  return r.write('.git/HEAD', `ref: refs/heads/r${length}\n`);
};
const head = {
  main: (r: Repo) => r,
  'feat/x': (r: Repo) => r.git('checkout', '-qb', 'feat/x'),
  detached: (r: Repo) => r.git('checkout', '-q', '--detach'),
  'a\u3000b': (r: Repo) => r.git('checkout', '-qb', 'a\u3000b'),
  'unborn newb': (r: Repo) => r.git('symbolic-ref', 'HEAD', 'refs/heads/newb'),
  'alias -> tgt': (r: Repo) =>
    r
      .git('branch', 'tgt')
      .git('symbolic-ref', 'refs/heads/alias', 'refs/heads/tgt')
      .git('symbolic-ref', 'HEAD', 'refs/heads/alias'),
  'r3 -> r2 -> r1 -> main': (r: Repo) => chain(r, 3),
  'r4 -> r3 -> r2 -> r1 -> main': (r: Repo) => chain(r, 4),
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
  ['a\u3000b', 'onbranch:a\u3000b'],
  ['unborn newb', 'onbranch:newb'],
  ['alias -> tgt', 'onbranch:tgt'],
  ['alias -> tgt', 'onbranch:alias'],
  ['r3 -> r2 -> r1 -> main', 'onbranch:main'],
  ['r4 -> r3 -> r2 -> r1 -> main', 'onbranch:main'],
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
        .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
        .git('config', 'include.path', 'extra'),
    files: { '.git/extra': '[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n' },
    lines: [['status', '-sb'], ['status'], ['branch', '-vv']],
  });
  expect(git.said[0]?.out).toContain('...origin/main');
  expect(rifty).toEqual(git);
});

/** Of a config it cannot read rifty says git's line under a name of its own. */
const named = ({ said, files }: { said: readonly Said[]; files: Record<string, string> }) => ({
  files,
  said: said.map(({ err, ...rest }) => ({
    ...rest,
    err: /bad config line \d+ in file [^\n)]+/.exec(err)?.[0] ?? err,
  })),
});
const V = (value: string) => `[a]\n\tv = ${value}\n`;
const IF = (condition: string) => `[includeIf "${condition}"]\n\tpath = x\n`;
const own = (r: Repo, ...paths: string[]) => {
  r.git('config', 'a.v', 'own');
  for (const path of paths) r.git('config', '--add', 'include.path', path);
  return r;
};
const ASKED = [
  ['config', 'a.v'],
  ['config', '--show-origin', '--get-all', 'a.v'],
  ['status', '-s'],
];
const PLACES: Record<string, Omit<Case, 'lines'>> = {
  'a directory': { setup: (r) => own(r, 'd').mkdir('.git/d') },
  'a path through a file': { setup: (r) => own(r, 'HEAD/x') },
  'a path without a value': {
    setup: (r) => own(r, 'more'),
    files: { '.git/more': '[include]\n\tpath\n' },
  },
  'a bad line in the included file': {
    setup: (r) => own(r, 'x'),
    files: { '.git/x': '[a]\n\tv = 1\n\n= bad\n' },
  },
  'config.worktree with an include': {
    setup: (r) => own(r).git('config', 'extensions.worktreeConfig', 'true'),
    files: { '.git/config.worktree': '[include]\n\tpath = x\n', '.git/x': V('included') },
  },
  'hasconfig: of a url in config.worktree': {
    setup: (r) =>
      own(r)
        .git('config', 'extensions.worktreeConfig', 'true')
        .git('config', 'includeIf.hasconfig:remote.*.url:u.path', 'x'),
    files: { '.git/config.worktree': '[remote "o"]\n\turl = u\n', '.git/x': V('included') },
  },
  'gitdir:./ in a file behind a link': {
    setup: (r) => own(r, 'ln').write('cond', IF('gitdir:./')).link('../cond', '.git/ln'),
    files: { x: V('by the target'), '.git/x': V('included') },
  },
  'gitdir:./ in a directory with a name that is a pattern': {
    setup: (r) => {
      r.git('init', '-q', '-b', 'main', 'a[b').write('a[b/.git/x', V('included'));
      r.git('-C', 'a[b', 'config', 'include.path', '../cond');
      r.write('a[b/cond', '[includeIf "gitdir:./"]\n\tpath = .git/x\n');
    },
    cwd: 'a[b',
  },
  'gitdir:~/ where HOME is a link': {
    setup: (r) => own(r).git('config', 'includeIf.gitdir:~/.path', 'x'),
    files: { '.git/x': V('included') },
    env: { HOME: '@L@' },
  },
  'gitdir:~/ where HOME is not there': {
    setup: (r) => own(r).git('config', 'includeIf.gitdir:~/.path', 'x'),
    files: { '.git/x': V('included') },
    env: { HOME: '/nonexistent' },
  },
  'gitdir:~/ where the parent of HOME is not there': {
    setup: (r) => own(r).git('config', 'includeIf.gitdir:~/.path', 'x'),
    files: { '.git/x': V('included') },
    env: { HOME: '/nonexistent/a/b' },
  },
  'HOME that is empty': { setup: (r) => own(r, '~/nonexistent'), env: { HOME: '' } },
  'gitdir:~/ with HOME that is empty': {
    setup: (r) => own(r).git('config', 'includeIf.gitdir:~/.path', 'x'),
    env: { HOME: '' },
  },
  'gitdir: by a link, PWD below its top': {
    setup: (r) => own(r).git('config', 'includeIf.gitdir:@L@/.path', 'x'),
    files: { '.git/x': V('included') },
    viaLink: true,
    cwd: 'sub',
  },
  'gitdir: where .git is a link': {
    setup: (r) => {
      own(r)
        .git('config', 'includeIf.gitdir:.git.path', 'x')
        .git('config', 'includeIf.gitdir:real.path', 'y');
      renameSync(join(r.dir, '.git'), join(r.dir, 'real'));
      symlinkSync('real', join(r.dir, '.git'));
    },
    files: { '.git/x': V('by its name'), '.git/y': V('by the target') },
  },
  'gitdir:./ in a file above a .git that is a link': {
    setup: (r) => {
      own(r, '../cond').write('deep/cond', IF('gitdir:./real')).write('deep/x', V('included'));
      renameSync(join(r.dir, '.git'), join(r.dir, 'deep/real'));
      symlinkSync('deep/real', join(r.dir, '.git'));
    },
  },
};
it.each(Object.keys(PLACES))('%s', async (name) => {
  const { git, rifty } = await both({ ...PLACES[name], lines: ASKED });
  expect(named(rifty)).toEqual(named(git));
});

it.each([
  ['include.path', '~someone/x', 'user'],
  ['include.path', '%(prefix)/x', 'prefix'],
  ['includeIf.gitdir:~someone/.path', 'x', 'user'],
  ['includeIf.gitdir:%(prefix)/.path', 'x', 'prefix'],
])('%s = %s is refused by name', async (key, path, by) => {
  const { rifty } = await both({ setup: (r) => r.git('config', key, path), lines: ASKED });
  for (const { code, err } of rifty.said)
    expect([code, err]).toEqual([
      128,
      expect.stringContaining(`Not implemented: git.config.include.${by}`),
    ]);
});

it('--show-origin quotes the name of a file as git does', async () => {
  const names = ['p\u00e4 th', 'q"q', 't\tt', 'b\\b', 'a b'];
  const { git, rifty } = await both({
    setup: (r) => r.git('config', 'core.quotePath', 'false') && own(r, ...names),
    files: Object.fromEntries(names.map((name) => [`.git/${name}`, V('1')])),
    lines: [
      ['config', '--show-origin', '--get-all', 'a.v'],
      ['config', '--show-origin', '--list'],
      ['config', '--show-origin', '--null', '--get-all', 'a.v'],
    ],
  });
  expect(rifty).toEqual(git);
});

it('commit -a with a hook, in a config that includes a file of HOME', async () => {
  const { git, rifty } = await both({
    setup: (r) => {
      r.git('config', 'include.path', '~/id').write('sub/f', 'changed\n');
      r.write('.git/hooks/pre-commit', '#!/bin/sh\necho hooked\n').chmod(
        '.git/hooks/pre-commit',
        0o755,
      );
    },
    files: { '~/id': '[user]\n\tname = Inc\n\temail = inc@example.com\n' },
    lines: [['commit', '-qam', 'two'], AUTHOR],
    env: NOBODY,
  });
  expect(rifty).toEqual(git);
});
