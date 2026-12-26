/**
 * One guest miss over the real SAB sync-RPC ring (production client, dispatcher, the owner's fs
 * handlers over its VFS authority on a memory store): how many errors the owner makes, and how many
 * take stack frames. The owner is this thread, marked hostless as the COI Workbench owner's realm is
 * (`workbench-owner-bootstrap.ts`): its errors cross the ring as fields only. The guest's realm is not.
 */
import { Worker } from 'node:worker_threads';
import { SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import { MemoryFsSync, markHostlessRealm } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installOwnerSyncRuntimeHandlers } from '../glue/owner-sync-runtime-handlers.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { type Frames, startCounting, stopCounting } from './test-fixtures/error-frames-probe.ts';

const HELPER = new URL('./test-fixtures/owner-miss-frames.test.child.ts', import.meta.url);
const CAPACITY = 64 * 1024;
let guest: Worker;
let dispatcher: SyncRpcDispatcher;

beforeAll(async () => {
  markHostlessRealm();
  const store = new MemoryFsSync();
  store.mkdirSync('/w/dir/sub', { recursive: true });
  const { authority } = createOwnerVfsAuthorityComposition(store, {
    initialRoots: ['/', '/.rifty'],
  });
  dispatcher = new SyncRpcDispatcher();
  installOwnerSyncRuntimeHandlers(dispatcher, () => authority);
  const { sab, ring } = createSabRing({ payloadCapacity: CAPACITY });
  dispatcher.attach(ring);
  guest = new Worker(HELPER, {
    execArgv: ['--import', 'tsx'],
    workerData: { sab, capacity: CAPACITY },
  });
  await new Promise((resolve) => guest.once('message', resolve));
});

afterAll(async () => {
  const record = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[
    Symbol.for('rifty.realm.v1')
  ];
  if (record !== undefined) Reflect.deleteProperty(record, 'vfs.hostless');
  dispatcher.detachAll();
  await guest.terminate();
});

async function miss(name: string): Promise<{ outcome: string; guest: Frames; owner: Frames }> {
  startCounting();
  guest.postMessage(name);
  const reply = await new Promise<{ outcome: string; frames: Frames }>((resolve) =>
    guest.once('message', resolve),
  );
  return { outcome: reply.outcome, guest: reply.frames, owner: stopCounting() };
}

describe('one guest miss: the owner makes its errors without frames', () => {
  it.each([
    ['existsSync of a missing file', 'returned false', 0],
    ['statSync throwIfNoEntry: false', 'returned undefined', 1],
    ['mkdirSync -p of a present directory', 'returned undefined', 1],
    ['statSync of a missing file', 'threw ENOENT stat, own frame: true', 1],
  ])('%s', async (name, outcome, ownerErrors) => {
    const seen = await miss(name);
    expect(seen.outcome).toBe(outcome);
    expect(seen.owner).toEqual({ framed: 0, frameless: ownerErrors });
  });
});
