import type { FsStat } from './stat-metadata.ts';
/**
 * Synchronous mirror of a VFS — needed by `fs.readFileSync` and friends.
 *
 * Per ADR-0014, the sync view ({@link MemoryFsSync}) and async view
 * ({@link MemoryVfs}) bind to a shared {@link MemoryBackend} so writes through
 * one are visible through the other. {@link createMemoryFs} builds a paired
 * set; {@link installMemoryFs} registers both as the runtime mirror at once.
 *
 * OPFS in a Worker gives true sync semantics via `FileSystemSyncAccessHandle`;
 * that backend is `OpfsFsSync` (ADR-0013), installed by `opfs-storage.ts`. This module is the
 * seam for swapping implementations behind one interface and imports no OPFS code.
 *
 * Wrapper classes keep their backend private; pairing flows through
 * `createMemoryFs()` or `setSyncMirror(impl, { async })`, never by reaching
 * into an instance for a backend.
 */

import { describeMemoryTree } from './describe-tree.ts';
import { type FsSync, type OpenFile, assertReadRange, assertWriteRange } from './fs-sync.ts';
import { LinkResolvingVfs } from './links-async.ts';
import { LinkResolvingFsSync, linkStore } from './links.ts';
import { MemoryBackend } from './memory-backend.ts';
import { MemoryVfs } from './memory.ts';
import { OpenNode } from './open-file/node.ts';
import { joinPath, normalizeAbsolute } from './path.ts';
import { setStoreSpace } from './store-space.ts';
import type { Vfs, VfsDirent } from './types.ts';
import { VFS_P } from './vfs-nodes.ts';

export type { FsSync, OpenFile };

/** An entry of {@link MemoryFsSync.describe}: `LayeredFsSync.describe`'s explicit nodes, a directory naming its children. */
export type MemoryNode =
  | {
      readonly kind: 'dir';
      readonly path: string;
      readonly times: NodeTimes;
      readonly mode: number;
      readonly names: readonly string[];
    }
  | {
      readonly kind: 'file';
      readonly path: string;
      readonly times: NodeTimes;
      readonly mode: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: 'link';
      readonly path: string;
      readonly times: NodeTimes;
      readonly target: string;
    };
interface NodeTimes {
  readonly mtimeMs: number;
  readonly atimeMs: number;
  readonly ctimeMs: number;
  readonly birthtimeMs: number;
}

export class MemoryFsSync implements FsSync {
  readonly #backend: MemoryBackend;

  constructor(backend?: MemoryBackend) {
    this.#backend = backend ?? new MemoryBackend();
  }

  openFileSync(path: string): OpenFile {
    return new OpenNode(this.#backend.open(normalizeAbsolute(path)), this.#backend);
  }

  existsSync(path: string): boolean {
    return this.#backend.exists(normalizeAbsolute(path));
  }

  readFileBytesSync(path: string): Uint8Array {
    return this.#backend.readFile(normalizeAbsolute(path));
  }

  /** A copy of the range: the file's bytes stay unhanded, so a range write keeps extending them in place. */
  readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    assertReadRange(position, length);
    return this.#backend.readRange(normalizeAbsolute(path), position, length);
  }

  writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    this.#backend.writeFile(normalizeAbsolute(path), data, mode);
  }

  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    assertWriteRange(position);
    return this.#backend.writeRange(normalizeAbsolute(path), data, position);
  }

  /** Nothing persists a memory store: applied is all the durability there is. */
  syncFile(_path: string): undefined {
    return undefined;
  }

  readdirSync(path: string): readonly VfsDirent[] {
    return this.#backend.readdirEntries(normalizeAbsolute(path));
  }

  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    this.#backend.mkdir(normalizeAbsolute(path), options);
  }

  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    this.#backend.rm(normalizeAbsolute(path), options);
  }

  statSync(path: string): FsStat {
    return this.#backend.stat(normalizeAbsolute(path));
  }

  statSyncOrNull(path: string): FsStat | null {
    // One normalize, no throw: exists() gates stat() so a miss returns null
    // (ADR-0083). The wrapper's statSync normalizes twice (here + via exists);
    // this path normalizes once.
    const np = normalizeAbsolute(path);
    return this.#backend.exists(np) ? this.#backend.stat(np) : null;
  }

  lstatSync(path: string): FsStat {
    return this.#backend.lstat(normalizeAbsolute(path));
  }

  readlinkSync(path: string): string {
    return this.#backend.readlink(normalizeAbsolute(path));
  }

  symlinkSync(target: string, path: string): void {
    this.#backend.symlink(target, normalizeAbsolute(path));
  }

  chmodSync(path: string, mode: number): void {
    this.#backend.chmod(normalizeAbsolute(path), mode);
  }

  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.#backend.utimes(normalizeAbsolute(path), atimeMs, mtimeMs, false);
  }

  realpathSync(path: string): string {
    return this.#backend.realpath(normalizeAbsolute(path));
  }

  utimes(path: string, atimeMs: number, mtimeMs: number): void {
    this.#backend.utimes(normalizeAbsolute(path), atimeMs, mtimeMs);
  }

  /** Set all four times of an existing entry verbatim — a snapshot restore (ADR-0567 §6). */
  restoreStatSync(
    path: string,
    stat: {
      readonly mtimeMs: number;
      readonly atimeMs: number;
      readonly ctimeMs: number;
      readonly birthtimeMs: number;
    },
  ): void {
    this.#backend.restoreStat(normalizeAbsolute(path), stat);
  }

  copyFileSync(src: string, dst: string): void {
    this.#backend.copyFile(normalizeAbsolute(src), normalizeAbsolute(dst));
  }

  cpSync(src: string, dst: string, options: { recursive?: boolean } = {}): void {
    this.#backend.cpRecursive(
      normalizeAbsolute(src),
      normalizeAbsolute(dst),
      options.recursive ?? false,
    );
  }

  renameSync(src: string, dst: string): void {
    this.#backend.rename(normalizeAbsolute(src), normalizeAbsolute(dst));
  }

  /**
   * Every entry, `/` first, a directory before its children, siblings in code-unit order. Each is
   * reached from its parent, no path resolved: a deep tree costs its entries, not their depths.
   * `visit` must not change the tree.
   */
  describe(visit: (node: MemoryNode, depth: number) => void): void {
    describeMemoryTree(this.#backend.root, visit);
  }

  loadFixture(files: Readonly<Record<string, string>>): void {
    const enc = new TextEncoder();
    for (const [path, content] of Object.entries(files)) {
      const dir = path.slice(0, path.lastIndexOf('/')) || '/';
      this.#backend.mkdir(dir, { recursive: true });
      this.#backend.writeFile(path, enc.encode(content));
    }
  }
}

/** Construct a paired async + sync VFS sharing one in-memory backend. */
export function createMemoryFs(): { vfs: MemoryVfs; fsSync: MemoryFsSync; backend: MemoryBackend } {
  const backend = new MemoryBackend();
  return { vfs: new MemoryVfs(backend), fsSync: new MemoryFsSync(backend), backend };
}

let activeSync: FsSync & { loadFixture?(files: Readonly<Record<string, string>>): void } =
  new LinkResolvingFsSync(new MemoryFsSync());
let activeAsync: Vfs | null = null;

export function syncMirror(): FsSync & {
  loadFixture?(files: Readonly<Record<string, string>>): void;
} {
  return activeSync;
}

/**
 * Async view paired with {@link syncMirror}, used by modules needing true
 * streaming (e.g. `fs.createReadStream` over `Vfs.openReadable`). Null when no
 * paired async is installed — callers then build a one-shot adapter; normally
 * {@link installMemoryFs}/{@link setAsyncVfs} wires both surfaces at boot.
 */
export function asyncVfs(): Vfs | null {
  return activeAsync;
}

/** Install a paired set in one call (ADR-0014). */
export function installMemoryFs(): MemoryBackend {
  const { vfs, fsSync, backend } = createMemoryFs();
  setStoreSpace(null);
  setSyncMirror(fsSync, { async: vfs });
  return backend;
}

export function resetSyncMirror(): void {
  installMemoryFs();
}

/**
 * Install `impl` as the active sync mirror. The paired async surface is
 * explicit — callers wire both at the same call site rather than letting the
 * registry sniff at the implementation. Omitting `options.async` clears the
 * async surface; pass `{ async }` to install the matching async view.
 *
 * Explicit pairing is why wrappers need no public `.backend` back-channel.
 */
export function setSyncMirror(
  impl: FsSync,
  options: { async?: Vfs; modesKept?: boolean } = {},
): void {
  const { modesKept } = options;
  const links =
    impl instanceof LinkResolvingFsSync ? impl : new LinkResolvingFsSync(impl, { modesKept });
  activeSync = links;
  activeAsync = options.async ? asyncOver(options.async, links) : null;
}

const asyncOver = (vfs: Vfs, links: LinkResolvingFsSync): Vfs =>
  vfs instanceof LinkResolvingVfs ? vfs : new LinkResolvingVfs(vfs, links);

export function setAsyncVfs(vfs: Vfs): void {
  activeAsync = asyncOver(vfs, activeSync as LinkResolvingFsSync);
}

/**
 * The store under the active mirror (ADR-0596): its own members (`flush`, `describe`, …) and an
 * RPC server that must hand a link back to the caller's namespace unresolved.
 */
export function syncStore(): FsSync {
  return linkStore(activeSync);
}

const MAX_SAFE_INT = Number.MAX_SAFE_INTEGER;
/**
 * Freshly-copied whole-file buffers handed out by {@link copyOnReadFs}, tracked via load-time
 * primordial WeakSet ops so `fs.readFileSync`/`fs.readFile` can wrap an already-owned buffer
 * directly as a `Buffer` without a second whole-file allocation (ADR-0626).
 */
const ownedReadBytes = new VFS_P.WeakSet<Uint8Array>();

/** Claim (one-shot) a buffer created by {@link copyOnReadFs}; false for any borrowed store buffer. */
export function consumeOwnedReadBytes(bytes: Uint8Array): boolean {
  return VFS_P.weakSetDelete(ownedReadBytes, bytes);
}

/**
 * Untrusted-guest FsSync boundary (ADR-0626): forwards every method to `store` except
 * `readFileBytesSync`, which returns a primordial copy via `readFileRangeSync(0, MAX_SAFE_INT)` so
 * `FileNode.#data` and template `RIFTYTPL` pack buffers never leave the VFS store on any read path.
 */
export function copyOnReadFs(store: FsSync): FsSync {
  return {
    // Its reads are copies already ({@link FileNode.range}).
    openFileSync: (p) => store.openFileSync(p),
    existsSync: (p) => store.existsSync(p),
    readFileBytesSync: (p) => {
      const out = store.readFileRangeSync(p, 0, MAX_SAFE_INT);
      VFS_P.weakSetAdd(ownedReadBytes, out);
      return out;
    },
    readFileRangeSync: (p, pos, len) => store.readFileRangeSync(p, pos, len),
    writeFileSync: (p, data, mode) => store.writeFileSync(p, data, mode),
    writeFileRangeSync: (p, data, pos) => store.writeFileRangeSync(p, data, pos),
    syncFile: (p) => store.syncFile(p),
    readdirSync: (p) => store.readdirSync(p),
    mkdirSync: (p, opts) => store.mkdirSync(p, opts),
    rmSync: (p, opts) => store.rmSync(p, opts),
    statSync: (p) => store.statSync(p),
    statSyncOrNull: (p) => store.statSyncOrNull(p),
    utimes: (p, a, m) => store.utimes(p, a, m),
    copyFileSync: (s, d) => store.copyFileSync(s, d),
    cpSync: (s, d, opts) => store.cpSync(s, d, opts),
    renameSync: (s, d) => store.renameSync(s, d),
    lstatSync: (p) => store.lstatSync(p),
    readlinkSync: (p) => store.readlinkSync(p),
    symlinkSync: (t, p) => store.symlinkSync(t, p),
    chmodSync: (p, m) => store.chmodSync(p, m),
    lutimesSync: (p, a, m) => store.lutimesSync(p, a, m),
    realpathSync: (p) => store.realpathSync(p),
  };
}

export { joinPath };
