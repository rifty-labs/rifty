/**
 * Whether a store keeps modes across a reload (`FsSync.modesKept`, B39): the OPFS store says it (the
 * per-file layout `false`, its modes in memory only; the replica `true`;
 * tests/browser-unit/which-files-layout.spec.ts installs both), a link view its store's; a store
 * without the field keeps modes. `which` and `command -v` read the bit only where kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FsSync } from './fs-sync.ts';
import { LayeredFsSync } from './layered-fs-sync.ts';
import { linkView } from './links.ts';
import { OpfsFsSync } from './opfs-sync.ts';
import {
  MemoryFsSync,
  installMemoryFs,
  setSyncMirror,
  syncMirror,
  syncStore,
} from './sync-mirror.ts';

// The realm's reading: Node has no OPFS.
beforeEach(() => void vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true));
afterEach(() => {
  vi.restoreAllMocks();
  installMemoryFs();
});

const opfs = (replica: boolean) =>
  new OpfsFsSync(
    {} as FileSystemDirectoryHandle,
    { readFile: vi.fn(), writeFile: vi.fn(), rm: vi.fn() },
    replica
      ? { replica: { assertWritable() {}, commit: async () => ({ base: false }), closeAfter() {} } }
      : {},
  );

describe('FsSync.modesKept', () => {
  it.each([
    ['per-file layout', false],
    ['replica', true],
  ])('%s: the store says it, and every view of it', (_layout, kept) => {
    const store = opfs(kept);
    expect(store.modesKept).toBe(kept);
    // `new Shell({ fileSystem })` takes a view of what it is given: the mirror or the store itself.
    expect(linkView(store).modesKept).toBe(kept);
    setSyncMirror(store);
    expect(syncMirror().modesKept).toBe(kept);
    expect(linkView(syncStore()).modesKept).toBe(kept);
  });

  it('a store without the field keeps them', () => {
    const memory: FsSync = new MemoryFsSync();
    expect(memory.modesKept).toBeUndefined();
    expect(linkView(memory).modesKept).toBeUndefined();
    const layered: FsSync = new LayeredFsSync({ get: () => undefined, children: () => [] });
    expect(layered.modesKept).toBeUndefined();
  });
});
