// Test support: one store, its publisher (covering `root`), and an FsSync that reads as a guest
// Worker does. Writes go to the store; `publisher.resync()` publishes them.
import type { FsSync, OpenFile } from '../../fs-sync.ts';
import type { FsStat } from '../../stat-metadata.ts';
import type { VfsDirent } from '../../types.ts';
import { MIRRORED_CALLS, ShmMirrorClient, mirrorReads } from '../client.ts';
import { type MirrorLimits, ShmMirrorPublisher } from '../publisher.ts';

/** The calls that take a path alone: `readFileBytesSync` beside the metadata ones. */
export const PATH_CALLS = MIRRORED_CALLS;
export type MirroredCall = (typeof PATH_CALLS)[number] | 'readFileRangeSync';

export interface Mirrored {
  readonly publisher: ShmMirrorPublisher;
  readonly client: ShmMirrorClient;
  /** Writes to the store; reads from the mirror, the store when it declines. */
  readonly fs: FsSync;
  /** Mirrored calls the mirror handed to the owner. */
  readonly declined: string[];
}

/**
 * The owner as a guest's RPC reaches it: every call on the store, mirrored calls recorded. Its
 * state is `#private`, as a real relay's may be: a wrapper calling it on another receiver throws.
 */
class Recorder implements FsSync {
  readonly #owner: FsSync;
  readonly #seen: (call: MirroredCall, path: string) => void;
  constructor(owner: FsSync, seen: (call: MirroredCall, path: string) => void) {
    this.#owner = owner;
    this.#seen = seen;
  }
  openFileSync(path: string): OpenFile {
    return this.#owner.openFileSync(path);
  }
  existsSync(path: string): boolean {
    this.#seen('existsSync', path);
    return this.#owner.existsSync(path);
  }
  statSync(path: string): FsStat {
    this.#seen('statSync', path);
    return this.#owner.statSync(path);
  }
  statSyncOrNull(path: string): FsStat | null {
    this.#seen('statSyncOrNull', path);
    return this.#owner.statSyncOrNull(path);
  }
  lstatSync(path: string): FsStat {
    this.#seen('lstatSync', path);
    return this.#owner.lstatSync(path);
  }
  readdirSync(path: string): readonly VfsDirent[] {
    this.#seen('readdirSync', path);
    return this.#owner.readdirSync(path);
  }
  readlinkSync(path: string): string {
    this.#seen('readlinkSync', path);
    return this.#owner.readlinkSync(path);
  }
  realpathSync(path: string): string {
    this.#seen('realpathSync', path);
    return this.#owner.realpathSync(path);
  }
  readFileBytesSync(path: string): Uint8Array {
    this.#seen('readFileBytesSync', path);
    return this.#owner.readFileBytesSync(path);
  }
  readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    this.#seen('readFileRangeSync', path);
    return this.#owner.readFileRangeSync(path, position, length);
  }
  writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    this.#owner.writeFileSync(path, data, mode);
  }
  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    return this.#owner.writeFileRangeSync(path, data, position);
  }
  syncFile(path: string): Promise<void> | undefined {
    return this.#owner.syncFile(path);
  }
  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    this.#owner.mkdirSync(path, options);
  }
  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    this.#owner.rmSync(path, options);
  }
  utimes(path: string, atimeMs: number, mtimeMs: number): void {
    this.#owner.utimes(path, atimeMs, mtimeMs);
  }
  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.#owner.lutimesSync(path, atimeMs, mtimeMs);
  }
  chmodSync(path: string, mode: number): void {
    this.#owner.chmodSync(path, mode);
  }
  copyFileSync(src: string, dst: string): void {
    this.#owner.copyFileSync(src, dst);
  }
  cpSync(src: string, dst: string, options?: { recursive?: boolean }): void {
    this.#owner.cpSync(src, dst, options);
  }
  renameSync(src: string, dst: string): void {
    this.#owner.renameSync(src, dst);
  }
  symlinkSync(target: string, path: string): void {
    this.#owner.symlinkSync(target, path);
  }
}

export function mirrored(store: FsSync, root = '/', limits?: MirrorLimits): Mirrored {
  const publisher = new ShmMirrorPublisher(store, limits);
  publisher.cover(root);
  const declined: string[] = [];
  const owner = new Recorder(store, (call, path) => declined.push(`${call} ${path}`));
  const fs = mirrorReads(owner, publisher.buffer);
  return { publisher, client: new ShmMirrorClient(publisher.buffer), fs, declined };
}
