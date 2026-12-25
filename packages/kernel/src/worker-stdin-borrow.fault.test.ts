import { expect, it } from 'vitest';
import { SyncRpcDispatcher } from './ipc/sync-dispatch.ts';
import { borrowWorkerInput, registerWorkerInput } from './worker-stdin-rpc.ts';

it('a waiting process lends fd 0: its child takes what it reads, the rest comes back', async () => {
  const caller = {};
  const wakes: string[] = [];
  const own = registerWorkerInput(new SyncRpcDispatcher(), caller, () => wakes.push('caller'));
  const borrowed = borrowWorkerInput(caller);
  if (!borrowed) throw new Error('no input');
  const first = borrowed.read(undefined, 2);
  own.input.write(Uint8Array.of(1, 2, 3, 4, 5), () => {});
  expect(await first).toEqual(Uint8Array.of(1, 2));
  expect(wakes).toEqual([]);
  // The child is killed in the middle of a read: what comes later is not its.
  expect(await borrowed.read(undefined, 3)).toEqual(Uint8Array.of(3, 4, 5));
  const killed = new AbortController();
  const read = borrowed.read(killed.signal, 1);
  killed.abort();
  expect(await read).toBe(null);
  own.input.write(Uint8Array.of(6), () => {});
  borrowed.release();
  expect(wakes).toEqual(['caller']);
  expect(own.input.read(8, false)).toEqual(Uint8Array.of(6));
  own.dispose();
  expect(borrowWorkerInput(caller)).toBe(null);
});
