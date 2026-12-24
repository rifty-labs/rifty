import { expect, it } from 'vitest';
import { SyncRpcDispatcher } from './ipc/sync-dispatch.ts';
import { decodeRequest, encodeBinaryRequest, encodeRequest } from './ipc/sync-rpc.ts';
import type { KernelSyncApi } from './shared-globals.ts';
import { registerWorkerInput, workerInputReader } from './worker-stdin-rpc.ts';
import { WORKER_INPUT_CAPACITY } from './worker-stdin.ts';
import {
  bindWorkerStdioOutput,
  bindWorkerStdioOutputReceiver,
  createWorkerOutputState,
} from './worker-stdio-drain.ts';

it('a blocked caller waits for its authenticated prefix without sealing either stream', async () => {
  const state = createWorkerOutputState();
  const stdout = new MessageChannel();
  const stderr = new MessageChannel();
  const control = new MessageChannel();
  const projected: string[] = [];
  const receiver = bindWorkerStdioOutputReceiver(
    { stdout: stdout.port1, stderr: stderr.port1 },
    state,
    {
      onChunk(stream) {
        projected.push(stream);
      },
      onDrained() {
        projected.push('done');
      },
      onProtocolError(e) {
        throw e;
      },
    },
  );
  const write = (stream: 'stdout' | 'stderr') =>
    bindWorkerStdioOutput(
      stream === 'stdout' ? stdout.port2 : stderr.port2,
      state,
      stream,
      control.port2,
    ).write(Uint8Array.of(1));
  try {
    write('stderr');
    write('stdout');
    const ready = receiver.committedPrefix().then(() => projected.push('ready'));
    await Promise.resolve();
    expect(projected).toEqual([]);
    control.port1.onmessage = (e) => receiver.acceptOrderFrame(e.data);
    await ready;
    expect(projected).toEqual(['stderr', 'stdout', 'ready']);
    write('stdout');
    const last = receiver.committedPrefix();
    receiver.abandon();
    await expect(last).rejects.toThrow();
  } finally {
    for (const channel of [stdout, stderr, control]) {
      channel.port1.close();
      channel.port2.close();
    }
  }
});

it('unwinds a blocked read and restores the same bounded writer across two loans', async () => {
  const rpc = new SyncRpcDispatcher();
  const a = {};
  const b = {};
  const c = {};
  const wakes: string[] = [];
  const parent = registerWorkerInput(rpc, a, () => wakes.push('a'));
  const middle = registerWorkerInput(rpc, b, () => wakes.push('b'), a);
  const leaf = registerWorkerInput(rpc, c, () => wakes.push('c'), b);
  const read = (caller: object, length = 1) =>
    rpc.dispatch({ method: 'kernel.stdin', payload: { op: 'read', wait: true, length } }, caller);
  const blocked = read(c);
  leaf.dispose();
  await expect(blocked).rejects.toMatchObject({ code: 'EBADF' });
  let completed = 0;
  parent.input.write(new Uint8Array(WORKER_INPUT_CAPACITY + 2).fill(65), (err) => {
    expect(err).toBeFalsy();
    completed++;
  });
  expect(wakes.at(-1)).toBe('b');
  expect(await read(b)).toEqual(Uint8Array.of(65));
  rpc.dispatch({ method: 'kernel.stdin', payload: { op: 'close' } }, b);
  middle.dispose();
  expect(completed).toBe(0);
  expect(wakes.at(-1)).toBe('a');
  expect(await read(a)).toEqual(Uint8Array.of(65));
  expect(completed).toBe(1);
  parent.input.end();
  let count = 0;
  for (;;) {
    const part = (await read(a, WORKER_INPUT_CAPACITY)) as Uint8Array;
    if (!part.length) break;
    count += part.length;
  }
  expect(count).toBe(WORKER_INPUT_CAPACITY);
  parent.dispose();
});

it('skips a retired lender when its descendant finishes a later cut', async () => {
  const rpc = new SyncRpcDispatcher();
  const a = {};
  const b = {};
  const c = {};
  const wakes: string[] = [];
  const parent = registerWorkerInput(rpc, a, () => wakes.push('a'));
  const middle = registerWorkerInput(rpc, b, () => wakes.push('b'), a);
  const leaf = registerWorkerInput(rpc, c, () => wakes.push('c'), b);
  const read = rpc.dispatch(
    { method: 'kernel.stdin', payload: { op: 'read', length: 1, wait: true } },
    c,
  );
  middle.dispose();
  parent.input.write(Uint8Array.of(65, 66), () => {});
  expect(await read).toEqual(Uint8Array.of(65));
  leaf.dispose();
  parent.input.end();
  expect(wakes).toEqual(['c', 'a', 'a']);
  expect(parent.input.read(1, false)).toEqual(Uint8Array.of(66));
  expect(parent.input.read(1, false)).toEqual(new Uint8Array());
  parent.dispose();
});

it("keeps a polled byte and takes a guest's returned bytes over the real request frames", async () => {
  const rpc = new SyncRpcDispatcher();
  const caller = {};
  const { input } = registerWorkerInput(rpc, caller, () => {});
  // What the ring carries: a JSON frame loses a Uint8Array, a binary one is the payload itself.
  const send = (frame: Uint8Array) => rpc.dispatch(decodeRequest(frame), caller);
  const sent: Promise<unknown>[] = [];
  const reader = workerInputReader({
    call: (method, payload) => {
      sent.push(Promise.resolve(send(encodeRequest({ method, payload }))));
      return null;
    },
    callBinary: (method, payload) => {
      sent.push(Promise.resolve(send(encodeBinaryRequest(method, payload))));
      return null;
    },
  } as KernelSyncApi);
  input.write(Uint8Array.of(3), () => {});
  reader.read(8, true, true);
  reader.giveBack(Uint8Array.of(1, 2));
  reader.read(8, true);
  reader.read(8, true);
  expect(await Promise.all(sent)).toEqual([
    Uint8Array.of(3),
    null,
    Uint8Array.of(1, 2),
    Uint8Array.of(3),
  ]);
});
