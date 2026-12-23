// Test support: one store, its publisher, and an FsSync that reads metadata as a guest Worker does.
import type { FsSync } from '../../fs-sync.ts';
import { dirnameNormalized } from '../../path.ts';
import type { FsStat } from '../../stat-metadata.ts';
import type { VfsDirent } from '../../types.ts';
import { MIRRORED_CALLS, ShmMirrorClient, mirrorReads } from '../client.ts';
import { type MirrorLimits, ShmMirrorPublisher } from '../publisher.ts';

export const METADATA = MIRRORED_CALLS;
export type MetadataCall = (typeof METADATA)[number];

export interface Mirrored {
  readonly publisher: ShmMirrorPublisher;
  /** What the owner's `fs.*` handlers answer from (the publisher, or a view over it). */
  readonly view: FsSync;
  readonly client: ShmMirrorClient;
  /** Writes through the view; metadata from the mirror, the owner (the view) when it declines. */
  readonly fs: FsSync;
  /** Calls the mirror handed to the owner, beyond the root's listing and misses right under it. */
  readonly declined: string[];
}

/**
 * The owner as a guest's RPC reaches it: every call on the view, metadata calls recorded. Its
 * state is `#private`, as a real relay's may be: a wrapper calling it on another receiver throws.
 */
class Recorder implements FsSync {
  readonly #view: FsSync;
  readonly #seen: (call: MetadataCall, path: string) => void;
  constructor(view: FsSync, seen: (call: MetadataCall, path: string) => void) {
    this.#view = view;
    this.#seen = seen;
  }
  existsSync(path: string): boolean {
    this.#seen('existsSync', path);
    return this.#view.existsSync(path);
  }
  statSync(path: string): FsStat {
    this.#seen('statSync', path);
    return this.#view.statSync(path);
  }
  statSyncOrNull(path: string): FsStat | null {
    this.#seen('statSyncOrNull', path);
    return this.#view.statSyncOrNull(path);
  }
  lstatSync(path: string): FsStat {
    this.#seen('lstatSync', path);
    return this.#view.lstatSync(path);
  }
  readdirSync(path: string): readonly VfsDirent[] {
    this.#seen('readdirSync', path);
    return this.#view.readdirSync(path);
  }
  readlinkSync(path: string): string {
    this.#seen('readlinkSync', path);
    return this.#view.readlinkSync(path);
  }
  realpathSync(path: string): string {
    this.#seen('realpathSync', path);
    return this.#view.realpathSync(path);
  }
  readFileBytesSync(path: string): Uint8Array {
    return this.#view.readFileBytesSync(path);
  }
  readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    return this.#view.readFileRangeSync(path, position, length);
  }
  writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    this.#view.writeFileSync(path, data, mode);
  }
  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    return this.#view.writeFileRangeSync(path, data, position);
  }
  syncFile(path: string): Promise<void> | undefined {
    return this.#view.syncFile(path);
  }
  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    this.#view.mkdirSync(path, options);
  }
  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    this.#view.rmSync(path, options);
  }
  utimes(path: string, atimeMs: number, mtimeMs: number): void {
    this.#view.utimes(path, atimeMs, mtimeMs);
  }
  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.#view.lutimesSync(path, atimeMs, mtimeMs);
  }
  chmodSync(path: string, mode: number): void {
    this.#view.chmodSync(path, mode);
  }
  copyFileSync(src: string, dst: string): void {
    this.#view.copyFileSync(src, dst);
  }
  cpSync(src: string, dst: string, options?: { recursive?: boolean }): void {
    this.#view.cpSync(src, dst, options);
  }
  renameSync(src: string, dst: string): void {
    this.#view.renameSync(src, dst);
  }
  symlinkSync(target: string, path: string): void {
    this.#view.symlinkSync(target, path);
  }
}

export function mirrored(
  store: FsSync,
  root = '/',
  limits?: MirrorLimits,
  makeView: (publisher: ShmMirrorPublisher) => FsSync = (publisher) => publisher,
): Mirrored {
  const publisher = new ShmMirrorPublisher(store, limits);
  const view = makeView(publisher);
  publisher.cover(root, view);
  const exists = (path: string) => {
    try {
      view.lstatSync(path);
      return true;
    } catch {
      return false;
    }
  };
  // What the client leaves to the owner by design (client.ts `#walk`).
  const rootOwned = (call: string, path: string) => {
    if (path === root) return call === 'readdirSync';
    if (!path.startsWith(root === '/' ? '/' : `${root}/`) || exists(path)) return false;
    let at = path;
    do at = dirnameNormalized(at);
    while (at !== root && !exists(at));
    return at === root;
  };
  const declined: string[] = [];
  const owner = new Recorder(view, (call, path) => {
    if (!rootOwned(call, path)) declined.push(`${call} ${path}`);
  });
  const fs = mirrorReads(owner, publisher.buffer);
  return { publisher, view, client: new ShmMirrorClient(publisher.buffer), fs, declined };
}
