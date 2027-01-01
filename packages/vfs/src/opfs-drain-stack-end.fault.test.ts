/**
 * Fault class: torn-state (docs/process/rules/fault-classes.md). A sync call of the replica layout, the
 * first on code not run yet, out of stack where the drain makes its save's promise: the executor does not
 * run, the save is queued without its settle (vfs/opfs-drain-enqueue-out-of-stack-never-settles). What
 * is written after it must still reach the disk. Code not run yet only in a process of its own: this file
 * (modules loaded anew in a file that ran them are warm). The native OPFS is the absent browser API (a map
 * of files).
 */
import { expect, it, vi } from 'vitest';
import { OpfsReplicaStore } from './opfs-replica-store.ts';
import { OpfsFsSync } from './opfs-sync.ts';

type Files = Map<string, Uint8Array<ArrayBuffer>>;

function native(files: Files): FileSystemDirectoryHandle {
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

const refuse = () => Promise.reject(new Error('the replica has no per-file surface'));

async function open(files: Files): Promise<OpfsFsSync> {
  const root = native(files);
  const { store, images } = await OpfsReplicaStore.open(root);
  return new OpfsFsSync(
    root,
    { readFile: refuse, writeFile: refuse, rm: refuse },
    { replica: store, initialImage: images },
  );
}

const idle = (fs: OpfsFsSync) => (fs as unknown as { scheduler: { idle: boolean } }).scheduler.idle;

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
atHeight(-1, () => {}); // warm: only the store's code stays not run

it('[fault: torn-state] the first call on code not run yet, out of stack at its save: what is written after it is saved', async () => {
  // The save's promise got no executor: `fence()` rejects with a `RangeError`, no other path does. The height
  // depends on the build: each is tried, one frame more at a time, the error caught, until a save is queued.
  // A drain that stops says so only by a rejection nobody holds: the first not of the stack ends the wait.
  const heard: unknown[] = [];
  let stopped = (_: string) => {};
  const stop = new Promise<string>((resolve) => {
    stopped = resolve;
  });
  const hear = (error: unknown) => {
    heard.push(error);
    if (!String(error).includes('call stack')) stopped(`unhandled: ${String(error)}`);
  };
  const others = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', hear);
  const files: Files = new Map();
  const bytes = new Uint8Array([7]);
  try {
    const fs = await open(files);
    let fenced: unknown = 'no save queued';
    for (let height = 1; height < 2_000 && idle(fs); height++)
      atHeight(height, () => {
        try {
          fs.writeFileSync('/x', bytes);
        } catch {}
      });
    if (!idle(fs))
      fenced = await fs.fence().then(
        () => 'fence() resolved',
        (error: unknown) => error,
      );
    expect(fenced, 'no first call out of stack at its save').toBeInstanceOf(RangeError);

    fs.writeFileSync('/later', bytes);
    const answered = await Promise.race([
      fs.flush().then(({ total }) => `${total} failures`),
      stop,
    ]);
    expect(answered).toBe('0 failures');
    fs.closeAll();
    const again = await open(new Map(files));
    expect(again.existsSync('/later')).toBe(true);
    expect(again.existsSync('/x')).toBe(true);
    again.closeAll();
    await new Promise((resolve) => setTimeout(resolve));
  } finally {
    process.removeListener('unhandledRejection', hear);
    for (const other of others) process.on('unhandledRejection', other);
  }
  for (const error of heard) expect(String(error)).toContain('call stack');
});
