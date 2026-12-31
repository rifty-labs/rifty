/**
 * `worker_threads.markAsUntransferable` / `markAsUncloneable` tags and the one
 * clone admission every in-realm structured-clone surface runs first.
 *
 * Node keeps these flags in V8 slots its serializer reads; Chromium's serializer
 * cannot see a JS-side tag. `assertCloneable` walks the message graph the way
 * V8's ValueSerializer types it and throws Node's `DataCloneError` at a tagged
 * object; the native clone then runs on the ORIGINAL graph. The walk runs no
 * guest code and copies nothing: own enumerable string-keyed DATA properties
 * only, Map/Set entries via captured `forEach`, an Error's own data `cause`.
 * Ordinary objects (class/null-prototype instances, spoofed prototypes or
 * `Symbol.toStringTag`) and Errors honour the tag; intrinsics typed by internal
 * slot (Array, Map, Set, Date, RegExp, buffers, views, wrappers) ignore theirs;
 * functions and Proxies are leaves. A host object reads as ordinary: no own
 * enumerable data properties, no side effect, native still judges it — a tag
 * on it is honoured where Node ignores it (compat ⚠️). Ceilings: a tagged
 * object reachable only through an accessor is not seen (compat ❌); a getter
 * whose side effect removes a later tagged sibling still throws (compat ⚠️) —
 * running getters would make the native clone read them twice. undici tags
 * every Fetch class instance.
 *
 * Tags live in one realm-global record so every bundle copy (node-entry child,
 * kernel host) sees the same marks.
 */

import { isMarkedAsUntransferable, markAsUntransferable, realmRecord } from '@riftydev/io';
import { DOMException } from './dom-exception.ts';
import { installedProxyIdentity } from './proxy-identity.ts';

// The untransferable mark is io's (the Buffer pool slab carries it).
export { isMarkedAsUntransferable, markAsUntransferable };

interface CloneMarks {
  readonly uncloneable: WeakSet<object>;
  /** Set by the first `markAsUncloneable`; a realm without tags never walks. */
  readonly state: { any: boolean };
}

const MARKS = Symbol.for('rifty.runtime-js.clone-marks.v1');

function realmMarks(): CloneMarks {
  const realm = realmRecord as { [MARKS]?: CloneMarks };
  const existing = realm[MARKS];
  if (existing !== undefined) return existing;
  const marks: CloneMarks = Object.freeze({
    uncloneable: new WeakSet<object>(),
    state: { any: false },
  });
  Object.defineProperty(realm, MARKS, { value: marks });
  return marks;
}

const marks = realmMarks();
const streams = new WeakSet<object>();
let hasStreams = false;

export function markGuestStream(value: object) {
  hasStreams = true;
  apply(weakAdd, streams, [value]);
}

export function isGuestStream(value: unknown): boolean {
  return hasStreams && apply(weakHas, streams, [value]) === true;
}

/** A guest stream in a transfer list: only a realm with Node's web streams makes one. */
export function containsStream(transfer: readonly unknown[]): boolean {
  for (let i = 0; i < transfer.length; i++) if (isGuestStream(transfer[i])) return true;
  return false;
}

/** Node's transfer of its web streams (`web-stream-transfer.ts`): set when they install. */
export interface StreamTransfer {
  send<T>(
    value: unknown,
    transfer: readonly Transferable[],
    send: (value: unknown, list: readonly Transferable[]) => T,
  ): T;
  receive(raw: unknown): unknown;
}
export let streamTransfer: StreamTransfer | undefined;
export function registerStreamTransfer(transfer: StreamTransfer): void {
  streamTransfer = transfer;
}

// Primordials captured at load: the walk runs in a realm the guest may have
// patched (`Set.prototype`, array iteration, `Object.prototype` accessors …) and
// must never execute guest code before the native clone reads the graph.
type NativeMethod = (this: unknown, ...args: unknown[]) => unknown;
const apply = Reflect.apply;
const WeakSetCtor = WeakSet;
const weakHas = WeakSet.prototype.has;
const weakAdd = WeakSet.prototype.add;
const ownKeys = Reflect.ownKeys;
const getDescriptor = Object.getOwnPropertyDescriptor;
const hasOwn = Object.prototype.hasOwnProperty;
const getPrototypeOf = Object.getPrototypeOf;
const TypeErrorPrototype = TypeError.prototype;
const isArray = Array.isArray;
const isView = ArrayBuffer.isView;
const isError: ((value: unknown) => boolean) | undefined = (
  Error as { isError?: (value: unknown) => boolean }
).isError;
const mapForEach = Map.prototype.forEach;
const setForEach = Set.prototype.forEach;

const getter = (proto: object, key: string): NativeMethod => {
  const get = getDescriptor(proto, key)?.get;
  if (get === undefined) throw new Error(`clone-marks: no ${key} getter`);
  return get as NativeMethod;
};
const mapBrand = Map.prototype.has as NativeMethod;
const setBrand = Set.prototype.has as NativeMethod;
const stringBrand = String.prototype.valueOf as NativeMethod;
/** Intrinsic brands (internal-slot checks): the mark is ignored, the native clone types them. */
const intrinsicBrands: readonly NativeMethod[] = [
  Date.prototype.getTime as NativeMethod,
  getter(RegExp.prototype, 'source'),
  getter(ArrayBuffer.prototype, 'byteLength'),
  Boolean.prototype.valueOf as NativeMethod,
  Number.prototype.valueOf as NativeMethod,
  stringBrand,
  BigInt.prototype.valueOf as NativeMethod,
  Symbol.prototype.valueOf as NativeMethod,
  ...(typeof SharedArrayBuffer === 'function'
    ? [getter(SharedArrayBuffer.prototype, 'byteLength')]
    : []),
];

const CLONE_MESSAGE = 'Cannot clone object of unsupported type.';

function isObjectLike(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

/** Tag `object` so any clone of a graph reaching it throws `DataCloneError`. */
export function markAsUncloneable(object: unknown): void {
  if (!isObjectLike(object)) return;
  marks.state.any = true;
  apply(weakAdd, marks.uncloneable, [object]);
}

/** Not in Node's public surface; rifty's admission reads it. */
export function isMarkedAsUncloneable(object: unknown): boolean {
  return isObjectLike(object) && apply(weakHas, marks.uncloneable, [object]) === true;
}

function dataCloneError(): DOMException {
  return new DOMException(CLONE_MESSAGE, 'DataCloneError');
}

function branded(method: NativeMethod, value: object): boolean {
  try {
    apply(method, value, [undefined]);
    return true;
  } catch (error) {
    // No stack left is no answer.
    if (getPrototypeOf(error) !== TypeErrorPrototype) throw error;
    return false;
  }
}

function isIntrinsic(value: object): boolean {
  for (let i = 0; i < intrinsicBrands.length; i++) {
    const brand = intrinsicBrands[i];
    if (brand !== undefined && branded(brand, value)) return true;
  }
  return false;
}

/** `Error.isError` (Chromium ≥134, Node 24); without it Errors read as ordinary — no getter runs. */
function errorBrand(value: object): boolean {
  return isError?.(value) === true;
}

function refuseTagged(value: object): void {
  if (apply(weakHas, marks.uncloneable, [value]) === true) throw dataCloneError();
}

/** `exact` asks the brands of the intrinsics too, a throw each on any other object. */
interface Walk {
  readonly visited: WeakSet<object>;
  readonly transfer: readonly unknown[] | undefined;
  readonly exact: boolean;
  /** Told of each ordinary object instead of asking its tag. */
  readonly meets?: (value: object) => void;
}

function walk(value: unknown, by: Walk): void {
  if (!isObjectLike(value) || typeof value === 'function') return;
  if (apply(weakHas, by.visited, [value]) === true) return;
  apply(weakAdd, by.visited, [value]);
  if (installedProxyIdentity()?.isProxy(value) === true) return;
  if (isGuestStream(value)) {
    const { transfer } = by;
    if (transfer) for (let i = 0; i < transfer.length; i++) if (transfer[i] === value) return;
    throw new DOMException(
      'Object that needs transfer was found in message but not listed in transferList',
      'DataCloneError',
    );
  }
  if (isArray(value)) {
    walkOwnData(value, by);
    return;
  }
  // Views are leaves. Check their slot before Map and Set each throw on a view.
  if (isView(value)) return;
  if (branded(mapBrand, value)) {
    apply(mapForEach, value, [
      (entry: unknown, key: unknown) => {
        walk(key, by);
        walk(entry, by);
      },
    ]);
    return;
  }
  if (branded(setBrand, value)) {
    apply(setForEach, value, [(entry: unknown) => walk(entry, by)]);
    return;
  }
  if (by.exact && isIntrinsic(value)) return;
  // A `String` object has a property for each character.
  if (apply(hasOwn, value, ['length']) && branded(stringBrand, value)) return;
  if (by.meets === undefined) refuseTagged(value);
  else by.meets(value);
  if (errorBrand(value)) {
    const cause = getDescriptor(value, 'cause');
    if (cause !== undefined && isData(cause)) walk(cause.value, by);
    return;
  }
  walkOwnData(value, by);
}

/** Descriptor is a fresh object; `in` would also see a guest `Object.prototype.value` accessor. */
function isData(descriptor: PropertyDescriptor): boolean {
  return apply(hasOwn, descriptor, ['value']) === true;
}

/** Own enumerable string-keyed data properties; accessors are never read. */
function walkOwnData(source: object, by: Walk): void {
  const keys = ownKeys(source);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (typeof key !== 'string') continue;
    const descriptor = getDescriptor(source, key);
    if (descriptor !== undefined && descriptor.enumerable === true && isData(descriptor)) {
      walk(descriptor.value, by);
    }
  }
}

/**
 * Throw the realm's `DOMException('Cannot clone object of unsupported type.',
 * 'DataCloneError')` when `value`'s clone graph reaches a tagged ordinary
 * object or Error through data properties. Returns at once while this realm has
 * no `markAsUncloneable` tag or guest streams.
 */
export function assertCloneable(value: unknown, transfer?: readonly unknown[]): void {
  if (!marks.state.any && !hasStreams) return;
  try {
    // Goes wherever the exact walk goes, and into the own data of a Date or a buffer as well.
    walk(value, { visited: new WeakSetCtor(), transfer, exact: false });
  } catch {
    walk(value, { visited: new WeakSetCtor(), transfer, exact: true });
  }
}

const memoryBuffer = getDescriptor(globalThis.WebAssembly?.Memory?.prototype ?? {}, 'buffer')?.get;

/** The clone of `value` would hold a `WebAssembly.Memory`; one behind an accessor is not seen, as above. */
export function clonesMemory(value: unknown): boolean {
  if (memoryBuffer === undefined) return false;
  let found = false;
  const meets = (object: object): void => {
    found ||= branded(memoryBuffer as NativeMethod, object);
  };
  try {
    walk(value, { visited: new WeakSetCtor(), transfer: undefined, exact: true, meets });
  } catch {
    // Too deep, or a stream the clone refuses: what was met so far.
  }
  return found;
}
