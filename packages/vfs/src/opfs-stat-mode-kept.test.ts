/**
 * `FsStat.modeKept` (B39): the OPFS per-file layout's modes live in memory only, each of its stats
 * says so, a mode set in this session too (a reload drops it); a store that keeps modes has no field.
 * `which` and `command -v` read the bit where it is kept. Every wrapper:
 * workbench `stat-mode-kept-wrappers.test.ts`.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FsSync } from './fs-sync.ts';
import { OpfsFsSync } from './opfs-sync.ts';
import { MemoryFsSync } from './sync-mirror.ts';

// The realm's reading: Node has no OPFS.
beforeEach(() => void vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true));
afterEach(() => void vi.restoreAllMocks());

const opfs = (replica: boolean) =>
  new OpfsFsSync(
    {} as FileSystemDirectoryHandle,
    { readFile: vi.fn(), writeFile: vi.fn(), rm: vi.fn() },
    replica
      ? { replica: { assertWritable() {}, commit: async () => ({ base: false }), closeAfter() {} } }
      : {},
  );

/** Every stat a store gives of a file and its directory, before and after a `chmod` of this session. */
function stats(fs: FsSync) {
  fs.mkdirSync('/d', {});
  fs.writeFileSync('/d/f', new Uint8Array(1), 0o755);
  const all = () =>
    ['/d/f', '/d', '/'].flatMap((path) => [
      fs.statSync(path),
      fs.lstatSync(path),
      fs.statSyncOrNull(path)!,
      fs.openFileSync(path).statSync(),
    ]);
  const before = all();
  fs.chmodSync('/d/f', 0o600);
  return [...before, ...all()];
}

it('the per-file layout: in each of its stats, `false`', () => {
  expect(new Set(stats(opfs(false)).map((stat) => stat.modeKept))).toEqual(new Set([false]));
});

it.each([
  ['replica', () => opfs(true)],
  ['memory', () => new MemoryFsSync()],
])('%s: no field', (_name, make) => {
  for (const stat of stats(make())) expect(stat).not.toHaveProperty('modeKept');
});
