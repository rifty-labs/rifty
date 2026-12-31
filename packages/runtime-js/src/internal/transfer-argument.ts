/** The transfer argument of a native call, read once as the call would, and a method of the realm wrapped in place. */
type NativeMethod = (this: unknown, ...args: unknown[]) => unknown;
export type Forward = (list: readonly unknown[]) => unknown;

// Primordials captured at load: the wrappers run after guest code may have patched
// `Reflect`, `Object`, `Array.prototype` or the array iterator; guest-observable
// reads are only the ones the native WebIDL conversion would make, once.
const apply = Reflect.apply;
const objectCreate = Object.create;
const defineProperty = Object.defineProperty;
const SymbolIterator: typeof Symbol.iterator = Symbol.iterator;

/** `list[index] = value` without consulting `Array.prototype` setters. */
export function setOwn(list: unknown[], index: number, value: unknown): void {
  defineProperty(list, index, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
}

/** Copy of `args` into a fresh array literal: no `slice`, no species, no iterator. */
export function copyList(args: readonly unknown[]): unknown[] {
  const copy: unknown[] = [];
  for (let i = 0; i < args.length; i++) setOwn(copy, i, args[i]);
  return copy;
}

/**
 * A null-prototype iterable over `list` for the native sequence conversion: the
 * native call iterates it with these methods, never with the realm's (guest-
 * patchable) `Array.prototype[@@iterator]` / `%ArrayIteratorPrototype%.next`.
 */
function sequenceOf(list: readonly unknown[]): object {
  let index = 0;
  const next = (): IteratorResult<unknown> =>
    index < list.length
      ? ({ __proto__: null, value: list[index++], done: false } as IteratorResult<unknown>)
      : ({ __proto__: null, value: undefined, done: true } as IteratorResult<unknown>);
  const iterator = { __proto__: null, next };
  return { __proto__: null, [SymbolIterator]: () => iterator };
}

export function isObject(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

export function nativeGetter(target: object, key: PropertyKey): NativeMethod {
  const get = Object.getOwnPropertyDescriptor(target, key)?.get;
  if (get === undefined) throw new Error(`message-port-ref: no native ${String(key)} getter`);
  return get as NativeMethod;
}

export function ownerOf(object: object, key: PropertyKey): object | null {
  for (let owner: object | null = object; owner !== null; owner = Object.getPrototypeOf(owner)) {
    if (Object.prototype.hasOwnProperty.call(owner, key)) return owner;
  }
  return null;
}

/**
 * Replace a method in place, keeping its descriptor attributes, `name` and
 * `length`. The wrapper is a method (no `prototype`, not constructible).
 */
export function wrapMethod(
  owner: object,
  key: string,
  wrap: (native: NativeMethod, receiver: unknown, args: unknown[]) => unknown,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  const native = descriptor?.value as NativeMethod | undefined;
  if (typeof native !== 'function') return;
  const wrapper = {
    [key](this: unknown, ...args: unknown[]): unknown {
      return wrap(native, this, args);
    },
  }[key] as NativeMethod;
  Object.defineProperty(wrapper, 'length', { value: native.length });
  Object.defineProperty(owner, key, { ...descriptor, value: wrapper });
}

/**
 * WebIDL sequence conversion, read once: stops at the first non-object, where the
 * native conversion throws its own TypeError when handed the list.
 */
function readSequence(iterable: object, method: NativeMethod): unknown[] {
  const iterator = apply(method, iterable, []);
  if (!isObject(iterator))
    throw new TypeError('Result of the Symbol.iterator method is not an object');
  const next = (iterator as { next?: unknown }).next as NativeMethod;
  const list: unknown[] = [];
  for (;;) {
    const step = apply(next, iterator, []);
    if (!isObject(step)) throw new TypeError(`Iterator result ${String(step)} is not an object`);
    if ((step as IteratorResult<unknown>).done) return list;
    const value = (step as IteratorResult<unknown>).value;
    setOwn(list, list.length, value);
    if (!isObject(value)) return list;
  }
}

/**
 * Read a transfer argument exactly once and build the argument the native call
 * gets instead. `null` = nothing to read (native handles `undefined`/`null`/
 * primitives itself). Non-iterable shapes are forwarded so native throws its own
 * TypeError. Options keep the caller's object as prototype, so any other member
 * the native reads (`includeUserActivation`) is read from it, once. A read list
 * is forwarded as a primordial-only iterable (`sequenceOf`).
 */
export function readTransfer(
  argument: unknown,
  sequenceOverload: boolean,
): { readonly list: readonly unknown[]; readonly forward: Forward } | null {
  if (!isObject(argument)) return null;
  if (sequenceOverload) {
    const method = (argument as { [Symbol.iterator]?: unknown })[SymbolIterator];
    if (method !== undefined && method !== null) {
      if (typeof method !== 'function') {
        return { list: [], forward: () => ({ __proto__: null, [SymbolIterator]: method }) };
      }
      return { list: readSequence(argument, method as NativeMethod), forward: sequenceOf };
    }
  }
  const options = (transfer: unknown): object =>
    objectCreate(argument, {
      __proto__: null,
      [SymbolIterator]: { __proto__: null, value: undefined },
      transfer: { __proto__: null, value: transfer },
    } as unknown as PropertyDescriptorMap);
  const transfer = (argument as { transfer?: unknown }).transfer;
  if (!isObject(transfer)) return { list: [], forward: () => options(transfer) };
  const method = (transfer as { [Symbol.iterator]?: unknown })[SymbolIterator];
  if (typeof method !== 'function') {
    return { list: [], forward: () => options({ __proto__: null, [SymbolIterator]: method }) };
  }
  return {
    list: readSequence(transfer, method as NativeMethod),
    forward: (list) => options(sequenceOf(list)),
  };
}
