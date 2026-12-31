/**
 * The cwd cell (ADR-0019) and `process.chdir` as `chdir(2)` + `getcwd(3)`: the walk is the link view's
 * (a `..` after a link is its target's parent), and the new cwd is where it landed, physical — what
 * Node's `process.cwd()` then reads.
 */
import type { OpenFile } from '@riftydev/vfs';
import { VfsError, isAbsolute } from '@riftydev/vfs/internal';
import { fsError } from './fs-errors.ts';
import { syncMirror } from './fs-sync-mirror.ts';

/**
 * A snapshot of the active `ProcessRecord.cwd`, one per Worker as its process is. Seeded from
 * `spec.cwd` at construction; `/workspace` is the runtime VFS bootstrap's.
 */
let cwd = '/workspace';
/**
 * The directory `chdir` landed on, open (ADR-0645): moved, it is at its new name. Only a relative WASI
 * preopen opens from it ({@link cwdDirectory}); `cwd`, `node:fs` and `chdir` walk from the name (backlog
 * `runtime-js/cwd-held-directory`). None for a cwd set by name.
 */
let held: OpenFile | undefined;

/** Internal cwd accessor for sibling builtins (e.g. `fs.resolvePath`). */
export function getProcessCwd(): string {
  return cwd;
}

/**
 * Test/host helper: set the cwd by name, bypassing `chdir`'s VFS validation. Used by the parity-runner
 * so `process.cwd()` sees a stable anchor matching the Node child's `--cwd`. Not Node API.
 */
export function setProcessCwd(next: string): void {
  held?.closeSync();
  held = undefined;
  cwd = next;
}

/** The physical directory `dir` names from `cwd`; a `VfsError` when it names none. */
export function physicalDirectory(dir: string, cwd: string): string {
  if (dir === '') throw new VfsError('ENOENT', dir);
  const real = syncMirror().realpathSync(
    isAbsolute(dir) ? dir : `${cwd === '/' ? '' : cwd}/${dir}`,
  );
  if (!syncMirror().statSync(real).isDirectory) throw new VfsError('ENOTDIR', dir);
  return real;
}

/** `process.chdir(dir)`: the cwd lands on that directory, held; Node's error (`chdir '<cwd>' -> '<dir>'`) else. */
export function chdir(dir: string): void {
  try {
    const target = physicalDirectory(dir, cwd);
    const opened = syncMirror().openFileSync(target);
    held?.closeSync();
    held = opened;
    cwd = target;
  } catch (error) {
    if (!(error instanceof VfsError)) throw error;
    throw fsError(error.code, cwd, 'chdir', dir);
  }
}

/** Where the cwd's directory is now (`getcwd(3)`): `ENOENT` once it is removed. */
export function cwdDirectory(): string {
  if (held === undefined) return cwd;
  const path = held.pathSync();
  if (path === null) throw new VfsError('ENOENT', '.');
  return path;
}
