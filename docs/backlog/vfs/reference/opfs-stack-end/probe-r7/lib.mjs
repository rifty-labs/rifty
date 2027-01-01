// What the stands of `docs/backlog/vfs/opfs-drain-enqueue-out-of-stack-never-settles.md` share. TREE=<a checkout> runs them on its sources; default: this one.
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const TREE =
  process.env.TREE ?? fileURLToPath(new URL('../../../../../../', import.meta.url));

// The replica takes digests of the host's threads; here in the turn, so a flush that does not answer has no excuse.
Object.defineProperty(globalThis.crypto.subtle, 'digest', {
  value: async (_name, data) => {
    const view = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    const hash = createHash('sha256').update(view).digest();
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.length);
  },
});
globalThis.FileSystemFileHandle = class {
  createSyncAccessHandle() {}
  createWritable() {}
};

export async function load(tree = TREE, suffix = '') {
  const at = (name) => import(`${tree}/packages/vfs/src/${name}.ts${suffix}`);
  const { OpfsFsSync } = await at('opfs-sync');
  const { OpfsReplicaStore } = await at('opfs-replica-store');
  return { OpfsFsSync, OpfsReplicaStore };
}

/** Runs `target` once, `height` frames above the end of the stack. */
export function atHeight(height, target) {
  const down = () => {
    let below;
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
/** One stack slot at a time under the call. */
export const SLOTS = Array.from({ length: 17 }, (_, n) => new Array(n).fill(0));
export const through = (call, ..._slots) => call();
/** `call` once, that near the end of the stack; what it threw. */
export function near(height, slots, call) {
  let error;
  atHeight(height, () =>
    through(
      () => {
        try {
          call();
        } catch (thrown) {
          error = thrown;
        }
      },
      ...slots,
    ),
  );
  return error;
}
atHeight(-1, () => {});
for (const slots of SLOTS) through(() => {}, ...slots);

export const turn = () => new Promise((resolve) => setImmediate(resolve));
export const turns = async (count) => {
  for (let n = 0; n < count; n += 1) await turn();
};
/** The answer of `promise` within `count` turns of the loop, or undefined. */
export async function answer(promise, count = 25) {
  let value;
  promise.then((given) => {
    value = given;
  });
  for (let n = 0; n < count && value === undefined; n += 1) await turn();
  return value;
}

/** A drain's clock that stands; `expire(n)` runs the first `n` armed timers. */
export function standingClock() {
  const armed = new Map();
  let last = 0;
  return {
    timers: {
      now: () => 0,
      setTimeout: (run) => {
        last += 1;
        armed.set(last, run);
        return last;
      },
      clearTimeout: (id) => void armed.delete(id),
    },
    expire: () => {
      for (const run of [...armed.values()]) run();
    },
  };
}

/** What every native write waits for. */
export function gate() {
  let held;
  let answerIt = () => {};
  return {
    pass: async () => held,
    hold: () => {
      held = new Promise((resolve) => {
        answerIt = resolve;
      });
    },
    free: async () => {
      held = undefined;
      answerIt();
      await turns(4);
    },
  };
}

const missing = () => new DOMException('missing', 'NotFoundError');

/** A per-file store over a map of paths; `onDisk()`: path to `dir` or the bytes. */
export function perFile({ OpfsFsSync }, pass, timers) {
  const disk = new Map();
  const drop = (path) => {
    for (const key of [...disk.keys()])
      if (key === path || key.startsWith(`${path}/`)) disk.delete(key);
  };
  const directory = (at) => ({
    getDirectoryHandle: async (name, options) => {
      const path = `${at}/${name}`;
      if (disk.get(path) !== 'dir') {
        if (!options?.create) throw missing();
        await pass(path);
        disk.set(path, 'dir');
      }
      return directory(path);
    },
    removeEntry: async (name) => {
      const path = `${at}/${name}`;
      await pass(path);
      if (!disk.has(path)) throw missing();
      drop(path);
    },
  });
  const fs = new OpfsFsSync(
    directory(''),
    {
      readFile: async () => new Uint8Array(),
      writeFile: async (path, data) => {
        const bytes = [...data].join();
        await pass(path);
        disk.set(path, bytes);
      },
      rm: async (path) => {
        await pass(path);
        drop(path);
      },
    },
    timers ? { timers } : {},
  );
  const inMemory = () => {
    const out = new Map();
    for (const [path, entry] of fs.index)
      if (path !== '/')
        out.set(path, entry.kind === 'dir' ? 'dir' : [...fs.content.get(path)].join());
    return out;
  };
  return { fs, inMemory, onDisk: async () => new Map(disk) };
}

/** A replica store over a map of files; `onDisk()`: what a reopen has. */
export async function replica({ OpfsFsSync, OpfsReplicaStore }, pass, timers, files = new Map()) {
  const directory = {
    getDirectoryHandle: async () => directory,
    async *[Symbol.asyncIterator]() {
      yield ['.rifty-replica-v1', directory];
    },
    getFileHandle: async (name, options) => {
      if (!files.has(name) && !options?.create) throw missing();
      return {
        getFile: async () => new File([files.get(name) ?? new Uint8Array()], name),
        createSyncAccessHandle: async () => ({ close() {} }),
        createWritable: async () => {
          let next = new Uint8Array();
          return {
            write: async (data) => {
              next = new Uint8Array(data);
            },
            close: async () => {
              await pass(name);
              files.set(name, next);
            },
            abort: async () => {},
          };
        },
      };
    },
    removeEntry: async (name) => files.delete(name),
  };
  const no = () => Promise.reject(new Error('the replica has its image'));
  const { store, images } = await OpfsReplicaStore.open(directory);
  const fs = new OpfsFsSync(
    directory,
    { readFile: no, writeFile: no, rm: no },
    { replica: store, initialImage: images, ...(timers ? { timers } : {}) },
  );
  const inMemory = () => {
    const out = new Map();
    for (const [path, entry] of fs.index)
      if (path !== '/')
        out.set(
          path,
          `${entry.kind} ${entry.mode} ${entry.target ?? ''} ${entry.kind === 'dir' ? '' : JSON.stringify(fs.times.get(path))} ${[...(fs.content.get(path) ?? [])]}`,
        );
    return out;
  };
  const onDisk = async () => {
    const free = async () => {};
    const again = await replica({ OpfsFsSync, OpfsReplicaStore }, free, timers, new Map(files));
    return again.inMemory();
  };
  return { fs, inMemory, onDisk };
}

/** Changes in memory that the disk has not, and no failure of `report` names: itself, one above it, or `/`. */
export async function unnamed({ inMemory, onDisk }, report) {
  const memory = inMemory();
  const disk = await onDisk();
  const named = new Set();
  report.anyFailure?.((path) => {
    named.add(path);
    return false;
  });
  if (named.has('/')) return [];
  return [...new Set([...memory.keys(), ...disk.keys()])].filter((path) => {
    if (memory.get(path) === disk.get(path)) return false;
    for (let at = path; at; at = at.slice(0, at.lastIndexOf('/'))) if (named.has(at)) return false;
    return true;
  });
}
