/**
 * Fault classes: torn-state × crash-between-steps, storage (docs/process/rules/fault-classes.md).
 * A guest's transactions, of `node:sqlite` and of `better-sqlite3`, over the real OPFS replica (`installOpfsFs` replica layout: real
 * `OpfsReplicaStore`, codec and HEAD; the native OPFS handles are the absent browser API, a map of
 * files here). SQLite's syncs answer at once (ADR-0682), so a batch can start between any two of its
 * file operations: the tab is cut after each one in turn, its batch landed, nothing later. Reopened from
 * what HEAD holds, the database passes `integrity_check`, holds whole transactions in order, and every
 * transaction whose `COMMIT` returned before the cut.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import { DatabaseSync } from '@riftydev/net/sqlite/database-sync';
import { initSqliteEngineSync } from '@riftydev/net/sqlite/engine';
import type { FsSync, OpfsFsSync } from '@riftydev/vfs';
import { resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { installSqliteFiles } from './sqlite-files.ts';
import { installSqliteOwner, sqliteCall } from './sqlite-owner.ts';
import { BetterDatabase } from './test-fixtures/better-sqlite3-database.ts';

/** A row as `DatabaseSync` returns it without `returnArrays`. */
type Named = Record<string, unknown>;

/** OPFS as the replica store sees it: a flat directory of files, each replaced on `close`. */
function nativeOpfs(files = new Map<string, Uint8Array<ArrayBuffer>>()) {
  const heads: Map<string, Uint8Array<ArrayBuffer>>[] = [];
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
        close: async () => {
          files.set(this.name, next);
          // A batch landed: what a tab cut now leaves on the disk.
          if (this.name === 'HEAD') heads.push(new Map(files));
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
  return { root: directory as unknown as FileSystemDirectoryHandle, heads };
}

type Engine = typeof DatabaseSync | typeof BetterDatabase;
const DB = '/home/project/app.db';
const TRANSACTIONS = 6;
const ROWS = 4;
/** Rows wide enough that a transaction spans pages, so its journal holds several. */
const row = (t: number, r: number) => `${t}:${r}:${'x'.repeat(900 + ((t * ROWS + r) % 7) * 31)}`;

let current: OpfsFsSync | undefined;
let changes = 0;
let cutAt = 0;
/** HEADs landed when the cut's batch started: it is the next one. */
let cutHead = -1;
let heads: readonly unknown[] = [];
const owner = new SyncRpcDispatcher();

beforeAll(() => {
  vi.stubGlobal('crossOriginIsolated', true);
  installSqliteOwner(owner, () => current as OpfsFsSync);
  // The program's own view of the store (a child's is the owner's over the sync bridge): this run's.
  const view = new Proxy({} as FsSync, {
    get: (_, key) => {
      if (current === undefined) return undefined;
      const value = Reflect.get(current, key);
      return typeof value === 'function' ? value.bind(current) : value;
    },
  });
  setSyncMirror(view);
  const caller = owner.attach(createSabRing().ring);
  const changed = () => {
    changes += 1;
    // The batch starts here, between this operation and the next (its capture is the live tree).
    if (changes !== cutAt) return;
    cutHead = heads.length;
    void current?.flush();
  };
  installSqliteFiles(
    sqliteCall({
      call: (method, payload) => {
        const answer = owner.dispatch({ method, payload }, caller);
        const op = (payload as { op?: string }).op;
        if (op === 'open' || op === 'truncate' || op === 'sync' || op === 'delete') changed();
        return answer;
      },
      callBinary: (method, payload) => {
        const answer = owner.dispatch({ binary: true, method, payload }, caller);
        changed(); // a page write
        return answer;
      },
    }),
  );
  initSqliteEngineSync(
    readFileSync(createRequire(import.meta.url).resolve('@riftydev/net/sql.wasm')),
  );
});
afterAll(() => {
  owner.detachAll();
  resetSyncMirror();
  vi.unstubAllGlobals();
});

/** A fresh replica with the project directory saved; the transactions run with a cut at `cut`. */
async function run(Database: Engine, cut: number) {
  const native = nativeOpfs();
  heads = native.heads;
  const fs = (await installOpfsFs(native.root, { layout: 'replica' })).fsSync;
  current = fs;
  fs.mkdirSync('/home/project', { recursive: true });
  expect((await fs.flush()).total).toBe(0);
  changes = 0;
  cutAt = cut;
  cutHead = -1;
  /** A batch lands between statements too, so the cut finds files earlier batches saved (a journal). */
  const statement = async (sql: () => void) => {
    sql();
    await fs.flush();
  };
  /** `committed[t]`: the operations made when transaction `t`'s COMMIT returned. */
  const committed: number[] = [];
  const db = new Database(DB);
  await statement(() => db.exec('CREATE TABLE t(tx INTEGER, r INTEGER, v TEXT)'));
  const insert = db.prepare('INSERT INTO t VALUES(?, ?, ?)');
  for (let t = 0; t < TRANSACTIONS; t++) {
    await statement(() => db.exec('BEGIN'));
    for (let r = 0; r < ROWS; r++) await statement(() => insert.run(t, r, row(t, r)));
    await statement(() => db.exec('COMMIT'));
    committed.push(changes);
  }
  db.close();
  const total = changes;
  expect((await fs.flush()).total).toBe(0);
  fs.closeAll();
  // The disk when the batch started at the cut landed, nothing after it.
  return { total, committed, disk: native.heads[cutHead] };
}

/** What a new tab opens from `disk`: whole transactions, in order. */
async function reopen(Database: Engine, disk: Map<string, Uint8Array<ArrayBuffer>>) {
  const fs = (await installOpfsFs(nativeOpfs(new Map(disk)).root, { layout: 'replica' })).fsSync;
  current = fs;
  cutAt = 0;
  if (!fs.existsSync(DB)) return { integrity: 'absent', rows: [] as string[] };
  const db = new Database(DB);
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const integrity = String(
      (db.prepare('PRAGMA integrity_check').get() as Named | undefined)?.integrity_check,
    );
    const rows =
      tables.length === 0
        ? []
        : db
            .prepare('SELECT tx, r, v FROM t ORDER BY rowid')
            .all()
            .map((each) => each as Named)
            .map(({ tx, r, v }) =>
              v === row(Number(tx), Number(r)) ? `${tx}:${r}` : `torn ${tx}:${r}`,
            );
    return { integrity, rows };
  } finally {
    db.close();
    fs.closeAll();
  }
}

it.each([
  ['node:sqlite', DatabaseSync],
  ['better-sqlite3', BetterDatabase],
] as const)(
  '%s: a tab cut between any two of SQLite’s file operations reopens a consistent database holding every transaction committed before the cut',
  async (_, Database) => {
    const { total } = await run(Database, Number.POSITIVE_INFINITY);
    expect(total).toBeGreaterThan(TRANSACTIONS * 4); // journal write, syncs, pages, delete per COMMIT
    const seen = new Set<string>();
    for (let cut = 1; cut <= total; cut++) {
      const { committed, disk } = await run(Database, cut);
      expect(disk, `cut ${cut}: its batch landed`).toBeDefined();
      const { integrity, rows } = await reopen(
        Database,
        disk as Map<string, Uint8Array<ArrayBuffer>>,
      );
      const before = committed.filter((at) => at <= cut).length;
      const whole = (n: number) =>
        Array.from({ length: n * ROWS }, (_, i) => `${Math.floor(i / ROWS)}:${i % ROWS}`);
      if (integrity !== 'absent') expect(integrity, `cut ${cut}`).toBe('ok');
      // A prefix of whole transactions: those committed before the cut, and at most the one under way.
      expect([whole(before), whole(before + 1)], `cut ${cut}: ${rows.join(' ')}`).toContainEqual(
        rows,
      );
      seen.add(`${rows.length / ROWS}${integrity === 'absent' ? ' absent' : ''}`);
    }
    // Every transaction count was a cut's outcome, and the files' lifecycle with it.
    for (let n = 1; n <= TRANSACTIONS; n++) expect(seen).toContain(String(n));
  },
);
