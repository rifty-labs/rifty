import { expect, it } from 'vitest';
import { SyncRpcDispatcher } from './ipc/sync-dispatch.ts';
import { borrowWorkerInput, registerWorkerInput } from './worker-stdin-rpc.ts';
import { WORKER_INPUT_CAPACITY } from './worker-stdin.ts';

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

it('returns a partial chunk and refilled bytes in order when a borrower leaves a full pipe', async () => {
  const caller = {};
  const own = registerWorkerInput(new SyncRpcDispatcher(), caller, () => {});
  const borrowed = borrowWorkerInput(caller);
  if (!borrowed) throw new Error('no input');
  const half = WORKER_INPUT_CAPACITY / 2;
  const sent = Uint8Array.from({ length: 3 * half + 2 }, (_, i) => i % 251);
  for (let i = 0; i < WORKER_INPUT_CAPACITY; i += half / 2)
    own.input.write(sent.subarray(i, i + half / 2), () => {});
  const tail = sent.slice(WORKER_INPUT_CAPACITY);
  const settled: unknown[] = [];
  own.input.write(tail, (error) => {
    settled.push(error);
    tail.fill(0);
  });
  // Retire half the chunks and start the next. The refill still lacks one byte of room.
  expect(await borrowed.read(undefined, half + 1)).toEqual(sent.slice(0, half + 1));
  expect(await borrowed.read(AbortSignal.abort(), 1)).toBe(null);
  borrowed.release();
  expect(settled).toEqual([]);
  expect(own.input.read(1, false)).toEqual(sent.slice(half + 1, half + 2));
  expect(settled).toEqual([undefined]);
  expect(own.input.read(WORKER_INPUT_CAPACITY, false)).toEqual(sent.slice(half + 2));
  own.dispose();
});
