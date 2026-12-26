/// <reference lib="webworker" />
import { DatabaseSync } from '@riftydev/net/sqlite/database-sync';
import { initSqliteEngineSync } from '@riftydev/net/sqlite/engine';
import { installRemoteSyncFs, installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import type { VfsMutationGuard } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import {
  SabRing,
  SyncRpcClient,
  SyncRpcDispatcher,
  createSabRing,
} from '../../../packages/kernel/src/index.ts';
import { installSqliteFiles } from '../../../packages/workbench/src/glue/sqlite-files.ts';
import {
  installSqliteOwner,
  sqliteCall,
} from '../../../packages/workbench/src/glue/sqlite-owner.ts';
import { createOwnerVfsAuthority } from '../../../packages/workbench/src/workers/owner-vfs-authority.ts';

declare const self: DedicatedWorkerGlobalScope;
const path = '/app.db';

async function owner(dir: string, cut: number) {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(dir, {
    create: true,
  });
  const { fsSync } = await installOpfsFs(root, { layout: 'replica' });
  const fs = createOwnerVfsAuthority(fsSync);
  const d = new SyncRpcDispatcher();
  let armed = false;
  let count = 0;
  // The finest schedule: each mutation committed alone by an owner barrier before the next, so a
  // commit (and a cut) falls at every op boundary — every place a spaced batch can end. A sync
  // request commits nothing by itself (ADR-0682); `flush()` is the barrier `syncFile` was on main.
  const guard: VfsMutationGuard = async (_, apply) => {
    const result = await apply();
    if (armed) await fs.flush();
    return result;
  };
  installSqliteOwner(d, () => fs, guard);
  installRuntimeJsFsHandlers(d, () => fs, guard);
  d.register('arm', async () => {
    await fs.flush();
    armed = true;
    return null;
  });
  d.register('count', () => count);
  const close = FileSystemWritableFileStream.prototype.close;
  FileSystemWritableFileStream.prototype.close = async function () {
    await close.call(this);
    if (armed && ++count === cut) {
      self.postMessage({ count });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    }
  };
  const { ring, sab } = createSabRing();
  d.attach(ring);
  self.postMessage({ sab });
}

function guest(sab: SharedArrayBuffer, wasm: ArrayBuffer, recover: boolean) {
  const rpc = new SyncRpcClient(SabRing.attach(sab));
  const call = rpc.call.bind(rpc);
  installRemoteSyncFs(call, rpc.callBinary.bind(rpc));
  installSqliteFiles(sqliteCall({ call, callBinary: rpc.callBinary.bind(rpc) }));
  initSqliteEngineSync(wasm);
  const db = new DatabaseSync(path);
  if (recover) {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    const rows = db.prepare('SELECT v, pad=zeroblob(3500) AS intact FROM t ORDER BY id').all();
    db.close();
    self.postMessage({ integrity, rows });
  } else {
    db.exec(
      'PRAGMA synchronous=NORMAL; CREATE TABLE t(id INTEGER PRIMARY KEY,v,pad); INSERT INTO t VALUES(1,10,zeroblob(3500)),(2,20,zeroblob(3500))',
    );
    call('arm', null);
    db.exec('BEGIN IMMEDIATE; UPDATE t SET v=v+1; COMMIT');
    db.close();
    self.postMessage({ count: call('count', null), complete: true });
  }
}
self.onmessage = async ({ data }) => {
  try {
    if (data.sab) guest(data.sab, data.wasm, data.recover);
    else await owner(data.dir, data.cut);
  } catch (e) {
    self.postMessage({ error: (e as Error).stack });
  }
};
