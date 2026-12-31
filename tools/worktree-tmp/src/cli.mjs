#!/usr/bin/env node
// A worktree's temp folder: outside every checkout, gone with the worktree
// (docs/process/rules/temp-files.md).
//   cli.mjs         make this worktree's folder, print its path
//   cli.mjs close   delete it, and each folder whose worktree is gone
// One file, node built-ins only: T3 runs main's copy from stdin in worktrees of any age.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** @param {string} cwd @param {string[]} args @param {Record<string, string>} [env] @param {string} [input] */
const git = (cwd, args, env, input) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 2 ** 28,
    env: { ...process.env, ...env },
    input,
  }).replace(/\n$/, '');

const xdg = process.env.XDG_CACHE_HOME ?? '';
const cache = join(isAbsolute(xdg) ? xdg : join(homedir(), '.cache'), 'rifty', 'tmp');
mkdirSync(cache, { recursive: true });
const root = realpathSync(cache); // as git prints the copies under it

const worktree = git('.', ['rev-parse', '--show-toplevel']);
const repo = git('.', ['rev-parse', '--path-format=absolute', '--git-common-dir']);
/** The owner: git's own record of the worktree. It outlives a move and goes with `worktree remove`. */
const record = git('.', ['rev-parse', '--absolute-git-dir']);

/** Marks: `.owner` → the record; `.closing` = never handed out again, holds why it is still here. */
const ownerOf = (/** @type {string} */ folder) => {
  try {
    return readlinkSync(join(folder, '.owner'));
  } catch {
    return undefined;
  }
};
const closing = (/** @type {string} */ folder) => join(folder, '.closing');
const lines = (/** @type {string} */ text) => text.split('\n').filter((line) => line !== '');

function open() {
  // A copy of rifty made inside a folder works in that folder.
  if (worktree.startsWith(root + sep)) return join(root, relative(root, worktree).split(sep)[0]);
  const label = basename(record === repo ? dirname(repo) : record).replace(/[^\w.-]+/g, '-');
  const id = createHash('sha256').update(record).digest('hex').slice(0, 8);
  // Short: a socket path under it has ~100 bytes.
  const name = join(root, `${label.slice(0, 24)}-${id}`);
  let folder = name;
  for (let n = 2; existsSync(closing(folder)); n++) folder = `${name}-${n}`;
  mkdirSync(folder, { recursive: true });
  try {
    symlinkSync(record, join(folder, '.owner'));
  } catch (error) {
    // Made by an earlier call, or by one running now.
    if (ownerOf(folder) !== record) throw error;
  }
  return folder;
}

/** States of a copy a commit cannot carry, by the file git keeps for each. */
const HOLDS = [
  'locked',
  'rebase-merge',
  'rebase-apply',
  'sequencer',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
];

/**
 * Every checkout in `folder` — where a `.git` is — and which are copies of this repo, by what is on the disk:
 * git's list names where a copy was made, not where `mv` or `cp -a` took it.
 */
function checkoutsIn(/** @type {string} */ folder) {
  const found = execFileSync('find', [folder, '-name', '.git', '-print0'], {
    encoding: 'utf8',
    maxBuffer: 2 ** 28,
  });
  const checkouts = found
    .split('\0')
    .filter((file) => file !== '')
    .map((file) => {
      const copy = dirname(file);
      if (!lstatSync(file).isFile()) return { copy, admin: '' };
      const to = readFileSync(file, 'utf8')
        .replace(/^gitdir: /, '')
        .trimEnd();
      const admin = resolve(copy, to);
      if (existsSync(admin)) return { copy, admin: realpathSync(admin) };
      // From where it was made: moved since, it may be a copy of this repo.
      if (!isAbsolute(to)) throw new Error(`${copy}: no repository where its .git points`);
      return { copy, admin };
    });
  const copies = checkouts.filter(({ admin }) => admin.startsWith(join(repo, 'worktrees') + sep));
  return { checkouts: checkouts.map(({ copy }) => copy), copies };
}

/** Refs that outlive the copy: the repo's, not the ones git keeps for the copy alone (`refs/worktree/*`). */
const shared = (/** @type {string[]} */ args) => git(repo, args);

/** @param {string} copy @param {string[]} paths */
function ignored(copy, paths) {
  if (paths.length === 0) return [];
  try {
    return lines(git(copy, ['check-ignore', '--stdin'], undefined, paths.join('\n')));
  } catch (error) {
    if (/** @type {{ status?: number }} */ (error).status === 1) return []; // none
    throw error;
  }
}

/**
 * What only this copy holds — commits HEAD is or was at, its index, its files — as a ref: a few KB. The copy is not
 * changed. A state a commit cannot carry throws; so does a repository inside it (`checkouts`), git sees its files only.
 */
function save(
  /** @type {{ copy: string, admin: string }} */ { copy, admin },
  folder = '',
  /** @type {string[]} */ checkouts = [],
) {
  const held = HOLDS.find((name) => existsSync(join(admin, name)));
  if (held !== undefined) throw new Error(`${copy}: ${held}`);
  const inside = checkouts
    .filter((at) => at.startsWith(copy + sep))
    .map((at) => relative(copy, at));
  const skipped = ignored(copy, inside);
  if (inside.some((at) => !skipped.includes(at)))
    throw new Error(`${copy}: a repository inside it`);
  const head = git(copy, ['rev-parse', '--verify', 'HEAD']);
  const date = git(copy, ['show', '-s', '--format=%cI', head]);
  const index = join(admin, `close-${process.pid}.index`);
  const env = {
    GIT_INDEX_FILE: index,
    // Same content → same commit: a retry adds no ref.
    ...{ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    ...{ GIT_AUTHOR_NAME: 'worktree-tmp', GIT_COMMITTER_NAME: 'worktree-tmp' },
    ...{ GIT_AUTHOR_EMAIL: 'none@localhost', GIT_COMMITTER_EMAIL: 'none@localhost' },
  };
  let commit = head;
  try {
    copyFileSync(join(admin, 'index'), index);
    const staged = git(copy, ['write-tree'], env);
    // A new index: the old one vouches for files by time and size, and may be told to skip some.
    git(copy, ['read-tree', staged], env);
    git(copy, ['-c', 'core.sparseCheckout=false', 'add', '-A'], env);
    const files = git(copy, ['write-tree'], env);
    const next = (/** @type {string} */ tree, /** @type {string[]} */ ...parents) =>
      git(
        copy,
        ['commit-tree', tree, ...parents.flatMap((id) => ['-p', id]), '-m', `Left in ${copy}`],
        env,
      );
    for (const tree of [staged, files]) {
      if (tree !== git(copy, ['rev-parse', `${commit}^{tree}`])) commit = next(tree, commit);
    }
    const was = lines(git(copy, ['log', '-g', '--format=%H', 'HEAD', '--']));
    const lost = lines(shared(['rev-list', ...was, '--not', commit, '--glob=refs/*']));
    if (lost.length > 0) {
      const tips = lines(git(copy, ['merge-base', '--independent', ...lost]));
      commit = next(files, commit, ...tips);
    }
  } finally {
    rmSync(index, { force: true });
  }
  if (shared(['for-each-ref', '--count=1', '--contains', commit]) !== '') return;
  const name = `${basename(folder)}/${relative(folder, copy)}`.replace(/[^\w/-]+/g, '-');
  const ref = `refs/closed-tmp/${name}/${commit.slice(0, 12)}`;
  git(copy, ['update-ref', ref, commit]);
  console.log(`saved ${ref}`);
}

/** Everything is saved before anything is deleted; a failure leaves the folder to a later close. */
function drop(/** @type {string} */ folder) {
  try {
    writeFileSync(closing(folder), '');
    // A test killed halfway leaves directories git cannot read and rm cannot empty.
    const locked = [
      folder,
      '-type',
      'd',
      '!',
      '-perm',
      '-u+rwx',
      '-exec',
      'chmod',
      'u+rwx',
      '{}',
      ';',
    ];
    execFileSync('find', locked);
    const { checkouts, copies } = checkoutsIn(folder);
    for (const copy of copies) save(copy, folder, checkouts);
    // Where git thinks they are, from the record (relative to it if so made); one copied from a living worktree is
    // that worktree's record.
    const places = copies
      .map(({ admin }) =>
        dirname(resolve(admin, readFileSync(join(admin, 'gitdir'), 'utf8').trimEnd())),
      )
      .filter((place) => place.startsWith(folder + sep));
    // The marks go last: without them the folder would be handed out while it is being deleted.
    for (const name of readdirSync(folder)) {
      if (name !== '.owner' && name !== '.closing') remove(join(folder, name));
    }
    for (const place of new Set(places)) git(repo, ['worktree', 'remove', '-f', '-f', place]);
    remove(folder);
    console.log(`deleted ${folder}`);
  } catch (error) {
    const why = /** @type {Error} */ (error).message;
    process.exitCode = 1;
    console.error(`kept ${folder}: ${why}`);
    try {
      writeFileSync(closing(folder), why);
    } catch {} // a full disk: the next folders may still free it
  }
}
const remove = (/** @type {string} */ path) =>
  rmSync(path, { recursive: true, force: true, maxRetries: 3 });

function close() {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const folder = join(root, entry.name);
    const owner = entry.isDirectory() ? ownerOf(folder) : undefined;
    if (owner !== repo && !owner?.startsWith(repo + sep)) continue;
    // A living worktree's kept folder waits for its own close: its thread may be back in it.
    if (owner === record || !existsSync(owner)) drop(folder);
  }
}

const [command] = process.argv.slice(2);
if (command === undefined) console.log(open());
else if (command === 'close') close();
else throw new Error(`usage: cli.mjs [close], got ${command}`);
