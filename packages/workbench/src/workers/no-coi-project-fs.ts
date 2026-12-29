import type { FlushOptions, FsSync, PersistFailureReport } from '@riftydev/vfs';
import {
  VfsError,
  countMount,
  dirname,
  layeredFile,
  normalizePath,
  shownDirectory,
} from '@riftydev/vfs/internal';
import { reportHasFailure } from '../glue/install-stamp.ts';
import type { readonlyMount } from './readonly-mount.ts';

// One top-level owner namespace. In particular the receipt cannot have a guest-created parent link.
export const TWIN_CACHE_PREFIX = '/.rifty-twins+';

export interface NoCoiProjectFsPolicy {
  readonly root: string;
  readonly readonlyPaths?: readonly string[];
}

export interface NoCoiProjectFsInner extends FsSync {
  loadFixture?(files: Readonly<Record<string, string>>): void;
  flush?(options?: FlushOptions): Promise<PersistFailureReport | undefined>;
  fence?(): Promise<void>;
}

export interface NoCoiProjectFs extends NoCoiProjectFsInner {
  flush(options?: FlushOptions): Promise<PersistFailureReport | undefined>;
  loadFixture(files: Readonly<Record<string, string>>): void;
}

export interface NoCoiProjectFsController {
  readonly fs: NoCoiProjectFs;
  /** The same files for the page's own calls: never the running command's policy or effects (ADR-0418). */
  host(readonlyPaths?: readonly string[]): NoCoiProjectFs;
  mount(image: ReturnType<typeof readonlyMount>): void;
  activate(policy: NoCoiProjectFsPolicy): () => void;
  effects(): 'no' | 'yes' | 'unknown';
  assertWritable(path: string): void;
}

/** Whose calls a view carries: what it may not change, and what it changed. */
interface Scope {
  readonlyPaths: readonly string[] | null;
  applied: 'no' | 'yes' | 'unknown';
}

function absolute(path: string): string {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0')) {
    throw new TypeError('VFS path must be an absolute POSIX path');
  }
  return normalizePath(path);
}

function contains(root: string, path: string): boolean {
  return root === '/' || path === root || path.startsWith(`${root}/`);
}

/**
 * One permanent FS identity: ordinary guest and adapter writes share the active policy. Over the
 * realm's store (ADR-0596): a link is not followed here, so the realm's view hands each followed
 * path to the policy (a write through a link into a readonly path is `EROFS`).
 */
export function createNoCoiProjectFs(inner: NoCoiProjectFsInner): NoCoiProjectFsController {
  let image: ReturnType<typeof readonlyMount> | undefined;
  const source = (path: string) => image?.source(absolute(path)) ?? inner;

  function view(scope: Scope) {
    function writable(path: string, destructive = false): string {
      const normalized = absolute(path);
      image?.protect(normalized, destructive);
      if (
        normalized.startsWith(TWIN_CACHE_PREFIX) ||
        (destructive && contains(normalized, TWIN_CACHE_PREFIX)) ||
        scope.readonlyPaths?.some(
          (readonlyPath) =>
            contains(readonlyPath, normalized) ||
            (destructive && contains(normalized, readonlyPath)),
        )
      ) {
        throw new VfsError('EROFS', normalized, `EROFS: readonly project path: ${normalized}`);
      }
      return normalized;
    }

    function mutate<T>(apply: () => T, target?: string, from?: string): T {
      const recording = scope.readonlyPaths !== null;
      const prior = scope.applied;
      if (recording) scope.applied = 'unknown';
      let result: T;
      try {
        if (image && target !== undefined && target !== from) result = image.create(target, apply);
        else result = apply();
      } catch (error) {
        // A link met before any change: the realm's view retries at its target (ADR-0596).
        if (recording && error instanceof VfsError && error.code === 'ELINK') scope.applied = prior;
        throw error;
      }
      if (recording) scope.applied = 'yes';
      return result;
    }

    function fileTarget(path: string): string {
      const target = writable(path);
      if (image?.virtual(target)) throw new VfsError('EISDIR', target);
      return target;
    }

    // A metadata change may need a backing entry for the directory itself, never its parent.
    function metadata(path: string, apply: (target: string) => void): void {
      const target = writable(path);
      mutate(() => apply(target), image?.virtual(target) ? target : undefined);
    }

    const fs: NoCoiProjectFs = {
      openFileSync: (path) =>
        image?.virtual(absolute(path))
          ? shownDirectory(fs, absolute(path))
          : layeredFile(source(path).openFileSync(absolute(path)), {
              change: (at, _kind, run) => {
                writable(at);
                return mutate(run);
              },
            }),
      existsSync: (path) => source(path).existsSync(absolute(path)),
      readFileBytesSync: (path) => new Uint8Array(source(path).readFileBytesSync(absolute(path))),
      readFileRangeSync: (path, position, length) =>
        new Uint8Array(source(path).readFileRangeSync(absolute(path), position, length)),
      readdirSync: (path) =>
        (image?.readdir(absolute(path)) ?? inner.readdirSync(absolute(path))).map((entry) => ({
          ...entry,
        })),
      statSync: (path) => ({ ...source(path).statSync(absolute(path)) }),
      statSyncOrNull(path) {
        const stat = source(path).statSyncOrNull(absolute(path));
        return stat === null ? null : { ...stat };
      },
      lstatSync: (path) => ({ ...source(path).lstatSync(absolute(path)) }),
      readlinkSync: (path) => source(path).readlinkSync(absolute(path)),
      realpathSync: (path) => source(path).realpathSync(absolute(path)),
      writeFileSync(path, data, mode) {
        const target = fileTarget(path);
        const bytes = new Uint8Array(data);
        mutate(() => inner.writeFileSync(target, bytes, mode), target);
      },
      symlinkSync(linkTarget, path) {
        const target = writable(path);
        if (image?.virtual(target)) throw new VfsError('EEXIST', target);
        mutate(() => inner.symlinkSync(linkTarget, target), target);
      },
      chmodSync(path, mode) {
        metadata(path, (target) => inner.chmodSync(target, mode));
      },
      lutimesSync(path, atime, mtime) {
        metadata(path, (target) => inner.lutimesSync(target, atime, mtime));
      },
      writeFileRangeSync(path, data, position) {
        const target = fileTarget(path);
        return mutate(() => inner.writeFileRangeSync(target, data, position));
      },
      syncFile: (path) => inner.syncFile(absolute(path)),
      mkdirSync(path, options) {
        const target = writable(path);
        if (image?.virtual(target)) {
          if (options.recursive) return;
          throw new VfsError('EEXIST', target);
        }
        mutate(() => inner.mkdirSync(target, options), target);
      },
      rmSync(path, options) {
        const target = writable(path, true);
        mutate(() => inner.rmSync(target, options));
      },
      utimes(path, atime, mtime) {
        metadata(path, (target) => inner.utimes(target, atime, mtime));
      },
      copyFileSync(source, target) {
        const from = absolute(source);
        const to = fileTarget(target);
        if (image?.virtual(from)) throw new VfsError('EISDIR', from);
        mutate(
          () => {
            if (!image?.copy(from, to, true)) inner.copyFileSync(from, to);
          },
          to,
          from,
        );
      },
      cpSync(source, target, options) {
        const from = absolute(source);
        const to = writable(target, true);
        mutate(
          () => {
            if (!image?.copy(from, to, false)) inner.cpSync(from, to, options);
          },
          to,
          from,
        );
      },
      renameSync(source, target) {
        const from = writable(source, true);
        const to = writable(target, true);
        mutate(() => inner.renameSync(from, to), to, from);
      },
      loadFixture(files) {
        const entries = Object.entries(files).map(
          ([path, content]) => [fileTarget(path), content] as const,
        );
        const loadFixture = inner.loadFixture;
        mutate(() => {
          if (loadFixture !== undefined) {
            loadFixture.call(inner, Object.fromEntries(entries));
            return;
          }
          for (const [path, content] of entries) {
            inner.mkdirSync(dirname(path), { recursive: true });
            inner.writeFileSync(path, new TextEncoder().encode(content));
          }
        });
      },
      async flush(options) {
        const report = await inner.flush?.(options);
        // The private cache is downloaded again when it is lost: no program's receipt tells of it
        // (ADR-0614). The guest gate queries the full ledger.
        if (
          report?.total &&
          !reportHasFailure(report, (path) => !path.startsWith(TWIN_CACHE_PREFIX))
        )
          return { total: 0, failures: [] };
        return report;
      },
      ...(inner.fence === undefined ? {} : { fence: inner.fence.bind(inner) }),
    };

    return { fs, writable };
  }

  const command: Scope = { readonlyPaths: null, applied: 'no' };
  const { fs, writable } = view(command);
  return Object.freeze({
    fs,
    host: (readonlyPaths: readonly string[] = []) => view({ readonlyPaths, applied: 'no' }).fs,
    mount(next: ReturnType<typeof readonlyMount>) {
      image = next;
      countMount();
    },
    activate(policy: NoCoiProjectFsPolicy): () => void {
      if (command.readonlyPaths !== null)
        throw new Error('project filesystem policy is already active');
      if (typeof policy !== 'object' || policy === null || absolute(policy.root) !== policy.root) {
        throw new TypeError('project root must be a canonical absolute POSIX path');
      }
      if (policy.readonlyPaths !== undefined && !Array.isArray(policy.readonlyPaths)) {
        throw new TypeError('readonlyPaths must be an array of absolute POSIX paths');
      }
      command.readonlyPaths = Object.freeze([...(policy.readonlyPaths ?? [])].map(absolute));
      command.applied = 'no';
      let restored = false;
      return () => {
        if (restored) return;
        restored = true;
        command.readonlyPaths = null;
      };
    },
    effects: () => command.applied,
    assertWritable(path: string) {
      writable(path);
    },
  });
}
