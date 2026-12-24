/**
 * rifty's in-memory FS over an immutable template (ADR-0572 §2): a sandbox's files whose
 * template stays outside its state. Every call runs on an upper {@link MemoryFsSync} after the
 * touch it needs, so its semantics and errors are `MemoryFsSync`'s by construction.
 *
 * What a node is of the template is a property of the NODE (a `MemoryBackend` node, or a file's
 * bytes by reference), never of its path: it moves, goes and is replaced with the node, so no call
 * has bookkeeping to keep in step. A template directory enters the upper as a directory node with
 * an origin (the template directory it is) and, until a path through it is first touched, lazy (its
 * children not materialized); a template file as a file whose bytes ARE the template's.
 *
 * The state ({@link LayeredFsSync.describe}), from `/` down: an untouched node is one row, `lazy`
 * for a directory (its subtree not descended into) or `ref` for a file; `/` and any other directory
 * are explicit and opaque (their children exactly those described under them); any other file
 * carries its bytes. Untouched is judged on what is there: a file holding a template file's bytes
 * with its times; a directory with its origin's times whose children are the origin's, each
 * untouched. `#dirty` only says where to look: a directory no mutating call has passed through
 * since it was materialized is untouched without a look. So a call that fails, or is undone,
 * leaves nothing behind, and reading never changes the state.
 *
 * Every internal `#origin`, `#lazy`, `#dirty`, `#bytes`, and `DirNode.children` operation uses
 * load-time primordial `Map`/`WeakMap`/`WeakSet` methods (`VFS_P.*`) so guest code replacing
 * prototype methods cannot leak or forge live VFS nodes (ADR-0626).
 */
import {
  type LayeredTreeState,
  describeLayeredTree,
  judgeLayered,
  makeTemplateNode,
  materializeLayeredDir,
  untouchedLayeredDir,
} from './describe-tree.ts';
import type { FsSync, OpenFile } from './fs-sync.ts';
import { type DirNode, MemoryBackend, type Node } from './memory-backend.ts';
import { MemoryVfs } from './memory.ts';
import { OpenNode } from './open-file/node.ts';
import { normalizeAbsolute } from './path.ts';
import type { FsStat } from './stat-metadata.ts';
import { MemoryFsSync } from './sync-mirror.ts';
import type { VfsDirent } from './types.ts';
import { VFS_P, place } from './vfs-nodes.ts';

export interface EntryTimes {
  readonly mtimeMs: number;
  readonly atimeMs: number;
  readonly ctimeMs: number;
  readonly birthtimeMs: number;
}
/** One template entry: a directory, a file and its bytes (never written), or a link (`link`: its target). */
export interface TemplateEntry extends EntryTimes {
  readonly dir: boolean;
  readonly bytes: Uint8Array;
  /** Permission bits (a link's are 0o777). */
  readonly mode: number;
  readonly link?: string;
}
/** An immutable template, by absolute path; `children` sorted by code unit. */
export interface TemplateIndex {
  get(path: string): TemplateEntry | undefined;
  children(path: string): readonly string[];
}
/** One item of the state: an explicit node, or a row naming the template entry it is. */
export type DescribedNode =
  | {
      readonly kind: 'dir';
      readonly path: string;
      readonly times: EntryTimes;
      readonly mode: number;
    }
  | {
      readonly kind: 'file';
      readonly path: string;
      readonly times: EntryTimes;
      readonly mode: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: 'link';
      readonly path: string;
      readonly times: EntryTimes;
      readonly target: string;
    }
  | LayerRow;
/** A node untouched from its origin: `lazy` a template directory, `ref` a template file. */
export interface LayerRow {
  readonly kind: 'lazy' | 'ref';
  readonly path: string;
  readonly origin: string;
  readonly times: EntryTimes;
}

const join = (d: string, n: string): string => (d === '/' ? `/${n}` : `${d}/${n}`);
const parentOf = (p: string): string => VFS_P.strSlice(p, 0, VFS_P.strLastIndexOf(p, '/')) || '/';
const under = (p: string, root: string): boolean =>
  p === root || VFS_P.strStartsWith(p, root === '/' ? '/' : `${root}/`);
const timesOf = (e: EntryTimes): EntryTimes => ({
  mtimeMs: e.mtimeMs,
  atimeMs: e.atimeMs,
  ctimeMs: e.ctimeMs,
  birthtimeMs: e.birthtimeMs,
});

export class LayeredFsSync implements FsSync {
  readonly #backend = new MemoryBackend();
  readonly #upper = new MemoryFsSync(this.#backend);
  readonly #lower: TemplateIndex;
  /** Directory node → the template directory it is. */
  readonly #origin = new VFS_P.WeakMap<DirNode, string>();
  /** Of these, the ones whose children are not materialized. */
  readonly #lazy = new VFS_P.WeakSet<DirNode>();
  /** Directories a mutating call passed through since they were materialized. */
  readonly #dirty = new VFS_P.WeakSet<DirNode>();
  /** A template file's bytes, by reference → that file. */
  readonly #bytes = new VFS_P.WeakMap<Uint8Array, string>();
  readonly #treeState: LayeredTreeState;

  /** A sandbox holding exactly the template (`/` its root); `fresh` false: an empty upper. */
  constructor(lower: TemplateIndex, fresh = true) {
    this.#lower = lower;
    this.#treeState = VFS_P.ObjectFreeze({
      __proto__: null,
      root: this.#backend.root,
      lower: this.#lower,
      origin: this.#origin,
      lazy: this.#lazy,
      dirty: this.#dirty,
      bytes: this.#bytes,
    } as unknown as LayeredTreeState);
    const root = lower.get('/');
    if (!fresh || root === undefined) return;
    VFS_P.weakMapSet(this.#origin, this.#backend.root, '/');
    VFS_P.weakSetAdd(this.#lazy, this.#backend.root);
    this.#upper.restoreStatSync('/', timesOf(root));
  }

  /** The node a template entry enters the upper as. */
  #nodeOf(lowerPath: string, e: TemplateEntry): Node {
    return makeTemplateNode(lowerPath, e, this.#treeState);
  }
  /** Its children are there; the directory itself, its times included, is as it was. */
  #materialize(dir: DirNode): void {
    materializeLayeredDir(dir, this.#treeState);
  }
  /** Every existing directory above `p` materialized, `/` always; each handed to `visit`. */
  #touch(p: string, visit?: (dir: DirNode) => void): void {
    let dir: DirNode = this.#backend.root;
    for (let from = 1; ; ) {
      this.#materialize(dir);
      visit?.(dir);
      const to = VFS_P.strIndexOf(p, '/', from);
      if (to === -1) return;
      const next = VFS_P.mapGet(dir.children, VFS_P.strSlice(p, from, to));
      if (next?.kind !== 'dir') return;
      dir = next;
      from = to + 1;
    }
  }
  /** A mutating call at `p`: the directories above it, and `p` if it is one, are to be looked at. */
  #mark(p: string): void {
    this.#touch(p, (dir) => {
      VFS_P.weakSetAdd(this.#dirty, dir);
    });
    const node = this.#backend.resolve(p);
    if (node?.kind === 'dir') VFS_P.weakSetAdd(this.#dirty, node);
  }
  /** Every directory at and below `node` materialized. */
  #tree(node: Node | null, mark: boolean): void {
    const stack = new VFS_P.NullArray<DirNode>();
    let top = 0;
    if (node?.kind === 'dir') stack[top++] = node;
    while (top > 0) {
      const n = stack[--top] as DirNode;
      this.#materialize(n);
      if (mark) VFS_P.weakSetAdd(this.#dirty, n);
      VFS_P.mapForEach(n.children, (c) => {
        if (c.kind === 'dir') stack[top++] = c;
      });
    }
  }
  #at(path: string): string {
    const n = normalizeAbsolute(path);
    this.#touch(n);
    return n;
  }
  /** `p`'s ancestors and `p` itself materialized: a directory's own stat counts its children. */
  #self(path: string): string {
    const n = this.#at(path);
    const node = this.#backend.resolve(n);
    if (node?.kind === 'dir') this.#materialize(node);
    return n;
  }
  #marked(path: string): string {
    const n = normalizeAbsolute(path);
    this.#mark(n);
    return n;
  }

  // ---- FsSync: reads change nothing; a mutating call marks before it reaches the upper ----
  openFileSync(path: string): OpenFile {
    const node = this.#backend.open(this.#self(path));
    // A write by handle passes no path: the directories above the file are looked at all the same.
    const mark = () => {
      for (let at: Node | undefined = node; at !== undefined; at = at.parent)
        if (at.kind === 'dir') VFS_P.weakSetAdd(this.#dirty, at);
    };
    return new OpenNode(
      node,
      () => this.#backend.pathOf(node),
      () => this.#backend.close(node),
      mark,
    );
  }
  existsSync(path: string): boolean {
    return this.#upper.existsSync(this.#at(path));
  }
  readFileBytesSync(path: string): Uint8Array {
    return this.#upper.readFileBytesSync(this.#at(path));
  }
  readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    return this.#upper.readFileRangeSync(this.#at(path), position, length);
  }
  statSync(path: string): FsStat {
    return this.#upper.statSync(this.#self(path));
  }
  statSyncOrNull(path: string): FsStat | null {
    return this.#upper.statSyncOrNull(this.#self(path));
  }
  readdirSync(path: string): readonly VfsDirent[] {
    return this.#upper.readdirSync(this.#self(path));
  }
  /** The async read stream of a file, as `MemoryVfs` gives it without a template. */
  openReadable(
    ...args: Parameters<MemoryVfs['openReadable']>
  ): ReturnType<MemoryVfs['openReadable']> {
    this.#touch(normalizeAbsolute(args[0]));
    return new MemoryVfs(this.#backend).openReadable(...args);
  }
  writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    this.#upper.writeFileSync(this.#marked(path), data, mode);
  }
  /** A template file's bytes are never written: the upper's first range write copies them. */
  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    return this.#upper.writeFileRangeSync(this.#marked(path), data, position);
  }
  syncFile(path: string): undefined {
    return this.#upper.syncFile(normalizeAbsolute(path));
  }
  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    this.#upper.mkdirSync(this.#marked(path), options);
  }
  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    const n = this.#marked(path);
    // A non-recursive rm of a template directory must see its children (ENOTEMPTY).
    if (!options.recursive) this.#self(n);
    this.#upper.rmSync(n, options);
  }
  utimes(path: string, atimeMs: number, mtimeMs: number): void {
    this.#upper.utimes(this.#marked(path), atimeMs, mtimeMs);
  }
  lstatSync(path: string): FsStat {
    return this.#upper.lstatSync(this.#self(path));
  }
  readlinkSync(path: string): string {
    return this.#upper.readlinkSync(this.#at(path));
  }
  realpathSync(path: string): string {
    return this.#upper.realpathSync(this.#at(path));
  }
  symlinkSync(target: string, path: string): void {
    this.#upper.symlinkSync(target, this.#marked(path));
  }
  chmodSync(path: string, mode: number): void {
    this.#upper.chmodSync(this.#marked(path), mode);
  }
  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.#upper.lutimesSync(this.#marked(path), atimeMs, mtimeMs);
  }
  /** Not an `FsSync` method (a snapshot restore, a host write's rollback). */
  restoreStatSync(path: string, stat: EntryTimes): void {
    this.#upper.restoreStatSync(this.#marked(path), stat);
  }
  copyFileSync(src: string, dst: string): void {
    this.#upper.copyFileSync(this.#at(src), this.#marked(dst));
  }
  cpSync(src: string, dst: string, options: { recursive?: boolean } = {}): void {
    const s = this.#at(src);
    const d = this.#marked(dst);
    const from = this.#backend.resolve(s);
    this.#tree(from, false);
    const to = this.#backend.resolve(d);
    // The source inside the destination: it grows while it is copied.
    if (under(s, d)) this.#tree(to, true);
    // A copy merges: the directories it writes into, found by its source, hold their real children.
    const stackA = new VFS_P.NullArray<Node | null | undefined>();
    const stackB = new VFS_P.NullArray<Node | null | undefined>();
    let top = 0;
    stackA[top] = from;
    stackB[top] = to;
    top++;
    while (top > 0) {
      top--;
      const a = stackA[top];
      const b = stackB[top];
      if (b?.kind !== 'dir') continue;
      this.#materialize(b);
      VFS_P.weakSetAdd(this.#dirty, b);
      if (a?.kind === 'dir') {
        VFS_P.mapForEach(a.children, (child, name) => {
          stackA[top] = child;
          stackB[top] = VFS_P.mapGet(b.children, name);
          top++;
        });
      }
    }
    this.#upper.cpSync(s, d, options);
  }
  renameSync(src: string, dst: string): void {
    const s = this.#marked(src);
    const d = this.#marked(dst);
    // Replacing a directory needs its real children (ENOTEMPTY).
    this.#self(d);
    this.#upper.renameSync(s, d);
  }

  // ---- the state ----
  /**
   * The state, pre-order, siblings by code unit (the rule above); `visit` gets each item. Enters
   * explicit directories, and looks into the dirty ones. A template file has one row: its bytes
   * held at a second place too (a guest's own `slice`) are that file's bytes there.
   */
  describe(visit: (node: DescribedNode, depth: number) => void): void {
    describeLayeredTree(this.#treeState, visit);
  }
  /** A run boundary, no file open: an untouched directory is lazy again, so what was only read is not held. */
  forgetReads(): void {
    const judged = judgeLayered(this.#treeState);
    const stack = new VFS_P.NullArray<DirNode>();
    let top = 0;
    stack[top++] = this.#backend.root;
    while (top > 0) {
      const n = stack[--top] as DirNode;
      if (
        n !== this.#backend.root &&
        untouchedLayeredDir(n, judged, this.#treeState) !== undefined
      ) {
        VFS_P.mapClear(n.children);
        n.sortedDirents = null;
        VFS_P.weakSetDelete(this.#dirty, n);
        VFS_P.weakSetAdd(this.#lazy, n);
      } else {
        VFS_P.mapForEach(n.children, (c) => {
          if (c.kind === 'dir') stack[top++] = c;
        });
      }
    }
  }

  /**
   * Rebuild a state: `explicit` holds its explicit nodes (`/` and every explicit directory and
   * file, with their times), `rows` the rest, each naming a template entry of its kind with that
   * entry's times (the caller's check). Null when a row has no place: its path is there already, or
   * its parent is not an explicit directory. Places are found by name, a node at a time.
   */
  static fromWire(
    lower: TemplateIndex,
    explicit: Pick<FsSync, 'readdirSync' | 'lstatSync' | 'readlinkSync' | 'readFileBytesSync'>,
    rows: readonly LayerRow[],
  ): LayeredFsSync | null {
    const L = new LayeredFsSync(lower, false);
    const up = L.#upper;
    const paths = ['/'];
    const stack = ['/'];
    for (let dir = stack.pop(); dir !== undefined; dir = stack.pop()) {
      const entries = explicit.readdirSync(dir);
      for (let i = 0; i < entries.length; i++) {
        const d = entries[i] as VfsDirent;
        const p = join(dir, d.name);
        paths.push(p);
        if (d.isSymbolicLink) up.symlinkSync(explicit.readlinkSync(p), p);
        else if (d.isDirectory) {
          up.mkdirSync(p, {});
          stack.push(p);
        } else up.writeFileSync(p, explicit.readFileBytesSync(p));
      }
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] as LayerRow;
      const parent = L.#backend.resolve(parentOf(r.path));
      const name = VFS_P.strSlice(r.path, VFS_P.strLastIndexOf(r.path, '/') + 1);
      if (
        parent?.kind !== 'dir' ||
        VFS_P.weakMapHas(L.#origin, parent) ||
        VFS_P.mapHas(parent.children, name)
      )
        return null;
      place(parent, name, L.#nodeOf(r.origin, lower.get(r.origin) as TemplateEntry));
    }
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i] as string;
      const st = explicit.lstatSync(p);
      if (!st.isSymbolicLink) up.chmodSync(p, st.mode as number);
      up.restoreStatSync(p, {
        mtimeMs: st.mtime as number,
        atimeMs: st.atime as number,
        ctimeMs: st.metadata?.ctime as number,
        birthtimeMs: st.metadata?.birthtime as number,
      });
    }
    return L;
  }
}
