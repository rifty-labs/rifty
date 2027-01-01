/**
 * Helpers shared by per-command builtin modules: path resolution + reusable
 * Text{En,De}coder instances. Kept allocation-free across commands.
 */

import type { FsStat, FsSync, VfsMutationGuard, VfsMutationIntent } from '@riftydev/vfs';
import { VfsError, guardVfsMutations, isAbsolute, syncMirror } from '@riftydev/vfs/internal';
import { type LinkResolvingFsSync, askedPath, linkView, walkPath } from '@riftydev/vfs/internal';
import type { CommandContext, StdinReader } from '../types.ts';

/**
 * A command's instance-local namespace, preserving direct builtin callers. Always a view that
 * follows links (ADR-0596): an injected raw store would answer `ELINK`.
 */
export function commandFileSystem(ctx: Pick<CommandContext, 'fileSystem'>): LinkResolvingFsSync {
  return linkView(ctx.fileSystem ?? syncMirror());
}

/** Linux default umask: the shell's commands create as a login shell does. */
export const SHELL_UMASK = 0o022;

/**
 * Absolutize `p` against `cwd` (no-op if already absolute) for the namespace to walk: a `..` after a
 * name stays for the link view to take physically, as Linux does (`cat link/../f`, ADR-0596). The
 * empty operand names nothing (path_resolution(7), as vfs `askedPath`): `ENOENT`, never the cwd.
 */
export function resolve(cwd: string, p: string): string {
  if (p === '') throw new VfsError('ENOENT', p);
  return walkPath(isAbsolute(p) ? p : `${cwd}/${p}`);
}

/**
 * {@link resolve}, or the error it refuses the operand with: for a command that declares its
 * mutations up front and reports the operand in its turn.
 */
export function operandPath(cwd: string, p: string): string | VfsError {
  try {
    return resolve(cwd, p);
  } catch (e) {
    if (e instanceof VfsError) return e;
    throw e;
  }
}

/** `guardVfsMutations`; operands that all named nothing mutate nothing: no batch to guard. */
export function guardOperands<T>(
  guard: VfsMutationGuard | undefined,
  intents: readonly VfsMutationIntent[],
  apply: () => T | Promise<T>,
): T | Promise<T> {
  return intents.length === 0 ? apply() : guardVfsMutations(guard, intents, apply);
}

/** A name where GNU prints it bare (`cat: f:`), quoted when empty (`quotef`: `cat: '':`). */
export const bareName = (name: string): string => (name === '' ? "''" : name);

/**
 * {@link resolve} for a reader: an operand ending in `/` or a final `.` asks for a directory there,
 * its final link followed (path_resolution(7): `cat f/` ENOTDIR, `cat link/` EISDIR) — kept as the
 * view's final `/.`.
 */
export function readPath(cwd: string, p: string): string {
  const at = resolve(cwd, p);
  let end = p.length;
  while (end > 0 && p[end - 1] === '/') end--;
  const name = p.slice(0, end);
  const asks = end < p.length || name === '.' || name.endsWith('/.');
  return asks && at !== '/' ? `${at}/.` : at;
}

export const enc = new TextEncoder();
export const dec = new TextDecoder();

/**
 * Drain a connected `ctx.stdin` to a single byte buffer (concatenating chunks
 * until EOF). Returns an empty buffer when no stdin is connected. Used by the
 * filter builtins (cat/grep/wc/head/tail) to read a pipe RHS or `< file`.
 * Each read copied: its source may fill the same memory at the next (B42).
 */
export async function readAllStdin(ctx: { stdin?: StdinReader }): Promise<Uint8Array> {
  if (!ctx.stdin) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const chunk = await ctx.stdin.read();
    if (chunk === null) break;
    chunks.push(new Uint8Array(chunk));
    total += chunk.length;
  }
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * An errno a path walk (`stat(2)`, `realpath(3)`) gives: reported as GNU does. Any other
 * `VfsError` (a namespace refusal with its own message) propagates, loud.
 */
export const isWalkErrno = (e: unknown): e is VfsError =>
  e instanceof VfsError && ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(e.code);

/** `lstat(2)` without following a final link; a failed walk is `null`. */
export function lstatOrNull(fs: Pick<FsSync, 'lstatSync'>, path: string): FsStat | null {
  try {
    return fs.lstatSync(path);
  } catch (error) {
    if (isWalkErrno(error)) return null;
    throw error;
  }
}

/** An entry at `path`, a final link not followed (lstat(2)); a failed walk is no entry. */
export const present = (fs: Pick<FsSync, 'lstatSync'>, path: string): boolean =>
  lstatOrNull(fs, path) !== null;

export function childName(parent: string, name: string): string {
  return parent.endsWith('/') ? parent + name : `${parent}/${name}`;
}

export function canonicalOrNull(
  fs: LinkResolvingFsSync,
  path: string,
  follow: boolean,
): string | null {
  try {
    return fs.canonical(path, follow);
  } catch (error) {
    if (isWalkErrno(error)) return null;
    throw error;
  }
}

/**
 * Anchor the implicit cwd and directory target once. Earlier operands can replace links in
 * either spelling. Explicit source components still walk the live tree on each operand.
 */
export function transferOperands(
  fs: LinkResolvingFsSync,
  cwd: string,
  operands: string[],
  command: 'cp' | 'mv',
) {
  const dest = operands[operands.length - 1] as string;
  // A stale cwd must still allow absolute operands and per-source walk errors.
  const base = operands.some((p) => p !== '' && !isAbsolute(p))
    ? (canonicalOrNull(fs, cwd, true) ?? cwd)
    : cwd;
  const target = operandPath(base, dest);
  const dir =
    typeof target === 'string' && fs.statSyncOrNull(target)?.isDirectory
      ? fs.realpathSync(target)
      : null;
  if (operands.length > 2 && dir === null) return null;
  const item = (source: string) => {
    // GNU cp copies the contents of . and .. into DIR. mv retains the final name.
    const asked = source === '' ? null : askedPath(source, base);
    const sourcePath = asked?.entry ?? new VfsError('ENOENT', source);
    const name = asked?.name;
    const leaf = command === 'cp' && name === '..' ? '.' : name;
    const targetPath = dir !== null && leaf ? resolve(dir, leaf) : (dir ?? target);
    const targetDisplay = dir !== null && leaf ? childName(dest, leaf) : dest;
    return { source, sourcePath, targetPath, targetDisplay, name };
  };
  return { base, sources: operands.slice(0, -1), item };
}

/** Run each item in order; `onError` reports item-scoped errors (rethrows all else) and continues. */
export async function runEachItem<T>(
  items: readonly T[],
  run: (item: T) => number | Promise<number>,
  onError: (error: unknown) => void,
): Promise<number> {
  let exit = 0;
  for (const item of items) {
    try {
      const result = run(item);
      if ((typeof result === 'number' ? result : await result) !== 0) exit = 1;
    } catch (error) {
      onError(error);
      exit = 1;
    }
  }
  return exit;
}

/** Report a per-operand `VfsError` (including namespace mount-guard refusals); rethrow all else. */
export const operandVfsError =
  (cmd: string, stderr: { write(s: string): void }) =>
  (error: unknown): void => {
    if (!(error instanceof VfsError)) throw error;
    stderr.write(`${cmd}: ${error.message}\n`);
  };

/** GNU compares entries for rename/link copies, referents for ordinary copies. */
export function sameEntry(
  fs: LinkResolvingFsSync,
  src: string,
  dst: string,
  st: FsStat,
  existing: FsStat | null,
  command: 'cp' | 'mv',
): boolean {
  if (!existing) return false;
  const follow = command === 'cp' && !st.isSymbolicLink;
  const target = canonicalOrNull(fs, dst, follow);
  if (target === null) return false;
  if (canonicalOrNull(fs, src, follow) === target) return true;
  // Replacing a link's own target with that link would lose the target.
  return st.isSymbolicLink === true && canonicalOrNull(fs, src, true) === target;
}

/**
 * Map a {@link VfsError} code to the GNU `strerror` text the file builtins print
 * after the operand (`cmd: path: <text>`). Single source for every command so
 * the wording can't drift (was copy-pasted per-file before).
 */
export function strerror(e: VfsError): string {
  switch (e.code) {
    case 'ENOENT':
      return 'No such file or directory';
    case 'EISDIR':
      return 'Is a directory';
    case 'ENOTDIR':
      return 'Not a directory';
    case 'EEXIST':
      return 'File exists';
    case 'ENOTEMPTY':
      return 'Directory not empty';
    case 'EINVAL':
      return 'Invalid argument';
    case 'EACCES':
    case 'EPERM':
      return 'Permission denied';
    case 'ENXIO':
      return 'No such device or address';
    case 'ELOOP':
      return 'Too many levels of symbolic links';
    default:
      return e.code;
  }
}

/** Escape every RegExp metacharacter in `s` so it matches literally. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `rwxr-xr-x` of `mode`, set-id/sticky as s/S and t/T (`ls -l`, `stat -c %A`). */
export function permString(mode: number): string {
  const triplet = (shift: number, special: number, set: string): string => {
    const bits = (mode >> shift) & 7;
    const x = (bits & 1) !== 0;
    const exec = mode & special ? (x ? set : set.toUpperCase()) : x ? 'x' : '-';
    return `${bits & 4 ? 'r' : '-'}${bits & 2 ? 'w' : '-'}${exec}`;
  };
  return triplet(6, 0o4000, 's') + triplet(3, 0o2000, 's') + triplet(0, 0o1000, 't');
}
