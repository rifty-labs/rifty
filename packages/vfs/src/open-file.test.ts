/**
 * ADR-0645: `openFileSync` gives the file, not its path, in every store. The rows are what live Node's fd does
 * (`packages/isolate-host/tests/fixtures/fs-streams/open-file.cjs` compares them with it, program by program).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VfsError } from './errors.ts';
import type { FsSync, OpenFile } from './fs-sync.ts';
import { LayeredFsSync, type TemplateEntry } from './layered-fs-sync.ts';
import { LinkResolvingFsSync } from './links.ts';
import { type DirNode, type FileNode, MemoryBackend } from './memory-backend.ts';
import type { IndexEntry } from './opfs-preload.ts';
import type { ReplicaPersistence } from './opfs-replica-types.ts';
import { OpfsFsSync, type PairedAsyncSurface } from './opfs-sync.ts';
import type { FsStat } from './stat-metadata.ts';
import { MemoryFsSync } from './sync-mirror.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const all = (f: OpenFile) => text(f.readRangeSync(0, 1000));
const mode = (s: FsStat) => (s.mode ?? 0) & 0o777;
const flushed = (fs: FsSync) => (fs as Partial<OpfsFsSync>).flush?.();
const at = (fs: FsSync, path: string) => text(fs.readFileBytesSync(path));
function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as VfsError).code ?? String(error);
  }
  return 'none';
}

/** A native directory: what the store removes there leaves `drop`'s disk; bytes come by the paired surface. */
const native = (path: string, drop: (path: string) => void): FileSystemDirectoryHandle =>
  ({
    kind: 'directory',
    getDirectoryHandle: async (name: string) => native(`${path}/${name}`, drop),
    removeEntry: async (name: string) => drop(`${path}/${name}`),
  }) as unknown as FileSystemDirectoryHandle;

/** What each OPFS store persisted, by path. */
const disks = new WeakMap<FsSync, Map<string, string>>();
const later = () => new Promise((r) => setTimeout(r, 0));
function opfs(layout: 'files' | 'replica', written: string[] = []): OpfsFsSync {
  const disk = new Map<string, string>();
  const drop = (path: string) => {
    for (const p of disk.keys()) if (`${p}/`.startsWith(`${path}/`)) disk.delete(p);
  };
  // Every effect lands later than its call, as on a disk: bytes changed under it would show.
  const surface: PairedAsyncSurface = {
    readFile: (path) => Promise.resolve(bytes(disk.get(path) ?? '')),
    writeFile: async (path, data) => {
      await later();
      disk.set(path, text(data));
      written.push(text(data));
    },
    rm: async (path) => {
      await later();
      drop(path);
    },
  };
  const replica: ReplicaPersistence = {
    assertWritable: () => {},
    commit: async (_ops, records) => {
      await later();
      for (const r of records) {
        if (r.kind === 'delete') drop(r.path);
        else if (r.kind === 'file') disk.set(r.path, text(r.bytes));
      }
      return { base: false };
    },
    closeAfter: () => {},
  };
  const fs = new OpfsFsSync(native('', drop), surface, layout === 'replica' ? { replica } : {});
  disks.set(fs, disk);
  return fs;
}

/** `/t/a` of the template. */
function layered(): LayeredFsSync {
  const times = { mtimeMs: 1, atimeMs: 1, ctimeMs: 1, birthtimeMs: 1 };
  const none = new Uint8Array(0);
  const entries = new Map<string, TemplateEntry>([
    ['/', { dir: true, bytes: none, mode: 0o755, ...times }],
    ['/t', { dir: true, bytes: none, mode: 0o755, ...times }],
    ['/t/a', { dir: false, bytes: bytes('AAAA'), mode: 0o644, ...times }],
  ]);
  const names: Record<string, readonly string[]> = { '/': ['t'], '/t': ['a'] };
  return new LayeredFsSync({ get: (p) => entries.get(p), children: (p) => names[p] ?? [] });
}

const seeded = (fs: FsSync): FsSync => {
  fs.mkdirSync('/t', {});
  fs.writeFileSync('/t/a', bytes('AAAA'));
  return fs;
};
const STORES: ReadonlyArray<[string, () => FsSync]> = [
  ['memory', () => seeded(new MemoryFsSync())],
  ['template layer', layered],
  ['links view', () => seeded(new LinkResolvingFsSync(new MemoryFsSync()))],
  ['OPFS files', () => seeded(opfs('files'))],
  ['OPFS replica', () => seeded(opfs('replica'))],
];

beforeEach(() => vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true));
afterEach(() => vi.restoreAllMocks());

describe.each(STORES)('an open file, %s', (_name, make) => {
  it('sees every change of the file made by path, and the path sees its', () => {
    const fs = make();
    const f = fs.openFileSync('/t/a');
    const { ino } = fs.statSync('/t/a').metadata as { ino: number };
    expect([f.ino, f.pathSync(), all(f), f.statSync().nlink]).toEqual([ino, '/t/a', 'AAAA', 1]);
    fs.writeFileSync('/t/a', bytes('longer than it was'));
    expect(all(f)).toBe('longer than it was');
    fs.writeFileSync('/t/a', bytes('b'));
    fs.writeFileRangeSync('/t/a', bytes('cc'), null);
    expect([all(f), f.statSync().size]).toEqual(['bcc', 3]);
    expect(f.writeRangeSync(bytes('ZZ'), 4)).toBe(6);
    expect(f.writeRangeSync(bytes('!'), null)).toBe(7);
    expect(at(fs, '/t/a')).toBe('bcc\0ZZ!');
    f.truncateSync(2);
    expect(at(fs, '/t/a')).toBe('bc');
    f.truncateSync(3);
    expect(at(fs, '/t/a')).toBe('bc\0');
    f.utimes(1000, 2000);
    f.chmodSync(0o600);
    const now = fs.statSync('/t/a');
    expect([now.atime, now.mtime, mode(now), now.metadata?.ino]).toEqual([1000, 2000, 0o600, ino]);
  });

  it('keeps its file through a rename of it and of a directory above it', () => {
    const fs = make();
    const f = fs.openFileSync('/t/a');
    fs.renameSync('/t/a', '/t/b');
    fs.writeFileSync('/t/a', bytes('other'));
    f.writeRangeSync(bytes('1'), 0);
    expect([f.pathSync(), all(f), at(fs, '/t/b'), at(fs, '/t/a')]).toEqual([
      '/t/b',
      '1AAA',
      '1AAA',
      'other',
    ]);
    fs.renameSync('/t', '/u');
    fs.mkdirSync('/t', {});
    fs.writeFileSync('/t/b', bytes('other'));
    f.writeRangeSync(bytes('2'), 1);
    expect([f.pathSync(), at(fs, '/u/b'), at(fs, '/t/b')]).toEqual(['/u/b', '12AA', 'other']);
  });

  const LOST: ReadonlyArray<[string, (fs: FsSync) => void]> = [
    ['unlinked', (fs) => fs.rmSync('/t/a', {})],
    [
      'replaced by a rename',
      (fs) => {
        fs.writeFileSync('/n', bytes('other'));
        fs.renameSync('/n', '/t/a');
      },
    ],
    [
      'unlinked, another file at the path',
      (fs) => {
        fs.rmSync('/t/a', {});
        fs.writeFileSync('/t/a', bytes('other'));
      },
    ],
    [
      'unlinked, a directory at the path',
      (fs) => {
        fs.rmSync('/t/a', {});
        fs.mkdirSync('/t/a', {});
      },
    ],
    [
      'renamed, then unlinked',
      (fs) => {
        fs.renameSync('/t/a', '/t/b');
        fs.rmSync('/t/b', {});
      },
    ],
    ['gone with its directory', (fs) => fs.rmSync('/t', { recursive: true })],
  ];
  it.each(LOST)(
    '%s: the file lives on for its holders, and nothing else changes',
    async (_n, lose) => {
      const fs = make();
      const f = fs.openFileSync('/t/a');
      const second = fs.openFileSync('/t/a');
      const { mtime } = f.statSync();
      lose(fs);
      const rest = () =>
        fs.existsSync('/t/a') && fs.statSync('/t/a').isFile
          ? at(fs, '/t/a')
          : String(fs.existsSync('/t/a'));
      const before = rest();
      const lost = f.statSync();
      expect([f.pathSync(), all(f), lost.nlink, lost.size, lost.mtime]).toEqual([
        null,
        'AAAA',
        0,
        4,
        mtime,
      ]);
      expect(lost.metadata?.ino).toBe(f.ino);
      f.writeRangeSync(bytes('zz'), 1);
      f.writeRangeSync(bytes('!'), null);
      expect(all(second)).toBe('AzzA!');
      f.truncateSync(3);
      f.utimes(1000, 2000);
      f.chmodSync(0o600);
      expect(f.syncFile()).toBeUndefined();
      f.closeSync();
      const st = second.statSync();
      expect([all(second), st.mtime, mode(st)]).toEqual(['Azz', 2000, 0o600]);
      expect(rest()).toBe(before);
      if (fs.existsSync('/t/a')) expect(fs.statSync('/t/a').metadata?.ino).not.toBe(f.ino);
      // The disk holds the tree, never a file with no name.
      await flushed(fs);
      expect([...(disks.get(fs)?.values() ?? [])].filter((v) => v.includes('A'))).toEqual([]);
    },
  );

  it('a write position that is no offset is refused, the file as it was', () => {
    const fs = make();
    const f = fs.openFileSync('/t/a');
    for (const position of [0.5, -1, Number.NaN])
      expect(() => f.writeRangeSync(bytes('X'), position)).toThrow(TypeError);
    expect(all(f)).toBe('AAAA');
  });

  it.each(['path', 'unlinked'])(
    'loses nothing to a program’s setter `%s` on Object.prototype',
    (key) => {
      const fs = make();
      let read: string[] = [];
      Object.defineProperty(Object.prototype, key, { configurable: true, get() {}, set() {} });
      try {
        const f = fs.openFileSync('/t/a');
        read = [all(f)];
        fs.rmSync('/t/a', {});
        read.push(all(f));
      } finally {
        Reflect.deleteProperty(Object.prototype, key);
      }
      expect(read).toEqual(['AAAA', 'AAAA']);
    },
  );

  it('a directory: its stat and times, no bytes', () => {
    const fs = make();
    const d = fs.openFileSync('/t');
    expect(code(() => d.readRangeSync(0, 1))).toBe('EISDIR');
    d.utimes(1000, 2000);
    expect([d.statSync().isDirectory, fs.statSync('/t').mtime]).toEqual([true, 2000]);
    fs.rmSync('/t', { recursive: true });
    expect([d.pathSync(), d.statSync().isDirectory]).toEqual([null, true]);
  });

  it('nothing there: ENOENT, and ENOTDIR through a file', () => {
    const fs = make();
    expect(code(() => fs.openFileSync('/t/none'))).toBe('ENOENT');
    expect(code(() => fs.openFileSync('/t/a/x'))).toBe('ENOTDIR');
  });

  it('a rewrite between two appends, nothing read between', () => {
    const fs = make();
    const f = fs.openFileSync('/t/a');
    f.writeRangeSync(bytes('+'), null);
    fs.writeFileSync('/t/a', bytes('n'));
    f.writeRangeSync(bytes('ew'), null);
    expect(all(f)).toBe('new');
  });

  it('bytes read before a write stay as they were', async () => {
    const fs = make();
    const f = fs.openFileSync('/t/a');
    const held: Array<[Uint8Array, string]> = [
      [fs.readFileBytesSync('/t/a'), 'AAAA'],
      [f.readRangeSync(0, 4), 'AAAA'],
      [fs.readFileRangeSync('/t/a', 1, 2), 'AA'],
    ];
    const writes: ReadonlyArray<[() => void, string]> = [
      [() => fs.writeFileSync('/t/a', bytes('b')), 'b'],
      [() => fs.writeFileSync('/t/a', bytes('longer than it was')), 'longer than it was'],
      [() => fs.writeFileRangeSync('/t/a', bytes('XXXXXX'), 0), 'XXXXXX than it was'],
      [() => f.writeRangeSync(bytes('YY'), 0), 'YYXXXX than it was'],
      [() => f.truncateSync(1), 'Y'],
      [() => f.writeRangeSync(bytes('ZZ'), null), 'YZZ'],
      [() => f.truncateSync(4), 'YZZ\0'],
    ];
    for (const [write, now] of writes) {
      write();
      held.push([fs.readFileBytesSync('/t/a'), now]);
      expect(held.map(([b]) => text(b))).toEqual(held.map(([, t]) => t));
    }
    await flushed(fs);
    const disk = disks.get(fs);
    if (disk) expect(disk.get('/t/a')).toBe('YZZ\0');
  });
});

describe('memory: a removed tree', () => {
  it.each([['/t'], ['/']])('an open file of %s holds no other file of it', (removed) => {
    const store = new MemoryBackend();
    store.mkdir('/t/deep', { recursive: true });
    for (const path of ['/t/a', '/t/big', '/t/deep/a', '/t/deep/big'])
      store.writeFile(path, bytes(path));
    const open = [store.open('/t/a'), store.open('/t/deep/a')];
    store.rm(removed, { recursive: true });
    for (const { node } of open)
      for (let dir = node?.parent; dir !== undefined; dir = dir.parent)
        expect([...dir.children.keys()]).toEqual([]);
  });

  it('so do a directory open in it and a file open below that directory', () => {
    const store = new MemoryBackend();
    store.mkdir('/t/open/mid', { recursive: true });
    for (const path of ['/t/big', '/t/open/big', '/t/open/mid/a', '/t/open/mid/big'])
      store.writeFile(path, bytes(path));
    const open = [store.open('/t/open'), store.open('/t/open/mid/a')];
    const [dir, file] = open.map(({ node }) => node) as [DirNode, FileNode];
    store.rm('/t', { recursive: true });
    expect([dir.parent, [...dir.children.keys()], file.parent]).toEqual([undefined, [], undefined]);
    expect([store.pathOf(dir), store.pathOf(file)]).toEqual([null, null]);
  });

  it('a file is open until its last close, each handle closing once', () => {
    const removed = (closes: (one: OpenFile, two: OpenFile) => void) => {
      const store = new MemoryBackend();
      const fs = new MemoryFsSync(store);
      fs.mkdirSync('/t', {});
      fs.writeFileSync('/t/a', bytes('AAAA'));
      const node = store.resolve('/t/a');
      closes(fs.openFileSync('/t/a'), fs.openFileSync('/t/a'));
      fs.rmSync('/t', { recursive: true });
      return node?.parent === undefined ? 'cut' : 'not open';
    };
    const once = removed((one) => {
      one.closeSync();
      one.closeSync();
    });
    const both = removed((one, two) => {
      one.closeSync();
      two.closeSync();
    });
    expect([once, both]).toEqual(['cut', 'not open']);
  });
});

describe('template layer: a change by handle is in the state', () => {
  const CHANGES: ReadonlyArray<[string, (f: OpenFile) => void]> = [
    ['write', (f) => f.writeRangeSync(bytes('Z'), 0)],
    ['truncate', (f) => f.truncateSync(1)],
    ['utimes', (f) => f.utimes(1000, 2000)],
    ['chmod', (f) => f.chmodSync(0o600)],
  ];
  it.each(CHANGES)('%s', (_n, change) => {
    const fs = layered();
    const rows = () => {
      const out: string[] = [];
      fs.describe((n) => out.push(`${n.kind} ${n.path}`));
      return out;
    };
    const f = fs.openFileSync('/t/a');
    expect(rows()).toEqual(['dir /', 'lazy /t']);
    change(f);
    expect(rows()).toEqual(['dir /', 'dir /t', 'file /t/a']);
  });
});

describe('OPFS: writes already queued', () => {
  it('each persists the bytes of its own moment', async () => {
    const written: string[] = [];
    const fs = seeded(opfs('files', written));
    fs.writeFileSync('/t/a', bytes('longer than it was'));
    fs.writeFileSync('/t/a', bytes('b'));
    fs.openFileSync('/t/a').writeRangeSync(bytes('c'), null);
    await flushed(fs);
    expect(written).toEqual(['AAAA', 'longer than it was', 'b', 'bc']);
  });

  it('a file whose bytes were never loaded is no open file: EIO at the open', async () => {
    const fs = seeded(opfs('files')) as OpfsFsSync;
    await fs.flush();
    const f = fs.openFileSync('/t/a');
    (fs as unknown as { content: Map<string, Uint8Array> }).content.delete('/t/a');
    expect(code(() => fs.openFileSync('/t/a'))).toBe('EIO');
    expect(code(() => f.readRangeSync(0, 1))).toBe('EIO');
  });

  it('the index read again from the disk: another entry at the path is not the open file', () => {
    const fs = seeded(opfs('files')) as OpfsFsSync;
    const f = fs.openFileSync('/t/a');
    const { index } = fs as unknown as { index: Map<string, IndexEntry> };
    index.set('/t/a', { ...(index.get('/t/a') as IndexEntry) });
    expect(code(() => f.writeRangeSync(bytes('Z'), 0))).toBe('ENOENT');
    expect(at(fs, '/t/a')).toBe('AAAA');
  });

  it('a file read back from the disk, no time recorded: the same time after the unlink', () => {
    const fs = seeded(opfs('files')) as OpfsFsSync;
    (fs as unknown as { times: Map<string, unknown> }).times.delete('/t/a');
    const f = fs.openFileSync('/t/a');
    const { atime, mtime } = f.statSync();
    fs.rmSync('/t/a', {});
    expect(f.statSync()).toMatchObject({ atime, mtime, nlink: 0 });
    expect(mtime).toBeGreaterThan(0);
  });
});
