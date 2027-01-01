/**
 * Declared, not fixed: a sync fs call that runs out of stack (`RangeError`) after it changed memory and before it
 * offered its op to the drain loses the change silently (backlog `vfs/opfs-stack-end-memory-ahead`, 1). One case of
 * it, the one that is no better than before the accounting: replica `chmodSync` on cold code after `mkdirSync`. Of
 * 1 037 positions (61 heights × 17 one-slot steps), Node v24.16.0: 43 with it, 38 before (in a probe); this row
 * counts 43–45, before 38 or 44 from run to run, hence no number in it. Red at none: the gap is closed — take
 * this file away and the case off the backlog. A file, and so a process, of its own: the code has to be cold.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { OpfsReplicaStore } from './opfs-replica-store.ts';
import { OpfsFsSync } from './opfs-sync.ts';

/** Runs `target` once, `height` frames above the end of the stack. */
function atHeight(height: number, target: () => void): void {
  const down = (): number => {
    let below: number;
    try {
      below = down() + 1;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return 0;
    }
    if (below === height) target();
    return below;
  };
  down();
}
const SLOTS = Array.from({ length: 17 }, (_, n) => new Array<number>(n).fill(0));
const through = (call: () => void, ..._slots: number[]) => call();

/** The OPFS native side, the absent browser API: one directory of files. */
function nativeOpfs(files: Map<string, Uint8Array<ArrayBuffer>>): FileSystemDirectoryHandle {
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

const no = () => Promise.reject(new Error('the replica has its image'));
async function mount(files: Map<string, Uint8Array<ArrayBuffer>>): Promise<OpfsFsSync> {
  const { store, images } = await OpfsReplicaStore.open(nativeOpfs(files));
  return new OpfsFsSync(
    nativeOpfs(files),
    { readFile: no, writeFile: no, rm: no },
    {
      replica: store,
      initialImage: images,
      timers: {
        now: () => 0,
        setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
        clearTimeout: () => {},
      },
    },
  );
}

afterEach(() => void vi.unstubAllGlobals());

/** Positions where `call` threw, `flush()` then answers 0 failures, and a reopen has not what memory has. */
async function silentLosses(call: (fs: OpfsFsSync) => void): Promise<number> {
  const seeded = async () => {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const fs = await mount(files);
    fs.mkdirSync('/d');
    fs.writeFileSync('/d/f', new Uint8Array([7]));
    await fs.flush();
    return { fs, files };
  };
  const once = await seeded();
  call(once.fs); // compiled at the bottom of the stack: a compile at its end always throws
  await once.fs.flush();
  atHeight(-1, () => {});
  for (const slots of SLOTS) through(() => {}, ...slots);
  const seen = (fs: OpfsFsSync) =>
    ['/d', '/d/f', '/d/m']
      .map((path) => (fs.existsSync(path) ? fs.lstatSync(path).mode : '-'))
      .join();
  let silent = 0;
  for (let height = 1; height < 62; height += 1)
    for (const slots of SLOTS) {
      const { fs, files } = await seeded();
      let threw = false;
      atHeight(height, () =>
        through(
          () => {
            try {
              call(fs);
            } catch (error) {
              if (!(error instanceof RangeError)) throw error;
              threw = true;
            }
          },
          ...slots,
        ),
      );
      const { total } = await fs.flush();
      if (threw && total === 0 && seen(await mount(new Map(files))) !== seen(fs)) silent += 1;
    }
  return silent;
}

it('declared: replica chmodSync on cold code after mkdirSync still loses its change silently at some distances from the end of the stack', async () => {
  await silentLosses((fs) => fs.mkdirSync('/d/m'));
  const silent = await silentLosses((fs) => fs.chmodSync('/d/f', 0o600));
  console.log(`declared: ${silent} of 1037 positions`);
  expect(silent).toBeGreaterThan(0);
}, 120_000);
