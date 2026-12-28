import { linkView, resetSyncMirror } from '@riftydev/vfs/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterEach, expect, it, vi } from 'vitest';
import { makeGit, vfsToGitFs } from '../src/index.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  resetSyncMirror();
});

/** OPFS as the replica store sees it: a flat directory of files, each replaced on `close`. */
async function open(files: Map<string, Uint8Array<ArrayBuffer>>) {
  let refuse = false;
  class NativeFile {
    constructor(readonly name: string) {}
    async getFile() {
      return new File([files.get(this.name) ?? new Uint8Array()], this.name);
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
          if (refuse) {
            refuse = false;
            throw new DOMException('refused', 'QuotaExceededError');
          }
          files.set(this.name, next);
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
  const { fsSync: disk } = await installOpfsFs(directory as unknown as FileSystemDirectoryHandle, {
    layout: 'replica',
  });
  const fs = vfsToGitFs(linkView(disk));
  const g = makeGit({ fs, dir: '/r' });
  const close = async () => {
    await disk.flush();
    disk.closeAll();
  };
  return {
    disk,
    fs,
    g,
    close,
    fail: async () => {
      refuse = true;
      await disk.flush();
      expect(refuse).toBe(false);
    },
  };
}

async function seed() {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const { g, disk, close } = await open(files);
  disk.mkdirSync('/r', {});
  disk.writeFileSync('/room', new Uint8Array(256 * 1024));
  await g.init();
  const author = { name: 'Test', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 };
  await g.setConfig('user.name', author.name);
  await g.setConfig('user.email', author.email);
  disk.writeFileSync('/r/a', Buffer.from('base'));
  await g.add('a');
  await g.commit({ author, message: 'base' });
  disk.writeFileSync('/r/a', Buffer.from('index'));
  await g.add('a');
  disk.writeFileSync('/r/a', Buffer.from('work'));
  await close();
  return files;
}

for (const op of ['push', 'store'])
  it(`[fault: torn-state × quota-perm-fail] ${op}: a refused batch before reset never costs either version`, async () => {
    const start = await seed();
    // k=0 counts the writes. Cut the next runs immediately after write k.
    let total = 0;
    for (let k = 0; k <= total; k++) {
      const files = new Map(start);
      const { g, fs, close, fail } = await open(files);
      const write = fs.promises.writeFile;
      let n = 0;
      const paths: string[] = [];
      fs.promises.writeFile = async (p, ...rest) => {
        await write(p, ...rest);
        paths.push(p);
        if (++n === k) await fail();
      };
      try {
        if (op === 'push') await g.stash('push');
        else {
          const oid = await g.stash('create');
          if (typeof oid !== 'string') throw new Error('missing stash');
          await g.stash('store', 'backup', oid);
          await g.reset({ mode: 'hard', target: 'HEAD' });
        }
      } catch (e) {
        if (!k) throw e;
        expect(e).toMatchObject({ code: 'EIO' });
      }
      await close();
      if (!k) {
        total = n;
        expect(total).toBeGreaterThan(5);
      }
      const reopened = await open(files);
      try {
        const { g, disk } = reopened;
        const work = Buffer.from(disk.readFileBytesSync('/r/a')).toString();
        const staged = await g.show(':a');
        if (
          work === 'work' &&
          staged.type === 'blob' &&
          Buffer.from(staged.content).toString() === 'index'
        )
          continue;
        const entries = await g.stash('list');
        expect(entries, `lost at ${k} ${paths[k - 1]}`).toHaveLength(1);
        const id = await g.resolveRef('refs/stash');
        expect(entries).toMatchObject([{ oid: id }]);
        expect(await g.show(`${id}:a`)).toMatchObject({
          content: new TextEncoder().encode('work'),
        });
        expect(await g.show(`${id}^2:a`)).toMatchObject({
          content: new TextEncoder().encode('index'),
        });
      } finally {
        await reopened.close();
      }
    }
  }, 30000);

it('[fault: torn-state] a refused save after store answered is carried along with reset', async () => {
  const files = await seed();
  const { g, close, fail } = await open(files);
  const id = await g.stash('create');
  if (typeof id !== 'string') throw new Error('missing stash');
  await g.stash('store', 'backup', id);
  await fail();
  await g.reset({ mode: 'hard', target: 'HEAD' });
  await close();
  const again = await open(files);
  try {
    expect(again.disk.readFileBytesSync('/r/a')).toEqual(new TextEncoder().encode('base'));
    expect(await again.g.stash('list')).toMatchObject([{ oid: id }]);
    await again.g.stash('apply', undefined, 0, undefined, true);
    expect(again.disk.readFileBytesSync('/r/a')).toEqual(new TextEncoder().encode('work'));
    expect(await again.g.show(':a')).toMatchObject({ content: new TextEncoder().encode('index') });
  } finally {
    await again.close();
  }
});

const versions = async ({ disk, g }: Awaited<ReturnType<typeof open>>, rev = '') => ({
  staged: Buffer.from(((await g.show(`${rev}:a`)) as { content: Uint8Array }).content).toString(),
  work: Buffer.from(disk.readFileBytesSync('/r/a')).toString(),
});

it('[fault: quota-perm-fail] a retry after one refused save of a staged object goes through', async () => {
  const files = await seed();
  const first = await open(files);
  first.disk.writeFileSync('/r/a', Buffer.from('index 2'));
  await first.g.add('a');
  await first.fail();
  first.disk.writeFileSync('/r/a', Buffer.from('work 2'));
  await first.g.stash('push');
  await first.close();
  const again = await open(files);
  try {
    await again.g.stash('pop', undefined, 0, undefined, true);
    expect(await versions(again)).toEqual({ staged: 'index 2', work: 'work 2' });
  } finally {
    await again.close();
  }
});

it('[fault: torn-state] a second pop does not retire the backup of a file whose save failed', async () => {
  const files = await seed();
  const first = await open(files);
  first.disk.writeFileSync('/r/a', Buffer.from('index'));
  await first.g.stash('push');
  await first.disk.flush();
  const write = first.fs.promises.writeFile;
  first.fs.promises.writeFile = async (p, ...rest) => {
    await write(p, ...rest);
    if (p === '/r/a') await first.fail();
  };
  const pop = () => first.g.stash('pop', undefined, 0, undefined, true);
  await expect(pop()).rejects.toMatchObject({ code: 'EIO' });
  first.fs.promises.writeFile = write;
  await pop().catch((error) => expect(error).toMatchObject({ code: 'EIO' }));
  await first.close();
  const again = await open(files);
  try {
    const { work } = await versions(again);
    if (work !== 'index') expect(await again.g.stash('list')).toHaveLength(1);
  } finally {
    await again.close();
  }
});

it('[fault: torn-state] a refused save under a linked .git is not passed over', async () => {
  const files = await seed();
  const first = await open(files);
  first.disk.renameSync('/r/.git', '/gd');
  first.disk.symlinkSync('/gd', '/r/.git');
  await first.disk.flush();
  first.disk.writeFileSync('/r/a', Buffer.from('index 2'));
  await first.g.add('a');
  await first.fail();
  first.disk.writeFileSync('/r/a', Buffer.from('work 2'));
  await first.g.stash('push');
  await first.close();
  const again = await open(files);
  try {
    const id = await again.g.resolveRef('refs/stash');
    expect((await versions(again, `${id}^2`)).staged).toBe('index 2');
  } finally {
    await again.close();
  }
});
