/**
 * Guest half of `../sqlite-replica-refused-batch.fault.test.ts`: a program's database in its own thread,
 * over the production sync-RPC client (SAB ring); the owner is the test's thread. Each message is one step.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { SabRing, SyncRpcClient } from '@riftydev/kernel';
import { DatabaseSync } from '@riftydev/net/sqlite/database-sync';
import { initSqliteEngineSync } from '@riftydev/net/sqlite/engine';
import { installRemoteSyncFs } from '@riftydev/runtime-js/internal';
import { installSqliteFiles } from '../sqlite-files.ts';
import { sqliteCall } from '../sqlite-owner.ts';
import { BetterDatabase } from './better-sqlite3-database.ts';

const data = workerData as { sab: SharedArrayBuffer; wasm: Uint8Array; db: string };
// The DOM Worker scope a kernel child has.
const scope = globalThis as unknown as Record<string, unknown>;
scope.WorkerGlobalScope = function WorkerGlobalScope() {};
scope.postMessage = () => {};
scope.crossOriginIsolated = true;
const client = new SyncRpcClient(SabRing.attach(data.sab));
const call = client.call.bind(client);
const callBinary = client.callBinary.bind(client);
installRemoteSyncFs(call, callBinary);
installSqliteFiles(sqliteCall({ call, callBinary }));
initSqliteEngineSync(data.wasm);

const engines = { 'node:sqlite': DatabaseSync, 'better-sqlite3': BetterDatabase };
type Database = DatabaseSync | BetterDatabase;

const steps: Record<string, (db: Database) => unknown> = {
  create: (db) =>
    db.exec(
      'CREATE TABLE t(id INTEGER PRIMARY KEY, v INTEGER, pad BLOB);' +
        'INSERT INTO t VALUES(1, 10, zeroblob(3500)), (2, 20, zeroblob(3500)), (3, 30, zeroblob(3500))',
    ),
  update: (db) => db.exec('BEGIN IMMEDIATE; UPDATE t SET v = v + 1; COMMIT'),
  read: (db) => ({
    integrity: (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
      .integrity_check,
    values: db
      .prepare('SELECT v FROM t ORDER BY id')
      .all()
      .map((row) => (row as { v: number }).v),
  }),
};

parentPort?.on('message', ({ engine, name }: { engine: keyof typeof engines; name: string }) => {
  let db: Database | undefined;
  try {
    db = new engines[engine](data.db);
    parentPort?.postMessage({ ok: true, result: steps[name]?.(db) ?? null });
  } catch (error) {
    parentPort?.postMessage({ ok: false, error: String(error) });
  } finally {
    db?.close();
  }
});
