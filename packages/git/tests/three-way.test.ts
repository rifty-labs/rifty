/** What a merge comes to, beside the index and the files the host's git leaves. */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  promises,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import isomorphicGit, { type TreeEntry } from 'isomorphic-git';
import { expect, it, onTestFinished } from 'vitest';
import type { GitFs } from '../src/fs-adapter.ts';
import { makeGit } from '../src/git.ts';
import { mergeBases } from '../src/merge-base.ts';
import { threeWay } from '../src/three-way.ts';

const fs = { promises } as unknown as GitFs;
let clock = 1_700_000_000;

function repository() {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-three-way-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const run = (...args: string[]) =>
    spawnSync('git', args, {
      cwd: dir,
      encoding: 'latin1',
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        LC_ALL: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'T',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 'T',
        GIT_COMMITTER_EMAIL: 't@example.com',
        GIT_COMMITTER_DATE: `${clock} +0000`,
      },
    });
  const git = (...args: string[]): string => {
    const { status, stdout, stderr } = run(...args);
    expect(status, `git ${args.join(' ')}\n${stderr}`).toBe(0);
    return stdout.trim();
  };
  const write = (name: string, content: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content, 'latin1');
  };
  const commit = (message: string): string => {
    clock += 1;
    git('add', '-A');
    git('commit', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-b', 'main');
  // It goes on in the background, and the directory is gone by then.
  git('config', 'maintenance.auto', 'false');
  return { dir, run, git, write, commit };
}
type Repo = ReturnType<typeof repository>;

const TEXT = Array.from({ length: 12 }, (_, i) => `line ${i}`);
const text = (changes: Record<number, string> = {}, end = '\n'): string =>
  TEXT.map((line, i) => `${changes[i] ?? line}${end}`).join('');
const move = ({ dir }: Repo, from: string, to: string) => {
  mkdirSync(dirname(join(dir, to)), { recursive: true });
  renameSync(join(dir, from), join(dir, to));
};
const remove = ({ dir }: Repo, name: string) => rmSync(join(dir, name));

type Step = (repo: Repo) => void;
/** From `f`, `d/e` and `g`: what theirs does, what ours does. */
const DECIDED: Record<string, [theirs: Step, ours: Step]> = {
  'two places of a file': [
    (r) => r.write('f', text({ 1: 'theirs' })),
    (r) => r.write('f', text({ 9: 'ours' })),
  ],
  'latin1 in both': [
    (r) => r.write('f', text({ 1: 'caf\xe9' })),
    (r) => r.write('f', text({ 9: '\xff\xfe' })),
  ],
  'a lone CR and U+2028': [
    (r) => r.write('f', text({ 1: '50%\rdone' })),
    (r) => r.write('f', text({ 9: 'a\xe2\x80\xa8b' })),
  ],
  'one place of a file': [
    (r) => r.write('f', text({ 5: 'theirs' })),
    (r) => r.write('f', text({ 5: 'ours', 9: 'ours' })),
  ],
  'conflicts three lines apart': [
    (r) => r.write('f', text({ 2: 'theirs', 6: 'theirs' })),
    (r) => r.write('f', text({ 2: 'ours', 6: 'ours' })),
  ],
  'a conflict in CRLF': [
    (r) => r.write('crlf', text({ 5: 'theirs' }, '\r\n')),
    (r) => r.write('crlf', text({ 5: 'ours' }, '\r\n')),
  ],
  'no newline at the end': [
    (r) => r.write('f', `${text()}theirs`),
    (r) => r.write('f', `${text()}ours`),
  ],
  'a NUL': [(r) => r.write('f', text({ 1: '\0' })), (r) => r.write('f', text({ 9: 'ours' }))],
  'changed and deleted': [(r) => r.write('f', text({ 1: 'theirs' })), (r) => remove(r, 'f')],
  'deleted and changed': [(r) => remove(r, 'f'), (r) => r.write('f', text({ 1: 'ours' }))],
  'content here, executable there': [
    (r) => chmodSync(join(r.dir, 'f'), 0o755),
    (r) => r.write('f', text({ 1: 'ours' })),
  ],
  'new on both sides': [(r) => r.write('n', 'theirs\n'), (r) => r.write('n', 'ours\n')],
  'new on both sides, alike but executable': [
    (r) => {
      r.write('n', 'same\n');
      chmodSync(join(r.dir, 'n'), 0o755);
    },
    (r) => r.write('n', 'same\n'),
  ],
  'new on both sides, another text and executable': [
    (r) => {
      r.write('n', 'theirs\n');
      chmodSync(join(r.dir, 'n'), 0o755);
    },
    (r) => r.write('n', 'ours\n'),
  ],
  'new on both sides, one empty and executable': [
    (r) => {
      r.write('n', '');
      chmodSync(join(r.dir, 'n'), 0o755);
    },
    (r) => r.write('n', 'ours\n'),
  ],
  'one place of a file, executable there': [
    (r) => {
      r.write('f', text({ 5: 'theirs' }));
      chmodSync(join(r.dir, 'f'), 0o755);
    },
    (r) => r.write('f', text({ 5: 'ours' })),
  ],
  'a NUL, executable there': [
    (r) => {
      r.write('f', text({ 1: '\0' }));
      chmodSync(join(r.dir, 'f'), 0o755);
    },
    (r) => r.write('f', text({ 9: 'ours' })),
  ],
  'changed to executable and deleted': [
    (r) => chmodSync(join(r.dir, 'f'), 0o755),
    (r) => remove(r, 'f'),
  ],
  'new, gone and changed files': [
    (r) => {
      r.write('n/m', 'theirs\n');
      remove(r, 'd/e');
      r.write('f', text({ 1: 'theirs' }));
    },
    (r) => r.write('g', 'ours\n'),
  ],
  'a file becomes a directory': [
    (r) => {
      remove(r, 'g');
      r.write('g/x', 'theirs\n');
    },
    (r) => r.write('f', text({ 1: 'ours' })),
  ],
  'a file becomes a link on both sides, here to its old text': [
    (r) => {
      remove(r, 'g');
      symlinkSync('f', join(r.dir, 'g'));
    },
    (r) => {
      remove(r, 'g');
      symlinkSync('g\n', join(r.dir, 'g'));
    },
  ],
  'one rename on both sides': [(r) => move(r, 'f', 's'), (r) => move(r, 'f', 's')],
  'a rename beside other changes': [(r) => move(r, 'f', 's'), (r) => r.write('g', 'ours\n')],
};
const LABELS = { ours: 'HEAD', theirs: 'side' };

function diverged([theirs, ours]: [Step, Step]) {
  const repo = repository();
  repo.write('f', text());
  repo.write('crlf', text({}, '\r\n'));
  repo.write('d/e', text({ 0: 'another' }));
  repo.write('g', 'g\n');
  const base = repo.commit('base');
  repo.git('checkout', '-b', 'side');
  theirs(repo);
  const side = repo.commit('side');
  repo.git('checkout', 'main');
  ours(repo);
  return { repo, refs: { base, ours: repo.commit('main'), theirs: side } };
}

it.each(Object.entries(DECIDED))('%s: the index and files of git', async (_, steps) => {
  const { repo, refs } = diverged(steps);
  const { dir, git, run } = repo;
  const index = new Map(
    git('ls-files', '-s')
      .split('\n')
      .map((line) => [line.split('\t')[1] as string, [line.split('\t')[0] as string]]),
  );
  const { entries, blobs, conflicts, unsupported } = await threeWay({ fs, dir }, refs, LABELS);
  const { status } = run('merge', 'side');
  expect(unsupported).toEqual([]);
  expect(status).toBe(conflicts.length ? 1 : 0);
  const stage = ({ mode, oid }: { mode: number; oid: string }, n: number) =>
    `${mode.toString(8)} ${oid} ${n}`;
  for (const [path, file] of entries) {
    if (file) index.set(path, [stage(file, 0)]);
    else index.delete(path);
  }
  for (const { path, base, ours, theirs } of conflicts) {
    index.set(
      path,
      [base, ours, theirs].flatMap((file, i) => (file ? [stage(file, i + 1)] : [])),
    );
  }
  const mine = [...index].flatMap(([path, stages]) => stages.map((s) => `${s}\t${path}`));
  expect(mine.sort()).toEqual(git('ls-files', '-s').split('\n').sort());
  for (const [oid, bytes] of blobs) {
    const name = git('ls-files', '-s')
      .split('\n')
      .find((line) => line.includes(oid));
    expect(Buffer.from(bytes)).toEqual(readFileSync(join(dir, name?.split('\t')[1] as string)));
  }
  for (const { path, merged, mode, ours, theirs } of conflicts) {
    if (merged) expect(Buffer.from(merged)).toEqual(readFileSync(join(dir, path)));
    else expect(git('hash-object', path)).toBe((ours ?? theirs)?.oid);
    expect(statSync(join(dir, path)).mode & 0o100).toBe(mode & 0o100);
  }
});

/** git exits 1 on each of them, and the paths alone would merge. */
const UNSUPPORTED: Record<string, [theirs: Step, ours: Step, paths: string[]]> = {
  'a file against a directory': [
    (r) => r.write('n/m', 'theirs\n'),
    (r) => r.write('n', 'ours\n'),
    ['n/m'],
  ],
  'two links': [
    (r) => symlinkSync('f', join(r.dir, 'l')),
    (r) => symlinkSync('g', join(r.dir, 'l')),
    ['l'],
  ],
  'a file moved into a directory of its name, and deleted': [
    (r) => remove(r, 'g'),
    (r) => {
      remove(r, 'g');
      r.write('g/x', 'g\n');
    },
    ['g', 'g/x'],
  ],
  'a file moved to the name of its directory, and deleted': [
    (r) => remove(r, 'd/e'),
    (r) => {
      rmSync(join(r.dir, 'd'), { recursive: true });
      r.write('d', text({ 0: 'another' }));
    },
    ['d'],
  ],
};
it.each(Object.entries(UNSUPPORTED))('%s: no result', async (_, [theirs, ours, paths]) => {
  const { repo, refs } = diverged([theirs, ours]);
  const { unsupported } = await threeWay({ fs, dir: repo.dir }, refs, LABELS);
  expect(unsupported).toEqual(paths);
  expect(repo.run('merge', 'side').status).toBe(1);
});

/** The next change of these: renames (backlog `shell/git-merge-renames`). */
const UNSEEN: Record<string, [theirs: Step, ours: Step, refused: string[], git: number]> = {
  'one rename on both sides, executable there': [
    (r) => {
      move(r, 'f', 's');
      chmodSync(join(r.dir, 's'), 0o755);
    },
    (r) => move(r, 'f', 's'),
    ['s'],
    0,
  ],
  'renamed and deleted': [(r) => remove(r, 'f'), (r) => move(r, 'f', 's'), [], 1],
};
it.each(Object.entries(UNSEEN))('%s: otherwise than git', async (_, steps) => {
  const [theirs, ours, refused, status] = steps;
  const { repo, refs } = diverged([theirs, ours]);
  const { conflicts, unsupported } = await threeWay({ fs, dir: repo.dir }, refs, LABELS);
  expect([...conflicts.map(({ path }) => path), ...unsupported]).toEqual(refused);
  expect(repo.run('merge', 'side').status).toBe(status);
});

it('one rename on both sides, with two common ancestors: nothing to refuse', async () => {
  const step: Step = (r) => move(r, 'f', 's');
  const more: Step = (r) => {
    step(r);
    r.write('g', 'theirs\n');
  };
  const { repo, refs } = diverged([more, step]);
  expect(await threeWay({ fs, dir: repo.dir }, refs, LABELS, true)).toMatchObject({
    conflicts: [],
    unsupported: [],
  });
});

it.each([
  ['gone from a tree the merge changes', ['b'], 'a\nb\nl\nz'],
  ['there still in one it does not', [], 'a\nd\nl\nz'],
])('empty directories recorded in trees: %s', async (_, added, names) => {
  const { dir, git } = repository();
  const write = (...entries: TreeEntry[]) => isomorphicGit.writeTree({ fs, dir, tree: entries });
  const oid = await isomorphicGit.writeBlob({ fs, dir, blob: new Uint8Array() });
  const file = (path: string): TreeEntry => ({ mode: '100644', path, oid, type: 'blob' });
  const empty = await write();
  const d: TreeEntry = { mode: '040000', path: 'd', oid: empty, type: 'tree' };
  // A submodule, whatever its commit is called, is no empty directory.
  const l: TreeEntry = { mode: '160000', path: 'l', oid: empty, type: 'commit' };
  const all = [d, l, { ...d, path: 'z', oid: await write(d, file('e')) }];
  const commit = async (more: string[], ...parents: string[]): Promise<string> => {
    const tree = await write(...more.map(file), ...all);
    return git('commit-tree', tree, '-m', 'c', ...parents.flatMap((id) => ['-p', id]));
  };
  const base = await commit([]);
  const ours = await commit(['a'], base);
  git('branch', 'side', await commit(added, base));
  const author = { name: 'T', email: 't@example.com', timestamp: clock, timezoneOffset: 0 };
  git('reset', '--hard', ours);
  await makeGit({ fs, dir }).merge({ theirs: 'side', author });
  const mine = git('rev-parse', 'HEAD^{tree}');
  git('reset', '--hard', ours);
  git('merge', 'side');
  expect(mine).toBe(git('rev-parse', 'HEAD^{tree}'));
  expect(git('ls-tree', '--name-only', mine)).toBe(names);
});

it('a shallow clone: the common ancestor is the one git sees', async () => {
  const { dir, git, commit } = repository();
  // c - b - main, and b - s - d - t, where t has c as its second parent.
  const c = commit('c');
  commit('b');
  git('branch', 'side');
  commit('main');
  git('checkout', 'side');
  commit('s');
  const d = commit('d');
  const t = git('commit-tree', '-p', d, '-p', c, '-m', 't', `${d}^{tree}`);
  git('update-ref', 'refs/heads/side', t);
  const clone = join(dir, 'clone');
  git('clone', '--no-local', '--no-single-branch', '--depth=3', '-b', 'main', dir, clone);
  const [one, two] = ['main', 'side'].map((name) =>
    git('-C', clone, 'rev-parse', `origin/${name}`),
  ) as [string, string];
  const real = git('-C', clone, 'merge-base', '--all', one, two).split('\n');
  expect(await mergeBases({ fs, dir: clone }, one, two)).toEqual(real);
});

it('cherry-pick of the last commit a shallow clone has', async () => {
  const { dir, git, write, commit } = repository();
  write('x', 'x\n');
  commit('x');
  git('checkout', '-b', 'keep');
  write('f', 'f\n');
  commit('f');
  git('checkout', '-b', 'side');
  write('b', 'b\n');
  commit('b');
  const clone = join(dir, 'clone');
  git('clone', '--no-local', '--no-single-branch', '--depth=1', '-b', 'main', dir, clone);
  const author = { name: 'T', email: 't@example.com', timestamp: clock, timezoneOffset: 0 };
  const rifty = makeGit({ fs, dir: clone });
  // Its parent is there, by `keep`, and is still not its parent.
  await rifty.cherryPick({
    oid: git('-C', clone, 'rev-parse', 'origin/side'),
    committer: author,
  });
  const mine = git('-C', clone, 'ls-tree', 'HEAD');
  git('-C', clone, 'reset', '--hard', 'origin/main');
  git('-C', clone, 'cherry-pick', 'origin/side');
  expect(mine).toBe(git('-C', clone, 'ls-tree', 'HEAD'));
  await expect(rifty.resolveRevision('origin/side~1')).rejects.toThrow('has no parent');
});

it('the common ancestors are those of git merge-base --all', async () => {
  const { dir, git, run, commit } = repository();
  const all: string[] = [];
  // Every shape of a small history; three commits share a second, some clocks run backwards.
  for (let i = 0, x = 7; i < 60; i++) {
    x = (x * 48271) % 2147483647;
    if (all.length > 2) git('checkout', '--detach', all[x % all.length] as string);
    if (x % 3 === 0) clock -= x % 5;
    if (all.length > 2 && x % 2 === 0) {
      run('merge', '--no-ff', '-m', `m${i}`, all[(x >> 4) % all.length] as string);
      all.push(git('rev-parse', 'HEAD'));
    } else all.push(commit(`c${i}`));
  }
  for (let i = 0; i < all.length; i += 3) {
    for (let j = 1; j < all.length; j += 7) {
      const [one, two] = [all[i] as string, all[j] as string];
      const real = run('merge-base', '--all', one, two).stdout.trim().split('\n').filter(Boolean);
      expect((await mergeBases({ fs, dir }, one, two)).sort()).toEqual(real.sort());
    }
  }
}, 60_000);

it('an ancestor behind another by a commit with a wrong clock', async () => {
  const { dir, git } = repository();
  const tree = git('write-tree');
  const at = (time: number, ...parents: string[]): string => {
    const lines = ['author', 'committer'].map((who) => `${who} T <t@example.com> ${time} +0000`);
    const text = [`tree ${tree}`, ...parents.map((id) => `parent ${id}`), ...lines, '', `${time}`];
    writeFileSync(join(dir, 'commit'), `${text.join('\n')}\n`);
    return git('hash-object', '-t', 'commit', '-w', 'commit');
  };
  const root = at(1000);
  const older = at(1007, root);
  const best = at(1002, older);
  const one = at(1009, at(1008, best, older));
  const two = at(1009, best, root);
  expect(git('merge-base', '--all', one, two)).toBe(best);
  expect(await mergeBases({ fs, dir }, one, two)).toEqual([best]);
});
