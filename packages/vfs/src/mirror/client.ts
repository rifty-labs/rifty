/**
 * Worker side of the VFS mirror (ADR-0628): answers the store's metadata calls from the owner's
 * log, as the owner's store would (its walk: a miss names the nearest entry above it — a link is
 * `ELINK`, a file `ENOTDIR`). `undefined` = ask the owner: the log is off or being rewritten, or
 * the path is not a normalized one inside the mirrored root.
 */
import { VfsError, linkAt } from '../errors.ts';
import type { FsSync } from '../fs-sync.ts';
import { dirnameNormalized, normalizePath } from '../path.ts';
import type { FsStat } from '../stat-metadata.ts';
import type { VfsDirent } from '../types.ts';
import {
  GEN,
  HEAD,
  HEADER_BYTES,
  KIND_DIR,
  KIND_LINK,
  OP_DEL,
  OP_PUT,
  OP_ROOT,
  RECORD_BYTES,
  STATE,
  within,
} from './log.ts';

interface MirrorNode {
  kind: number;
  stat: string;
  target: string;
  children: Set<string> | null;
  names: string[] | null;
}

// A link target may start with U+FEFF: keep it (the default decoder drops a leading BOM).
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);

export class ShmMirrorClient {
  readonly #ctrl: Int32Array;
  readonly #bytes: Uint8Array;
  #gen = -1;
  #head = HEADER_BYTES;
  #on = false;
  #root = '/';
  #index = new Map<string, MirrorNode>();

  constructor(buffer: SharedArrayBuffer) {
    this.#ctrl = new Int32Array(buffer, 0, HEADER_BYTES >> 2);
    this.#bytes = new Uint8Array(buffer);
  }

  /** Catch up with the committed log; `false` = ask the owner for this call. */
  #sync(): boolean {
    const ctrl = this.#ctrl;
    const gen = Atomics.load(ctrl, GEN);
    if (gen === this.#gen) {
      if (!this.#on) return false;
      const head = Atomics.load(ctrl, HEAD);
      // A rewrite in between may end at the same HEAD: only an unchanged GEN makes it ours.
      if (head === this.#head) return Atomics.load(ctrl, GEN) === gen;
      const chunk = this.#bytes.slice(this.#head, head);
      if (Atomics.load(ctrl, GEN) !== gen) return false;
      this.#head = head;
      return this.#replay(chunk);
    }
    if ((gen & 1) !== 0) return false;
    const on = Atomics.load(ctrl, STATE) === 1;
    const head = Atomics.load(ctrl, HEAD);
    const chunk = on ? this.#bytes.slice(HEADER_BYTES, head) : null;
    if (Atomics.load(ctrl, GEN) !== gen) return false;
    this.#gen = gen;
    this.#head = head;
    this.#index = new Map();
    this.#on = on;
    return chunk !== null && this.#replay(chunk);
  }

  #replay(chunk: Uint8Array): boolean {
    try {
      const data = new DataView(chunk.buffer);
      for (let at = 0; at < chunk.byteLength; ) {
        const op = data.getUint8(at);
        const a = data.getUint32(at + 4, true);
        const b = data.getUint32(at + 8, true);
        const c = data.getUint32(at + 12, true);
        const start = at + RECORD_BYTES;
        const path = decoder.decode(chunk.subarray(start, start + a));
        if (op === OP_ROOT) this.#root = path;
        else if (op === OP_DEL) this.#remove(path);
        else if (op === OP_PUT) {
          const stat = decoder.decode(chunk.subarray(start + a, start + a + b));
          const target = decoder.decode(chunk.subarray(start + a + b, start + a + b + c));
          this.#put(path, data.getUint8(at + 1), stat, target);
        } else throw new Error(`mirror log: op ${op}`);
        at = start + a + b + c;
      }
      return true;
    } catch {
      // A log this client cannot follow: the owner answers until the next generation.
      this.#on = false;
      return false;
    }
  }

  #put(path: string, kind: number, stat: string, target: string): void {
    const prior = this.#index.get(path);
    if (prior?.kind === KIND_DIR && kind === KIND_DIR) {
      prior.stat = stat;
      return;
    }
    if (prior) this.#drop(path, prior);
    const children = kind === KIND_DIR ? new Set<string>() : null;
    this.#index.set(path, { kind, stat, target, children, names: null });
    if (path === this.#root) return;
    const parent = this.#index.get(dirnameNormalized(path));
    if (parent?.children == null) throw new Error(`mirror log: no parent of ${path}`);
    parent.children.add(nameOf(path));
    parent.names = null;
  }

  #remove(path: string): void {
    const node = this.#index.get(path);
    if (!node) return;
    this.#drop(path, node);
    const parent = this.#index.get(dirnameNormalized(path));
    if (parent?.children) {
      parent.children.delete(nameOf(path));
      parent.names = null;
    }
  }

  #drop(path: string, node: MirrorNode): void {
    this.#index.delete(path);
    for (const name of node.children ?? []) {
      const child = this.#index.get(join(path, name));
      if (child) this.#drop(join(path, name), child);
    }
  }

  /** The node at `path`, `null` for a miss, `undefined` when the owner answers. */
  #at(path: string): MirrorNode | null | undefined {
    if (typeof path !== 'string' || !this.#sync()) return undefined;
    if (!within(this.#root, path) || path.includes('\0') || normalizePath(path) !== path)
      return undefined;
    const node = this.#index.get(path);
    if (node) return node;
    // A view may show entries under the root its listing omits (an overlay's virtual parent):
    // a miss with nothing published between it and the root is the owner's to answer.
    let at = path;
    do at = dirnameNormalized(at);
    while (at !== this.#root && !this.#index.has(at));
    return at === this.#root ? undefined : null;
  }

  /** A miss: the nearest entry above names it (the root is always one). */
  #miss(path: string): void {
    for (let at = path; at !== this.#root; ) {
      at = dirnameNormalized(at);
      const node = this.#index.get(at);
      if (!node) continue;
      if (node.kind === KIND_LINK) throw linkAt(at);
      if (node.kind !== KIND_DIR) throw new VfsError('ENOTDIR', path);
      return;
    }
  }

  /** The entry a following call acts on: a final link is `ELINK`, a miss `ENOENT`. */
  #followed(path: string): MirrorNode | undefined {
    const node = this.#at(path);
    if (node === undefined) return undefined;
    if (node?.kind === KIND_LINK) throw linkAt(path);
    if (node === null) {
      this.#miss(path);
      throw new VfsError('ENOENT', path);
    }
    return node;
  }

  /** The entry a probe (`exists`, `statOrNull`) sees: a final link is `ELINK`, a miss `null`. */
  #probed(path: string): MirrorNode | null | undefined {
    const node = this.#at(path);
    if (node === undefined) return undefined;
    if (node?.kind === KIND_LINK) throw linkAt(path);
    if (node !== null) return node;
    try {
      this.#miss(path);
    } catch (error) {
      if ((error as VfsError).code === 'ELINK') throw error;
    }
    return null;
  }

  existsSync(path: string): boolean | undefined {
    const node = this.#probed(path);
    return node === undefined ? undefined : node !== null;
  }

  statSync(path: string): FsStat | undefined {
    const node = this.#followed(path);
    return node && (JSON.parse(node.stat) as FsStat);
  }

  /** One look at the log: a write between an `exists` and a `stat` would split the answer. */
  statSyncOrNull(path: string): FsStat | null | undefined {
    const node = this.#probed(path);
    return node && (JSON.parse(node.stat) as FsStat);
  }

  lstatSync(path: string): FsStat | undefined {
    const node = this.#at(path);
    if (node === undefined) return undefined;
    if (node === null) {
      this.#miss(path);
      throw new VfsError('ENOENT', path);
    }
    return JSON.parse(node.stat) as FsStat;
  }

  readlinkSync(path: string): string | undefined {
    const node = this.#at(path);
    if (node === undefined) return undefined;
    if (node === null) {
      this.#miss(path);
      throw new VfsError('ENOENT', path);
    }
    if (node.kind !== KIND_LINK) throw new VfsError('EINVAL', path);
    return node.target;
  }

  realpathSync(path: string): string | undefined {
    return this.#followed(path) && path;
  }

  readdirSync(path: string): VfsDirent[] | undefined {
    const node = this.#followed(path);
    // The root's own listing is the owner's (see #at).
    if (node === undefined || path === this.#root) return undefined;
    if (node.kind !== KIND_DIR || node.children === null) throw new VfsError('ENOTDIR', path);
    node.names ??= [...node.children].sort();
    return node.names.map((name) => {
      const kind = this.#index.get(join(path, name))?.kind;
      return {
        name,
        isFile: kind !== KIND_DIR && kind !== KIND_LINK,
        isDirectory: kind === KIND_DIR,
        isSymbolicLink: kind === KIND_LINK,
      };
    });
  }
}

/** The store calls the mirror answers. */
export const MIRRORED_CALLS = [
  'existsSync',
  'statSync',
  'statSyncOrNull',
  'lstatSync',
  'readdirSync',
  'readlinkSync',
  'realpathSync',
] as const;

/**
 * `inner` (the RPC view of the owner's store) with its metadata calls answered from the
 * owner's mirror in `buffer` when it can (ADR-0628). The client lives only in this closure.
 */
export function mirrorReads<T extends FsSync>(inner: T, buffer: SharedArrayBuffer): T {
  const client = new ShmMirrorClient(buffer);
  const view = Object.create(inner) as Record<string, unknown>;
  for (const call of MIRRORED_CALLS) {
    const local = client[call].bind(client) as (path: string) => unknown;
    const owner = inner[call].bind(inner) as (path: string) => unknown;
    view[call] = (path: string) => {
      const answer = local(path);
      return answer === undefined ? owner(path) : answer;
    };
  }
  return view as T;
}
