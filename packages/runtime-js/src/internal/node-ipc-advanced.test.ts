import { once } from 'node:events';
import { Session } from 'node:inspector/promises';
import { MessageChannel } from 'node:worker_threads';
import { Buffer } from '@riftydev/io';
import { expect, it } from 'vitest';
import { decodeAdvancedIpcMessage, encodeAdvancedIpcMessage } from './node-ipc-advanced.ts';

it('only the nested control clones the large backing store', async () => {
  const session = new Session();
  session.connect();
  try {
    await session.post('Profiler.enable');
    await session.post('Profiler.startPreciseCoverage', { callCount: true });
    const backing = Buffer.alloc(16 << 20);
    const buffer = backing.subarray(-1024);
    const bytes = new Uint8Array(backing.buffer, backing.byteOffset + 1, 1024);
    await session.post('Profiler.takePreciseCoverage');
    encodeAdvancedIpcMessage(buffer);
    encodeAdvancedIpcMessage(bytes);
    encodeAdvancedIpcMessage({ bytes });
    const { result } = await session.post('Profiler.takePreciseCoverage');
    const clone = result
      .find((script) => script.url === 'node:internal/worker/js_transferable')
      ?.functions.find((fn) => fn.functionName === 'structuredClone');
    expect(clone?.ranges[0]?.count).toBe(1);
  } finally {
    session.disconnect();
  }
});

it('transfers only an owned snapshot, even when the receiving port closes', async () => {
  const { port1, port2 } = new MessageChannel();
  const backing = Buffer.alloc(4096, 9);
  const slice = backing.subarray(7, 10);
  try {
    const send = () => {
      const payload = encodeAdvancedIpcMessage(slice);
      const copy = payload[0] as Uint8Array<ArrayBuffer>;
      expect(payload[1][0]).toBe(copy);
      expect(copy.byteOffset).toBe(0);
      expect(copy.buffer.byteLength).toBe(3);
      port1.postMessage(payload, [copy.buffer]);
      expect(copy.byteLength).toBe(0);
      expect(backing.byteLength).toBe(4096);
    };
    const arrival = once(port2, 'message');
    send();
    slice[0] = 8;
    const received = decodeAdvancedIpcMessage((await arrival)[0]);
    expect(Buffer.isBuffer(received)).toBe(true);
    expect(received).toEqual(Buffer.from([9, 9, 9]));
    port1.ref();
    const closed = once(port1, 'close');
    port2.close();
    await closed;
    send();
    expect(slice[0]).toBe(8);
  } finally {
    port1.close();
    port2.close();
  }
});

it('ignores shadowed view properties and refuses detached storage before constructor accessors', () => {
  const view = new Uint8Array([1, 2, 3]);
  const get = () => {
    throw new Error('unexpected read');
  };
  for (const key of [
    'buffer',
    'byteOffset',
    'byteLength',
    'length',
    Symbol.iterator,
    Symbol.toStringTag,
  ]) {
    Object.defineProperty(view, key, { get });
  }
  expect(decodeAdvancedIpcMessage(encodeAdvancedIpcMessage(view))).toEqual(
    new Uint8Array([1, 2, 3]),
  );
  Object.defineProperty(view, 'constructor', { get });
  expect(() => encodeAdvancedIpcMessage(view)).toThrowError(
    expect.objectContaining({
      feature: 'child_process.serialization.advanced.constructor-accessor',
    }),
  );
  const detached = new Uint8Array(2);
  Object.defineProperty(detached, 'constructor', { get });
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  expect(() => encodeAdvancedIpcMessage(detached)).toThrowError(
    expect.objectContaining({
      feature: 'child_process.serialization.advanced.detached-array-buffer',
    }),
  );
});

it('snapshots fixed and length-tracking views before resize and refuses out-of-bounds views', () => {
  const buffer = Reflect.construct(ArrayBuffer, [8, { maxByteLength: 16 }]) as ArrayBuffer & {
    resize(size: number): void;
  };
  const view = new Uint8Array(buffer, 4, 2);
  const tracking = new Uint8Array(buffer, 4);
  view.set([3, 5]);
  const sent = encodeAdvancedIpcMessage(view);
  buffer.resize(10);
  tracking[5] = 7;
  const grown = encodeAdvancedIpcMessage(tracking);
  buffer.resize(2);
  expect(decodeAdvancedIpcMessage(sent)).toEqual(new Uint8Array([3, 5]));
  expect(decodeAdvancedIpcMessage(grown)).toEqual(new Uint8Array([3, 5, 0, 0, 0, 7]));
  expect(() => encodeAdvancedIpcMessage(view)).toThrowError('[object Object] could not be cloned.');
  expect(() => encodeAdvancedIpcMessage(tracking)).toThrowError(
    '[object Object] could not be cloned.',
  );
  buffer.resize(4);
  expect(decodeAdvancedIpcMessage(encodeAdvancedIpcMessage(tracking))).toEqual(new Uint8Array());
});
