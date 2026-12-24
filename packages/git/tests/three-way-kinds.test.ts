/** Every kind of thing at one path in base, ours and theirs, beside the host's git without renames. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, promises, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { GitFs } from '../src/fs-adapter.ts';
import { threeWay } from '../src/three-way.ts';

const fs = { promises } as unknown as GitFs;
const FILES = { A: '1\n2\n3\n4\n5\n', B: '1\n2\n3\n4\nfive\n', C: 'one\n2\n3\n4\n5\n' };
/** Mode, name and content of what is there. */
const KINDS: Record<string, [mode: string, path: string, file: keyof typeof FILES][]> = {
  nothing: [],
  A: [['100644', 'x', 'A']],
  B: [['100644', 'x', 'B']],
  C: [['100644', 'x', 'C']],
  'A, executable': [['100755', 'x', 'A']],
  'link A': [['120000', 'x', 'A']],
  'link B': [['120000', 'x', 'B']],
  'A in a directory': [['100644', 'x/y', 'A']],
  'B in a directory': [['100644', 'x/y', 'B']],
  'C elsewhere in it': [['100644', 'x/z', 'C']],
};

it('files, links and directories in each other’s place', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-kinds-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const git = (args: string[], input = ''): string => {
    const who = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
    const { stdout, stderr } = spawnSync('git', [...who, ...args], {
      ...{ cwd: dir, encoding: 'utf8', input, maxBuffer: 2 ** 26 },
      env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
    });
    expect(stderr).toBe('');
    return stdout;
  };
  git(['init', '-q', '-b', 'main']);
  const oids = Object.fromEntries(
    Object.entries(FILES).map(([name, text]) => [
      name,
      git(['hash-object', '-w', '--stdin'], text).trim(),
    ]),
  );
  const listed = Object.entries(KINDS).map(([name, things]) => {
    const files = things.map(([mode, path, file]) => [path, `${mode} ${oids[file]}`] as const);
    git(['read-tree', '--empty']);
    git(['update-index', '--index-info'], files.map(([path, at]) => `${at}\t${path}\n`).join(''));
    return { name, files: new Map<string, string>(files), tree: git(['write-tree']).trim() };
  });
  const cases = listed.flatMap((base) =>
    listed.flatMap((ours) => listed.map((theirs) => ({ base, ours, theirs }))),
  );
  const input = cases.map(
    ({ base, ours, theirs }) => `${base.tree} -- ${ours.tree} ${theirs.tree}\n`,
  );
  const options = ['--write-tree', '--name-only', '--no-messages', '-z', '--stdin'];
  const real = git(['-c', 'merge.renames=false', 'merge-tree', ...options], input.join(''))
    .split('\0\0')
    .slice(0, cases.length)
    .map((part) => part.split('\0'));

  const wrong: string[] = [];
  const trees = new Map<string, string>();
  for (const [i, { base, ours, theirs }] of cases.entries()) {
    const refs = { base: base.tree, ours: ours.tree, theirs: theirs.tree };
    const merged = await threeWay({ fs, dir }, refs, { ours: 'ours', theirs: 'theirs' });
    const [clean, tree = ''] = real[i] as string[];
    const name = `${base.name}: ${ours.name} | ${theirs.name}`;
    if (merged.conflicts.length + merged.unsupported.length > 0) {
      // Refused though the paths merge: a file and a directory changed places, a rename maybe.
      const [one, other] = ours.files.size === 0 ? [theirs, ours] : [ours, theirs];
      const turned = one.files.has('x') !== base.files.has('x') && base.files.size > 0;
      if (clean === '1' && !(turned && other.files.size === 0)) wrong.push(`${name}: refused`);
      continue;
    }
    const mine = new Map(ours.files);
    for (const [path, file] of merged.entries) {
      if (file) mine.set(path, `${file.mode.toString(8)} ${file.oid}`);
      else mine.delete(path);
    }
    if (!trees.has(tree))
      trees.set(
        tree,
        git(['ls-tree', '-r', '--format=%(objectmode) %(objectname)%x09%(path)', tree]),
      );
    const text = [...mine].sort().map(([path, at]) => `${at}\t${path}\n`);
    if (clean !== '1' || text.join('') !== trees.get(tree)) wrong.push(name);
  }
  expect(wrong).toEqual([]);
}, 30_000);
