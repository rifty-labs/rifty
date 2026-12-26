/**
 * Where the owner prints a `VfsError`'s stack: its entry's fatal path (stderr the page puts in the
 * owner's exit error) and an in-realm process's stderr (`process-manager.ts`). Neither runs in a fs
 * handler's call, so each keeps its frames, also after the owner has answered a guest's miss.
 */
import { SyncRpcDispatcher, globalProcessManager } from '@riftydev/kernel';
import { runEntryLifecycle } from '@riftydev/kernel/worker-entry';
import { FS_METHODS } from '@riftydev/runtime-js/internal';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installOwnerSyncRuntimeHandlers } from '../glue/owner-sync-runtime-handlers.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { installWorkbenchOwnerStorageAuthority } from './workbench-owner-storage.ts';

const FRAME = /\n {4}at /;
const store = new MemoryFsSync();

/** A guest's miss answered first: the owner has been in a fs handler's call. */
beforeEach(() => {
  const { authority } = createOwnerVfsAuthorityComposition(store, { initialRoots: ['/'] });
  const dispatcher = new SyncRpcDispatcher();
  installOwnerSyncRuntimeHandlers(dispatcher, () => authority);
  expect(() =>
    dispatcher.dispatch({ method: FS_METHODS.stat, payload: { path: '/nope' } }),
  ).toThrow('ENOENT');
});

/** OPFS, absent from Node: a directory that lists one subdirectory, files that read as failed. */
function failingOpfs(): FileSystemDirectoryHandle {
  const files = new Map<string, unknown>();
  const absent = () => {
    throw new DOMException('Not found', 'NotFoundError');
  };
  const dir = {
    async *[Symbol.asyncIterator]() {
      yield ['.rifty-replica-v1', dir];
    },
    getDirectoryHandle: async (name: string) => (name === '.rifty-replica-v1' ? dir : absent()),
    removeEntry: async (name: string) => void files.delete(name),
    getFileHandle: async (name: string, options?: { create?: boolean }) => {
      if (!files.has(name) && !options?.create) absent();
      return {
        createSyncAccessHandle: async () => ({ close() {} }),
        getFile: async () => {
          throw new DOMException('Read failed', 'NotReadableError');
        },
        createWritable: async () => {
          let pending: unknown;
          return {
            write: async (data: unknown) => {
              pending = data;
            },
            close: async () => void files.set(name, pending),
            abort: async () => {},
          };
        },
      };
    },
  };
  return dir as unknown as FileSystemDirectoryHandle;
}

const scope = globalThis as unknown as Record<string, unknown>;
let storage: PropertyDescriptor | undefined;
beforeEach(() => {
  storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  scope.FileSystemFileHandle = class {
    createSyncAccessHandle() {}
    createWritable() {}
  };
  const opfs = failingOpfs();
  Object.defineProperty(navigator, 'storage', {
    value: { getDirectory: async () => opfs },
    configurable: true,
  });
});
afterEach(() => {
  Reflect.deleteProperty(scope, 'FileSystemFileHandle');
  if (storage) Object.defineProperty(navigator, 'storage', storage);
  else Reflect.deleteProperty(navigator, 'storage');
});

describe("an owner VfsError's printed stack", () => {
  it('has its frames on the fatal path: a required OPFS proof that cannot read back', async () => {
    let stderr = '';
    const outcome = await runEntryLifecycle(
      { entry: { kind: 'url', url: 'owner' } } as Parameters<typeof runEntryLifecycle>[0],
      {
        preEntryHook: null,
        drainHook: null,
        runEntry: async () => void (await installWorkbenchOwnerStorageAuthority('required')),
        writeStderr: (bytes) => {
          stderr += new TextDecoder().decode(bytes);
        },
      },
    );
    expect(outcome).toEqual({ threw: true, code: 1 });
    expect(stderr).toMatch(/^VfsError: Read failed\n {4}at /);
  });

  it("has its frames in an in-realm process's stderr", async () => {
    let stderr = '';
    const handle = globalProcessManager.spawn('probe', () => {
      store.statSync('/nope');
    });
    handle.on('stderr', (chunk) => {
      stderr += String(chunk);
    });
    await new Promise((resolve) => handle.once('exit', resolve));
    expect(stderr).toMatch(/^VfsError: ENOENT: \/nope\n {4}at /);
    expect(FRAME.test(stderr)).toBe(true);
  });
});
