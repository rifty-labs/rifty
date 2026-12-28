#!/usr/bin/env node
// A worktree's temp folder: outside every checkout, gone with the worktree
// (docs/process/rules/temp-files.md).
//   cli.mjs         make this worktree's folder, print its path
//   cli.mjs close   delete it, and each folder whose worktree is gone
// One file, node built-ins only: T3 runs main's copy from stdin in worktrees of any age.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, sep } from 'node:path';

const xdg = process.env.XDG_CACHE_HOME ?? '';
const root = join(isAbsolute(xdg) ? xdg : join(homedir(), '.cache'), 'rifty', 'tmp');

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 2 ** 28 }).trim();

const worktree = git('.', 'rev-parse', '--show-toplevel');
const repo = git('.', 'rev-parse', '--path-format=absolute', '--git-common-dir');
const id = createHash('sha256').update(worktree).digest('hex').slice(0, 8);
// Short: socket paths under it have 108 bytes.
const own = join(root, `${basename(worktree).slice(0, 24)}-${id}`);

function open() {
  // A copy of rifty made inside a folder works in that folder.
  if (worktree.startsWith(root + sep)) return join(root, relative(root, worktree).split(sep)[0]);
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, '.owner.json'), JSON.stringify({ worktree, repo }));
  return own;
}

/** Edits and commits a linked copy alone holds, kept as a ref: a few KB, no files. */
function save(/** @type {string} */ copy, /** @type {string} */ folder) {
  let commit = git(copy, 'rev-parse', 'HEAD');
  if (git(copy, 'status', '--porcelain') !== '') {
    git(copy, 'add', '-A');
    const who = ['-c', 'user.name=worktree-tmp', '-c', 'user.email=worktree-tmp@localhost'];
    const tree = git(copy, 'write-tree');
    commit = git(copy, ...who, 'commit-tree', tree, '-p', commit, '-m', `Left in ${copy}`);
  } else if (git(copy, 'for-each-ref', '--count=1', '--contains', commit) !== '') return;
  const name = `${basename(folder)}/${relative(folder, copy)}`.replace(/[^\w/-]+/g, '-');
  const ref = `refs/closed-tmp/${name}/${commit.slice(0, 12)}`;
  git(copy, 'update-ref', ref, commit);
  console.log(`saved ${ref}`);
}

/** Any failure leaves the folder: the next close meets it again. */
function drop(/** @type {string} */ folder) {
  if (!existsSync(folder)) return;
  try {
    const copies = git(repo, 'worktree', 'list', '--porcelain', '-z')
      .split('\0')
      .filter((line) => line.startsWith(`worktree ${folder}${sep}`))
      .map((line) => line.slice('worktree '.length))
      .filter((copy) => existsSync(copy));
    for (const copy of copies) save(copy, folder);
    for (const copy of copies) git(repo, 'worktree', 'remove', '--force', '--force', copy);
    // A test killed halfway leaves directories without write permission.
    execFileSync('chmod', ['-R', 'u+rwX', folder]);
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    console.log(`deleted ${folder}`);
  } catch (error) {
    process.exitCode = 1;
    console.error(`kept ${folder}: ${/** @type {Error} */ (error).message}`);
  }
}

function orphans() {
  return (existsSync(root) ? readdirSync(root) : [])
    .map((name) => join(root, name))
    .filter((folder) => {
      const file = join(folder, '.owner.json');
      if (!existsSync(file)) return false;
      const owner = JSON.parse(readFileSync(file, 'utf8'));
      return owner.repo === repo && !existsSync(owner.worktree);
    });
}

const [command] = process.argv.slice(2);
if (command === undefined) console.log(open());
else if (command === 'close') for (const folder of [own, ...orphans()]) drop(folder);
else throw new Error(`usage: cli.mjs [close], got ${command}`);
