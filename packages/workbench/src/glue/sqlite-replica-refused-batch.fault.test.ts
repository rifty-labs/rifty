/**
 * Fault classes: torn-state × quota-perm-fail (docs/process/rules/fault-classes.md). A guest's
 * transaction, of `node:sqlite` and of `better-sqlite3`, in its own thread (production sync-RPC client over a SAB ring), the owner here (production
 * dispatcher, SQLite and fs handlers, `installOpfsFs` replica layout: real `OpfsReplicaStore`, codec and HEAD;
 * the native OPFS handles are the absent browser API, a map of files). SQLite's syncs answer at once
 * (ADR-0682), so the disk can refuse a batch after the program went past its syncs. Every other operation
 * lands before the program goes on; the batch of operation `k` is refused once `j` more were made. What the
 * last HEAD holds reopens to a consistent database at the old or the new transaction, never a mix.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import { installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import type { OpfsFsSync, VfsMutationGuard } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { installSqliteOwner } from './sqlite-owner.ts';

const HELPER = new URL(
  './test-fixtures/sqlite-replica-refused-batch.test.child.ts',
  import.meta.url,
);
const OLD = [10, 20, 30];
const NEW = [11, 21, 31];

/** The disk's answer to the next native write; `refusal` = the native close waits for it, then fails. */
let refusal: Promise<void> | undefined;
/** The disk refuses the next commit too: the first write after a refusal. */
let again = false;

/** OPFS as the replica store sees it: a flat directory of files, each replaced on `close`. */
function nativeOpfs(files = new Map<string, Uint8Array<ArrayBuffer>>()) {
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
          const refused = refusal;
          if (refused) {
            refusal = again ? Promise.resolve() : undefined;
            again = false;
            await refused;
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
  return { root: directory as unknown as FileSystemDirectoryHandle, files };
}

let fs: OpfsFsSync | undefined;
let guard: VfsMutationGuard | undefined;
let worker: Worker;
let failed: (error: Error) => void = () => {};
const owner = new SyncRpcDispatcher();

beforeAll(() => {
  vi.stubGlobal('crossOriginIsolated', true);
  const current = () => fs as OpfsFsSync;
  const through: VfsMutationGuard = (intents, apply) => (guard ? guard(intents, apply) : apply());
  installSqliteOwner(owner, current, through);
  installRuntimeJsFsHandlers(owner, current, through);
  const { sab, ring } = createSabRing();
  owner.attach(ring);
  const wasm = readFileSync(createRequire(import.meta.url).resolve('@riftydev/net/sql.wasm'));
  worker = new Worker(HELPER, {
    execArgv: ['--import', 'tsx'],
    workerData: { sab, wasm, db: '/app.db' },
  });
  worker.on('error', (error) => failed(error));
});
afterAll(async () => {
  await worker.terminate();
  owner.detachAll();
  vi.unstubAllGlobals();
});

let engine = '';
const step = <T>(name: string) =>
  new Promise<{ ok: boolean; result?: T; error?: string }>((resolve, reject) => {
    failed = reject;
    worker.once('message', resolve);
    worker.postMessage({ engine, name });
  });

/** A replica over `disk`, the owner's for `run`; flushed and closed after it. */
async function over<T>(disk: Map<string, Uint8Array<ArrayBuffer>>, run: () => Promise<T>) {
  const native = nativeOpfs(new Map(disk));
  fs = (await installOpfsFs(native.root, { layout: 'replica' })).fsSync;
  try {
    return { result: await run(), files: native.files };
  } finally {
    guard = undefined;
    await fs.flush();
    fs.closeAll();
    // A refusal no commit met is this run's, not the next one's.
    refusal = undefined;
    again = false;
  }
}

it.each(['node:sqlite', 'better-sqlite3'])(
  '%s: a batch the disk refuses after SQLite went past its syncs: the last HEAD reopens the old or the new transaction, never a mix',
  async (name) => {
    engine = name;
    const { files: seed } = await over(new Map(), async () => {
      expect(await step('create')).toMatchObject({ ok: true });
    });
    // The operations of the transaction, each landing on its own.
    let total = 0;
    await over(seed, async () => {
      guard = async (_, apply) => {
        total++;
        const answer = await apply();
        await fs?.flush();
        return answer;
      };
      expect(await step('update')).toMatchObject({ ok: true });
    });
    expect(total).toBeGreaterThan(4); // journal, pages, its delete
    const outcomes = new Set<string>();
    for (let k = 1; k <= total; k++)
      for (const [j, twice] of [
        [1, false],
        [2, false],
        [1, true],
      ] as const) {
        let n = 0;
        let release = () => {};
        const { files: disk, result: answered } = await over(seed, async () => {
          guard = async (_, apply) => {
            n++;
            const answer = await apply();
            if (n === k) {
              again = twice;
              refusal = new Promise((resolve) => {
                release = resolve;
              });
              void fs?.flush();
            } else if (n >= k + j) {
              release();
              await fs?.flush();
            } else if (n < k) await fs?.flush();
            return answer;
          };
          const update = await step('update');
          release();
          return update;
        });
        const { result } = await over(disk, () =>
          step<{ integrity: string; values: number[] }>('read'),
        );
        const at = `k=${k} j=${j}${twice ? ' twice' : ''}, the program: ${answered.ok ? 'COMMIT' : answered.error}`;
        expect(result.result?.integrity, `${at}: ${result.error}`).toBe('ok');
        expect([OLD, NEW], `${at}: ${result.result?.values}`).toContainEqual(result.result?.values);
        outcomes.add(String(result.result?.values));
      }
    // Both outcomes were reached: the refusals fell before and after the transaction's commit point.
    expect(outcomes).toEqual(new Set([String(OLD), String(NEW)]));
  },
  60_000,
);
