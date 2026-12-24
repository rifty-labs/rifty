/**
 * `status` and `add` beside the host's git: HEAD, the index, the worktree and the ignore rules at
 * random over a few colliding names. A red names its seed: `STATUS_SEED=<n> STATUS_STATES=1`.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, expect, it } from 'vitest';
import {
  makeGit,
  porcelainStatusLines,
  requireSupportedStatusEntries,
  vfsToGitFs,
} from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'rifty-status-gen-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
const must = (cwd: string, args: string[], input?: string): string => {
  const run = spawnSync('git', args, { cwd, env, input, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout;
};

type Tree = Map<string, string>;
const PATHS = [
  'a',
  'a/b',
  'a/b/c',
  'a/d/c',
  'a/k.log',
  'b',
  'b/a',
  'b/d/k.log',
  'd',
  'd/b',
  'k.log',
];
const RULES = [
  ...['a', 'a/', '/a', 'b', 'b/', '/b/', 'd', 'd/', 'a/b', 'a/*', 'k.log', '*.log', '*.log/', '*'],
  ...['!a', '!a/', '!b', '!b/', '!d/', '!a/b', '!k.log', '!*', '**/b', 'a/**', '!a/**/c', '[!a]'],
];
const SPECS = ['.', '.', 'a', 'a/b', 'a/d', 'b', 'b/d', 'd', 'k.log', 'a/k.log'];

function generate(seed: number) {
  let state = Math.imul(seed, 0x9e3779b9) >>> 0;
  const below = (n: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
  const pick = <T>(from: readonly T[]): T => from[below(from.length)] as T;
  const put = (tree: Tree, path: string, text = pick(['1', '2', '3'])): void => {
    for (const has of [...tree.keys()])
      if (has.startsWith(`${path}/`) || path.startsWith(`${has}/`)) tree.delete(has);
    tree.set(path, text);
  };
  const change = (tree: Tree, most: number): Tree => {
    const next = new Map(tree);
    for (let i = below(most + 1); i > 0; i--) {
      if (below(3)) put(next, pick(PATHS));
      else next.delete(pick([...next.keys(), 'a']));
    }
    return next;
  };
  const head: Tree = change(new Map(), 4);
  const index = change(head, 2);
  const disk = change(index, 4);
  const rules = () => Array.from({ length: 1 + below(3) }, () => pick(RULES)).join('\n');
  if (below(4)) put(disk, '.gitignore', rules());
  for (const at of ['a', 'b', 'a/b', 'b/d'])
    if (below(3) === 0 && [...disk.keys()].some((path) => path.startsWith(`${at}/`)))
      put(disk, `${at}/.gitignore`, rules());
  return {
    head,
    index,
    disk,
    exclude: below(3) ? '' : rules(),
    spec: pick(SPECS),
    force: !below(5),
  };
}

function load(disk: ReturnType<typeof linkView>, from: string, to: string): void {
  disk.mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const at = join(from, name);
    if (lstatSync(at).isDirectory()) load(disk, at, `${to}/${name}`);
    else disk.writeFileSync(`${to}/${name}`, new Uint8Array(readFileSync(at)));
  }
}

const FIRST = Number(process.env.STATUS_SEED ?? 1);
const STATES = Number(process.env.STATUS_STATES ?? 250);
it(`${STATES} random states from seed ${FIRST}`, async () => {
  let hidden = 0;
  for (let seed = FIRST; seed < FIRST + STATES; seed++) {
    const { head, index, disk, exclude, spec, force } = generate(seed);
    const cwd = join(root, String(seed));
    mkdirSync(cwd);
    must(cwd, ['init', '-q', '-b', 'main', '--template=']);
    const data = (text: string) => `data ${text.length}\n${text}\n`;
    const files = [...head].map(([path, text]) => `M 100644 inline ${path}\n${data(text)}`);
    const blobs = [...index.values()].map((text) => `blob\n${data(text)}`);
    const commit = 'commit refs/heads/main\ncommitter T <t@e> 1600000000 +0000\n';
    must(cwd, ['fast-import', '--quiet'], [...blobs, commit, data('m'), ...files, '\n'].join(''));
    const staged = [...index].map(([path, text]) => {
      const oid = createHash('sha1').update(`blob ${text.length}\0${text}`).digest('hex');
      return `100644 ${oid}\t${path}\n`;
    });
    must(cwd, ['update-index', '--index-info'], staged.join(''));
    for (const [path, text] of disk) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
    mkdirSync(join(cwd, '.git/info'), { recursive: true });
    writeFileSync(join(cwd, '.git/info/exclude'), exclude);
    const memory = linkView(new MemoryFsSync());
    load(memory, cwd, '/r');
    const g = makeGit({ dir: '/r', fs: vfsToGitFs(memory) });

    const what = `seed ${seed}: ${JSON.stringify({ head: [...head], index: [...index], disk: [...disk], exclude, spec, force })}`;
    const compare = async (when: string): Promise<void> => {
      const ours = requireSupportedStatusEntries(await g.status()).flatMap(({ filepath, status }) =>
        porcelainStatusLines(status).map((xy) => `${xy} ${filepath}`),
      );
      const theirs = must(cwd, ['status', '--porcelain', '-uall', '--no-renames']);
      expect(ours.sort(), `${when} ${what}`).toEqual(theirs.split('\n').filter(Boolean).sort());
    };
    await compare('status');
    hidden += must(cwd, ['ls-files', '-oi', '--exclude-standard']) === '' ? 0 : 1;
    // git names an ignored path and exits 1, or 128 for a path nobody has.
    const args = ['add', ...(force ? ['-f'] : []), '--', spec];
    const native = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    const ours = await g.add(spec, { force }).then(
      () => 0,
      (error: Error) => error.message,
    );
    if (native.status !== 128) expect(ours, `add: ${native.stderr} ${what}`).toBe(0);
    await compare(`after add (git: ${native.status} ${native.stderr})`);
    rmSync(cwd, { recursive: true });
  }
  expect(hidden).toBeGreaterThan(STATES / 5);
}, 120_000);
