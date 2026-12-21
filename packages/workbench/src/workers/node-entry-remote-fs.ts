import { NotImplementedError } from '@riftydev/io';
import {
  type SyncBinaryCall,
  type SyncCall,
  type SyncRpcFsSync,
  installRemoteSyncFs,
  readFileHeadReplyOf,
} from '@riftydev/runtime-js/internal';
import type { TwinSubstitutionOptions } from '@riftydev/runtime-js/loader';
import { browserTwinHooks } from '@riftydev/shadow-registry/runtime';
import type { FsStat, FsSync, VfsDirent } from '@riftydev/vfs';
import {
  type MemoryFsSync,
  VfsError,
  normalizePath,
  setSyncMirror,
  syncStore,
} from '@riftydev/vfs/internal';
import { type GuestLayout, createGuestLayout } from './guest-layout.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

const NPM_ROOT = '/usr/local/lib/node_modules/npm';
const NPM_BIN = '/usr/local/bin/npm';
const NPX_BIN = '/usr/local/bin/npx';

function ownsLocalNpm(guestPath: string): boolean {
  const p = normalizePath(guestPath);
  return p === NPM_ROOT || p.startsWith(`${NPM_ROOT}/`) || p === NPM_BIN || p === NPX_BIN;
}

/**
 * Local in-Worker read-only overlay for the immutable `npm 11.21.3` image.
 * Extends `ProjectTerminalFsSync` so `instanceof ProjectTerminalFsSync` (e.g.
 * `nodeEntryTwins`) remains true while every stat/read/readdir/readlink inside
 * `/usr/local/lib/node_modules/npm/**` and `/usr/local/bin/{npm,npx}` resolves
 * directly in memory with zero Sync-RPC round trips to the Owner.
 */
class LocalNpmOverlayFsSync extends ProjectTerminalFsSync {
  constructor(
    inner: FsSync,
    layout: GuestLayout,
    private readonly localNpm: MemoryFsSync,
  ) {
    super(inner, layout);
  }

  private erofs(path: string): never {
    const p = normalizePath(path);
    throw new VfsError('EROFS', p, `EROFS: read-only npm 11.21.3 image: ${p}`);
  }

  override existsSync(path: string): boolean {
    return ownsLocalNpm(path)
      ? this.localNpm.existsSync(normalizePath(path))
      : super.existsSync(path);
  }

  override statSync(path: string): FsStat {
    return ownsLocalNpm(path) ? this.localNpm.statSync(normalizePath(path)) : super.statSync(path);
  }

  override statSyncOrNull(path: string): FsStat | null {
    return ownsLocalNpm(path)
      ? this.localNpm.statSyncOrNull(normalizePath(path))
      : super.statSyncOrNull(path);
  }

  override lstatSync(path: string): FsStat {
    return ownsLocalNpm(path)
      ? this.localNpm.lstatSync(normalizePath(path))
      : super.lstatSync(path);
  }

  override readlinkSync(path: string): string {
    return ownsLocalNpm(path)
      ? this.localNpm.readlinkSync(normalizePath(path))
      : super.readlinkSync(path);
  }

  override realpathSync(path: string): string {
    return ownsLocalNpm(path)
      ? this.localNpm.realpathSync(normalizePath(path))
      : super.realpathSync(path);
  }

  override readdirSync(path: string): readonly VfsDirent[] {
    return ownsLocalNpm(path)
      ? this.localNpm.readdirSync(normalizePath(path))
      : super.readdirSync(path);
  }

  override readFileBytesSync(path: string): Uint8Array {
    return ownsLocalNpm(path)
      ? this.localNpm.readFileBytesSync(normalizePath(path))
      : super.readFileBytesSync(path);
  }

  override readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    return ownsLocalNpm(path)
      ? this.localNpm.readFileRangeSync(normalizePath(path), position, length)
      : super.readFileRangeSync(path, position, length);
  }

  override readFileHeadReply(path: string): Uint8Array {
    return ownsLocalNpm(path)
      ? readFileHeadReplyOf(this.localNpm, normalizePath(path))
      : super.readFileHeadReply(path);
  }

  override writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    if (ownsLocalNpm(path)) this.erofs(path);
    super.writeFileSync(path, data, mode);
  }

  override writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    if (ownsLocalNpm(path)) this.erofs(path);
    return super.writeFileRangeSync(path, data, position);
  }

  override mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    if (ownsLocalNpm(path)) this.erofs(path);
    super.mkdirSync(path, options);
  }

  override rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    if (ownsLocalNpm(path)) this.erofs(path);
    super.rmSync(path, options);
  }

  override symlinkSync(target: string, path: string): void {
    if (ownsLocalNpm(path)) this.erofs(path);
    super.symlinkSync(target, path);
  }

  override chmodSync(path: string, mode: number): void {
    if (ownsLocalNpm(path)) this.erofs(path);
    super.chmodSync(path, mode);
  }

  override utimes(path: string, atimeMs: number, mtimeMs: number): void {
    if (ownsLocalNpm(path)) this.erofs(path);
    super.utimes(path, atimeMs, mtimeMs);
  }

  override lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    if (ownsLocalNpm(path)) this.erofs(path);
    super.lutimesSync(path, atimeMs, mtimeMs);
  }

  override renameSync(src: string, dst: string): void {
    if (ownsLocalNpm(src) || ownsLocalNpm(dst)) this.erofs(ownsLocalNpm(src) ? src : dst);
    super.renameSync(src, dst);
  }
}

/** Install the guest view; return the unrooted relay used by nested sync-RPC children. */
export function installNodeEntryRemoteFs(
  call: SyncCall,
  callBinary: SyncBinaryCall,
  remoteFsRoot?: string,
  publicRoot?: string,
  originalNpm = false,
  localNpmImage: MemoryFsSync | null = null,
): SyncRpcFsSync {
  const relay = installRemoteSyncFs(call, callBinary);
  if (remoteFsRoot !== undefined && publicRoot !== undefined) {
    const layout = createGuestLayout(publicRoot, remoteFsRoot, originalNpm);
    setSyncMirror(
      originalNpm && localNpmImage !== null
        ? new LocalNpmOverlayFsSync(relay, layout, localNpmImage)
        : new ProjectTerminalFsSync(relay, layout),
    );
  }
  return relay;
}

function twinRoot(name: string, version: string) {
  return `/.rifty/twins/${name.replace('/', '+')}@${version}/node_modules/${name}`;
}

export function nodeEntryTwins(
  call: SyncCall,
  entry?: string,
): TwinSubstitutionOptions | undefined {
  const view = syncStore();
  if (!(view instanceof ProjectTerminalFsSync)) return;
  let rules: TwinSubstitutionOptions['catalogue'] | undefined;
  function catalogue() {
    rules ??= call('twin.catalogue', {}) as TwinSubstitutionOptions['catalogue'];
    return rules;
  }
  const ensureTwin = (name: string, version: string) => {
    const rule = catalogue().find((entry) => entry.twin.packageName === name);
    if (!rule) throw Error('unknown twin');
    try {
      const owner = call('twin.ensure', { name, version });
      if (typeof owner !== 'string') throw Error('missing-twin');
      const guest = twinRoot(name, version);
      view.mountTwin(guest, owner);
      return guest;
    } catch (error) {
      throw new NotImplementedError(
        `twin-catalogue.${rule.packageName}@${version}.delivery`,
        `${name}@${version}: ${String(error)}`,
      );
    }
  };
  // A twin can start its own CLI by absolute path. A nested Worker has a fresh guest view.
  const version = entry?.match(/^\/\.rifty\/twins\/[^/]+@(\d+\.\d+\.\d+)\/node_modules\//)?.[1];
  if (version) {
    for (const rule of catalogue()) {
      const name = rule.twin.packageName;
      if (
        Object.values(rule.redirects).some(
          (path) => path.startsWith('bin/') && entry === `${twinRoot(name, version)}/${path}`,
        )
      ) {
        ensureTwin(name, version);
        break;
      }
    }
  }
  return {
    ...browserTwinHooks,
    get catalogue() {
      return catalogue();
    },
    ensureTwin,
  };
}
