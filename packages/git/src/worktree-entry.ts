/**
 * One tree entry onto the worktree. A regular file over a regular file is written in place (its
 * x bit set by chmod when the entry's differs); a link entry, or a file where a link stands, is
 * unlinked first and created anew (a link is never written through): `120000` a link holding the
 * blob as target, `100755` 0o777 & ~umask, `100644` 0o666 & ~umask.
 */
import { NotImplementedError } from '@riftydev/io';
import { InTheWayError } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs, GitStat } from './fs-adapter.ts';

/** A blob in a tree or the index, with its git mode. */
export interface BlobRef {
  filepath: string;
  oid: string;
  mode: number;
}

const decoder = new TextDecoder();

async function writeWorktreeEntry(
  fs: GitFs['promises'],
  path: string,
  mode: number,
  blob: Uint8Array,
): Promise<void> {
  if (mode !== 0o120000 && mode !== 0o100755 && mode !== 0o100644) {
    throw new NotImplementedError('git.worktree.mode', `${mode.toString(8)} ${path}`);
  }
  const existing = await fs.lstat(path).catch(absentOnProbe);
  const link = existing !== false && existing.isSymbolicLink();
  if (mode === 0o120000) {
    if (existing !== false && !existing.isDirectory()) await fs.unlink(path);
    await fs.symlink(decoder.decode(blob), path);
    return;
  }
  const exec = mode === 0o100755;
  if (link) await fs.unlink(path);
  if (existing === false || link) {
    await fs.writeFile(path, blob, { mode: exec ? 0o777 : 0o666 });
    return;
  }
  await fs.writeFile(path, blob);
  // Default umask 0o022 (adapter's create modes).
  if (Boolean(existing.mode & 0o100) !== exec) await fs.chmod(path, exec ? 0o755 : 0o644);
}

/**
 * The stat of an entry just written; none if somebody else's content is there: another worker's
 * write gets in between any two calls. The stat comes first, so a later write differs from it.
 */
export async function statOfWritten(
  fs: GitFs['promises'],
  path: string,
  blob: Uint8Array,
): Promise<GitStat | false> {
  const stat = await fs.lstat(path).catch(absentOnProbe);
  if (stat === false || stat.isDirectory()) return false;
  if (stat.isSymbolicLink()) {
    const target = await fs.readlink(path).catch(absentOnProbe);
    return target === decoder.decode(blob) && stat;
  }
  const content = await fs.readFile(path).catch(absentOnProbe);
  if (!(content instanceof Uint8Array) || content.length !== blob.length) return false;
  return content.every((byte, at) => byte === blob[at]) && stat;
}

type Io = GitFs['promises'];
type Abs = (path: string) => string;

/** `a/b/c`: `a`, `a/b`. */
export const parentsOf = (path: string): string[] =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, i, parts) => parts.slice(0, i + 1).join('/'));

/** What stands at `path`; `above` is the file or link in the place of a directory over it. */
export async function entryAt(io: Io, abs: Abs, path: string) {
  const lstat = (at: string) => io.lstat(abs(at)).catch(absentOnProbe);
  for (const parent of parentsOf(path)) {
    const stat = await lstat(parent);
    if (!stat) return { stat };
    if (!stat.isDirectory()) return { above: parent, stat: false as const };
  }
  return { stat: await lstat(path) };
}

/** Deletes the file or link at `path`: nothing behind a link, no directory. */
export async function removeFile(io: Io, abs: Abs, path: string): Promise<void> {
  // Asked right before: another worker may have put a link above it since the command began.
  const { stat } = await entryAt(io, abs, path);
  if (stat && !stat.isDirectory()) await io.unlink(abs(path));
}

/**
 * What stands at `path` once the command has made room above it. A link there by now is another
 * worker's: the command stops, as git does.
 */
async function standing(io: Io, abs: Abs, path: string): Promise<GitStat | false> {
  const { above, stat } = await entryAt(io, abs, path);
  if (above !== undefined) throw new Error(`cannot lstat '${path}': Not a directory`);
  return stat;
}

/** Deletes the directory at `path` with all in it. */
async function removeTree(io: Io, abs: Abs, path: string): Promise<void> {
  const stat = await standing(io, abs, path);
  if (!stat) return;
  if (!stat.isDirectory()) return io.unlink(abs(path));
  for (const name of await io.readdir(abs(path))) await removeTree(io, abs, `${path}/${name}`);
  if (await standing(io, abs, path)) await io.rmdir(abs(path));
}

/** Deletes files, `directories` that are empty, and what that empties, short of `cwd`. */
export async function removeEntries(
  io: Io,
  abs: Abs,
  paths: Iterable<string>,
  { cwd, directories = [] }: { cwd?: string | undefined; directories?: readonly string[] } = {},
): Promise<void> {
  for (const path of paths) await removeFile(io, abs, path);
  const emptied = new Set([...directories, ...[...paths, ...directories].flatMap(parentsOf)]);
  for (const path of [...emptied].sort((a, b) => b.length - a.length)) {
    if (path === cwd) continue;
    const { stat } = await entryAt(io, abs, path);
    if (!stat || !stat.isDirectory()) continue;
    if ((await io.readdir(abs(path))).length === 0) await io.rmdir(abs(path));
  }
}

/** The stat of no file: status compares the content. */
export const NO_FILE = {
  ctimeSeconds: 0,
  ctimeNanoseconds: 0,
  mtimeSeconds: 0,
  mtimeNanoseconds: 0,
  dev: 0,
  ino: 0,
  uid: 0,
  gid: 0,
  size: 0,
};

export const GITLINK = 0o160000;

/** Files and links in the place of a directory over `entries`. */
export async function above(io: Io, abs: Abs, entries: readonly BlobRef[]): Promise<string[]> {
  const found = new Set<string>();
  for (const { filepath } of entries) {
    const at = await entryAt(io, abs, filepath);
    if (at.above !== undefined) found.add(at.above);
  }
  return [...found];
}

/** The file at `path`, or the first below it. A failed read is an error, never «none». */
export async function fileIn(io: Io, abs: Abs, path: string): Promise<string | undefined> {
  const stat = await io.lstat(abs(path)).catch(absentOnProbe);
  if (!stat) return undefined;
  if (!stat.isDirectory()) return path;
  for (const name of await io.readdir(abs(path))) {
    const file = await fileIn(io, abs, `${path}/${name}`);
    if (file !== undefined) return file;
  }
  return undefined;
}

/** Refuses what {@link placeEntry} would delete of nobody's: all but the entry's own place. */
export async function assertInPlace(io: Io, abs: Abs, entries: readonly BlobRef[]): Promise<void> {
  for (const { filepath, mode } of entries) {
    const { above, stat } = await entryAt(io, abs, filepath);
    if (above !== undefined) throw new InTheWayError(filepath, above);
    if (!stat || mode === GITLINK || !stat.isDirectory()) continue;
    const file = await fileIn(io, abs, filepath);
    if (file !== undefined) throw new InTheWayError(filepath, file);
  }
}

/**
 * The entry takes its place whatever stands there, as in git's checkout: a file or link above it
 * goes (it is never written through), a directory goes with what is in it. Answers its
 * {@link statOfWritten}.
 */
export async function placeEntry(
  io: Io,
  abs: Abs,
  path: string,
  mode: number,
  blob: Uint8Array | undefined,
): Promise<GitStat | false> {
  const { above, stat } = await entryAt(io, abs, path);
  if (above !== undefined) await io.unlink(abs(above));
  if (!stat) {
    for (const parent of parentsOf(path)) {
      if (!(await standing(io, abs, parent))) await io.mkdir(abs(parent));
    }
  }
  const replaced = mode !== GITLINK && stat !== false && stat.isDirectory();
  if (replaced) await removeTree(io, abs, path);
  if (!stat || replaced) await standing(io, abs, path);
  if (mode === GITLINK) {
    if (stat && !stat.isDirectory()) await io.unlink(abs(path));
    if (!stat || !stat.isDirectory()) await io.mkdir(abs(path));
    return io.lstat(abs(path));
  }
  await writeWorktreeEntry(io, abs(path), mode, blob as Uint8Array);
  return statOfWritten(io, abs(path), blob as Uint8Array);
}
