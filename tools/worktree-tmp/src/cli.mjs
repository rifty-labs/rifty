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
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

/** @param {string} cwd @param {string[]} args @param {Record<string, string>} [env] */
const git = (cwd, args, env) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 2 ** 28,
    env: { ...process.env, ...env },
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
  if (ownerOf(folder) === undefined) symlinkSync(record, join(folder, '.owner'));
  return folder;
}

const UNFINISHED =
  'rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG'.split(' ');

/**
 * What only this linked copy holds — commits, its index, its files — as a ref: a few KB. The copy
 * is not changed. A state a commit cannot carry throws.
 */
function save(/** @type {string} */ copy, /** @type {string} */ folder) {
  const admin = git(copy, ['rev-parse', '--absolute-git-dir']);
  const unfinished = UNFINISHED.find((name) => existsSync(join(admin, name)));
  if (unfinished !== undefined) throw new Error(`${copy}: unfinished ${unfinished}`);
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
    git(copy, ['add', '-A'], env);
    const files = git(copy, ['write-tree'], env);
    if (/^160000 /m.test(git(copy, ['ls-tree', '-r', files]))) {
      throw new Error(`${copy}: a repository inside it`);
    }
    for (const tree of [staged, files]) {
      if (tree === git(copy, ['rev-parse', `${commit}^{tree}`])) continue;
      commit = git(copy, ['commit-tree', tree, '-p', commit, '-m', `Left in ${copy}`], env);
    }
  } finally {
    rmSync(index, { force: true });
  }
  if (commit === head && git(copy, ['for-each-ref', '--count=1', '--contains', head]) !== '')
    return;
  const name = `${basename(folder)}/${relative(folder, copy)}`.replace(/[^\w/-]+/g, '-');
  const ref = `refs/closed-tmp/${name}/${commit.slice(0, 12)}`;
  git(copy, ['update-ref', ref, commit]);
  console.log(`saved ${ref}`);
}

/** Everything is saved before anything is deleted; a failure leaves the folder to the next close. */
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
    const copies = git(repo, ['worktree', 'list', '--porcelain', '-z'])
      .split('\0')
      .filter((line) => line.startsWith(`worktree ${folder}${sep}`))
      .map((line) => line.slice('worktree '.length))
      .filter((copy) => existsSync(copy));
    for (const copy of copies) save(copy, folder);
    for (const copy of copies) git(repo, ['worktree', 'remove', '--force', copy]);
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    console.log(`deleted ${folder}`);
  } catch (error) {
    const why = /** @type {Error} */ (error).message;
    if (existsSync(folder)) writeFileSync(closing(folder), why);
    process.exitCode = 1;
    console.error(`kept ${folder}: ${why}`);
  }
}

function close() {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const folder = join(root, entry.name);
    const owner = entry.isDirectory() ? ownerOf(folder) : undefined;
    if (owner !== repo && !owner?.startsWith(repo + sep)) continue;
    if (owner === record || !existsSync(owner) || existsSync(closing(folder))) drop(folder);
  }
}

const [command] = process.argv.slice(2);
if (command === undefined) console.log(open());
else if (command === 'close') close();
else throw new Error(`usage: cli.mjs [close], got ${command}`);
