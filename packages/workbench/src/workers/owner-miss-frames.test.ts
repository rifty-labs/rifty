/**
 * One guest miss over the real SAB sync-RPC ring (production client, dispatcher, the owner's fs
 * handlers over its VFS authority on a memory store): how many errors the owner makes, and how many
 * take stack frames. Only a read-only fs handler's synchronous call makes them frameless (its reply
 * is the error's fields); a mutating call, another method, or what runs after an await keeps frames.
 */
import { Worker } from 'node:worker_threads';
import { SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync, VfsError } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installOwnerSyncRuntimeHandlers } from '../glue/owner-sync-runtime-handlers.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import {
  type Frames,
  framesOf,
  restoreErrorPrototype,
  startCounting,
  stopCounting,
} from './test-fixtures/error-frames-probe.ts';

const HELPER = new URL('./test-fixtures/owner-miss-frames.test.child.ts', import.meta.url);
const CAPACITY = 64 * 1024;
const BESIDE = 'test.beside-fs';
let guest: Worker;
let dispatcher: SyncRpcDispatcher;
/** Host policy as the owner's gate: a write runs at once, or after the one it holds. */
let held = false;
const guard: VfsMutationGuard = (_intents, apply) =>
  held ? Promise.resolve().then(() => apply()) : apply();

beforeAll(async () => {
  const store = new MemoryFsSync();
  store.mkdirSync('/w/dir/sub', { recursive: true });
  const { authority } = createOwnerVfsAuthorityComposition(store, {
    initialRoots: ['/', '/.rifty'],
  });
  dispatcher = new SyncRpcDispatcher();
  installOwnerSyncRuntimeHandlers(dispatcher, () => authority, guard);
  dispatcher.register(BESIDE, () => {
    new VfsError('ENOENT', '/beside');
    return null;
  });
  const { sab, ring } = createSabRing({ payloadCapacity: CAPACITY });
  dispatcher.attach(ring);
  guest = new Worker(HELPER, {
    execArgv: ['--import', 'tsx'],
    workerData: { sab, capacity: CAPACITY, beside: BESIDE },
  });
  await new Promise((resolve) => guest.once('message', resolve));
});

afterAll(async () => {
  dispatcher.detachAll();
  await guest.terminate();
  restoreErrorPrototype();
});

async function miss(name: string): Promise<{ outcome: string; guest: Frames; owner: Frames }> {
  startCounting();
  guest.postMessage(name);
  const reply = await new Promise<{ outcome: string; frames: Frames }>((resolve) =>
    guest.once('message', resolve),
  );
  return { outcome: reply.outcome, guest: reply.frames, owner: stopCounting() };
}

const framed = (n: number) => ({ framed: n, frameless: 0 });

describe('one guest miss: the owner makes its errors without frames', () => {
  it.each([
    ['existsSync of a missing file', 'returned false', 0, framed(0)],
    ['statSync throwIfNoEntry: false', 'returned undefined', 1, framed(3)],
    ['statSync of a missing file', 'threw ENOENT stat, own frame: true', 1, framed(3)],
  ])('%s', async (name, outcome, ownerErrors, guestFrames) => {
    const seen = await miss(name);
    expect(seen.outcome).toBe(outcome);
    // The guest's own errors, as on main: its realm is not the owner's.
    expect(seen.guest).toEqual(guestFrames);
    expect(seen.owner).toEqual({ framed: 0, frameless: ownerErrors });
    // The call is over: the owner's next error takes its frames.
    expect(framesOf(() => new VfsError('ENOENT', '/after'))).toEqual(framed(1));
  });
});

describe('what keeps its frames in the owner', () => {
  it('an error a mutating fs handler makes (mkdir -p of a present directory)', async () => {
    const seen = await miss('mkdirSync -p of a present directory');
    expect(seen.outcome).toBe('returned undefined');
    expect(seen.guest).toEqual(framed(2));
    expect(seen.owner).toEqual(framed(1));
  });

  it('an error a mutating fs handler makes after an await (a held write)', async () => {
    held = true;
    try {
      const seen = await miss('mkdirSync of a present directory');
      expect(seen.outcome).toBe('threw EEXIST mkdir, own frame: true');
      expect(seen.owner).toEqual(framed(1));
    } finally {
      held = false;
    }
  });

  it("an error of another method's handler", async () => {
    const seen = await miss('a method beside fs');
    expect(seen.outcome).toBe('returned null');
    expect(seen.owner).toEqual(framed(1));
  });
});
