import {
  type FlushOptions,
  type FsSync,
  type PersistFailureReport,
  VfsError,
  dirname,
  normalizePath,
} from '@riftydev/vfs';
import type { npmMount } from './npm-image.ts';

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
  loadFixture(files: Readonly<Record<string, string>>): void;
}

export interface NoCoiProjectFsController {
  readonly fs: NoCoiProjectFs;
  readonly imageMounted: boolean;
  mount(image: ReturnType<typeof npmMount>): void;
  activate(policy: NoCoiProjectFsPolicy): () => void;
  effects(): 'no' | 'yes' | 'unknown';
  assertWritable(path: string): void;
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
  let image: ReturnType<typeof npmMount> | undefined;
  const source = (path: string) => image?.source(absolute(path)) ?? inner;
  let active: readonly string[] | null = null;
  let applied: 'no' | 'yes' | 'unknown' = 'no';

  function writable(path: string, destructive = false): string {
    const normalized = absolute(path);
    image?.protect(normalized, destructive);
    if (
      active?.some(
        (readonlyPath) =>
          contains(readonlyPath, normalized) || (destructive && contains(normalized, readonlyPath)),
      )
    ) {
      throw new VfsError('EROFS', normalized, `EROFS: readonly project path: ${normalized}`);
    }
    return normalized;
  }

  function mutate(apply: () => void, target?: string): void {
    const recording = active !== null;
    const prior = applied;
    if (recording) applied = 'unknown';
    try {
      if (target !== undefined) image?.materialize(target);
      apply();
    } catch (error) {
      // A link met before any change: the realm's view retries at its target (ADR-0596).
      if (recording && error instanceof VfsError && error.code === 'ELINK') applied = prior;
      throw error;
    }
    if (recording) applied = 'yes';
  }

  const fs: NoCoiProjectFs = {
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
      const target = writable(path);
      const bytes = new Uint8Array(data);
      mutate(() => inner.writeFileSync(target, bytes, mode), target);
    },
    symlinkSync(linkTarget, path) {
      const target = writable(path);
      mutate(() => inner.symlinkSync(linkTarget, target), target);
    },
    chmodSync(path, mode) {
      const target = writable(path);
      mutate(() => inner.chmodSync(target, mode), target);
    },
    lutimesSync(path, atime, mtime) {
      const target = writable(path);
      mutate(() => inner.lutimesSync(target, atime, mtime), target);
    },
    writeFileRangeSync(path, data, position) {
      const target = writable(path);
      let end = 0;
      mutate(() => {
        end = inner.writeFileRangeSync(target, data, position);
      }, target);
      return end;
    },
    syncFile: (path) => inner.syncFile(absolute(path)),
    mkdirSync(path, options) {
      const target = writable(path);
      mutate(() => inner.mkdirSync(target, options), target);
    },
    rmSync(path, options) {
      const target = writable(path, true);
      mutate(() => inner.rmSync(target, options));
    },
    utimes(path, atime, mtime) {
      const target = writable(path);
      mutate(() => inner.utimes(target, atime, mtime), target);
    },
    copyFileSync(source, target) {
      const from = absolute(source);
      const to = writable(target);
      mutate(() => {
        if (!image?.copy(from, to, true)) inner.copyFileSync(from, to);
      }, to);
    },
    cpSync(source, target, options) {
      const from = absolute(source);
      const to = writable(target, true);
      mutate(() => {
        if (!image?.copy(from, to, false)) inner.cpSync(from, to, options);
      }, to);
    },
    renameSync(source, target) {
      const from = writable(source, true);
      const to = writable(target, true);
      mutate(() => inner.renameSync(from, to), to);
    },
    loadFixture(files) {
      const entries = Object.entries(files).map(
        ([path, content]) => [writable(path), content] as const,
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
    ...(inner.flush === undefined ? {} : { flush: inner.flush.bind(inner) }),
    ...(inner.fence === undefined ? {} : { fence: inner.fence.bind(inner) }),
  };

  return Object.freeze({
    fs,
    get imageMounted() {
      return image !== undefined;
    },
    mount(next: ReturnType<typeof npmMount>) {
      image = next;
    },
    activate(policy: NoCoiProjectFsPolicy): () => void {
      if (active !== null) throw new Error('project filesystem policy is already active');
      if (typeof policy !== 'object' || policy === null || absolute(policy.root) !== policy.root) {
        throw new TypeError('project root must be a canonical absolute POSIX path');
      }
      if (policy.readonlyPaths !== undefined && !Array.isArray(policy.readonlyPaths)) {
        throw new TypeError('readonlyPaths must be an array of absolute POSIX paths');
      }
      active = Object.freeze([...(policy.readonlyPaths ?? [])].map(absolute));
      applied = 'no';
      let restored = false;
      return () => {
        if (restored) return;
        restored = true;
        active = null;
      };
    },
    effects: () => applied,
    assertWritable(path: string) {
      writable(path);
    },
  });
}
