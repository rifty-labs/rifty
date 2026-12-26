/**
 * Node's untransferable mark (`markAsUntransferable`; V8's detach key on an ArrayBuffer). Chromium and
 * bare V8 have no JS-side detach key, so the mark is this realm-global set; every transfer surface
 * rifty wraps reads it (`runtime-js` clone admission, `worker_threads` transfer list, the
 * `ArrayBuffer.prototype.transfer` guard). Realm-global so every bundle copy sees one set. Owner here
 * (lowest layer): the Buffer pool slab carries it.
 */

import { realmRecord } from './realm-record.ts';

const KEY = Symbol.for('rifty.io.untransferable.v1');
const GUARDED = Symbol.for('rifty.io.untransferable-guard.v1');
// Load-time intrinsics and realm: guest replacement of `globalThis` or intrinsics cannot bypass marks.
const realm = globalThis as typeof globalThis & Record<string, unknown>;
const record = realmRecord as { [KEY]?: WeakSet<object>; [GUARDED]?: true };
const apply = Reflect.apply;
const defineProperty = Object.defineProperty;
const WeakSetCtor = WeakSet;
const weakAdd = WeakSet.prototype.add;
const weakHas = WeakSet.prototype.has;

function realmSet(): WeakSet<object> {
  const existing = record[KEY];
  if (existing !== undefined) return existing;
  const set = new WeakSetCtor<object>();
  defineProperty(record, KEY, { __proto__: null, value: set } as PropertyDescriptor);
  return set;
}

function isObjectLike(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

/** Tag `object` to be cloned, never transferred. Mirrors Node: ignores non-objects. */
export function markAsUntransferable(object: unknown): void {
  if (isObjectLike(object)) apply(weakAdd, realmSet(), [object]);
}

export function isMarkedAsUntransferable(object: unknown): boolean {
  return isObjectLike(object) && apply(weakHas, realmSet(), [object]) === true;
}

type Method = (this: unknown, ...args: unknown[]) => unknown;

/** Replace `owner[key]` keeping its descriptor, `name` and `length`; a method (not constructible). */
function wrap(owner: object | undefined, key: string, guard: (native: Method) => Method): void {
  const descriptor = owner === undefined ? undefined : Object.getOwnPropertyDescriptor(owner, key);
  const native = descriptor?.value as Method | undefined;
  if (owner === undefined || descriptor === undefined || typeof native !== 'function') return;
  const guarded = guard(native);
  const wrapper = {
    [key](this: unknown, ...args: unknown[]): unknown {
      return apply(guarded, this, args);
    },
  }[key] as Method;
  Object.defineProperty(wrapper, 'length', { value: native.length });
  Object.defineProperty(owner, key, { ...descriptor, value: wrapper });
}

/**
 * Node's refusal where V8 would detach a marked buffer: `ArrayBuffer#transfer`/`transferToFixedLength`
 * and the byte streams that transfer a view's buffer (`ReadableByteStreamController#enqueue`,
 * `ReadableStreamBYOBReader#read`, `ReadableStreamBYOBRequest#respondWithNewView`), with V8's
 * TypeError (a rejection for `read`, as Node). Chromium and bare V8 detach natively, past any
 * JS-side mark. Once per realm, before guest code; native otherwise.
 */
export function installTransferGuard(): void {
  if (record[GUARDED] === true) return;
  defineProperty(record, GUARDED, { __proto__: null, value: true } as PropertyDescriptor);
  realmSet();
  const TypeErrorCtor = TypeError;
  const DataViewCtor = DataView;
  const isNaNNumber = Number.isNaN;
  const maxSafeInt = Number.MAX_SAFE_INTEGER;
  const trunc = Math.trunc;
  const PromiseReject = Promise.reject.bind(Promise);
  const isView = ArrayBuffer.isView;
  const abByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')
    ?.get as Method;
  // ES2022-safe `IsDetachedBuffer` (avoids ES2024 `ArrayBuffer.prototype.detached` in browser bundles).
  const isDetached = (buffer: unknown): boolean => {
    try {
      new DataViewCtor(buffer as ArrayBuffer, 0, 0);
      return false;
    } catch {
      return true;
    }
  };
  const typedArrayBuffer = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype) as object,
    'buffer',
  )?.get as Method;
  const dataViewBuffer = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')
    ?.get as Method;
  const refusal = (): TypeError =>
    new TypeErrorCtor('ArrayBuffer is not detachable and could not be cloned.');
  /** A non-empty view whose buffer carries the mark (an empty one: the native refuses first). */
  const markedView = (view: unknown): boolean => {
    if (!isView(view) || (view as ArrayBufferView).byteLength === 0) return false;
    let buffer: unknown;
    try {
      buffer = apply(typedArrayBuffer, view, []);
    } catch {
      buffer = apply(dataViewBuffer, view, []);
    }
    return isMarkedAsUntransferable(buffer);
  };
  // By descriptor: a stand-in's `prototype` (web streams absent, ADR-0621) is a throwing accessor.
  const proto = (name: string): object | undefined => {
    const ctor = realm[name];
    return typeof ctor === 'function'
      ? (Object.getOwnPropertyDescriptor(ctor, 'prototype')?.value as object | undefined)
      : undefined;
  };
  for (const key of ['transfer', 'transferToFixedLength']) {
    wrap(
      ArrayBuffer.prototype,
      key,
      (native) =>
        function (this: unknown, ...args: unknown[]) {
          // ECMA-262 ArrayBufferCopyAndDetach order: verify [[ArrayBufferData]] receiver brand
          // first, coerce `newLength` via `ToIndex` once, then check detach/untransferable mark.
          try {
            apply(abByteLength, this, []);
          } catch {
            return apply(native, this, args);
          }
          let forwarded: unknown[];
          if (args.length === 0 || args[0] === undefined) {
            forwarded = [];
          } else {
            const num = +(args[0] as number);
            const integer = num === 0 || isNaNNumber(num) ? 0 : trunc(num);
            if (integer < 0 || integer > maxSafeInt) return apply(native, this, [num]);
            forwarded = [integer];
          }
          if (!isDetached(this) && isMarkedAsUntransferable(this)) throw refusal();
          return apply(native, this, forwarded);
        },
    );
  }
  for (const [name, key] of [
    ['ReadableByteStreamController', 'enqueue'],
    ['ReadableStreamBYOBRequest', 'respondWithNewView'],
  ] as const) {
    wrap(
      proto(name),
      key,
      (native) =>
        function (this: unknown, ...args: unknown[]) {
          if (markedView(args[0])) throw refusal();
          return apply(native, this, args);
        },
    );
  }
  wrap(
    proto('ReadableStreamBYOBReader'),
    'read',
    (native) =>
      function (this: unknown, ...args: unknown[]) {
        if (markedView(args[0])) return PromiseReject(refusal());
        return apply(native, this, args);
      },
  );
}
