/**
 * Whether a store keeps modes across a reload (`FsSync.modesKept`, B39): the installer tells it to the
 * link view it installs (`installOpfsFs`: the per-file layout `false`, its modes in memory only; the
 * replica `true`; tests/browser-unit/which-files-layout.spec.ts installs both); a store without the
 * field keeps modes. `which` and `command -v` read the bit only where kept.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FsSync } from './fs-sync.ts';
import { LayeredFsSync } from './layered-fs-sync.ts';
import { LinkResolvingFsSync, linkView } from './links.ts';
import { MemoryFsSync, installMemoryFs, setSyncMirror, syncMirror } from './sync-mirror.ts';

afterEach(() => installMemoryFs());

describe('FsSync.modesKept', () => {
  it('the link view carries what its installer says, and the mirror installed so', () => {
    const store = new MemoryFsSync();
    expect(new LinkResolvingFsSync(store, { modesKept: false }).modesKept).toBe(false);
    expect(new LinkResolvingFsSync(store, { modesKept: true }).modesKept).toBe(true);
    setSyncMirror(store, { modesKept: false });
    expect(syncMirror().modesKept).toBe(false);
  });

  it('a store without the field keeps them', () => {
    const memory: FsSync = new MemoryFsSync();
    expect(memory.modesKept).toBeUndefined();
    expect(linkView(memory).modesKept).toBeUndefined();
    const layered: FsSync = new LayeredFsSync({ get: () => undefined, children: () => [] });
    expect(layered.modesKept).toBeUndefined();
  });
});
