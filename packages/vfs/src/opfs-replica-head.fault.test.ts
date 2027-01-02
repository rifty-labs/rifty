/**
 * Fault classes: torn-state × corrupt-input × quota-perm-fail (docs/process/rules/fault-classes.md).
 * Real `OpfsFsSync` + `OpfsReplicaStore`; a listed segment is damaged on the disk (zeroed, or the bytes of
 * a file in it cannot be read) and a read finds it while the HEAD of an append is being closed, after a
 * refused tree or not. That HEAD lands listing the damaged segment: the batch is not reported saved, and
 * the next commit writes the whole tree. A read that fails on a segment HEAD no longer lists asks for none.
 * The native OPFS is the absent browser API (a map of files, each replaced on `close`; a write over `room`
 * is refused).
 */
import { afterEach, expect, it, vi } from 'vitest';
import { OpfsReplicaStore } from './opfs-replica-store.ts';
import { OpfsFsSync, type PairedAsyncSurface } from './opfs-sync.ts';

/** The disk's answer to a read of a Blob; wrapped before `host-bytes.ts` takes it at load. */
const unreadable = vi.hoisted(() => {
  /** A Blob → when its read fails. */
  const blobs = new WeakMap<Blob, Promise<void>>();
  const native = Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer = function () {
    const failing = blobs.get(this);
    if (!failing) return native.call(this);
    return failing.then(() => {
      throw new DOMException('native-read-denied', 'NotReadableError');
    });
  };
  return blobs;
});

const KB = 1024;
const MB = 1024 * KB;

interface Disk {
  room: number;
  refused: number;
  /** The file with bad sectors under its content: any read of 1 KiB or more fails, its metadata reads. */
  bad?: string;
  /** Its reads fail only then. */
  slow?: Promise<void>;
  /** Awaited before HEAD is replaced. */
  atHead?: () => Promise<void>;
}

function nativeOpfs(files: Map<string, Uint8Array<ArrayBuffer>>, disk: Disk) {
  class NativeFile {
    constructor(readonly name: string) {}
    async getFile() {
      const file = new File([files.get(this.name) ?? new Uint8Array()], this.name);
      if (this.name !== disk.bad) return file;
      const slice = file.slice.bind(file);
      file.slice = (...range) => {
        const part = slice(...range);
        if (part.size >= KB) unreadable.set(part, disk.slow ?? Promise.resolve());
        return part;
      };
      unreadable.set(file, disk.slow ?? Promise.resolve());
      return file;
    }
    async createSyncAccessHandle() {
      return { close() {} };
    }
    async createWritable() {
      let next = new Uint8Array();
      return {
        write: async (bytes: Uint8Array<ArrayBuffer>) => {
          next = new Uint8Array(bytes);
        },
        close: async () => {
          if (this.name === 'HEAD') await disk.atHead?.();
          if (next.length > disk.room) {
            disk.refused++;
            throw new DOMException('no-room', 'QuotaExceededError');
          }
          files.set(this.name, next as Uint8Array<ArrayBuffer>);
        },
        abort: async () => {},
      };
    }
  }
  vi.stubGlobal('FileSystemFileHandle', NativeFile);
  const directory = {
    getDirectoryHandle: async () => directory,
    async *[Symbol.asyncIterator]() {
      yield ['.rifty-replica-v1', directory];
    },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      return new NativeFile(name);
    },
    removeEntry: async (name: string) => files.delete(name),
  };
  return directory as unknown as FileSystemDirectoryHandle;
}

const surface: PairedAsyncSurface = {
  readFile: () => Promise.reject(new Error('replica reads its image')),
  writeFile: () => Promise.reject(new Error('replica writes its image')),
  rm: () => Promise.reject(new Error('replica writes its image')),
};

const mounted: OpfsFsSync[] = [];
afterEach(() => {
  for (const fs of mounted.splice(0)) fs.closeAll();
  vi.unstubAllGlobals();
});

async function mount(files: Map<string, Uint8Array<ArrayBuffer>>, disk: Disk) {
  const { store, images } = await OpfsReplicaStore.open(nativeOpfs(files, disk));
  const fs = new OpfsFsSync(nativeOpfs(files, disk), surface, {
    replica: store,
    initialImage: images,
  });
  mounted.push(fs);
  return { fs, store, issue: store.layoutIssue?.kind };
}

const listed = (files: Map<string, Uint8Array<ArrayBuffer>>) =>
  (JSON.parse(new TextDecoder().decode(files.get('HEAD'))) as { segments: string[] }).segments;

for (const { damage, refusedTree } of [
  { damage: 'zeroed', refusedTree: true },
  { damage: 'zeroed', refusedTree: false },
  { damage: 'unreadable', refusedTree: false },
])
  it(`a HEAD that lands while a read finds a listed segment ${damage} does not certify its batch${refusedTree ? ', after a refused tree' : ''}`, async () => {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const disk: Disk = { room: Number.POSITIVE_INFINITY, refused: 0 };
    const { fs, store } = await mount(files, disk);
    fs.writeFileSync('/dep', new Uint8Array(512 * KB).fill(1));
    expect((await fs.flush()).total).toBe(0);
    if (refusedTree) {
      // 4 MiB of garbage: the next commit is due for the whole tree.
      fs.writeFileSync('/big', new Uint8Array(4 * MB).fill(2));
      expect((await fs.flush()).total).toBe(0);
      fs.writeFileSync('/big', Uint8Array.of(3));
      expect((await fs.flush()).total).toBe(0);
      // The tree (/dep) does not fit, the batch does.
      disk.room = 64 * KB;
    }
    const seed = `segment-${listed(files)[0]}.bin`;
    if (damage === 'zeroed') files.set(seed, new Uint8Array(files.get(seed)?.length ?? 0));
    else disk.bad = seed;
    let read: unknown = null;
    disk.atHead = async () => {
      disk.atHead = undefined;
      read = await store.readFile('/dep').then(
        () => 'read',
        (error: Error) => error.name,
      );
    };
    fs.writeFileSync('/final', Uint8Array.of(4));
    const report = await fs.flush();
    expect(read, 'the read reached the damage while HEAD was being written').not.toBe('read');
    expect(read).not.toBeNull();
    expect(disk.refused, 'the tree was refused, its batch alone landed').toBe(refusedTree ? 1 : 0);
    expect(report.total, 'a batch HEAD lists beside a segment found damaged is not saved').toBe(1);
    // The disk has room again; the retry writes the whole tree.
    disk.room = Number.POSITIVE_INFINITY;
    fs.writeFileSync('/dep', new Uint8Array(512 * KB).fill(5));
    expect((await fs.flush()).total).toBe(0);
    expect(listed(files)).toHaveLength(1);
    const live = {
      final: [...fs.readFileBytesSync('/final')],
      dep: fs.readFileBytesSync('/dep')[0],
    };
    fs.closeAll();
    const reopened = await mount(files, disk);
    expect(reopened.issue).toBeUndefined();
    expect({
      final: [...reopened.fs.readFileBytesSync('/final')],
      dep: reopened.fs.readFileBytesSync('/dep')[0],
    }).toEqual(live);
  });

it('a read that fails on a segment the landed tree has replaced does not ask for another tree', async () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const disk: Disk = { room: Number.POSITIVE_INFINITY, refused: 0 };
  const { fs, store } = await mount(files, disk);
  fs.writeFileSync('/dep', new Uint8Array(512 * KB).fill(1));
  expect((await fs.flush()).total).toBe(0);
  const old = listed(files)[0];
  disk.bad = `segment-${old}.bin`;
  await expect(store.readFile('/dep')).rejects.toThrow('native-read-denied');
  let fail = () => {};
  disk.slow = new Promise((resolve) => {
    fail = resolve;
  });
  const late = store.readFile('/dep').then(
    () => 'read',
    (error: Error) => error.name,
  );
  fs.writeFileSync('/a', Uint8Array.of(2));
  const tree = fs.flush();
  await vi.waitFor(() => expect(listed(files)).not.toContain(old));
  fail();
  expect(await late).toBe('NotReadableError');
  expect((await tree).total).toBe(0);
  // Room for a batch, not for the tree.
  disk.room = 64 * KB;
  fs.writeFileSync('/b', Uint8Array.of(3));
  expect((await fs.flush()).total, 'the batch fits beside a whole tree').toBe(0);
  expect(listed(files)).toHaveLength(2);
  fs.closeAll();
  const reopened = await mount(files, disk);
  expect(reopened.issue).toBeUndefined();
  expect(reopened.fs.readFileBytesSync('/dep')[0]).toBe(1);
  expect([...reopened.fs.readFileBytesSync('/b')]).toEqual([3]);
});

it('a directory removed after a HEAD that landed beside the damage: the entries are those of the disk', async () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const disk: Disk = { room: Number.POSITIVE_INFINITY, refused: 0 };
  const { fs, store } = await mount(files, disk);
  const names = async (path: string) => (await store.readdir(path)).map(({ name }) => name);
  const gone = async (...paths: string[]) => {
    for (const path of paths)
      await expect(store.stat(path), path).rejects.toMatchObject({ code: 'ENOENT' });
  };
  fs.writeFileSync('/dep', new Uint8Array(KB).fill(1));
  expect((await fs.flush()).total).toBe(0);
  for (const path of ['/d/e', '/k/e']) fs.mkdirSync(path, { recursive: true });
  for (const path of ['/d/e/old', '/k/e/x']) fs.writeFileSync(path, Uint8Array.of(2));
  expect((await fs.flush()).total).toBe(0);
  disk.bad = `segment-${listed(files)[0]}.bin`;
  disk.atHead = async () => {
    disk.atHead = undefined;
    await expect(store.readFile('/dep')).rejects.toThrow('native-read-denied');
  };
  fs.rmSync('/d/e/old');
  for (const path of ['/d/e/new', '/k/e/y']) fs.writeFileSync(path, Uint8Array.of(3));
  expect((await fs.flush()).total, 'HEAD landed, the commit was refused').toBeGreaterThan(0);
  expect(listed(files)).toHaveLength(3);
  // What HEAD lists, not what it listed before.
  expect([await names('/d/e'), await names('/k/e')]).toEqual([['new'], ['x', 'y']]);

  // The whole tree anew, then a delete record beside it, by the lists of that tree.
  fs.rmSync('/d', { recursive: true });
  expect((await fs.flush()).total).toBe(0);
  expect(listed(files)).toHaveLength(1);
  await gone('/d', '/d/e', '/d/e/old', '/d/e/new');
  expect([await names('/'), await names('/k/e')]).toEqual([
    ['dep', 'k'],
    ['x', 'y'],
  ]);
  fs.rmSync('/k/e', { recursive: true });
  expect((await fs.flush()).total).toBe(0);
  expect(listed(files)).toHaveLength(2);
  await gone('/k/e', '/k/e/x', '/k/e/y');
  expect([await names('/'), await names('/k')]).toEqual([['dep', 'k'], []]);
  fs.closeAll();
  const reopened = await mount(files, disk);
  expect(reopened.issue).toBeUndefined();
  expect(reopened.fs.readdirSync('/').map(({ name }) => name)).toEqual(['dep', 'k']);
  expect(reopened.fs.readdirSync('/k')).toEqual([]);
});
