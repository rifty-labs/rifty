/** `git pull` under its settings and flags, beside the host's git, over real smart HTTP. */
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';

afterEach(() => resetSyncMirror());

const ENV = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
type Args = readonly string[];
// Each command a second later.
let clock = 1_700_000_000;
const env = (zone = '') => {
  const date = `${++clock}${zone}`;
  return { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
};

/** A clone in rifty and one of the host's git, whose remote then went one commit on. */
async function clones() {
  const home = mkdtempSync(join(tmpdir(), 'rifty-pull-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const host = (cwd: string, ...args: Args) =>
    spawnSync('git', args, {
      cwd: join(home, cwd),
      encoding: 'utf8',
      env: {
        ...env(' +0000'),
        ...{ PATH: process.env.PATH, HOME: home, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
        ...{ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'maintenance.auto' },
        GIT_CONFIG_VALUE_0: 'false',
      },
    });
  const upstream = (...args: Args) => expect(host('up', ...args)).toMatchObject({ status: 0 });
  host('.', 'init', '-b', 'main', 'up');
  for (const name of ['a', 'b']) writeFileSync(join(home, 'up', name), `${name} base\n`);
  upstream('add', '.');
  upstream('commit', '-m', 'base');
  const { server, port } = await startGitServer(home);
  onTestFinished(() => void server.close());

  installMemoryFs();
  const disk = syncMirror();
  const run = async (cwd: string, ...args: Args) => {
    const { ctx, out, err } = makeCtx({ cwd, env: env() });
    return { status: await git([...args], ctx), stdout: out(), stderr: err() };
  };
  const rifty = (...args: Args) => run('/r', ...args);
  const oracle = (...args: Args) => host('r', ...args);
  expect(await run('/', 'clone', `http://localhost:${port}/up/.git`, 'r')).toMatchObject({
    status: 0,
  });
  expect(host('.', 'clone', 'up', 'r')).toMatchObject({ status: 0 });
  writeFileSync(join(home, 'up/a'), 'a upstream\n');
  upstream('commit', '-a', '-m', 'upstream');

  const both = async (...args: Args) => {
    expect(oracle(...args), args.join(' ')).toMatchObject({ status: 0 });
    expect(await rifty(...args), args.join(' ')).toMatchObject({ status: 0 });
  };
  /** As its text: `git config` writes no name without `=`. */
  const configure = (text: string) => {
    if (text === '') return;
    appendFileSync(join(home, 'r/.git/config'), `\n${text}\n`);
    const own = new TextDecoder().decode(disk.readFileBytesSync('/r/.git/config'));
    disk.writeFileSync('/r/.git/config', new TextEncoder().encode(`${own}\n${text}\n`));
  };
  const write = (name: string, content: string) => {
    writeFileSync(join(home, 'r', name), content);
    disk.writeFileSync(`/r/${name}`, new TextEncoder().encode(content));
  };
  const makeExecutable = async (name: string, staged: boolean) => {
    chmodSync(join(home, 'r', name), 0o755);
    disk.chmodSync(`/r/${name}`, 0o755);
    if (staged) await both('add', name);
  };
  /** Subjects and parents of every commit, and the changes no commit has. */
  const seen = async (does: (...args: Args) => unknown) => {
    const say = async (...args: Args) => ((await does(...args)) as { stdout: string }).stdout;
    return {
      log: (await say('log', '--format=%s')).replace(/ (of \S+|into main)/g, ''),
      merge: /^Merge: /m.test(await say('show', 'HEAD')),
      status: await say('status', '--porcelain'),
      a: await say('show', 'HEAD:a'),
    };
  };
  /** Without advice, which changes with git's versions. */
  const verdict = ({ status, stderr }: { status: unknown; stderr: string }) => ({
    status,
    stderr: stderr
      .split('\n')
      .filter((line) => /^(fatal|error):/.test(line))
      .join('\n'),
  });
  const expectSameVerdict = async (...args: Args) => {
    const real = verdict(oracle('pull', '--no-edit', ...args));
    const mine = await rifty('pull', ...args);
    expect(verdict(mine)).toEqual(real);
    return mine;
  };
  const expectSame = async (...args: Args) => {
    const mine = await expectSameVerdict(...args);
    expect(await seen(rifty)).toEqual(await seen(oracle));
    return mine;
  };
  return {
    both,
    configure,
    write,
    makeExecutable,
    upstream,
    rifty,
    oracle,
    seen,
    expectSameVerdict,
    expectSame,
  };
}
type Clones = Awaited<ReturnType<typeof clones>>;

const LOCAL: Record<string, (repo: Clones) => Promise<void>> = {
  behind: async () => {},
  diverged: async ({ write, both }) => {
    write('b', 'b local\n');
    await both('commit', '-a', '-m', 'local');
  },
  ahead: async ({ write, both }) => {
    await both('pull');
    write('b', 'b local\n');
    await both('commit', '-a', '-m', 'local');
  },
  'behind an annotated tag': async ({ upstream }) => {
    upstream('tag', '-a', 'v1', '-m', 'v1');
  },
  'ahead of an annotated tag': async ({ write, both, upstream }) => {
    upstream('tag', '-a', 'v1', '-m', 'v1');
    await both('pull');
    write('b', 'b local\n');
    await both('commit', '-a', '-m', 'local');
  },
  'ahead by a merge': async ({ write, both }) => {
    await both('checkout', '-b', 'side');
    write('b', 'b side\n');
    await both('commit', '-a', '-m', 'side');
    await both('checkout', 'main');
    await both('pull');
    await both('merge', '--no-ff', 'side');
  },
};
const ff = (value: string) => `[pull]\n\tff = ${value}`;
const rebase = (value: string) => `[pull]\n\trebase = ${value}`;
const mergeFf = (value: string) => `[merge]\n\tff = ${value}`;
const branch = (value: string) => `[branch "main"]\n\trebase = ${value}`;

const CONFIGS = [
  ...['', ff('only'), ff('false'), ff('true'), '[pull]\n\tff', ff('often'), ff('ONLY')],
  ...[ff('0x0'), ff('1k'), ff('""')],
  ...[rebase('false'), rebase('often'), rebase('Merges'), rebase('NO')],
  ...[mergeFf('only'), mergeFf('false'), mergeFf('often')],
  `${rebase('false')}\n${mergeFf('only')}`,
  `${rebase('false')}\n${mergeFf('false')}`,
  `${ff('true')}\n${mergeFf('only')}`,
  `${ff('only')}\n${rebase('true')}`,
  `${rebase('true')}\n${branch('no')}`,
  `${rebase('often')}\n${branch('no')}`,
  `${ff('often')}\n${rebase('often')}`,
  `${ff('only')}\n${ff('false')}`,
  '[pull]\n\tautostash = often\n\tff = often',
  '[rebase]\n\tautostash = often',
];
const FLAGS: Args[] = [
  ...[['--ff'], ['--no-ff'], ['--ff-only'], ['--no-rebase'], ['--rebase=false']],
  ...[
    ['--ff-only', '--no-ff'],
    ['--rebase', '--no-rebase'],
    ['--ff-only', '--rebase'],
  ],
];
const ways: [local: string, config: string, args: Args][] = ['behind', 'diverged'].flatMap(
  (local) => [
    ...CONFIGS.map((config): [string, string, Args] => [local, config, []]),
    ...FLAGS.map((args): [string, string, Args] => [local, '', args]),
    [local, `${ff('only')}\n${mergeFf('only')}`, ['--no-rebase']],
    [local, rebase('true'), ['--no-rebase']],
    [local, `${ff('often')}\n${rebase('often')}`, ['--ff']],
  ],
);
/** Where a rebase moves no commit. */
const still: [local: string, config: string, args: Args][] = [
  ...['true', 'merges', 'interactive', '1'].map((value): [string, string, Args] => [
    'behind',
    rebase(value),
    [],
  ]),
  ['behind', '[pull]\n\trebase', []],
  ['behind', branch('m'), ['--no-ff']],
  ['behind', ff('only'), ['-r']],
  ['ahead', rebase('true'), []],
  ['ahead', '', ['--no-ff']],
  ...[[], ['--ff'], ['--no-rebase'], ['--ff-only'], ['--rebase']].map(
    (args): [string, string, Args] => ['behind an annotated tag', '', [...args, 'origin', 'v1']],
  ),
  ['ahead of an annotated tag', '', ['origin', 'v1']],
  ['ahead of an annotated tag', '', ['--rebase', 'origin', 'v1']],
  ['ahead by a merge', '', []],
  ['ahead by a merge', rebase('merges'), []],
  ['ahead by a merge', `${rebase('true')}\n${ff('only')}`, []],
];
const moved: [local: string, config: string, args: Args][] = [
  ['diverged', rebase('true'), []],
  ['diverged', branch('1'), ['--no-ff']],
  ['diverged', ff('only'), ['--rebase']],
  ['diverged', mergeFf('only'), ['--rebase']],
  ['ahead', rebase('i'), []],
  ['ahead by a merge', '', ['--rebase']],
];

const ADVISED = [
  'git config pull.rebase false',
  'git config pull.ff only',
  '--no-rebase',
  '--ff-only',
];

describe.skipIf(!gitHttpBackendAvailable())('git pull', () => {
  it.each([...ways, ...still])('%s, %j %j: as git', async (local, config, args) => {
    const repo = await clones();
    await LOCAL[local]?.(repo);
    repo.configure(config);
    await repo.expectSame(...args);
  });

  it.each([
    [ff('only'), []],
    [`${rebase('false')}\n${mergeFf('only')}`, []],
    [rebase('false'), []],
    ['', []],
  ] as [string, Args][])('another history, %j %j: as git', async (config, args) => {
    const repo = await clones();
    repo.upstream('checkout', '--orphan', 'other');
    repo.upstream('commit', '-m', 'other');
    repo.configure(config);
    await repo.expectSame('origin', 'other', ...args);
  });

  it.each(moved)('%s, %j %j: a rebase, refused by name', async (local, config, args) => {
    const repo = await clones();
    await LOCAL[local]?.(repo);
    repo.configure(config);
    const before = await repo.seen(repo.rifty);
    expect(await repo.rifty('pull', ...args)).toMatchObject({
      status: 128,
      stderr:
        'Not implemented: git.pull.rebase (fetched, but your branch and files are as they were; the same command with `--no-rebase --no-ff` merges)\n',
    });
    expect(await repo.seen(repo.rifty)).toEqual(before);
    await repo.expectSame(...args, '--no-rebase', '--no-ff');
  });

  it.each([
    ['unstaged', ['b'], []],
    ['staged', ['b'], ['b']],
    ['both', ['a', 'b'], ['b']],
    ['a new file', ['n'], []],
    ['a new file, staged', ['n'], ['n']],
  ] as [string, Args, Args][])(
    'a rebase over work that is %s: as git',
    async (_, dirty, staged) => {
      const repo = await clones();
      repo.configure(`${rebase('true')}\n${ff('only')}`);
      for (const name of dirty) repo.write(name, 'mine\n');
      for (const name of staged) await repo.both('add', name);
      await repo.expectSame();
    },
  );

  it.each([
    ['', false],
    ['', true],
    ['[core]\n\tfilemode = false', false],
    ['[core]\n\tfilemode = 0x0', false],
  ])('a rebase over a new mode, %j, staged: %j', async (config, staged) => {
    const repo = await clones();
    repo.configure(`${rebase('true')}\n${config}`);
    await repo.makeExecutable('b', staged);
    await repo.expectSame();
  });

  const merge = (ref: string) => `[branch "main"]\n\tmerge = refs/heads/${ref}`;
  it('branch.<name>.merge twice with one branch: as git', async () => {
    const repo = await clones();
    repo.configure(merge('main'));
    await repo.expectSame();
  });

  // git merges them all at once.
  it('branch.<name>.merge with two branches: refused before the fetch, one named is pulled', async () => {
    const repo = await clones();
    repo.upstream('branch', 'side');
    repo.configure(merge('side'));
    const before = await repo.seen(repo.rifty);
    const tracked = await repo.rifty('rev-parse', 'origin/main');
    expect(await repo.rifty('pull')).toMatchObject({
      status: 128,
      stderr: expect.stringContaining('Not implemented: git.pull.branches'),
    });
    expect(await repo.seen(repo.rifty)).toEqual(before);
    expect(await repo.rifty('rev-parse', 'origin/main')).toEqual(tracked);
    await repo.expectSame('origin', 'main');
  });

  it.each(['a', 'b'])('pull beside a mode-only change to %s', async (name) => {
    const repo = await clones();
    await repo.makeExecutable(name, false);
    await repo.expectSame('--ff-only');
  });

  it.each([
    ['[rebase]\n\tautostash', true],
    ['[pull]\n\tautostash = yes\n[rebase]\n\tautostash = no', true],
    ['[pull]\n\tautostash = no\n[rebase]\n\tautostash = yes', false],
  ])('a rebase over an edit, %j', async (config, stashes) => {
    const repo = await clones();
    repo.configure(`${rebase('true')}\n${config}`);
    repo.write('b', 'mine\n');
    if (!stashes) return void (await repo.expectSame());
    const before = await repo.seen(repo.rifty);
    expect(repo.oracle('pull')).toMatchObject({ status: 0 });
    expect(await repo.rifty('pull')).toMatchObject({
      status: 128,
      stderr: expect.stringContaining('Not implemented: git.pull.autostash'),
    });
    expect(await repo.seen(repo.rifty)).toEqual(before);
  });

  it.each(ADVISED)('the advice, %s: does as in git', async (command) => {
    const repo = await clones();
    await LOCAL.diverged?.(repo);
    const { stderr } = await repo.expectSame();
    expect(stderr.match(/git config [^#\n]*[^#\s]|--[a-z-]+/g)).toEqual(ADVISED);
    if (command.startsWith('--')) return void (await repo.expectSame(command));
    await repo.both(...command.split(' ').slice(1));
    await repo.expectSame();
  });

  it.each([
    [ff('only'), []],
    [rebase('true'), ['--ff-only']],
    [mergeFf('only'), ['--no-rebase']],
  ] as [string, Args][])(
    'the advice where only a fast-forward may be, %j %j',
    async (config, args) => {
      const repo = await clones();
      await LOCAL.diverged?.(repo);
      repo.configure(config);
      const { stderr } = await repo.expectSame('origin', 'main', ...args);
      expect(stderr).toContain('a pull: with --no-rebase --no-ff');
      await repo.expectSame('origin', 'main', ...args, '--no-rebase', '--no-ff');
    },
  );
});
