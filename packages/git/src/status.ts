import { NotImplementedError } from '@riftydev/io';
import { basename, joinPath, walkPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { IgnoreRules } from './ignore-rules.ts';
import { pathspecMatch } from './pathspec.ts';
import { gitdirOf, tracksFileMode } from './repo-config.ts';
import type { StatusEntry, SupportedStatusEntry } from './types.ts';
import { GITLINK, executableChanged, worktreeMode } from './worktree-entry.ts';

/** Reachable isomorphic-git `${head}${workdir}${stage}` statusMatrix states. */
export type GitStatusMatrixCode =
  | '000'
  | '003'
  | '020'
  | '022'
  | '023'
  | '100'
  | '101'
  | '103'
  | '110'
  | '111'
  | '113'
  | '120'
  | '121'
  | '122'
  | '123';

/** One real Git porcelain-v1 `XY` status row. */
export type GitPorcelainXY = '??' | 'A ' | 'AD' | 'AM' | 'D ' | ' D' | 'M ' | ' M' | 'MD' | 'MM';

const CLEAN = Object.freeze([]) as readonly GitPorcelainXY[];
const AD = Object.freeze(['AD']) as readonly GitPorcelainXY[];
const UNTRACKED = Object.freeze(['??']) as readonly GitPorcelainXY[];
const ADDED = Object.freeze(['A ']) as readonly GitPorcelainXY[];
const AM = Object.freeze(['AM']) as readonly GitPorcelainXY[];
const DELETED = Object.freeze(['D ']) as readonly GitPorcelainXY[];
const WORKTREE_DELETED = Object.freeze([' D']) as readonly GitPorcelainXY[];
const MD = Object.freeze(['MD']) as readonly GitPorcelainXY[];
const DELETED_AND_RECREATED = Object.freeze(['D ', '??']) as readonly GitPorcelainXY[];
const MODIFIED = Object.freeze(['MM']) as readonly GitPorcelainXY[];
const WORKTREE_MODIFIED = Object.freeze([' M']) as readonly GitPorcelainXY[];
const INDEX_MODIFIED = Object.freeze(['M ']) as readonly GitPorcelainXY[];

/** Narrow an untyped transport value to one real porcelain-v1 XY row. */
export function isGitPorcelainXY(code: string): code is GitPorcelainXY {
  switch (code) {
    case '??':
    case 'A ':
    case 'AD':
    case 'AM':
    case 'D ':
    case ' D':
    case 'M ':
    case ' M':
    case 'MD':
    case 'MM':
      return true;
    default:
      return false;
  }
}

/** Narrow one untyped statusMatrix result without erasing its path. */
export function isGitStatusMatrixCode(code: string): code is GitStatusMatrixCode {
  switch (code) {
    case '000':
    case '003':
    case '020':
    case '022':
    case '023':
    case '100':
    case '101':
    case '103':
    case '110':
    case '111':
    case '113':
    case '120':
    case '121':
    case '122':
    case '123':
      return true;
    default:
      return false;
  }
}

/** Validate one statusMatrix result for a strict classifier caller. */
export function inspectGitStatusMatrixCode(code: string): GitStatusMatrixCode {
  if (isGitStatusMatrixCode(code)) return code;
  throw new NotImplementedError(`git.status-matrix.${code}`);
}

/**
 * Admit a complete status result to a strict consumer before it acts.
 * Interactive callers instead handle the discriminated entries directly.
 */
export function requireSupportedStatusEntries(
  entries: readonly StatusEntry[],
): readonly SupportedStatusEntry[] {
  const supported: SupportedStatusEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'unsupported') {
      throw new NotImplementedError(`git.status-matrix.${entry.rawStatusMatrixCode}`);
    }
    supported.push(entry);
  }
  return supported;
}

/**
 * Map one statusMatrix state to its ordered real-Git porcelain rows.
 *
 * `110`/`120` deliberately return two same-path rows: staged deletion followed
 * by the independently untracked worktree recreation (ADR-0284).
 */
export function porcelainStatusLines(code: GitStatusMatrixCode): readonly GitPorcelainXY[] {
  switch (inspectGitStatusMatrixCode(code)) {
    case '000':
    case '111':
      return CLEAN;
    case '003':
      return AD;
    case '020':
      return UNTRACKED;
    case '022':
      return ADDED;
    case '023':
      return AM;
    case '100':
      return DELETED;
    case '101':
      return WORKTREE_DELETED;
    case '103':
      return MD;
    case '110':
    case '120':
      return DELETED_AND_RECREATED;
    case '113':
    case '123':
      return MODIFIED;
    case '121':
      return WORKTREE_MODIFIED;
    case '122':
      return INDEX_MODIFIED;
  }
}

/** Nothing written at or under the repo-relative `path` changes `status()`: untracked and ignored. */
export async function statusSkips(fs: GitFs, dir: string, path: string): Promise<boolean> {
  // Index paths use canonical spelling. A trailing slash alone breaks the check.
  if (path.split('/').some((part) => !part || part === '.' || part === '..')) return false;
  // A gitdir: file or link can put ignore rules outside the watched worktree.
  const gitdir = joinPath(dir, '.git');
  const metadata = await fs.promises.lstat(gitdir).catch(absentOnProbe);
  if (!metadata || !metadata.isDirectory()) return false;
  const within = (tracked: string): boolean => tracked === path || tracked.startsWith(`${path}/`);
  if ((await git.listFiles({ fs, dir })).some(within)) return false;
  if (basename(path) === '.git') return true;
  // It may be, or become, a file or a directory.
  const rules = new IgnoreRules({ fs, dir, gitdir });
  return (await rules.cover(path, false)) && (await rules.cover(path, true));
}

/** Those of the repo-relative `paths` that a rule covers, each as the file or directory it is, `d/` as `d`. */
export async function ignoredPaths(
  fs: GitFs,
  dir: string,
  paths: readonly string[],
): Promise<string[]> {
  const rules = new IgnoreRules({ fs, dir, gitdir: await gitdirOf(fs, dir) });
  const found: string[] = [];
  for (const path of paths) {
    if (path === '.' || path.split('/').includes('.git')) continue;
    const entry = await fs.promises.lstat(joinPath(dir, path)).catch(absentOnProbe);
    const name = path.replace(/\/$/, '');
    if (entry && (await rules.cover(name, entry.isDirectory()))) found.push(path);
  }
  return found;
}

function oncePerPath<T>(read: (path: string) => Promise<T>) {
  const pending = new Map<string, Promise<T>>();
  return (path: string) => {
    const key = walkPath(path);
    let result = pending.get(key);
    if (!result) {
      result = read(path);
      pending.set(key, result);
    }
    return result;
  };
}

/** `[path, head, workdir, stage]`, numbered as isomorphic-git's `statusMatrix`. */
export type StatusRow = readonly [path: string, head: number, workdir: number, stage: number];

export interface StatusScope {
  /** Repo-relative directory or file; the whole worktree without it. */
  readonly path?: string;
  /** Ignored files too: `git add -f`. */
  readonly ignored?: boolean;
  /** Only what HEAD or the index has: ignore rules are not read. */
  readonly tracked?: boolean;
}

const kind = (mode?: number) => {
  if (mode === undefined) return;
  if (mode === 0o040000) return 'tree';
  return mode === GITLINK ? 'commit' : 'blob';
};

/**
 * One read-only walk of HEAD, the worktree and the index. isomorphic-git's own reads ignore rules
 * otherwise than git ({@link IgnoreRules}), and asks them only about a path HEAD does not have, where
 * git asks about every path the index does not.
 */
export async function statusMatrix(
  fs: GitFs,
  dir: string,
  { path: scope = '.', ignored = false, tracked = false }: StatusScope = {},
): Promise<StatusRow[]> {
  const scan = readOnce(fs);
  const track = await tracksFileMode(fs, dir);
  const rules = new IgnoreRules({ fs: scan, dir, gitdir: await gitdirOf(scan, dir) });
  const submodules: string[] = [];
  return git.walk({
    fs: scan,
    dir,
    trees: [git.TREE({ ref: 'HEAD' }), git.WORKDIR({ refresh: false }), git.STAGE()],
    map: async (path, [head, disk, stage]): Promise<StatusRow | null | undefined> => {
      const within = pathspecMatch(path, scope);
      if (!within && path !== '.' && !scope.startsWith(`${path}/`)) return null;
      if (basename(path) === '.git' || (tracked && !head && !stage)) return null;
      const work = submodules.some((name) => path.startsWith(`${name}/`)) ? null : disk;
      // mode() carries the type. Only a directory in STAGE has no mode of its own.
      const [baseMode, diskMode, stagedMode] = await Promise.all([
        head?.mode(),
        work?.mode(),
        stage?.mode(),
      ]);
      const was = kind(baseMode);
      const now = kind(diskMode);
      const staged = stage ? (kind(stagedMode) ?? 'tree') : undefined;
      const untracked = now !== undefined && now !== staged && path !== '.';
      const hidden = untracked && !ignored && !tracked && (await rules.cover(path, now === 'tree'));
      if (hidden && !head && !stage) return null;
      // A submodule. Out of the index, its directory is one like any other.
      if (staged === 'commit') {
        if (was !== 'tree') return null;
        submodules.push(path);
        return;
      }
      if (!within) return;
      const file = now === 'blob' && !hidden;
      const [before, index] = [
        was === 'blob' ? await head?.oid() : undefined,
        staged === 'blob' ? await stage?.oid() : undefined,
      ];
      if (!before && !index && !file) return;
      // Nothing to compare it with: not read.
      const copy = file ? (before || index ? await work?.oid() : 'new') : undefined;
      const mode = diskMode && worktreeMode(diskMode, stagedMode, track);
      const diskCode = !copy ? 0 : copy === before && !executableChanged(mode, baseMode) ? 1 : 2;
      const indexCode = !index
        ? 0
        : index === before && !executableChanged(stagedMode, baseMode)
          ? 1
          : index === copy && !executableChanged(stagedMode, mode)
            ? 2
            : 3;
      return [path, before ? 1 : 0, diskCode, indexCode];
    },
  });
}

export interface Uncommitted {
  readonly staged: boolean;
  readonly unstaged: boolean;
}

/** Tracked changes, including submodules. */
export async function uncommitted(fs: GitFs, dir: string): Promise<Uncommitted> {
  const track = await tracksFileMode(fs, dir);
  const found = { staged: false, unstaged: false };
  await git.walk({
    fs: readOnce(fs),
    dir,
    trees: [git.TREE({ ref: 'HEAD' }), git.WORKDIR({ refresh: false }), git.STAGE()],
    map: async (_path, [head, disk, stage]) => {
      if (!head && !stage) return null;
      const [was, now, index] = await Promise.all(
        [head, disk, stage].map(async (entry) => {
          const type = await entry?.type();
          return !entry || type === 'tree' || type === undefined
            ? undefined
            : { type, mode: await entry.mode(), oid: await entry.oid() };
        }),
      );
      if (was?.mode !== index?.mode || was?.oid !== index?.oid) found.staged = true;
      if (index?.type === 'commit') return null;
      if (!index) return;
      if (!now || now.oid !== index.oid || worktreeMode(now.mode, index.mode, track) !== index.mode)
        found.unstaged = true;
      return;
    },
  });
  return found;
}

/** Each path is asked for once. Keep the original promises (including misses) above the ADR-0357 carrier. */
function readOnce(fs: GitFs): GitFs {
  const inner = fs.promises;
  const lstat = oncePerPath((path) => inner.lstat(path));
  return {
    promises: {
      ...inner,
      stat: oncePerPath((path) => inner.stat(path)),
      lstat,
      async readdir(path) {
        // GitWalkerFs types every entry and fails on a missing one. An entry deleted since the
        // listing is no entry, nor is a path socket.
        const names = await inner.readdir(path);
        const found = await Promise.all(
          names.map((name) => lstat(joinPath(path, name)).catch(absentOnProbe)),
        );
        return names.filter((_, i) => {
          const entry = found[i];
          return entry && (entry.isFile() || entry.isDirectory() || entry.isSymbolicLink());
        });
      },
    },
  };
}
