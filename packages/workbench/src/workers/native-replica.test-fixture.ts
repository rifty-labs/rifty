import { vi } from 'vitest';

// Supply only the missing native OPFS handles. The shipped replica owns batching,
// segment encoding, HEAD commits, recovery and the persistence ledger.
export function nativeReplica(
  /** `size`: the bytes of a write. */
  fault: (step: string, size: number) => void | Promise<void>,
  batches: string[][] = [],
) {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  class NativeFile {
    constructor(readonly name: string) {}
    step(op: string, size = 0) {
      return fault(`${this.name === 'HEAD' ? 'head' : 'segment'}.${op}`, size);
    }
    async getFile() {
      return new File([files.get(this.name) ?? new Uint8Array()], this.name);
    }
    async createSyncAccessHandle() {
      return { close() {} };
    }
    async createWritable() {
      await this.step('open');
      let next: Uint8Array<ArrayBuffer>;
      return {
        write: async (data: Uint8Array<ArrayBuffer>) => {
          // The replica header names the actual mutation paths, including all
          // ancestors charged to a recursive mkdir. Capture before the fault.
          if (this.name.startsWith('segment-')) {
            const length = new DataView(data.buffer, data.byteOffset).getUint32(8, true);
            const header = JSON.parse(new TextDecoder().decode(data.subarray(12, 12 + length)));
            batches.push(header.paths);
          }
          await this.step('write', data.byteLength);
          next = data;
        },
        close: async () => {
          await this.step('close');
          files.set(this.name, next);
          await this.step('committed');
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
    async getFileHandle(file: string, options?: { create?: boolean }) {
      if (!files.has(file) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      const handle = new NativeFile(file);
      if (options?.create) await handle.step('handle');
      return handle;
    },
    removeEntry: async (file: string) => files.delete(file),
  };
  return directory as unknown as FileSystemDirectoryHandle;
}
