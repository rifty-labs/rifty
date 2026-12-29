/**
 * This io copy's one `primordials` object: Node v24.16.0's own `lib/internal/per_context/primordials.js`
 * (`generated/primordials.js`, unedited, ADR-0580) run on a fresh object when io evaluates — before
 * guest code, so a guest's later `Array.prototype.push = …` reaches none of it. Every Node-source
 * module set of io takes this object (`events/bindings.ts`; PR #471's stream core next), and so does
 * rifty's own code on the paths those sets reach (`tools/checks/primordials-only.mjs`).
 */
import nodePrimordials from './generated/primordials.js';

type Bag = Record<string, unknown>;

function build(): Readonly<Bag> {
  const p: Bag = {};
  // Declared floor reads (ADR-0580 portability, ADR-0469 Chromium 108 floor): read what a program
  // in this realm reads (`Symbol.dispose`, `Symbol.asyncDispose`, `Promise.withResolvers`),
  // regardless of descriptor shape or prototype owner; seed Node v20's symbol rule / ES2022
  // `Promise` wrapper only when the read gives `undefined`. Native own data properties of the
  // right type are left to `nodePrimordials` so native engines keep exact keys, order, and
  // descriptors.
  const seedFloorPrimordial = (
    host: object,
    key: string,
    primordialKey: string,
    expectedType: 'symbol' | 'function',
    raw: unknown,
    fallback: () => unknown,
  ): void => {
    const matches = (v: unknown) =>
      expectedType === 'symbol' ? typeof v === 'symbol' : typeof v === 'function';
    const desc = Object.getOwnPropertyDescriptor(host, key);
    if (desc && !('get' in desc) && matches(desc.value)) return;
    if (raw === undefined) {
      Object.defineProperty(p, primordialKey, {
        value: fallback(),
        writable: false,
        enumerable: false,
        configurable: false,
      });
    } else if (matches(raw)) {
      const value =
        expectedType === 'function'
          ? Function.prototype.bind.call(raw as (...args: unknown[]) => unknown, host)
          : raw;
      Object.defineProperty(p, primordialKey, {
        value,
        writable: false,
        enumerable: false,
        configurable: false,
      });
    }
  };
  const NativePromise = Promise;
  seedFloorPrimordial(
    Symbol,
    'dispose',
    'SymbolDispose',
    'symbol',
    (Symbol as { dispose?: unknown }).dispose,
    () => Symbol.for('nodejs.dispose'),
  );
  seedFloorPrimordial(
    Symbol,
    'asyncDispose',
    'SymbolAsyncDispose',
    'symbol',
    (Symbol as { asyncDispose?: unknown }).asyncDispose,
    () => Symbol.for('nodejs.asyncDispose'),
  );
  seedFloorPrimordial(
    NativePromise,
    'withResolvers',
    'PromiseWithResolvers',
    'function',
    (Promise as { withResolvers?: unknown }).withResolvers,
    () => {
      const withResolvers = <T>() => {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new NativePromise<T>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      };
      return withResolvers;
    },
  );
  // ES2023 `toSorted` (Chromium 110; Node's readline completer sorts with it): the spec's copy
  // (`LengthOfArrayLike`, holes read as `undefined`, defined not set) sorted by the native `sort`.
  // Intrinsics captured here, before guest code.
  const nativeSort = Array.prototype.sort;
  const { apply } = Reflect;
  const { defineProperty } = Object;
  const { floor, min } = Math;
  const [NativeArray, NativeObject, NativeTypeError, NativeRangeError] = [
    Array,
    Object,
    TypeError,
    RangeError,
  ];
  seedFloorPrimordial(
    Array.prototype,
    'toSorted',
    'ArrayPrototypeToSorted',
    'function',
    undefined, // `Array.prototype` owns it: absent as an own data property means absent
    () =>
      function toSorted(self: unknown, comparefn?: unknown): unknown[] {
        if (comparefn !== undefined && typeof comparefn !== 'function')
          throw new NativeTypeError(
            'The comparison function must be either a function or undefined',
          );
        if (self === null || self === undefined)
          throw new NativeTypeError('Array.prototype.toSorted called on null or undefined');
        const o = NativeObject(self) as ArrayLike<unknown>;
        const n = +(o.length as unknown as number); // ToNumber: a Symbol or BigInt throws
        const len = n > 0 ? min(floor(n), 2 ** 53 - 1) : 0; // ToLength (NaN → 0)
        if (len > 2 ** 32 - 1) throw new NativeRangeError('Invalid array length');
        const copy = new NativeArray<unknown>(len);
        for (let i = 0; i < len; i++)
          defineProperty(copy, i, {
            __proto__: null,
            value: o[i],
            writable: true,
            enumerable: true,
            configurable: true,
          } as PropertyDescriptor);
        return apply(nativeSort, copy, [comparefn]) as unknown[];
      },
  );
  nodePrimordials(undefined, p);
  if (typeof p.SymbolDispose !== 'symbol')
    throw new TypeError(
      `node-primordials: expected symbol for SymbolDispose, got ${typeof p.SymbolDispose}`,
    );
  if (typeof p.SymbolAsyncDispose !== 'symbol')
    throw new TypeError(
      `node-primordials: expected symbol for SymbolAsyncDispose, got ${typeof p.SymbolAsyncDispose}`,
    );
  if (typeof p.PromiseWithResolvers !== 'function')
    throw new TypeError(
      `node-primordials: expected function for PromiseWithResolvers, got ${typeof p.PromiseWithResolvers}`,
    );
  return p;
}

type Uncurried<R, A extends unknown[] = unknown[]> = (self: unknown, ...args: A) => R;
/** Node's `SafeMap`/`SafeWeakMap` instances: own frozen method copies, no live lookups. */
export interface SafeMapLike<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): unknown;
  has(key: K): boolean;
  delete(key: K): boolean;
}

export interface SafeWeakRefLike<T extends object> {
  deref(): T | undefined;
}

export interface SafeFinalizationRegistryLike<T> {
  register(target: object, held: T, token?: object): void;
  unregister(token: object): boolean;
}

/** The members rifty's own code reads (Node's object has ≈ 814; each typed as Node builds it). */
export interface Primordials {
  readonly ArrayBufferIsView: (value: unknown) => boolean;
  readonly ArrayPrototypePush: Uncurried<number, unknown[]>;
  readonly ArrayPrototypeSlice: <T>(self: readonly T[], start?: number, end?: number) => T[];
  readonly ArrayPrototypeSort: <T>(self: T[], order?: (a: T, b: T) => number) => T[];
  readonly Boolean: (value: unknown) => boolean;
  readonly Error: ErrorConstructor;
  readonly FunctionPrototype: object;
  readonly FunctionPrototypeToString: (fn: unknown) => string;
  readonly JSONStringify: (value: unknown) => string;
  readonly MathTrunc: (n: number) => number;
  readonly Number: (value: unknown) => number;
  readonly NumberIsInteger: (n: number) => boolean;
  readonly ObjectDefineProperty: <T extends object>(
    target: T,
    key: PropertyKey,
    descriptor: PropertyDescriptor,
  ) => T;
  readonly ObjectFreeze: <T>(value: T) => Readonly<T>;
  readonly ObjectGetOwnPropertyDescriptor: (
    value: object,
    key: PropertyKey,
  ) => PropertyDescriptor | undefined;
  readonly ObjectGetPrototypeOf: (value: object) => object | null;
  readonly ObjectIs: (a: unknown, b: unknown) => boolean;
  readonly ObjectKeys: (value: object) => string[];
  readonly ObjectPrototypeIsPrototypeOf: (proto: object, value: unknown) => boolean;
  readonly ReflectApply: (
    fn: (...args: never[]) => unknown,
    self: unknown,
    args: ArrayLike<unknown>,
  ) => unknown;
  readonly Promise: PromiseConstructor;
  readonly PromisePrototypeThen: Uncurried<
    unknown,
    [onFulfilled?: (value: unknown) => void, onRejected?: (reason: unknown) => void]
  >;
  readonly PromiseWithResolvers: <T = unknown>() => {
    promise: Promise<T>;
    resolve: (value: T | PromiseLike<T>) => void;
    reject: (reason?: unknown) => void;
  };
  readonly RangeError: RangeErrorConstructor;
  readonly ReflectConstruct: (
    target: new (...args: never[]) => unknown,
    args: ArrayLike<unknown>,
    newTarget: unknown,
  ) => object;
  readonly ReflectGet: (target: object, key: PropertyKey) => unknown;
  readonly RegExpPrototypeExec: (pattern: RegExp, text: string) => RegExpExecArray | null;
  readonly SafeMap: new <K, V>(
    entries?: readonly (readonly [K, V])[],
  ) => SafeMapLike<K, V> & Iterable<[K, V]> & { readonly size: number; clear(): void };
  readonly SafeFinalizationRegistry: new <T>(
    cleanup: (held: T) => void,
  ) => SafeFinalizationRegistryLike<T>;
  readonly SafeWeakMap: new <K extends object, V>() => SafeMapLike<K, V>;
  readonly SafeWeakRef: new <T extends object>(target: T) => SafeWeakRefLike<T>;
  readonly Set: SetConstructor;
  readonly SetPrototypeForEach: <T>(self: Set<T>, each: (value: T) => void) => void;
  readonly String: (value: unknown) => string;
  readonly StringPrototypeCodePointAt: Uncurried<number | undefined, [index: number]>;
  readonly StringPrototypeIncludes: Uncurried<boolean, [search: string]>;
  readonly StringPrototypeLastIndexOf: Uncurried<number, [search: string, from?: number]>;
  readonly StringPrototypeSlice: Uncurried<string, [start: number, end?: number]>;
  readonly StringPrototypeStartsWith: Uncurried<boolean, [search: string]>;
  readonly StringPrototypeTrim: Uncurried<string, []>;
  readonly Symbol: SymbolConstructor;
  readonly SymbolAsyncDispose: symbol;
  readonly SymbolDispose: symbol;
  readonly SymbolHasInstance: symbol;
  readonly TypeError: TypeErrorConstructor;
}

/** Node's primordials: null prototype, frozen (by Node's file). */
export const primordials: Primordials & Readonly<Bag> = /* @__PURE__ */ build() as Primordials &
  Readonly<Bag>;
