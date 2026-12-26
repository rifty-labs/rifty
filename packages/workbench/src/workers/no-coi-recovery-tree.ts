import type {
  ToolchainActivationState,
  ToolchainRecoveryFile,
  ToolchainRecoveryLink,
  ToolchainRecoveryTimes,
} from '@riftydev/runtime-js/internal';
/**
 * The no-COI toolchain recovery image of the whole VFS (ADR-0596): files, directories, links
 * (never followed: a `.bin` link is not its target's bytes, a dir link may loop), each mode
 * that is not 0o644 / 0o755, and the times (`tsc -b` compares them).
 */
import type { FsStat, FsSync } from '@riftydev/vfs';
import { dirname } from '@riftydev/vfs/internal';

export type ToolchainRecoveryState = ToolchainActivationState;

export interface ToolchainRecoveryTree {
  readonly files: readonly ToolchainRecoveryFile[];
  readonly directories: readonly string[];
  readonly links: readonly ToolchainRecoveryLink[];
  readonly modes: Readonly<Record<string, number>>;
  readonly times: ToolchainRecoveryTimes;
}

const byPath = (left: { path: string }, right: { path: string }): number =>
  left.path.localeCompare(right.path);

export function readRecoveryTree(
  fs: Pick<FsSync, 'readdirSync' | 'lstatSync' | 'readlinkSync'>,
  readFile: (path: string) => Uint8Array,
): ToolchainRecoveryTree {
  const files: ToolchainRecoveryFile[] = [];
  const directories: string[] = [];
  const links: ToolchainRecoveryLink[] = [];
  const modes: Record<string, number> = Object.create(null);
  const times: Record<string, readonly [number, number]> = Object.create(null);
  const keepTimes = (path: string): FsStat => {
    const stat = fs.lstatSync(path);
    if (stat.mtime !== undefined) times[path] = [stat.atime ?? stat.mtime, stat.mtime];
    return stat;
  };
  const keepStat = (path: string, fallback: number): void => {
    const mode = keepTimes(path).mode ?? fallback;
    if (mode !== fallback) modes[path] = mode;
  };
  const walk = (directory: string): void => {
    for (const entry of fs.readdirSync(directory)) {
      const path = directory === '/' ? `/${entry.name}` : `${directory}/${entry.name}`;
      if (entry.isSymbolicLink === true) {
        links.push({ path, target: fs.readlinkSync(path) });
        keepTimes(path);
        continue;
      }
      if (entry.isDirectory) {
        directories.push(path);
        keepStat(path, 0o755);
        walk(path);
        continue;
      }
      keepStat(path, 0o644);
      // The worker message takes byte ownership through structured clone before the next task.
      files.push({ path, data: readFile(path) });
    }
  };
  walk('/');
  return {
    files: Object.freeze(files.sort(byPath)),
    directories: Object.freeze(directories.sort()),
    links: Object.freeze(links.sort(byPath)),
    modes: Object.freeze(modes),
    times: Object.freeze(times),
  };
}

/** After the image's files and directories: its links, then its modes. */
export function applyRecoveryLinksAndModes(
  fs: Pick<FsSync, 'mkdirSync' | 'rmSync' | 'symlinkSync' | 'chmodSync'>,
  state: Pick<ToolchainRecoveryState, 'links' | 'modes'>,
): void {
  for (const link of state.links ?? []) {
    fs.mkdirSync(dirname(link.path), { recursive: true });
    fs.rmSync(link.path, { recursive: true, force: true });
    fs.symlinkSync(link.target, link.path);
  }
  for (const [path, mode] of Object.entries(state.modes ?? {})) fs.chmodSync(path, mode);
}

/** After everything written: an entry made in a directory changes the directory's time. */
export function applyRecoveryTimes(
  fs: Pick<FsSync, 'lutimesSync'>,
  times: readonly (readonly [string, readonly [number, number]])[],
): void {
  for (const [path, [atime, mtime]] of times) fs.lutimesSync(path, atime, mtime);
}
