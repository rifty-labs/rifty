import { loadBuiltin } from '../../builtin-registry.ts';
import { primordials as P } from '../../primordials/node-primordials.ts';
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
    ArrayBufferPrototypeTransfer:
      P.ArrayBufferPrototypeTransfer ?? ((ab: ArrayBuffer) => clone(ab, { transfer: [ab] })),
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
  return createNodeWebStreams(
    primordials,
    (id) => internal[id],
    (id) => {
      if (id === 'internal/worker/js_transferable') return transfer;
      if (id === 'internal/worker/io') return transfer;
      if (id === 'internal/util/types') return types;
      if (id === 'internal/encoding') return encoding;
      if (id === 'zlib') return zlib;
      return core(id);
    },
    process,
  );
}
