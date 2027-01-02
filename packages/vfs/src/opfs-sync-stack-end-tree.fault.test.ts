/**
 * Fault class: torn-state (docs/process/rules/fault-classes.md). A sync fs call of `OpfsFsSync` out of stack, its
 * `RangeError` caught: the tree in memory is whole, by the maps of the store (per-file layout); no disk. Ceiling:
 * vfs/opfs-sync-call-out-of-stack-tears-the-tree; a fix of all four calls turns the `it.fails` red. Not here:
 * `rmSync('/')`, torn with the stack free too (vfs/opfs-sync-rm-root-leaves-listed-orphans).
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { IndexEntry } from './opfs-preload.ts';
import { OpfsFsSync } from './opfs-sync.ts';
import { dirnameNormalized } from './path.ts';

const bytes = new Uint8Array([7]);
const CALLS: Record<string, (fs: OpfsFsSync) => void> = {
  write: (fs) => fs.writeFileSync('/d/x', bytes),
  'mkdir -p': (fs) => fs.mkdirSync('/d/m/n/o', { recursive: true }),
  'rm -r': (fs) => fs.rmSync('/d', { recursive: true }),
  copy: (fs) => fs.copyFileSync('/d/f', '/d/c'),
};

/** In memory only: no native surface. */
function tree(): OpfsFsSync {
  const fs = new OpfsFsSync({} as FileSystemDirectoryHandle);
  fs.mkdirSync('/d/s', { recursive: true });
  for (const path of ['/d/f', '/d/g', '/d/s/h']) fs.writeFileSync(path, bytes);
  return fs;
}

/** Paths that the index and the list of their directory do not both have, and bytes of no file. */
function torn(fs: OpfsFsSync): string[] {
  const { index, content } = fs as unknown as {
    index: ReadonlyMap<string, IndexEntry>;
    content: ReadonlyMap<string, Uint8Array>;
  };
  const out: string[] = [];
  for (const path of content.keys())
    if (index.get(path)?.kind !== 'file') out.push(`${path} bytes of no file`);
  for (const [path, entry] of index) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (path !== '/' && !index.get(dirnameNormalized(path))?.children?.has(name)) out.push(path);
    for (const child of entry.children ?? [])
      if (!index.has(path === '/' ? `/${child}` : `${path}/${child}`))
        out.push(`${path} lists ${child}`);
  }
  return out;
}

/** `run` once, `height` frames above the end of the stack. */
function atHeight(height: number, run: () => void): void {
  const down = (): number => {
    let below: number;
    try {
      below = down() + 1;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return 0;
    }
    if (below === height) run();
    return below;
  };
  down();
}
const through = (run: () => void, ..._slots: number[]) => run();
/** Less than a frame: between two heights. */
const SLOTS = Array.from({ length: 17 }, (_, n) => new Array<number>(n).fill(0));

interface Seen {
  threw: number;
  returned: number;
  readonly torn: string[];
  readonly tornReturned: string[];
}
const seen = new Map<string, Seen>();

beforeAll(() => {
  vi.stubGlobal(
    'FileSystemFileHandle',
    class {
      createSyncAccessHandle() {}
      createWritable() {}
    },
  );
  for (const [name, call] of Object.entries(CALLS)) {
    // Code that ran.
    for (let n = 0; n < 60; n += 1) call(tree());
    const found: Seen = { threw: 0, returned: 0, torn: [], tornReturned: [] };
    for (let height = 1; height <= 30; height += 1)
      for (const slots of SLOTS) {
        const fs = tree();
        let error: unknown;
        const attempt = () => {
          try {
            call(fs);
          } catch (thrown) {
            error = thrown;
          }
        };
        atHeight(height, () => through(attempt, ...slots));
        if (error !== undefined && !(error instanceof RangeError)) throw error;
        if (error) found.threw += 1;
        else found.returned += 1;
        const to = error ? found.torn : found.tornReturned;
        for (const path of torn(fs)) to.push(`${height}/${slots.length} ${path}`);
      }
    seen.set(name, found);
  }
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it.each(Object.keys(CALLS))(
  '%s: the heights tried reach both sides of its stack; the tree is whole when it returns',
  (name) => {
    const { threw, returned, tornReturned } = seen.get(name) as Seen;
    expect(threw, 'heights tried: none below its bound').toBeGreaterThan(0);
    expect(returned, 'heights tried: none above its bound').toBeGreaterThan(0);
    expect(tornReturned).toEqual([]);
  },
);

it.fails(
  '[fault: torn-state] out of stack, caught: every path of the index is listed by its directory, and no other; no bytes of no file — ceiling: vfs/opfs-sync-call-out-of-stack-tears-the-tree',
  () => {
    expect(
      [...seen].flatMap(([name, { torn: paths }]) => paths.map((path) => `${name} ${path}`)),
    ).toEqual([]);
  },
);
