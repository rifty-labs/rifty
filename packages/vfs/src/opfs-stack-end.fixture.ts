/** Tests of a sync call near the end of the stack: a replica store over a map of files, and the height of a call. */
import { OpfsReplicaStore } from './opfs-replica-store.ts';
import { OpfsFsSync } from './opfs-sync.ts';

export type Files = Map<string, Uint8Array<ArrayBuffer>>;
/** The disk; `refuses`: no write lands. */
export interface Disk {
  readonly files: Files;
  refuses?: boolean;
}

/** The native OPFS, the absent browser API. */
function native(disk: Disk): FileSystemDirectoryHandle {
  const { files } = disk;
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
          if (disk.refuses) throw new DOMException('refused', 'QuotaExceededError');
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
  return directory as unknown as FileSystemDirectoryHandle;
}

const refuse = () => Promise.reject(new Error('the replica has no per-file surface'));

export async function open(disk: Disk): Promise<OpfsFsSync> {
  const root = native(disk);
  const { store, images } = await OpfsReplicaStore.open(root);
  return new OpfsFsSync(
    root,
    { readFile: refuse, writeFile: refuse, rm: refuse },
    { replica: store, initialImage: images },
  );
}

/** `run` once, `height` frames above the end of the stack. */
export function atHeight(height: number, run: () => void): void {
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
atHeight(-1, () => {}); // warm: only the store's code stays not run
