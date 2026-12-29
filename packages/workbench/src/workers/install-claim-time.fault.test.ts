/** Storage × reload: a project opened again has the time of `node_modules` its install left, for both
 * writers of claims over the real replica (codec, HEAD). The native OPFS is a map of files. */
import type { FsSync } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterEach, expect, it, vi } from 'vitest';
import type { InstallStampClaimIo } from '../glue/install-stamp-authority.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';

// The file system takes the machine's `Date.now` when it loads.
const machine = vi.hoisted(() => {
  const now = Date.now;
  const clock: { at: number | undefined } = { at: undefined };
  Date.now = () => clock.at ?? now();
  return clock;
});

function nativeOpfs(): FileSystemDirectoryHandle {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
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
        write: async (data: Uint8Array<ArrayBuffer>) => {
          next = new Uint8Array(data);
        },
        close: async () => void files.set(this.name, next),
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

afterEach(() => vi.unstubAllGlobals());

const TREE = '/project/node_modules';
const RECORD = `${TREE}/.package-lock.json`;
it.each<[string, (fs: FsSync) => InstallStampClaimIo]>([
  [
    'COI',
    (fs) => createOwnerVfsAuthorityComposition(fs, { ownerEpoch: 'time' }).installStampClaims,
  ],
  ['no-COI', (fs) => createInstallClaimFs(fs).claims],
])('%s: after a reload node_modules is not newer than its record', async (_tier, claimsOf) => {
  const root = nativeOpfs();
  const { fsSync } = await installOpfsFs(root, { layout: 'replica' });
  machine.at = 1_000_000;
  try {
    fsSync.mkdirSync(TREE, { recursive: true });
    fsSync.writeFileSync(RECORD, new TextEncoder().encode('{}'));
    machine.at = 5_000_000;
    claimsOf(fsSync).write('/project', new TextEncoder().encode('claim'), { mkdirTree: true });
  } finally {
    machine.at = undefined;
  }
  await fsSync.flush();
  const { fsSync: again } = await installOpfsFs(root, { layout: 'replica' });
  expect(again.existsSync(`${TREE}/.rifty-install-stamp.json`)).toBe(true);
  expect([TREE, RECORD].map((path) => again.statSync(path).mtime)).toEqual([1_000_000, 1_000_000]);
});

it('a claim removed and written again leaves the saved files of the tree saved', async () => {
  const { fsSync } = await installOpfsFs(nativeOpfs(), { layout: 'replica' });
  const { claims } = createInstallClaimFs(fsSync);
  const write = () =>
    claims.write('/project', new TextEncoder().encode('claim'), { mkdirTree: false });
  fsSync.mkdirSync(TREE, { recursive: true });
  write();
  fsSync.writeFileSync(RECORD, new TextEncoder().encode('{}'));
  await fsSync.flush();
  claims.remove('/project');
  expect(fsSync.isPersistenceClean(RECORD)).toBe(true);
  write();
  // By it the no-COI installer passes over what storage has.
  expect(fsSync.isPersistenceClean(RECORD)).toBe(true);
});

it('a claim that is not there, removed: the tree stays saved', async () => {
  const { fsSync } = await installOpfsFs(nativeOpfs(), { layout: 'replica' });
  fsSync.mkdirSync(TREE, { recursive: true });
  fsSync.writeFileSync(RECORD, new TextEncoder().encode('{}'));
  await fsSync.flush();
  createInstallClaimFs(fsSync).claims.remove('/project');
  expect(fsSync.isPersistenceClean(RECORD)).toBe(true);
});
