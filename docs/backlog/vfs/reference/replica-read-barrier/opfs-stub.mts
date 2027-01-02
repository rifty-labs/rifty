// The absent browser API only: a flat OPFS directory of files, each replaced on close (shape of
// packages/git/tests/stash-replica.fault.test.ts). Everything above it is the shipped replica pair of this checkout.
import { fileURLToPath } from 'node:url';

export const PACKAGES = fileURLToPath(new URL('../../../../../packages', import.meta.url));
export async function openReplica(files = new Map<string, Uint8Array<ArrayBuffer>>()) {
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
          files.set(this.name, next);
        },
        abort: async () => {},
      };
    }
  }
  Object.assign(globalThis, { FileSystemFileHandle: NativeFile });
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
  const { createReplicaPair } = await import(`${PACKAGES}/vfs/src/opfs-replica.ts`);
  return createReplicaPair(directory as unknown as FileSystemDirectoryHandle, {});
}
