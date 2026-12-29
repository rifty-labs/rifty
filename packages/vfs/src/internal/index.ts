/**
 * `@riftydev/vfs/internal` — internal entry point for symbols that exist to
 * wire the runtime together but are NOT part of `@riftydev/vfs`'s stable
 * public surface.
 *
 * Imports from this entry point are only allowed from inside the rifty
 * workspace (no consumer outside the monorepo should rely on these). The
 * goal is to keep the public `@riftydev/vfs` API ({@link Vfs},
 * {@link OpfsVfs}, {@link MemoryVfs}, path helpers, error class) small and
 * stable while still letting other packages (runtime-js, shell, etc.)
 * reach the swap-in registry helpers.
 *
 * No OPFS code: `.` re-exports the OPFS backend, so a realm whose starter leaves OPFS out
 * (`./internal/opfs`) takes `.`'s other values from here: a dev server serves every re-export as a
 * request, and a bundler's split counts it as reach (one `VfsError` from `.` puts OPFS code in that
 * chunk's graph). Types may still come from `.`.
 *
 * Promoting something from `internal` to the public surface is an
 * IRREVERSIBLE decision per CLAUDE.md (touches the public API between
 * packages). Demoting from public to `internal` is also IRREVERSIBLE
 * because consumers may import the name.
 */

export { hostDigest } from '../host-bytes.ts';
export {
  setSyncMirror,
  setAsyncVfs,
  resetSyncMirror,
  installMemoryFs,
  createMemoryFs,
  copyOnReadFs,
  consumeOwnedReadBytes,
  MemoryFsSync,
  type MemoryNode,
  syncMirror,
  syncStore,
  asyncVfs,
} from '../sync-mirror.ts';
export {
  type LinkMount,
  type LinkRealm,
  LinkResolvingFsSync,
  type LinkViewOptions,
  linkStore,
  retainOwner,
  linkView,
  mountedLinkRealm,
} from '../links.ts';
export { LinkResolvingVfs } from '../links-async.ts';
export { hardLink } from '../hard-link.ts';
export { isSocketTarget, socketTarget } from '../socket-file.ts';
export { MemoryBackend } from '../memory-backend.ts';
export { type OpenFileLayer, layeredFile, shownDirectory } from '../open-file/layer.ts';
export {
  LayeredFsSync,
  type DescribedNode,
  type EntryTimes,
  type LayerRow,
  type TemplateEntry,
  type TemplateIndex,
} from '../layered-fs-sync.ts';
export { assertReadRange, assertWriteRange, replicaRetry, type ReplicaRetry } from '../fs-sync.ts';
export {
  type AskedPath,
  absoluteWalkPath,
  assertLinkTarget,
  askedPath,
  walkPath,
  basename,
  dirname,
  isAbsolute,
  joinPath,
  normalizePath,
} from '../path.ts';
export { assertReadWindow, NotImplementedError, VfsError } from '../errors.ts';
export { isNodeInterpreter, parseInterpreterLine, splitEnvArguments } from '../interpreter-line.ts';
export { guardVfsMutations } from '../mutation-intent.ts';
export { countMount, countWrites, setWriteCount, writeCount } from '../write-count.ts';
export { type StoreSpace, setStoreSpace, storeSpace } from '../store-space.ts';

export { mirrorReads } from '../mirror/client.ts';
export { mirrorBuffer, mirrorSupported } from '../mirror/layout.ts';
export { ShmMirrorPublisher } from '../mirror/publisher.ts';
export { initializeBackend } from '../boot.ts';
export type { OpfsLayoutIssue } from '../opfs-replica-types.ts';
export { takeTurns } from '../turns.ts';
