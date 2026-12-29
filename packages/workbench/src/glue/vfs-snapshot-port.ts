import { channelNameFor, openHostBroadcastChannel } from '@riftydev/io/internal/primitives';
/**
 * Worker → Page VFS snapshot bridge (ADR-0076).
 *
 * Reverse of {@link ./vfs-write-port.ts}: that mailbox carries editor writes
 * page→worker; this carries the worker's *project tree* worker→page so the
 * {@link ../components/FileExplorer.tsx | FileExplorer} can show the real Vite
 * project (which lives only in the worker realm's `syncMirror()`). One-way and
 * display-only — the page renders read-only and never writes back, so the
 * bi-directional-sync locking hazard from `vfs-write-port.ts` does not apply.
 *
 * `node_modules` and other heavy/derived dirs are excluded — the worker stays
 * source-of-truth for them and the page never reads them. Small text files
 * inline their bytes (editor can open read-only); large/binary send size only.
 *
 * Playground-local, not `@riftydev/net`: same as the write port — the wire
 * format is a `Vfs`-shaped concern and `@riftydev/net` does not depend on
 * `@riftydev/vfs`. Channel names come from `@riftydev/io`, as net's.
 */

import type { FsSync, VfsDirent } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import {
  SNAPSHOT_EXCLUDE_DIRS,
  SNAPSHOT_MAX_CONTENT_BYTES,
  type VfsDirVersionsUpdate,
  type VfsFileUpdate,
  type VfsSnapshotEntry,
  type VfsSnapshotFrame,
} from '../workbench/project-vfs-contract.ts';
import { type OwnerBridgeKey, ownerBridgeChannelUrl } from './owner-bridge-key.ts';
import type { OwnerVfsRevisionFrame, PathVersion } from './owner-vfs-protocol.ts';

// The queue as it was at load: without COI a program shares this thread and may replace it.
const hostQueueMicrotask = globalThis.queueMicrotask.bind(globalThis);
/** `BroadcastChannel` delivery is async: a sync close cancels the send. */
const closeAfterSend = (channel: { close(): void }) => hostQueueMicrotask(() => channel.close());

export {
  SNAPSHOT_EXCLUDE_DIRS,
  SNAPSHOT_MAX_CONTENT_BYTES,
  type VfsSnapshotEntry,
  type VfsSnapshotFrame,
} from '../workbench/project-vfs-contract.ts';

/**
 * Page→owner readiness handshake frame (ADR-0146). The owner can't know when
 * the page has subscribed (one-way BroadcastChannel, no buffer); historically it
 * blind-republished on a `[300,1200,3000]ms` retry-storm. Instead the page posts
 * this once on subscribe and the owner replies with a fresh snapshot — pull, not
 * spray. Shares the snapshot channel; {@link subscribeVfsSnapshot} ignores it.
 */
export interface VfsSnapshotRequestFrame {
  readonly type: 'snapshot-req';
}

/** The narrow sync-mirror slice {@link collectSnapshot} reads (keeps tests tiny). */
export interface SnapshotSource {
  readonly ownerEpoch: OwnerVfsRevisionFrame['ownerEpoch'];
  readonly treeRevision: OwnerVfsRevisionFrame['treeRevision'];
  readdirSync(path: string): readonly VfsDirent[];
  statSync(path: string): { isFile: boolean; isDirectory: boolean; size?: number };
  readFileBytesSync(path: string): Uint8Array;
  readlinkSync(path: string): string;
  versionOf(path: string): PathVersion | null;
}

export interface CollectOptions {
  readonly exclude?: readonly string[];
  readonly maxContentBytes?: number;
}

/**
 * Walk `root` into a flat {@link VfsSnapshotFrame}, depth-first, dirs before
 * files (matching the explorer's own sort). Excluded directories are recorded
 * (as a dir entry) but never descended into; a link is an entry, never followed.
 * Pure — no DOM, no channels.
 */
export function collectSnapshot(
  fs: SnapshotSource,
  root: string,
  options: CollectOptions = {},
): VfsSnapshotFrame {
  const ownerEpoch = fs.ownerEpoch;
  const treeRevision = fs.treeRevision;
  if (typeof ownerEpoch !== 'string' || ownerEpoch.length === 0) {
    throw new Error('owner snapshot epoch must be non-empty');
  }
  if (!Number.isSafeInteger(treeRevision) || treeRevision < 0) {
    throw new Error(`invalid owner tree revision ${String(treeRevision)}`);
  }
  const exclude = new Set(options.exclude ?? SNAPSHOT_EXCLUDE_DIRS);
  const maxContent = options.maxContentBytes ?? SNAPSHOT_MAX_CONTENT_BYTES;
  const entries: VfsSnapshotEntry[] = [];
  let nodeModulesPresent = false;

  const walk = (dir: string): void => {
    const children = fs.readdirSync(dir);
    const sorted = [...children].sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      const an = a.name.toLowerCase();
      const bn = b.name.toLowerCase();
      return an < bn ? -1 : an > bn ? 1 : 0;
    });
    for (const child of sorted) {
      const path = joinPath(dir, child.name);
      if (child.isSymbolicLink === true) {
        // Shown as a link, never descended (a dir link may loop).
        entries.push(linkEntry(fs, path));
      } else if (child.isDirectory) {
        if (exclude.has(child.name)) {
          if (child.name === 'node_modules') nodeModulesPresent = true;
          continue; // record presence, don't descend
        }
        entries.push(dirEntry(fs, path));
        walk(path);
      } else {
        entries.push(fileEntry(fs, path, maxContent));
      }
    }
  };

  walk(root);
  if (fs.ownerEpoch !== ownerEpoch || fs.treeRevision !== treeRevision) {
    throw new Error(
      `owner identity changed during snapshot collection from ${ownerEpoch}@${String(treeRevision)}`,
    );
  }
  return {
    type: 'snapshot',
    root,
    ownerEpoch,
    treeRevision,
    entries,
    nodeModulesPresent,
  };
}

/** ADR-0611, ADR-0741. A bounded reach ending in a regular file, a link or an empty directory has no
 * descendants to inspect. */
export function collectFileUpdate(
  fs: SnapshotSource & Pick<FsSync, 'lstatSync'>,
  root: string,
  path: string,
): VfsFileUpdate | null {
  if (!path.startsWith(`${root}/`)) return null;
  const ancestors = path
    .slice(root.length + 1)
    .split('/')
    .slice(0, -1);
  if (ancestors.some((name) => SNAPSHOT_EXCLUDE_DIRS.includes(name))) return null;
  const { ownerEpoch, treeRevision } = fs;
  const stat = fs.lstatSync(path);
  if (
    stat.isDirectory &&
    (SNAPSHOT_EXCLUDE_DIRS.includes(path.slice(path.lastIndexOf('/') + 1)) ||
      fs.readdirSync(path).length > 0)
  ) {
    return null;
  }
  let dir = root;
  const entries: VfsSnapshotEntry[] = [];
  for (const name of ancestors) {
    dir = joinPath(dir, name);
    entries.push(dirEntry(fs, dir));
  }
  if (stat.isDirectory) entries.push(dirEntry(fs, path));
  else if (stat.isSymbolicLink) entries.push(linkEntry(fs, path));
  else entries.push(fileEntry(fs, path, SNAPSHOT_MAX_CONTENT_BYTES));
  if (fs.ownerEpoch !== ownerEpoch || fs.treeRevision !== treeRevision) {
    throw new Error('owner identity changed during file collection');
  }
  return { type: 'file-update', root, ownerEpoch, treeRevision, entries };
}

export function collectDirVersions(
  fs: SnapshotSource,
  root: string,
  ancestors: ReadonlySet<string>,
): VfsDirVersionsUpdate {
  const { ownerEpoch, treeRevision } = fs;
  const entries = Array.from(ancestors, (path) => dirEntry(fs, path));
  if (fs.ownerEpoch !== ownerEpoch || fs.treeRevision !== treeRevision) {
    throw new Error('owner identity changed during dir-versions collection');
  }
  return { type: 'dir-versions', root, ownerEpoch, treeRevision, entries };
}

function fileEntry(fs: SnapshotSource, path: string, maxContent: number): VfsSnapshotEntry {
  const size = fs.statSync(path).size ?? 0;
  const version = requiredVersion(fs, path);
  if (size > maxContent) {
    return { path, kind: 'file', size, version, contentOmitted: 'size-cap' };
  }
  const content = fs.readFileBytesSync(path);
  return { path, kind: 'file', size: content.byteLength, content, version };
}

function dirEntry(fs: SnapshotSource, path: string): VfsSnapshotEntry {
  return { path, kind: 'dir', size: 0, version: requiredVersion(fs, path) };
}

function linkEntry(fs: SnapshotSource, path: string): VfsSnapshotEntry {
  const target = fs.readlinkSync(path);
  const size = new TextEncoder().encode(target).byteLength;
  return { path, kind: 'link', size, target, version: requiredVersion(fs, path) };
}

function requiredVersion(fs: SnapshotSource, path: string): PathVersion {
  const version = fs.versionOf(path);
  if (version === null) throw new Error(`owner VFS version missing for snapshot path ${path}`);
  return version;
}

/** Synthetic channel URL keyed by the owner bridge key (mirrors the write port's). */
function snapshotChannelUrl(key: OwnerBridgeKey): string {
  return ownerBridgeChannelUrl('vfs-snapshot', key);
}

/**
 * Worker-side publisher. Posts a full-tree frame, received asynchronously.
 * Per-call open/close keeps it stateless — published on discrete events (seed,
 * install done, each watcher change), not a hot loop.
 */
export function publishVfsSnapshot(key: OwnerBridgeKey, frame: VfsSnapshotFrame): void {
  const channel = openHostBroadcastChannel(channelNameFor(snapshotChannelUrl(key)));
  channel.postMessage(frame);
  closeAfterSend(channel);
}

/**
 * Page-side subscriber. Invokes `onFrame` for every snapshot the worker
 * publishes on `port`. Returns a teardown that closes the channel.
 */
export function subscribeVfsSnapshot(
  key: OwnerBridgeKey,
  onFrame: (frame: VfsSnapshotFrame) => void,
): () => void {
  const channel = openHostBroadcastChannel(channelNameFor(snapshotChannelUrl(key)));
  const onMessage = (event: MessageEvent): void => {
    const frame = event.data as VfsSnapshotFrame;
    if (frame && frame.type === 'snapshot') onFrame(frame);
  };
  channel.addEventListener('message', onMessage as unknown as EventListener);
  let torn = false;
  return (): void => {
    if (torn) return;
    torn = true;
    channel.removeEventListener('message', onMessage as unknown as EventListener);
    channel.close();
  };
}

/**
 * Page side. Ask the owner to (re)publish its snapshot now — the readiness
 * handshake (ADR-0146). Posted once when the page subscribes; pairs with the
 * owner's startup publish so the initial sync is deterministic whichever side
 * comes up first, without the old blind-retry timers.
 */
export function requestVfsSnapshot(key: OwnerBridgeKey): void {
  const channel = openHostBroadcastChannel(channelNameFor(snapshotChannelUrl(key)));
  channel.postMessage({ type: 'snapshot-req' } satisfies VfsSnapshotRequestFrame);
  closeAfterSend(channel);
}

/**
 * Owner side. Run `publish` on every page `snapshot-req`. The owner's startup
 * publish covers a page that subscribed first; this covers a page that
 * subscribes (or reloads) after the owner is already serving. Returns a
 * teardown that closes the channel.
 */
export function serveSnapshotRequests(key: OwnerBridgeKey, publish: () => void): () => void {
  const channel = openHostBroadcastChannel(channelNameFor(snapshotChannelUrl(key)));
  const onMessage = (event: MessageEvent): void => {
    const frame = event.data as { readonly type?: unknown };
    if (frame && frame.type === 'snapshot-req') publish();
  };
  channel.addEventListener('message', onMessage as unknown as EventListener);
  let torn = false;
  return (): void => {
    if (torn) return;
    torn = true;
    channel.removeEventListener('message', onMessage as unknown as EventListener);
    channel.close();
  };
}
