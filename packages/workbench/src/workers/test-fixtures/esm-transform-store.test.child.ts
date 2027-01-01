/**
 * Guest half of `esm-transform-store.test.ts`: the production loader and store client over a real
 * SAB sync-RPC ring whose responder is the test's thread. Only the DOM Worker scope is stubbed.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { SabRing, SyncRpcClient } from '@riftydev/kernel';
import { createEsmTransformStoreClient, createModuleLoader } from '@riftydev/runtime-js/internal';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { createGuestLayout, guestCanWrite } from '../guest-layout.ts';

export interface StoreChildData {
  readonly sab?: SharedArrayBuffer;
  readonly files: Readonly<Record<string, string>>;
  readonly entries: readonly string[];
  readonly codeId?: string;
  /** The project's guest mount point; default `/home/project`. */
  readonly publicRoot?: string;
  /** Int32 counter: each child's first put waits until `parties` children reached theirs. */
  readonly putBarrier?: { readonly counter: SharedArrayBuffer; readonly parties: number };
  /** The child stops before its `at`-th put request (from 1) until Int32 `open` is not 0. */
  readonly putGate?: { readonly open: SharedArrayBuffer; readonly at: number };
}

/** What a guest sees of one entry: its `report` export, or the error's message and frames. */
export type EntryOutcome =
  | { readonly report: unknown }
  | { readonly message: string; readonly frames: readonly string[] };

/** The child's message: its outcomes, and how many records its store client handed the loader. */
export interface ChildReply {
  readonly outcomes: readonly EntryOutcome[];
  readonly served: number;
}

const data = workerData as StoreChildData;
const scope = globalThis as unknown as Record<string, unknown>;
scope.WorkerGlobalScope = function WorkerGlobalScope() {};
scope.postMessage = () => {};

const vfs = new MemoryFsSync();
vfs.loadFixture(data.files);
// One mtime for every file of every child: the key never reads it.
for (const path of Object.keys(data.files)) vfs.lutimesSync(path, 1e12, 1e12);
const layout = createGuestLayout(data.publicRoot ?? '/home/project', '/owner/project', true);
let esmTransformStore: ReturnType<typeof createEsmTransformStoreClient> | undefined;
let served = 0;
if (data.sab !== undefined) {
  const client = new SyncRpcClient(SabRing.attach(data.sab));
  const gate = data.putGate;
  let puts = 0;
  esmTransformStore = createEsmTransformStoreClient({
    call: (method, payload) => client.call(method, payload),
    callBinary: (method, payload) => {
      if (++puts === gate?.at) Atomics.wait(new Int32Array(gate.open), 0, 0);
      return client.callBinary(method, payload);
    },
    admits: (id) => guestCanWrite(layout, id),
    ...(data.codeId === undefined ? {} : { codeId: data.codeId }),
  });
  // Records the client handed the loader: with no put after them, they rendered without a transform.
  const counted = esmTransformStore;
  esmTransformStore = {
    get(id, source, mark) {
      const record = counted.get(id, source, mark);
      if (record !== undefined) served++;
      return record;
    },
    put: (id, source, mark, record) => counted.put(id, source, mark, record),
  };
  const barrier = data.putBarrier;
  if (barrier !== undefined) {
    // Holds the put, not the client: every party's get has answered before any put lands.
    const store = esmTransformStore;
    const counter = new Int32Array(barrier.counter);
    let waited = false;
    esmTransformStore = {
      get: (id, source, mark) => store.get(id, source, mark),
      put(id, source, mark, record) {
        if (!waited) {
          waited = true;
          Atomics.add(counter, 0, 1);
          Atomics.notify(counter, 0);
          for (let seen = Atomics.load(counter, 0); seen < barrier.parties; ) {
            Atomics.wait(counter, 0, seen, 10_000);
            seen = Atomics.load(counter, 0);
          }
        }
        store.put(id, source, mark, record);
      },
    };
  }
}
const loader = createModuleLoader(vfs, {
  cwd: '/home/project',
  ...(esmTransformStore === undefined ? {} : { esmTransformStore }),
});

const outcomes: EntryOutcome[] = [];
for (const entry of data.entries) {
  try {
    const ns = await loader.import(entry, '/home/project/__entry__.mjs');
    outcomes.push({ report: ns.report });
  } catch (error) {
    const stack = String((error as Error).stack ?? '');
    outcomes.push({
      message: String((error as Error).message),
      frames: stack
        .split('\n')
        .slice(1, 4)
        .map((line) => line.trim().split(' (')[0] ?? ''),
    });
  }
}
parentPort?.postMessage({ outcomes, served } satisfies ChildReply);
