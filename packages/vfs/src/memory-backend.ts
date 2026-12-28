/**
 * Shared in-memory backend for both the async {@link Vfs} surface and the
 * sync {@link FsSync} surface (ADR-0014).
 *
 * The async {@link MemoryVfs} and the sync {@link MemoryFsSync} are thin
 * views over a single `MemoryBackend`; writes through either surface are
 * visible through the other. `createMemoryFs()` is the canonical factory.
 *
 * All methods on the backend are synchronous — in-memory trees have no I/O
 * to await. The async view just wraps them in `Promise.resolve()`.
 *
 * A link is a node; the backend never follows one (ADR-0596): a walk that meets a link mid-path,
 * or a following call on one, throws `ELINK` naming it — {@link LinkResolvingFsSync} follows.
 *
 * Every internal `DirNode.children` operation uses load-time primordial `Map` methods
 * (`VFS_P.map*`) so guest code replacing `Map.prototype.*` cannot leak or forge live VFS
 * nodes (ADR-0626).
 */
import { VfsError, linkAt } from './errors.ts';
import { dirnameNormalized, normalizeAbsolute, normalizePath, segments } from './path.ts';
import {
  DEFAULT_DIR_MODE,
  DEFAULT_FILE_MODE,
  LINK_MODE,
  PERMISSION_BITS,
  type StatMetadata,
  cloneStatMetadata,
  createStatMetadata,
} from './stat-metadata.ts';
import {
  DirNode,
  FileNode,
  LinkNode,
  type Node,
  VFS_P,
  type VfsDirentRecord,
  isRealUint8Array,
  place,
  readFileNodeBytes,
} from './vfs-nodes.ts';

export { DirNode, FileNode, LinkNode, type Node };

const { apply } = Reflect;
const encoder = new TextEncoder();
const textEncodeFn = TextEncoder.prototype.encode;
const utf8Encode = (s: string): Uint8Array => apply(textEncodeFn, encoder, [s]);
const cmpCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isFiniteNumber = Number.isFinite;
/** Live wall clock when sane (honors fake timers in tests), falling back to load-time primordial. */
export const safeNow = (): number => {
  try {
    const t = Date.now();
    if (typeof t === 'number' && isFiniteNumber(t)) return t;
  } catch {
    // Guest replaced Date.now with a throwing function: use load-time primordial.
  }
  return VFS_P.DateNow();
};

function assertEntryName(name: unknown): asserts name is string {
  if (
    typeof name !== 'string' ||
    name === '' ||
    name === '.' ||
    name === '..' ||
    VFS_P.strIndexOf(name, '/') !== -1
  ) {
    throw new VFS_P.TypeError('entry name must be a non-empty string without "/"');
  }
}

function makeDir(mode = DEFAULT_DIR_MODE): DirNode {
  const now = safeNow();
  return new DirNode(now, now, createStatMetadata(now), mode & PERMISSION_BITS);
}

function makeFile(data: Uint8Array, mode = DEFAULT_FILE_MODE): FileNode {
  if (!isRealUint8Array(data)) throw new VFS_P.TypeError('file data must be a Uint8Array');
  const now = safeNow();
  return new FileNode(data, now, now, createStatMetadata(now), mode & PERMISSION_BITS);
}

function makeLink(target: string): LinkNode {
  if (typeof target !== 'string') throw new VFS_P.TypeError('symlink target must be a string');
  const now = safeNow();
  return new LinkNode(target, now, now, createStatMetadata(now));
}

export interface MemoryStat {
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  size: number;
  mtime: number;
  atime: number;
  mode: number;
  metadata: StatMetadata;
  nlink: number;
}

const join = (dir: string, name: string): string => (dir === '/' ? `/${name}` : `${dir}/${name}`);

export function statOf(node: Node): MemoryStat {
  const common = {
    mtime: node.mtime,
    atime: node.atime,
    metadata: {
      ino: node.metadata.ino,
      birthtime: node.metadata.birthtime,
      ctime: node.metadata.ctime,
    },
  };
  if (node.kind === 'file') {
    return {
      isFile: true,
      isDirectory: false,
      isSymbolicLink: false,
      size: node.size,
      mode: node.mode,
      nlink: 1,
      ...common,
    };
  }
  if (node.kind === 'link') {
    return {
      isFile: false,
      isDirectory: false,
      isSymbolicLink: true,
      size: VFS_P.taByteLength(utf8Encode(node.target)),
      mode: LINK_MODE,
      nlink: 1,
      ...common,
    };
  }
  let dirs = 0;
  VFS_P.mapForEach(node.children, (child) => {
    if (child.kind === 'dir') dirs++;
  });
  return {
    isFile: false,
    isDirectory: true,
    isSymbolicLink: false,
    size: 0,
    mode: node.mode,
    nlink: 2 + dirs,
    ...common,
  };
}

/** An open node: its handle holds it, the store does not, and nothing does once it is closed. */
export interface Opened {
  node: FileNode | DirNode | undefined;
  /** Its own field from the start: assigning one it lacks would reach a guest's setter. */
  ref: WeakRef<Opened> | undefined;
}

export class MemoryBackend {
  readonly root: DirNode = makeDir();
  /** Weak: a handle dropped with no close (a stream never ended) keeps no removed file. */
  readonly #open = new VFS_P.Set<WeakRef<Opened>>();

  /** The path `node` has now; `null`: none (removed, or a directory above it was). */
  pathOf(node: Node | undefined): string | null {
    let path = '';
    for (let at = node; at !== this.root; ) {
      if (at === undefined) return null;
      const { parent, name }: Node = at;
      if (parent === undefined || VFS_P.mapGet(parent.children, name as string) !== at) return null;
      path = `/${name}${path}`;
      at = parent;
    }
    return path || '/';
  }

  /** The entry a following call at `path` acts on, open until its {@link close}. */
  open(path: string): Opened {
    const node = this.followed(path);
    if (!node) throw new VfsError('ENOENT', path);
    const opened: Opened = { node, ref: undefined };
    opened.ref = new VFS_P.WeakRef(opened);
    VFS_P.setAdd(this.#open, opened.ref);
    return opened;
  }

  close(opened: Opened): void {
    if (opened.ref) VFS_P.setDelete(this.#open, opened.ref);
    opened.ref = opened.node = undefined;
  }

  /**
   * `top` left the tree: a node open in it keeps nothing else of it (`parent`). The open nodes are
   * looked at, never the tree: a removal costs one call, whatever it removes.
   */
  #letGo(top: DirNode): void {
    const inside = new VFS_P.NullArray<Node>();
    let len = 0;
    VFS_P.setForEach(this.#open, (ref) => {
      const opened = VFS_P.weakDeref(ref);
      if (opened === undefined) VFS_P.setDelete(this.#open, ref);
      for (let at: Node | undefined = opened?.node; at !== undefined; at = at.parent)
        if (at === top) {
          inside[len++] = opened?.node as Node;
          break;
        }
    });
    // Cut after all were looked at: one is found through another.
    for (let i = 0; i < len; i++) {
      const node = inside[i] as Node;
      node.parent = undefined;
      if (node.kind !== 'dir') continue;
      VFS_P.mapClear(node.children);
      node.sortedDirents = null;
    }
  }

  /** Lenient walk: `null` for a miss or a walk through a file; a link mid-path is `ELINK`. */
  resolve(path: string): Node | null {
    return this.walk(path, null);
  }

  /**
   * Strict walk (Node parity): a non-final component that exists as a FILE is
   * `ENOTDIR`, never a silent `null`→ENOENT — open/stat/scandir/unlink through
   * a file must report ENOTDIR (parity case fs/error-shape-errno-syscall).
   * Missing components still return `null` (caller picks ENOENT vs `force`).
   * `reportPath` is the path the error names — callers resolving a PARENT pass
   * the full target so the error points at what the user asked for. A link
   * mid-path is `ELINK`; a final link is returned (the caller follows or not).
   */
  resolveStrict(path: string, reportPath: string = path): Node | null {
    return this.walk(path, reportPath);
  }

  /**
   * {@link segments} of `path` walked from the root, read off the normalized string (no array a
   * lookup): a link mid-path is `ELINK`, a missing name `null`, a file mid-path `null` or, with a
   * `reportPath` (strict), `ENOTDIR` naming it.
   */
  private walk(path: string, reportPath: string | null): Node | null {
    const normalized = normalizePath(path);
    let node: Node = this.root;
    if (normalized === '/' || normalized === '') return node;
    const end = normalized.length;
    let at = '/';
    let start = normalized[0] === '/' ? 1 : 0;
    for (;;) {
      const slash = VFS_P.strIndexOf(normalized, '/', start);
      const part = VFS_P.strSlice(normalized, start, slash === -1 ? end : slash);
      if (node.kind === 'link') throw linkAt(at);
      if (node.kind !== 'dir') {
        if (reportPath === null) return null;
        throw new VfsError('ENOTDIR', reportPath);
      }
      const next: Node | undefined = VFS_P.mapGet(node.children, part);
      if (!next) return null;
      node = next;
      if (slash === -1) return node;
      at = join(at, part);
      start = slash + 1;
    }
  }

  /** {@link resolveStrict} of a call that follows: a final link is `ELINK` too. */
  private followed(path: string, reportPath: string = path): FileNode | DirNode | null {
    const node = this.resolveStrict(path, reportPath);
    if (node?.kind === 'link') throw linkAt(normalizeAbsolute(path));
    return node;
  }

  /** The parent directory of a normalized non-root path and its final name. */
  private parentOf(normalized: string, reportPath: string): { dir: DirNode; name: string } {
    const parent = dirnameNormalized(normalized);
    const parentNode = this.resolveStrict(parent, reportPath);
    if (parentNode?.kind === 'link') throw linkAt(parent);
    if (!parentNode) throw new VfsError('ENOENT', reportPath);
    if (parentNode.kind !== 'dir') throw new VfsError('ENOTDIR', reportPath);
    const name = VFS_P.strSlice(normalized, parent === '/' ? 1 : parent.length + 1);
    if (name === '') throw new VfsError('EINVAL', reportPath);
    assertEntryName(name);
    return { dir: parentNode, name };
  }

  private probe(path: string): FileNode | DirNode | null {
    const node = this.resolve(path);
    if (node?.kind === 'link') throw linkAt(normalizeAbsolute(path));
    return node;
  }

  exists(path: string): boolean {
    return this.probe(path) !== null;
  }

  statOrNull(path: string): MemoryStat | null {
    const node = this.probe(path);
    return node === null ? null : statOf(node);
  }

  readFile(path: string): Uint8Array {
    const node = this.followed(path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'file') throw new VfsError('EISDIR', path);
    return node.data;
  }

  writeFile(path: string, data: Uint8Array | string, mode?: number): void {
    const normalized = normalizeAbsolute(path);
    // Errors name the TARGET path, not the parent (Node parity: `open 'a/b/c'`).
    const { dir: parentNode, name } = this.parentOf(normalized, path);
    const bytes = typeof data === 'string' ? utf8Encode(data) : data;
    const existing = VFS_P.mapGet(parentNode.children, name);
    if (existing?.kind === 'link') throw linkAt(normalized);
    if (existing && existing.kind === 'dir') throw new VfsError('EISDIR', path);
    // The same file, its mode kept (open(2) applies `mode` only on create): an open one sees the write.
    if (existing) existing.replace(bytes, safeNow());
    else {
      place(parentNode, name, makeFile(bytes, mode));
      parentNode.mtime = safeNow();
    }
  }

  /** ADR-0576 §2: an existing file only (`ENOENT`/`EISDIR`/`ENOTDIR`), never truncated. */
  writeRange(path: string, data: Uint8Array, position: number | null): number {
    const node = this.followed(path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'file') throw new VfsError('EISDIR', path);
    return node.write(data, position, safeNow());
  }

  /** {@link FileNode.range} of an existing file. */
  readRange(path: string, position: number, length: number): Uint8Array {
    const node = this.followed(path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'file') throw new VfsError('EISDIR', path);
    return node.range(position, length);
  }

  readdir(path: string): readonly string[] {
    // Names from the same memoised sorted dirent list (perf audit 2026-06-05) —
    // identical order to the prior `[...keys()].sort()`.
    const entries = this.readdirEntries(path);
    const out = new VFS_P.Array<string>(entries.length);
    for (let i = 0; i < entries.length; i++) out[i] = (entries[i] as VfsDirentRecord).name;
    return out;
  }

  readdirEntries(path: string): readonly VfsDirentRecord[] {
    const node = this.followed(path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'dir') throw new VfsError('ENOTDIR', path);
    if (node.sortedDirents !== null) return node.sortedDirents;
    const names = new VFS_P.NullArray<string>();
    let len = 0;
    VFS_P.mapForEach(node.children, (_child, name) => {
      names[len++] = name;
    });
    VFS_P.arraySort(names, cmpCodeUnits);
    const out = new VFS_P.Array<VfsDirentRecord>(len);
    for (let i = 0; i < len; i++) {
      const name = names[i] as string;
      const child = VFS_P.mapGet(node.children, name) as Node;
      out[i] = {
        name,
        isFile: child.kind === 'file',
        isDirectory: child.kind === 'dir',
        isSymbolicLink: child.kind === 'link',
      };
    }
    const frozen = VFS_P.ObjectFreeze(out);
    node.sortedDirents = frozen;
    return frozen;
  }

  mkdir(path: string, options: { recursive?: boolean; mode?: number } = {}): void {
    const recursive = options.recursive ?? false;
    const parts = segments(path);
    if (parts.length === 0) {
      if (!recursive) throw new VfsError('EEXIST', path);
      return;
    }
    let node: Node = this.root;
    let at = '/';
    for (let i = 0; i < parts.length; i++) {
      if (node.kind === 'link') throw linkAt(at);
      // Full target path in the error (Node parity: `mkdir 'plain.txt/sub'`).
      if (node.kind !== 'dir') throw new VfsError('ENOTDIR', path);
      const part = parts[i];
      if (part === undefined) continue;
      assertEntryName(part);
      const next: Node | undefined = VFS_P.mapGet(node.children, part);
      const last = i === parts.length - 1;
      if (!next) {
        if (!recursive && !last) {
          // Missing parent still names the TARGET (same rule as ENOTDIR above).
          throw new VfsError('ENOENT', path);
        }
        const newDir = makeDir(options.mode);
        place(node, part, newDir);
        node.mtime = safeNow();
        node = newDir;
        at = join(at, part);
        continue;
      }
      if (last) {
        // mkdir(2) on an existing name is EEXIST, a link included; `-p` follows a final link.
        if (next.kind === 'link' && recursive) throw linkAt(join(at, part));
        if (next.kind !== 'dir') throw new VfsError('EEXIST', path);
        if (!recursive) throw new VfsError('EEXIST', path);
      } else if (next.kind === 'file') {
        throw new VfsError('ENOTDIR', path);
      }
      node = next;
      at = join(at, part);
    }
  }

  rm(path: string, options: { recursive?: boolean; force?: boolean } = {}): void {
    const recursive = options.recursive ?? false;
    const force = options.force ?? false;
    const normalized = normalizeAbsolute(path);
    if (normalized === '/') {
      if (recursive) {
        this.#letGo(this.root);
        VFS_P.mapClear(this.root.children);
        this.root.sortedDirents = null; // children cleared — invalidate
        return;
      }
      throw new VfsError('EPERM', '/');
    }
    // `normalized` is already normalized (#10) — see writeFile above.
    const parent = dirnameNormalized(normalized);
    // ENOTDIR (path through a file) throws even under `force` — Node's force
    // suppresses only ENOENT (verified against real Node, 2026-07-05).
    const parentNode = this.resolveStrict(parent, path);
    if (parentNode?.kind === 'link') throw linkAt(parent);
    if (!parentNode) {
      if (force) return;
      throw new VfsError('ENOENT', path);
    }
    if (parentNode.kind !== 'dir') throw new VfsError('ENOTDIR', path);
    const name = VFS_P.strSlice(normalized, parent === '/' ? 1 : parent.length + 1);
    const target = VFS_P.mapGet(parentNode.children, name);
    if (!target) {
      if (force) return;
      throw new VfsError('ENOENT', path);
    }
    if (target.kind === 'dir' && VFS_P.mapSize(target.children) > 0 && !recursive) {
      // Node's fs.rmSync throws `ENOTEMPTY: directory not empty, rmdir '...'`
      // here. Match that code so callers (WASI path_remove_directory, fs.rm
      // error-handling, npm-client install rollback) can branch on it
      // instead of hand-rolling backend-specific workarounds.
      throw new VfsError('ENOTEMPTY', path, `ENOTEMPTY: directory not empty, rmdir '${path}'`);
    }
    // A link is removed itself, never what it names; a removed directory's links go with it.
    VFS_P.mapDelete(parentNode.children, name);
    if (target.kind === 'dir' && VFS_P.mapSize(target.children) > 0) this.#letGo(target);
    parentNode.sortedDirents = null; // child removed — invalidate dirent cache
    parentNode.mtime = safeNow();
  }

  stat(path: string): MemoryStat {
    const node = this.followed(path);
    if (!node) throw new VfsError('ENOENT', path);
    return statOf(node);
  }

  lstat(path: string): MemoryStat {
    const node = this.resolveStrict(path);
    if (!node) throw new VfsError('ENOENT', path);
    return statOf(node);
  }

  readlink(path: string): string {
    const node = this.resolveStrict(path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'link') throw new VfsError('EINVAL', path);
    return node.target;
  }

  symlink(target: string, path: string): void {
    if (typeof target !== 'string') throw new VFS_P.TypeError('symlink target must be a string');
    const normalized = normalizeAbsolute(path);
    if (normalized === '/') throw new VfsError('EEXIST', path);
    const { dir, name } = this.parentOf(normalized, path);
    if (VFS_P.mapHas(dir.children, name)) throw new VfsError('EEXIST', path);
    assertEntryName(name);
    const link = makeLink(target);
    place(dir, name, link);
    dir.mtime = link.mtime;
  }

  chmod(path: string, mode: number): void {
    const node = this.followed(path);
    if (!node) throw new VfsError('ENOENT', path);
    node.mode = mode & PERMISSION_BITS;
    node.metadata.ctime = safeNow();
  }

  utimes(path: string, atimeMs: number, mtimeMs: number, follow = true): void {
    const node = follow ? this.followed(path) : this.resolveStrict(path);
    if (!node) throw new VfsError('ENOENT', path);
    node.atime = atimeMs;
    node.mtime = mtimeMs;
    node.metadata.ctime = safeNow();
  }

  /** A snapshot restore (ADR-0567 §6): the four times verbatim; `ino` stays. Not followed. */
  restoreStat(
    path: string,
    stat: { mtimeMs: number; atimeMs: number; ctimeMs: number; birthtimeMs: number },
  ): void {
    const node = this.resolveStrict(path);
    if (!node) throw new VfsError('ENOENT', path);
    node.mtime = stat.mtimeMs;
    node.atime = stat.atimeMs;
    node.metadata = cloneStatMetadata(node.metadata.ino, stat.birthtimeMs, stat.ctimeMs);
  }

  /** The canonical path of a link-free walk (a link met is `ELINK`). */
  realpath(path: string): string {
    if (!this.followed(path)) throw new VfsError('ENOENT', path);
    return normalizeAbsolute(path);
  }

  /** `copy_file_range`-style single file copy: bytes and mode (Node's `copyFile` keeps the mode). */
  copyFile(src: string, dst: string): void {
    const s = normalizeAbsolute(src);
    const d = normalizeAbsolute(dst);
    const node = this.followed(s, src);
    if (!node) throw new VfsError('ENOENT', src);
    if (node.kind !== 'file') throw new VfsError('EISDIR', src);
    const dstNode = this.resolve(d);
    if (dstNode?.kind === 'link') throw linkAt(d);
    if (dstNode && dstNode.kind === 'dir') throw new VfsError('EISDIR', dst);
    // writeFile validates dst's parent (ENOENT/ENOTDIR) and stamps mtime=now.
    // A copy so src and dst are independent buffers (never `.slice()`: a Buffer's is a view).
    const srcBytes = readFileNodeBytes(node);
    const srcLen = VFS_P.taByteLength(srcBytes);
    const copy = new VFS_P.Uint8Array(srcLen);
    if (srcLen > 0) VFS_P.u8Set(copy, srcBytes);
    this.writeFile(d, copy, node.mode);
    (this.resolve(d) as FileNode).mode = node.mode;
  }

  /** A tree copy: a link is copied as a link, its target verbatim (`cp -R`, links not followed). */
  cpRecursive(src: string, dst: string, recursive: boolean): void {
    const s = normalizeAbsolute(src);
    const d = normalizeAbsolute(dst);
    const node = this.resolveStrict(s, src);
    if (!node) throw new VfsError('ENOENT', src);
    if (node.kind === 'link') {
      const existing = this.resolveStrict(d, dst);
      if (existing?.kind === 'dir') throw new VfsError('EISDIR', dst);
      if (existing) this.rm(d);
      this.symlink(node.target, d);
      return;
    }
    if (node.kind === 'file') {
      this.copyFile(s, d);
      return;
    }
    if (!recursive) throw new VfsError('EISDIR', src);
    // Guard against copying a dir into its own subtree (`cp -r a a`, `cp -r a
    // a/b`) — without it the recursion never terminates → stack overflow.
    // Matches `rename`'s into-subtree EINVAL.
    if (d === s || VFS_P.strStartsWith(d, `${s}/`)) throw new VfsError('EINVAL', src);
    this.mkdir(d, { recursive: true, mode: node.mode });
    // Fail-fast: a child failure propagates; entries copied before remain.
    const names = new VFS_P.NullArray<string>();
    let len = 0;
    VFS_P.mapForEach(node.children, (_child, name) => {
      names[len++] = name;
    });
    VFS_P.arraySort(names, cmpCodeUnits);
    for (let i = 0; i < len; i++) {
      const name = names[i] as string;
      this.cpRecursive(`${s}/${name}`, `${d}/${name}`, true);
    }
  }

  rename(src: string, dst: string): void {
    const s = normalizeAbsolute(src);
    const d = normalizeAbsolute(dst);
    if (s === '/') throw new VfsError('EINVAL', src);
    // rename(2) acts on the names: neither a final link of `src` nor of `dst` is followed.
    const srcNode = this.resolveStrict(s, src);
    if (!srcNode) throw new VfsError('ENOENT', src);
    if (s === d) return;
    if (srcNode.kind === 'dir' && VFS_P.strStartsWith(d, `${s}/`))
      throw new VfsError('EINVAL', src);
    // The target an ancestor of the source (Linux's rename trap).
    if (VFS_P.strStartsWith(s, `${d}/`)) throw new VfsError('ENOTEMPTY', dst);

    const srcParentPath = dirnameNormalized(s);
    const srcParent = this.resolveStrict(srcParentPath, src);
    if (!srcParent || srcParent.kind !== 'dir') throw new VfsError('ENOENT', src);
    const srcName = VFS_P.strSlice(s, srcParentPath === '/' ? 1 : srcParentPath.length + 1);

    const { dir: dstParent, name: dstName } = this.parentOf(d, dst);
    assertEntryName(dstName);

    const dstNode = VFS_P.mapGet(dstParent.children, dstName);
    if (dstNode) {
      if (srcNode.kind !== 'dir' && dstNode.kind === 'dir') throw new VfsError('EISDIR', dst);
      if (srcNode.kind === 'dir' && dstNode.kind !== 'dir') throw new VfsError('ENOTDIR', dst);
      if (dstNode.kind === 'dir' && VFS_P.mapSize(dstNode.children) > 0)
        throw new VfsError('ENOTEMPTY', dst);
    }
    // Move the live node reference — O(1) on the memory backend, mtime untouched.
    VFS_P.mapDelete(srcParent.children, srcName);
    srcParent.sortedDirents = null;
    place(dstParent, dstName, srcNode);
    const now = safeNow();
    srcParent.mtime = now;
    dstParent.mtime = now;
  }
}
