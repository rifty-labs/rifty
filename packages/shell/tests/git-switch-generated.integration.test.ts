/**
 * `git checkout` / `git switch` beside the host's git over generated states: HEAD, the target,
 * the index and the disk disagree at random over a few colliding names. Exit code, files, index
 * and refs are git's, or the state is one where rifty is stricter by decision
 * (`docs/public/compat/git.md`): staged work git may drop is refused or kept, an ignored file in
 * the way is refused, and so is a file where the index has a submodule.
 * A red names its seed: `SWITCH_SEED=<n> SWITCH_STATES=1` runs that state alone.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const FIRST = Number(process.env.SWITCH_SEED ?? 1);
const STATES = Number(process.env.SWITCH_STATES ?? 700);

const root = mkdtempSync(join(tmpdir(), 'rifty-switch-gen-'));
const empty = join(root, 'empty');
const ENV = {
  PATH: process.env.PATH as string,
  HOME: root,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: root,
  LC_ALL: 'C',
};
function git(cwd: string, args: string[], input?: string, env: Record<string, string> = {}) {
  return spawnSync('git', args, { cwd, input, encoding: 'utf8', env: { ...ENV, ...env } });
}
function must(cwd: string, args: string[], input?: string, env?: Record<string, string>): string {
  const run = git(cwd, args, input, env);
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout;
}
beforeAll(() => {
  mkdirSync(empty);
  must(empty, ['init', '-q', '-b', 'main', '--template=']);
  mkdirSync(join(empty, '.git/info'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** `mode:text`; a directory is `dir:`. */
type Leaf = `${'100644' | '100755' | '120000' | '160000' | 'dir'}:${string}`;
type Tree = Map<string, Leaf>;
const LEAVES: Leaf[] = ['100644:1\n', '100644:2\n', '100644:3\n', '100755:1\n', '120000:e'];
/** A submodule nobody checked out: an empty directory on the disk. */
const LINK: Leaf = `160000:${'1'.repeat(40)}`;
// `a.x` sorts between `a` and `a/`; `A` differs only in case.
const PATHS = ['a', 'a/b', 'a/b/c', 'a/d/c', 'a.x', 'A', 'e', 'e/f', 'k.log', 'é x'];
const RULES: { rules: string; nested?: string }[] = [
  { rules: '' },
  { rules: '' },
  { rules: '*.log\na/b\n' },
  { rules: '/e\na/*\n!a/d\n' },
  { rules: 'E\nA/B\nK.log\n' },
  { rules: 'a/d/\na/b/\n', nested: '!d/\n!b/\n' },
  { rules: 'e\n!e/\na\n!a/\n' },
  { rules: '[!e]\n[!k].log\n' },
];
const COMMANDS = [
  'checkout other',
  'checkout other',
  'switch other',
  'checkout -b new other',
  'checkout -B n other',
  'switch -C n other',
  'checkout -f other',
  'checkout -f -B n other',
  'checkout -f --detach other',
  'checkout -f -B n other -- <path>',
];

function randomOf(seed: number): () => number {
  let a = Math.imul(seed, 2654435761);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const under = (path: string, dir: string): boolean => path.startsWith(`${dir}/`);
function put(tree: Tree, path: string, leaf: Leaf | undefined): void {
  if (leaf === undefined) return void tree.delete(path);
  for (const name of [...tree.keys()]) {
    if (under(name, path) || under(path, name)) tree.delete(name);
  }
  tree.set(path, leaf);
}

/**
 * A link where a directory goes: to a directory with names of ours, to one above, to a file, to
 * nothing. Or a tracked directory moved to `m`, and a link to it left in its place.
 */
function addLink(
  seed: number,
  { head, target, index, disk }: Record<'head' | 'target' | 'index' | 'disk', Tree>,
) {
  const random = randomOf(-seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)] as T;
  const place = pick(['a', 'a', 'a/b', 'a/d', 'e']);
  const up = place.includes('/') ? '../' : '';
  const below = PATHS.filter((path) => under(path, place));
  const tracked = [...index].filter(([path]) => under(path, place));
  if (tracked.length === 0 && random() < 0.5) {
    for (const path of below.slice(0, 1)) put(index, path, pick(LEAVES));
  }
  const moved = tracked.length > 0 && random() < 0.6;
  const to = moved ? 'm' : pick(['m', 'm', 'm', '.', 'k.log', 'nowhere']);
  put(disk, place, `120000:${up}${to}`);
  if (moved) {
    for (const [path, leaf] of tracked) {
      put(disk, `m${path.slice(place.length)}`, leaf === LINK ? 'dir:' : leaf);
    }
  }
  if (to === 'k.log') put(disk, 'k.log', '100644:2\n');
  for (const path of below) {
    if (to === 'k.log' || to === 'nowhere' || random() < (moved ? 0.8 : 0.4)) continue;
    const at = to === 'm' ? `m${path.slice(place.length)}` : path.slice(place.length + 1);
    put(disk, at, pick([...LEAVES, 'dir:', 'dir:', index.get(path) ?? LEAVES[0]] as Leaf[]));
    if (disk.get(at) === LINK) put(disk, at, 'dir:');
    if (random() < (disk.get(at) === 'dir:' ? 0.8 : 0.2)) put(target, path, LINK);
  }
  // What the link gives is tracked too, and the target deletes or changes it.
  if (to === 'm' && random() < 0.4) {
    // As a copy of the directory the link replaced, which the target keeps.
    for (const [path, leaf] of moved ? [] : [...index].filter(([name]) => under(name, place))) {
      if (leaf === LINK) continue;
      put(disk, `m${path.slice(place.length)}`, leaf);
      put(target, path, leaf);
    }
    for (const [path, leaf] of [...disk].filter(([name]) => under(name, 'm'))) {
      if (leaf === 'dir:') continue;
      put(head, path, leaf);
      put(index, path, leaf);
      if (random() < 0.7) put(target, path, pick([leaf, ...LEAVES]));
    }
  }
  if (!moved && random() < 0.3) put(index, place, disk.get(place));
  return { place, moved };
}

function generate(seed: number) {
  const random = randomOf(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)] as T;
  const times = (most: number, run: () => void) => {
    for (let i = Math.floor(random() * (most + 1)); i > 0; i--) run();
  };
  const tracked = () => (random() < 0.08 ? LINK : pick(LEAVES));
  const head: Tree = new Map();
  for (let i = 0; i < 4; i++) put(head, pick(PATHS), tracked());
  const target: Tree = new Map([...head].filter(() => random() < 0.6));
  for (let i = 0; i < 2; i++) put(target, pick(PATHS), tracked());
  // Changes go where the two commits differ more often than elsewhere.
  const moved = [...new Set([...head.keys(), ...target.keys()])].filter(
    (path) => head.get(path) !== target.get(path),
  );
  const spot = () => (random() < 0.5 && moved.length > 0 ? pick(moved) : pick(PATHS));
  const index: Tree = new Map(head);
  times(2, () => {
    const path = spot();
    put(index, path, pick([undefined, tracked(), target.get(path), head.get(path)]));
  });
  if (seed % 5 === 3) {
    // Rare by chance alone: a file staged in a directory that becomes a file.
    const spots = PATHS.filter((path) => [...target.keys()].some((name) => under(path, name)));
    if (spots.length > 0) put(index, pick(spots), pick(LEAVES));
  }
  const onDisk = (leaf: Leaf | undefined): Leaf | undefined => (leaf === LINK ? 'dir:' : leaf);
  const disk: Tree = new Map([...index].map(([path, leaf]) => [path, onDisk(leaf) as Leaf]));
  times(3, () => {
    const path = spot();
    put(
      disk,
      path,
      onDisk(pick([undefined, pick(LEAVES), pick(LEAVES), target.get(path), 'dir:'])),
    );
  });
  const links = seed % 5 === 0 ? addLink(seed, { head, target, index, disk }) : undefined;
  const { rules, nested } = pick(RULES);
  const dirs = [...disk].flatMap(([path, leaf]) => {
    const parts = path.split('/');
    const parents = parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
    return leaf === 'dir:' ? [...parents, path] : parents;
  });
  if (nested && dirs.includes('a')) put(disk, 'a/.gitignore', `100644:${nested}`);
  const cwd = random() < 0.25 && dirs.length > 0 ? pick(dirs) : '';
  const command = pick(COMMANDS).replace('<path>', spot().replace(' ', '?'));
  return { seed, command, cwd, rules, head, target, index, disk, links };
}
type State = ReturnType<typeof generate>;

const oidOf = (text: string): string =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest('hex');
const split = (leaf: Leaf): [mode: string, text: string] => {
  const at = leaf.indexOf(':');
  return [leaf.slice(0, at), leaf.slice(at + 1)];
};
const data = (text: string): string => `data ${Buffer.byteLength(text)}\n${text}\n`;

function write(at: string, leaf: Leaf): void {
  const [mode, text] = split(leaf);
  mkdirSync(mode === 'dir' ? at : join(at, '..'), { recursive: true });
  if (mode === 'dir') return;
  if (mode === '120000') symlinkSync(text, at);
  else {
    writeFileSync(at, text);
    chmodSync(at, mode === '100755' ? 0o755 : 0o644);
  }
}
function holdsLeaf(at: string, leaf: Leaf): boolean {
  const stat = lstatSync(at, { throwIfNoEntry: false });
  if (!stat || stat.isDirectory()) return stat !== undefined && leaf === 'dir:';
  if (stat.isSymbolicLink()) return leaf === `120000:${readlinkSync(at)}`;
  return leaf === leafOf(stat.mode, readFileSync(at, 'utf8'));
}
/** The index has seen its files, as after a commit; then only the moved ones are left on the disk. */
function moveTracked(
  dir: string,
  { index, disk }: State,
  links: NonNullable<State['links']>,
): void {
  const old = 1_600_000_000;
  for (const [path, leaf] of index) {
    write(join(dir, path), leaf === LINK ? 'dir:' : leaf);
    if (leaf !== LINK && !leaf.startsWith('120000')) utimesSync(join(dir, path), old, old);
  }
  must(dir, ['update-index', '-q', '--refresh']);
  if (links.moved) {
    rmSync(join(dir, 'm'), { recursive: true, force: true });
    renameSync(join(dir, links.place), join(dir, 'm'));
    for (const path of index.keys()) {
      const at = `m${path.slice(links.place.length)}`;
      if (under(path, links.place) && !disk.has(at)) rmSync(join(dir, at), { recursive: true });
    }
  }
  for (const name of readdirSync(dir)) {
    if (name !== '.git' && name !== 'm') rmSync(join(dir, name), { recursive: true });
  }
}

function build(dir: string, state: State): void {
  const { head, target, index, disk, rules, links } = state;
  cpSync(empty, dir, { recursive: true });
  const commit = (ref: string, tree: Tree): string =>
    `commit refs/heads/${ref}\ncommitter T <t@e> 1600000000 +0000\n${data(ref)}deleteall\n${[
      ...tree,
    ]
      .map(([path, leaf]) => {
        const [mode, text] = split(leaf);
        if (leaf === LINK) return `M ${mode} ${text} ${path}\n`;
        return `M ${mode} inline ${path}\n${data(text)}`;
      })
      .join('')}\n`;
  const staged = [...index.values()].filter((leaf) => leaf !== LINK);
  const blobs = [...LEAVES, ...staged].map((leaf) => `blob\n${data(split(leaf)[1])}`).join('');
  const refs = 'reset refs/heads/n\nfrom refs/heads/main\n\n';
  must(
    dir,
    ['fast-import', '--quiet', '--force'],
    blobs + commit('main', head) + commit('other', target) + refs,
  );
  const entries = [...index].map(([path, leaf]) => {
    const [mode, text] = split(leaf);
    return `${mode} ${leaf === LINK ? text : oidOf(text)}\t${path}\n`;
  });
  if (entries.length > 0) must(dir, ['update-index', '--index-info'], entries.join(''));
  else must(dir, ['read-tree', '--empty']);
  if (links) moveTracked(dir, state, links);
  for (const [path, leaf] of disk) {
    const at = join(dir, path);
    if (links?.moved && path.startsWith('m/') && holdsLeaf(at, leaf)) continue;
    rmSync(at, { recursive: true, force: true });
    write(at, leaf);
  }
  writeFileSync(join(dir, '.git/info/exclude'), rules);
}

function load(from: string, to: string): void {
  const fs = syncMirror();
  fs.mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const [host, guest] = [join(from, name), `${to}/${name}`];
    const stat = lstatSync(host);
    if (stat.isSymbolicLink()) fs.symlinkSync(readlinkSync(host), guest);
    else if (stat.isDirectory()) load(host, guest);
    else {
      fs.writeFileSync(guest, readFileSync(host));
      fs.chmodSync(guest, stat.mode & 0o777);
    }
  }
}

interface Seen {
  /** Without directories: git keeps or removes an empty one by the order of names. */
  files: string[];
  index: string[];
  head: string;
  refs: string[];
}
const leafOf = (mode: number, text: string): string =>
  `${mode & 0o100 ? '100755' : '100644'}:${text}`;
function seenByHost(dir: string): Seen {
  const files: string[] = [];
  const walk = (at: string): void => {
    for (const name of readdirSync(join(dir, at))) {
      const path = at ? `${at}/${name}` : name;
      if (path === '.git') continue;
      const stat = lstatSync(join(dir, path));
      if (stat.isSymbolicLink()) files.push(`${path} 120000:${readlinkSync(join(dir, path))}`);
      else if (stat.isDirectory()) walk(path);
      else files.push(`${path} ${leafOf(stat.mode, readFileSync(join(dir, path), 'utf8'))}`);
    }
  };
  walk('');
  const refs = ['main', 'n', 'new', 'other'].map((name) => {
    const at = join(dir, '.git/refs/heads', name);
    return `${name} ${existsSync(at) ? readFileSync(at, 'utf8').trim() : '-'}`;
  });
  return {
    files: files.sort(),
    index: must(dir, ['ls-files', '-sz']).split('\0').filter(Boolean),
    head: readFileSync(join(dir, '.git/HEAD'), 'utf8').trim(),
    refs,
  };
}
function seenByGuest(dir: string): Seen {
  const fs = syncMirror();
  const text = (path: string) => new TextDecoder().decode(fs.readFileBytesSync(path));
  const files: string[] = [];
  const walk = (at: string): void => {
    for (const { name, isSymbolicLink } of fs.readdirSync(at ? `/r/${at}` : '/r')) {
      const path = at ? `${at}/${name}` : name;
      if (path === '.git') continue;
      const stat = fs.lstatSync(`/r/${path}`);
      if (isSymbolicLink) files.push(`${path} 120000:${fs.readlinkSync(`/r/${path}`)}`);
      else if (stat.isDirectory) walk(path);
      else files.push(`${path} ${leafOf(stat.mode ?? 0o644, text(`/r/${path}`))}`);
    }
  };
  walk('');
  const refs = ['main', 'n', 'new', 'other'].map((name) => {
    const at = `/r/.git/refs/heads/${name}`;
    return `${name} ${fs.existsSync(at) ? text(at).trim() : '-'}`;
  });
  // git reads rifty's index.
  const copy = join(dir, 'guest-index');
  writeFileSync(copy, fs.readFileBytesSync('/r/.git/index'));
  const index = must(join(dir, 'host'), ['ls-files', '-sz'], undefined, { GIT_INDEX_FILE: copy });
  return {
    files: files.sort(),
    index: index.split('\0').filter(Boolean),
    head: text('/r/.git/HEAD').trim(),
    refs,
  };
}

/** The caller stands in a directory whose place, or the place of one above it, goes to a file. */
function callerInTheWay({ cwd, target }: State): boolean {
  return [...target.keys()].some((path) => cwd === path || under(cwd, path));
}

/** Staged work of neither commit in a directory the target has as a file, or the reverse. */
function gitMayDrop({ head, target, index }: State): boolean {
  return [...index].some(
    ([path, leaf]) =>
      head.get(path) !== leaf &&
      target.get(path) !== leaf &&
      [...target.keys(), ...head.keys()].some((name) => under(path, name)),
  );
}

/**
 * The target's directory is staged where HEAD has a file, and changed on the disk: depending on the
 * names beside it git refuses, goes on, or also brings back a file deleted there.
 */
function changedInNewDirectory({ head, target, index, disk }: State): boolean {
  return [...index].some(
    ([path, leaf]) =>
      target.get(path) === leaf &&
      disk.get(path) !== leaf &&
      [...head.keys()].some((name) => under(path, name)),
  );
}

/** Something git's ignore rules cover stands where one of the commits has something. */
function ignoredInTheWay(state: State): boolean {
  const { head, target, disk } = state;
  const names = [...head.keys(), ...target.keys()];
  const found = [...disk].filter(([path]) =>
    names.some((name) => name === path || under(name, path) || under(path, name)),
  );
  if (found.length === 0) return false;
  const dir = join(root, `i${state.seed}`);
  build(dir, state);
  const input = found.map(([path]) => `${path}\0`).join('');
  const covered = git(dir, ['check-ignore', '--no-index', '--stdin', '-z'], input).stdout;
  rmSync(dir, { recursive: true, force: true });
  return covered !== '';
}

/** Where the link leads a path of the directory it replaced. */
function behindLink({ disk, links }: State, path: string): string {
  const { place } = links as NonNullable<State['links']>;
  const to = split(disk.get(place) ?? 'dir:')[1].replace('../', '');
  return `${to === '.' ? '' : `${to}/`}${path.slice(place.length + 1)}`;
}
/** A link stands where a tracked directory was and gives one of its files. */
function linkGives(state: State): boolean {
  const { disk, index, links } = state;
  if (!links) return false;
  return [...index].some(([path, leaf]) => {
    const at = behindLink(state, path);
    if (!under(path, links.place)) return false;
    if (leaf !== LINK) return disk.get(at) === leaf;
    return disk.get(at) === 'dir:' || [...disk.keys()].some((name) => under(name, at));
  });
}
/** `-f` leaves such a link; git leaves it only if the file is the one its index remembers. */
function linkKept(state: State, before: Seen, guest: Seen, real: Seen): boolean {
  const { disk, index, links, target } = state;
  if (!links) return false;
  const link = `${links.place} ${disk.get(links.place)}`;
  // Where another file replaces the link, git leaves those it gave missing; rifty writes them.
  const more = guest.files.filter((entry) => !real.files.includes(entry));
  const due = [...target].map(([path, leaf]) => `${path} ${leaf}`);
  // git also leaves a link to files the target deletes or changes: its files are then not the target's.
  const stale = [...index].some(([path, leaf]) => {
    const at = behindLink(state, path);
    return target.has(path) && under(path, links.place) && index.has(at) && target.get(at) !== leaf;
  });
  const left = real.files.filter(
    (entry) => !stale || guest.files.includes(entry) || entry !== link,
  );
  const files = [...left, ...more].sort();
  const written =
    more.every((entry) => under(entry, links.place) && due.includes(entry)) &&
    (guest.files.includes(link) ||
      [...target].every(
        ([path, leaf], i) =>
          !under(path, links.place) || leaf === LINK || guest.files.includes(due[i] as string),
      ));
  if (written && JSON.stringify({ ...real, files }) === JSON.stringify(guest)) return true;
  if (!before.files.includes(link) || !guest.files.includes(link)) return false;
  const rest = ({ files }: Seen) =>
    files.filter((entry) => entry !== link && !entry.startsWith(`${links.place}/`));
  const given = [...target].every(
    ([path, leaf]) =>
      !under(path, links.place) ||
      leaf === LINK ||
      guest.files.includes(`${behindLink(state, path)} ${leaf}`),
  );
  if (!given) return false;
  const [mine, git] = [guest, real].map((seen) => ({ ...seen, files: rest(seen) }));
  return JSON.stringify(mine) === JSON.stringify(git);
}

async function run(state: State): Promise<string | undefined> {
  const dir = join(root, `s${state.seed}`);
  const host = join(dir, 'host');
  build(host, state);
  installMemoryFs();
  try {
    load(host, '/r');
    const before = seenByHost(host);
    const shell = new Shell({ cwd: join('/r', state.cwd), env: {} });
    const rifty = await shell.run(`git ${state.command}`);
    const native = git(join(host, state.cwd), state.command.split(' '));
    const [guest, real] = [seenByGuest(dir), seenByHost(host)];
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    if (native.status === rifty.exitCode && same(guest, real)) return;
    const refused = rifty.exitCode !== 0 && same(guest, before);
    const onSubmodule = [...state.index].some(([path, leaf]) => {
      const behind = state.links && under(path, state.links.place);
      const there = state.disk.get(behind ? behindLink(state, path) : path);
      return leaf === LINK && there !== undefined && there !== 'dir:';
    });
    const force = state.command.includes('-f');
    if (linkGives(state)) {
      if (refused && !force) return;
      if (rifty.exitCode === native.status && force && linkKept(state, before, guest, real)) return;
    }
    if (refused && callerInTheWay(state)) return;
    if (refused && !force) {
      if (onSubmodule || changedInNewDirectory(state) || ignoredInTheWay(state)) return;
    }
    if (changedInNewDirectory(state) && !force && rifty.exitCode === native.status) {
      const back = real.files.filter((entry) => !guest.files.includes(entry));
      const deleted = back.every((entry) => !before.files.includes(entry));
      if (deleted && same({ ...guest, files: [...guest.files, ...back].sort() }, real)) return;
    }
    if (gitMayDrop(state) && !force) {
      if (refused) return;
      // Kept: everything git has is there, and only staged files of the user besides.
      const more = guest.index.filter((entry) => !real.index.includes(entry));
      const kept = more.every((entry) => before.index.includes(entry));
      const files = real.files.every((entry) => guest.files.includes(entry));
      const dropped = real.index.some(
        (entry) => before.index.includes(entry) && !guest.index.includes(entry),
      );
      if (rifty.exitCode === native.status && kept && !dropped && files && guest.head === real.head)
        return;
    }
    const tree = (at: Tree) => [...at].map((entry) => entry.join(' ')).join(', ');
    const { head, target, index, disk, rules, command, cwd, seed } = state;
    return JSON.stringify(
      {
        seed,
        command,
        cwd,
        rules,
        head: tree(head),
        target: tree(target),
        index: tree(index),
        disk: tree(disk),
        git: { code: native.status, err: native.stderr, ...real },
        rifty: { code: rifty.exitCode, err: rifty.stderr, ...guest },
      },
      null,
      1,
    );
  } finally {
    resetSyncMirror();
    rmSync(dir, { recursive: true, force: true });
  }
}

it(`${STATES} generated states end as git ends them, or lose nothing`, async () => {
  const red: string[] = [];
  for (let seed = FIRST; seed < FIRST + STATES; seed++) {
    const difference = await run(generate(seed));
    if (difference) red.push(difference);
  }
  if (process.env.SWITCH_OUT) writeFileSync(process.env.SWITCH_OUT, red.join('\n===\n'));
  expect(red.slice(0, 3).join('\n'), `${red.length} of ${STATES} states differ`).toBe('');
}, 300_000);

// Losses beyond the default range: `-f` from a directory the index has as a submodule or a file,
// `[!k]` and `!e/` in the ignore rules, a file where a submodule goes away.
it.each([100302, 200239, 200162, 200214, 300354])('generated state %i', async (seed) => {
  expect(await run(generate(seed))).toBeUndefined();
});
