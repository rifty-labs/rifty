/** `git merge` and `git cherry-pick` over uncommitted work, beside the host's git. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

afterEach(() => resetSyncMirror());

/** One repository in rifty and one of the host's git: the same files, the same commands. */
async function pair() {
  installMemoryFs();
  const home = mkdtempSync(join(tmpdir(), 'rifty-work-kept-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const cwd = join(home, 'r');
  mkdirSync(cwd);
  const disk = syncMirror();
  disk.mkdirSync('/r', {});
  const env = {
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const oracle = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...env, PATH: process.env.PATH, HOME: home, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
    });
    return { status, stdout, stderr };
  };
  const rifty = async (...args: string[]) => {
    const { ctx, out, err } = makeCtx({ cwd: '/r', env });
    return { status: await git(args, ctx), stdout: out(), stderr: err() };
  };
  const both = async (...args: string[]) => {
    expect(oracle(...args), args.join(' ')).toMatchObject({ status: 0 });
    expect(await rifty(...args), args.join(' ')).toMatchObject({ status: 0 });
  };
  const write = (name: string, content: string) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), content);
    disk.mkdirSync(dirname(`/r/${name}`), { recursive: true });
    disk.writeFileSync(`/r/${name}`, new TextEncoder().encode(content));
  };
  const remove = (name: string) => {
    rmSync(join(cwd, name));
    disk.rmSync(`/r/${name}`, {});
  };
  /** Every file: the disk as somebody left it. */
  const files = (): Record<string, string> => {
    const all: Record<string, string> = {};
    const walk = (at: string): void => {
      for (const { name, isDirectory } of disk.readdirSync(`/r${at}`)) {
        const path = `${at}/${name}`;
        if (path === '/.git') continue;
        if (isDirectory) walk(path);
        else all[path.slice(1)] = new TextDecoder().decode(disk.readFileBytesSync(`/r${path}`));
      }
    };
    walk('');
    return all;
  };
  const hostFiles = (): Record<string, string> => {
    const all: Record<string, string> = {};
    for (const entry of readdirSync(cwd, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name).slice(cwd.length + 1);
      if (entry.isFile() && !path.startsWith('.git/'))
        all[path] = readFileSync(join(cwd, path), 'utf8');
    }
    return all;
  };
  /** Files, index and HEAD, to the byte. */
  const state = () => ({
    files: files(),
    index: disk.readFileBytesSync('/r/.git/index'),
    HEAD: disk.readFileBytesSync('/r/.git/HEAD'),
    main: disk.readFileBytesSync('/r/.git/refs/heads/main'),
    gitdir: disk.readdirSync('/r/.git'),
  });
  await both('init', '-b', 'main');
  for (const name of ['a', 'b', 'c', 'd/e']) write(name, `${name} base\n`);
  await both('add', '.');
  await both('commit', '-m', 'base');
  return { cwd, disk, oracle, rifty, both, write, remove, files, hostFiles, state };
}

it.each(['merge', 'cherry-pick'])('a conflict stops %s before it starts', async (verb) => {
  const { both, write, remove, rifty, state } = await pair();
  await both('checkout', '-b', 'side');
  write('a', 'theirs\n');
  write('b', 'theirs\n');
  remove('c');
  write('n', 'theirs alone\n');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  write('a', 'ours\n');
  write('c', 'ours\n');
  await both('commit', '-a', '-m', 'main');
  const before = state();
  expect(await rifty(verb, 'side')).toEqual({
    status: 128,
    stdout: '',
    stderr: `fatal: Not implemented: git.${verb}.conflict (the ${verb} was not started and your files are as they were: rifty cannot stop at a conflict. Conflicts: a, c)\n`,
  });
  expect(state()).toEqual(before);
});

it('a merge of what is already there leaves files and index alone', async () => {
  const { both, write, state } = await pair();
  await both('checkout', '-b', 'topic');
  write('a', 'staged\n');
  write('n', 'new\n');
  await both('add', '.');
  write('b', 'local\n');
  const before = state();
  await both('merge', 'main');
  expect(state()).toEqual(before);
});

type Repo = Awaited<ReturnType<typeof pair>>;

const WORK: Record<string, (repo: Repo) => Promise<void> | void> = {
  none: () => {},
  'another file edited': (r) => r.write('b', 'mine\n'),
  'another file staged': async (r) => {
    r.write('b', 'mine\n');
    await r.both('add', 'b');
  },
  'a new file staged': async (r) => {
    r.write('n', 'mine\n');
    await r.both('add', 'n');
  },
  'an untracked file aside': (r) => r.write('d/n', 'mine\n'),
  'another file deleted': (r) => r.remove('b'),
  'the same file edited': (r) => r.write('a', 'mine\n'),
  'the same file staged': async (r) => {
    r.write('a', 'mine\n');
    await r.both('add', 'a');
  },
  'the same file and another, staged and edited on': async (r) => {
    r.write('a', 'mine\n');
    r.write('b', 'mine\n');
    await r.both('add', '.');
    r.write('a', 'mine, later\n');
  },
  'a file edited that goes away': (r) => r.write('d/e', 'mine\n'),
  'an untracked file in the place of a new one': (r) => r.write('s', 'mine\n'),
  'untracked and edited files in the way': (r) => {
    r.write('s', 'mine\n');
    r.write('a', 'mine\n');
    r.write('d/e', 'mine\n');
  },
  'an untracked file in the place of a new directory': (r) => r.write('t', 'mine\n'),
  'a directory with an untracked file in the place of a new file': (r) => r.write('s/x', 'mine\n'),
};

it.each(
  Object.keys(WORK).flatMap((work) =>
    [
      ['merge', 'a fast-forward'],
      ['merge', 'a merge commit'],
      ['cherry-pick', 'a pick'],
    ].map(([verb, kind]) => [work, verb as string, kind as string] as const),
  ),
)('%s: git %s, %s', async (work, verb, kind) => {
  const repo = await pair();
  const { both, write, remove, rifty, oracle, files, hostFiles, state } = repo;
  await both('checkout', '-b', 'side');
  write('a', 'theirs\n');
  write('s', 'theirs\n');
  write('t/f', 'theirs\n');
  remove('d/e');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  if (kind !== 'a fast-forward') {
    write('c', 'ours\n');
    await both('commit', '-a', '-m', 'main');
  }
  await WORK[work]?.(repo);
  const before = state();
  const real = oracle(verb, 'side');
  const mine = await rifty(verb, 'side');
  expect({ ...mine, stdout: '' }).toEqual({ ...real, stdout: '' });
  expect(files()).toEqual(hostFiles());
  const lines = (status: { stdout: string }) => status.stdout.split('\n').sort();
  expect(lines(await rifty('status', '--porcelain'))).toEqual(
    lines(oracle('status', '--porcelain', '-uall')),
  );
  if (real.status !== 0) expect(state()).toEqual(before);
});

it.each(['a fast-forward', 'a merge commit'])('an annotated tag is merged: %s', async (kind) => {
  const { both, write, files, hostFiles } = await pair();
  await both('checkout', '-b', 'side');
  write('n', 'theirs\n');
  await both('add', '.');
  await both('commit', '-m', 'side');
  await both('tag', '-a', 'v1', '-m', 'one');
  await both('checkout', 'main');
  if (kind === 'a merge commit') {
    write('c', 'ours\n');
    await both('commit', '-a', '-m', 'main');
  }
  await both('merge', 'v1');
  expect(files()).toEqual(hostFiles());
  expect(files()).toMatchObject({ n: 'theirs\n' });
});

it('a merged change that was undone does not come back with an older branch', async () => {
  const { both, write, remove, files, hostFiles, state } = await pair();
  const commit = async (branch: string, name: string) => {
    await both('checkout', branch);
    write(name, `${name}\n`);
    await both('add', '.');
    await both('commit', '-m', name);
  };
  await both('branch', 'old');
  await both('branch', 'topic');
  await commit('old', 'o');
  await commit('topic', 't');
  await commit('main', 'm');
  await both('merge', 'topic');
  remove('t');
  await both('commit', '-a', '-m', 'undo');
  await both('merge', 'old');
  const before = state();
  await both('merge', 'topic');
  expect(state()).toEqual(before);
  expect(files()).toEqual(hostFiles());
});
