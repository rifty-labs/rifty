import { loadBuiltin } from '../../builtin-registry.ts';
import { primordials as P } from '../../primordials/node-primordials.ts';
import { isMarkedAsUntransferable } from '../../untransferable.ts';
import {
  isAsyncFunction,
  isDataView,
  isRegExp,
  isSharedArrayBuffer,
} from '../../util/util-types.ts';
import createNodeWebStreams from './generated/node-webstreams.js';

// Only writer.ready and writer.closed query V8's kPending bit. Both settle with
// undefined or reject. They never adopt a thenable.
export function createWebStreams(core: (id: string) => unknown, process: object, transfer: object) {
  const pending = new P.SafeWeakMap<Promise<unknown>, boolean>();
  const Bytes = Uint8Array;
  const set = Bytes.prototype.set;
  const clone = globalThis.structuredClone;
  const moveBuffer =
    (P.ArrayBufferPrototypeTransfer as ((ab: ArrayBuffer) => ArrayBuffer) | undefined) ??
    ((ab: ArrayBuffer) => clone(ab, { transfer: [ab] }));
  const internal: Record<string, unknown> = {
    buffer: {
      copyArrayBuffer(to: ArrayBuffer, i: number, from: ArrayBuffer, j: number, n: number) {
        P.ReflectApply(set, new Bytes(to, i, n), [new Bytes(from, j, n)]);
      },
    },
    messaging: { DOMException },
    util: {
      constants: { kPending: 0 },
      getPromiseDetails: (promise: Promise<unknown>) => [pending.has(promise) ? 0 : 1],
    },
  };
  const primordials = {
    ArrayBufferPrototypeGetDetached:
      P.ArrayBufferPrototypeGetDetached ??
      ((ab: ArrayBuffer) => {
        try {
          new Bytes(ab, 0, 0);
          return false;
        } catch {
          return true;
        }
      }),
    // A byte source can mark the pending view after read(), before respond().
    ArrayBufferPrototypeTransfer(ab: ArrayBuffer) {
      if (isMarkedAsUntransferable(ab))
        throw new P.TypeError('ArrayBuffer is not detachable and could not be cloned.');
      return moveBuffer(ab);
    },
    PromiseWithResolvers() {
      const { promise, resolve, reject } = P.PromiseWithResolvers();
      pending.set(promise, true);
      return {
        promise,
        resolve(value: unknown) {
          pending.delete(promise);
          resolve(value);
        },
        reject(reason: unknown) {
          pending.delete(promise);
          reject(reason);
        },
      };
    },
  };
  Object.setPrototypeOf(primordials, P);
  const types = {
    isDataView,
    isSharedArrayBuffer,
    isRegExp,
    isAsyncFunction,
    isArrayBufferView: P.ArrayBufferIsView,
  };
  const encoding = { TextEncoder, TextDecoder };

  // Node's compression module caches the binding. Each command owns its zlib.
  const zlib = new Proxy(
    {},
    {
      get(_target, key) {
        return (loadBuiltin('zlib') as Record<PropertyKey, unknown>)[key];
      },
    },
  );
  const load = createNodeWebStreams(
    primordials,
    (id) => internal[id],
    (id) => {
      if (id === 'internal/worker/js_transferable') return transfer;
      if (id === 'internal/worker/io') return transfer;
      if (id === 'internal/util/types') return types;
      if (id === 'internal/encoding') return encoding;
      if (id === 'zlib') return zlib;
      if (id === 'util') return loadBuiltin('util');
      return core(id);
    },
    process,
  );
  // Only the compression module needs a child binding. Its adapters still
  // create streams of the realm's shared readable and writable classes.
  return Object.assign(load, {
    compression(child: (id: string) => unknown, getZlib: () => object) {
      return createNodeWebStreams(
        primordials,
        (id) => internal[id],
        (id) => {
          if (id === 'zlib') return getZlib();
          if (id === 'internal/webstreams/adapters') return child(id);
          return load(id);
        },
        process,
      )('internal/webstreams/compression');
    },
  });
}
