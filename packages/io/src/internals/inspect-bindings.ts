/**
 * What Node v24.16.0's `lib/internal/util/inspect.js` reads from V8, ICU and Node's realm, in JS
 * (ADR-0663): `internalBinding('util')`, `internalBinding('icu')`, the type predicates, the names of
 * Node's globals, the builtin list and the URL helpers. Written against the shared primordials: a
 * guest's replaced intrinsic does not reach it.
 */
import { isNodeBuiltinSpecifier } from '../builtin-registry.ts';
import { primordials } from '../primordials/node-primordials.ts';
import { installedProxyIdentity } from '../util/proxy-identity.ts';
import * as types from '../util/util-types.ts';
import { CODE_POINT_WIDTH_RUNS } from './generated/string-width.js';

type Predicate = (value: unknown) => boolean;
const {
  ArrayIsArray,
  MapPrototypeGet,
  MapPrototypeSet,
  NumberParseInt,
  ObjectGetOwnPropertyDescriptor,
  ObjectGetOwnPropertyNames,
  ObjectGetOwnPropertySymbols,
  ObjectGetPrototypeOf,
  ObjectKeys,
  ObjectPrototype,
  ObjectPrototypePropertyIsEnumerable,
  ObjectPrototypeToString,
  SafeMap,
  SafeWeakMap,
  StringPrototypeCharCodeAt,
  StringPrototypeCodePointAt,
  StringPrototypeSlice,
  StringPrototypeSplit,
  StringPrototypeStartsWith,
  SymbolToStringTag,
  TypedArrayPrototypeGetLength,
  TypedArrayPrototypeGetSymbolToStringTag: typedArrayTag,
  WeakMapPrototypeGet,
  WeakMapPrototypeSet,
} = primordials as unknown as {
  ArrayIsArray(value: unknown): boolean;
  MapPrototypeGet<K, V>(map: Map<K, V>, key: K): V | undefined;
  MapPrototypeSet<K, V>(map: Map<K, V>, key: K, value: V): void;
  NumberParseInt(s: string, radix: number): number;
  ObjectGetOwnPropertyDescriptor(o: object, key: PropertyKey): PropertyDescriptor | undefined;
  ObjectGetOwnPropertyNames(o: object): string[];
  ObjectGetOwnPropertySymbols(o: object): symbol[];
  ObjectGetPrototypeOf(o: object): object | null;
  ObjectKeys(o: object): string[];
  ObjectPrototype: object;
  ObjectPrototypePropertyIsEnumerable(o: object, key: PropertyKey): boolean;
  ObjectPrototypeToString(o: unknown): string;
  SafeMap: new <K, V>() => Map<K, V>;
  SafeWeakMap: new <K extends object, V>() => WeakMap<K, V>;
  StringPrototypeCharCodeAt(s: string, i: number): number;
  StringPrototypeCodePointAt(s: string, i: number): number;
  StringPrototypeSlice(s: string, from: number, to?: number): string;
  StringPrototypeSplit(s: string, by: string): string[];
  StringPrototypeStartsWith(s: string, prefix: string): boolean;
  SymbolToStringTag: symbol;
  TypedArrayPrototypeGetLength(o: unknown): number;
  TypedArrayPrototypeGetSymbolToStringTag(o: unknown): string | undefined;
  WeakMapPrototypeGet<K extends object, V>(map: WeakMap<K, V>, key: K): V | undefined;
  WeakMapPrototypeSet<K extends object, V>(map: WeakMap<K, V>, key: K, value: V): void;
};

/** V8's `[[Class]]`; exact where the value has no `Symbol.toStringTag`. */
const brand = (value: unknown): string =>
  StringPrototypeSlice(ObjectPrototypeToString(value), 8, -1);

/**
 * The predicates that throw inside on an object without the slot (`util-types.ts`): a throw costs
 * ~2 µs, and inspect asks up to ten per object. So the object's prototypes say which slot to try.
 */
const SLOTS: Readonly<Record<string, Predicate>> = {
  __proto__: null as never,
  Map: types.isMap,
  Set: types.isSet,
  Promise: types.isPromise,
  ArrayBuffer: types.isArrayBuffer,
  SharedArrayBuffer: types.isSharedArrayBuffer,
  WeakMap: types.isWeakMap,
  WeakSet: types.isWeakSet,
  Date: types.isDate,
  RegExp: types.isRegExp,
  Number: types.isNumberObject,
  String: types.isStringObject,
  Boolean: types.isBooleanObject,
  BigInt: types.isBigIntObject,
  Symbol: types.isSymbolObject,
};
const slotNames = ObjectKeys(SLOTS);
/** The realm's own prototypes, captured at load. */
const slotOfPrototype = (() => {
  const out = new SafeMap<object, string>();
  const realm = globalThis as unknown as Record<string, { prototype: object } | undefined>;
  for (let i = 0; i < slotNames.length; i++) {
    const name = slotNames[i] as string;
    const ctor = realm[name];
    if (ctor !== undefined) MapPrototypeSet(out, ctor.prototype, name);
  }
  return out;
})();
const probed = new SafeWeakMap<object, string>();
/** Which slot an object has, every one tried; it never changes. */
function probe(value: object): string {
  let name = WeakMapPrototypeGet(probed, value);
  if (name !== undefined) return name;
  name = '';
  for (let i = 0; i < slotNames.length && name === ''; i++)
    if ((SLOTS[slotNames[i] as string] as Predicate)(value)) name = slotNames[i] as string;
  WeakMapPrototypeSet(probed, value, name);
  return name;
}
/** A guest `getPrototypeOf` trap inside the chain can answer for ever. */
const MAX_CHAIN = 1000;
/**
 * The name of the slot an object has, `''` for none. Limit (compat process.md `util.inspect`): an
 * object given a chain to `Object.prototype` with no built-in on it reads as an ordinary object.
 */
function slotOf(value: object): string {
  let proto = ObjectGetPrototypeOf(value);
  for (let i = 0; proto !== null && i < MAX_CHAIN; i++) {
    if (proto === ObjectPrototype) return '';
    const name = MapPrototypeGet(slotOfPrototype, proto);
    if (name !== undefined) return (SLOTS[name] as Predicate)(value) ? name : probe(value);
    proto = ObjectGetPrototypeOf(proto);
  }
  // No prototype, or another realm's.
  return probe(value);
}
const has =
  (name: string): Predicate =>
  (value) =>
    typeof value === 'object' && value !== null && slotOf(value) === name;
const isArrayBuffer = has('ArrayBuffer');
const isSharedArrayBuffer = has('SharedArrayBuffer');

const BOXED = ['Number', 'String', 'Boolean', 'BigInt', 'Symbol'];
/** `require('internal/util/types')` as inspect.js reads it. */
export const inspectTypes = {
  ...types.types,
  isMap: has('Map'),
  isSet: has('Set'),
  isWeakMap: has('WeakMap'),
  isWeakSet: has('WeakSet'),
  isArrayBuffer,
  isAnyArrayBuffer: (value: unknown) => isArrayBuffer(value) || isSharedArrayBuffer(value),
  isDate: has('Date'),
  isRegExp: has('RegExp'),
  isNumberObject: has('Number'),
  isStringObject: has('String'),
  isBooleanObject: has('Boolean'),
  isBigIntObject: has('BigInt'),
  isBoxedPrimitive(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) return false;
    const name = slotOf(value);
    for (let i = 0; i < BOXED.length; i++) if (BOXED[i] === name) return true;
    return false;
  },
  /** V8 externals come from native addons: none here. */
  isExternal: () => false,
  /** Read as data: a guest's tag getter is not run. */
  isModuleNamespaceObject(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || ObjectGetPrototypeOf(value) !== null)
      return false;
    const tag = ObjectGetOwnPropertyDescriptor(value, SymbolToStringTag);
    return tag?.value === 'Module' && tag.writable === false && tag.configurable === false;
  },
};

/** V8's `GetConstructorName`: inspect.js asks it for an object with no constructor to name. */
function getConstructorName(value: object): string {
  if (typeof value === 'object') {
    const name = slotOf(value) || typedArrayTag(value);
    if (name) return name;
    if (types.isDataView(value)) return 'DataView';
  }
  return SymbolToStringTag in value ? 'Object' : brand(value);
}

/** An array index key (`0` … `2**32 - 2`): `Object.keys` lists those first. */
function isIndex(key: string): boolean {
  const { length } = key;
  if (length === 0 || length > 10) return false;
  for (let i = 0; i < length; i++) {
    const code = StringPrototypeCharCodeAt(key, i);
    if (code < 48 || code > 57 || (i === 0 && code === 48 && length > 1)) return false;
  }
  return +key < 2 ** 32 - 1;
}
/**
 * Longest array whose own keys are enumerated for its non-index ones. JS has no list of those without
 * a string per index (V8's `getOwnNonIndexProperties` is native): past it they do not print
 * (`backlog/runtime-js/inspect-long-typed-array-extra-keys`).
 */
const KEYS_LIMIT = 2 ** 16;
const ONLY_ENUMERABLE = 2;
export function getOwnNonIndexProperties(value: ArrayLike<unknown> & object, filter: number) {
  const out: (string | symbol)[] = [];
  let at = 0;
  // A typed array's own length: a guest's `length` getter is not run.
  const length = types.isTypedArray(value) ? TypedArrayPrototypeGetLength(value) : value.length;
  if (length <= KEYS_LIMIT) {
    const keys = filter === ONLY_ENUMERABLE ? ObjectKeys(value) : ObjectGetOwnPropertyNames(value);
    let first = keys.length;
    while (first > 0 && !isIndex(keys[first - 1] as string)) first--;
    for (; first < keys.length; first++) out[at++] = keys[first] as string;
  } else if (filter !== ONLY_ENUMERABLE && ArrayIsArray(value)) out[at++] = 'length';
  const symbols = ObjectGetOwnPropertySymbols(value);
  for (let i = 0; i < symbols.length; i++) {
    const key = symbols[i] as symbol;
    if (filter !== ONLY_ENUMERABLE || ObjectPrototypePropertyIsEnumerable(value, key))
      out[at++] = key;
  }
  return out;
}

type PromiseDetails = readonly [state: number, result?: unknown];
const kPending = 0;
const kFulfilled = 1;
const kRejected = 2;
const promiseDetails = new SafeWeakMap<object, PromiseDetails>();
/**
 * A promise's state is V8's alone: JS learns it only a turn later. The runtime notes the ones it was
 * told (a rejection it reports, `node -p`'s value); any other prints `<state unknown>`.
 */
export function notePromise(
  promise: object,
  state: 'pending' | 'fulfilled' | 'rejected',
  result?: unknown,
): void {
  WeakMapPrototypeSet(
    promiseDetails,
    promise,
    state === 'pending' ? [kPending] : [state === 'fulfilled' ? kFulfilled : kRejected, result],
  );
}

/** The names `builtInObjects` holds in Node: its `globalThis` when inspect.js loads, by its pattern. */
const NODE_GLOBALS =
  'Object Function Array Number Infinity NaN Boolean String Symbol Date Promise RegExp Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError JSON Math Intl ArrayBuffer Atomics Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array BigUint64Array BigInt64Array Uint8ClampedArray Float32Array Float64Array DataView Map BigInt Set Iterator WeakMap WeakSet Proxy Reflect FinalizationRegistry WeakRef';

let starts: number[] | undefined;
const widths: number[] = [];
function unpackRuns(): number[] {
  const packed = StringPrototypeSplit(CODE_POINT_WIDTH_RUNS, ' ');
  const at: number[] = [];
  let start = 0;
  for (let i = 0; i < packed.length; i++) {
    const run = NumberParseInt(packed[i] as string, 36);
    start += (run - (run % 3)) / 3;
    at[i] = start;
    widths[i] = run % 3;
  }
  return at;
}
/** ICU's column width of one code point (Node v24.16.0's answer, generated). */
function codePointWidth(cp: number): number {
  starts ??= unpackRuns();
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] as number) <= cp) lo = mid;
    else hi = mid - 1;
  }
  return widths[lo] as number;
}
/** `internalBinding('icu').getStringWidth(str)` with Node's defaults: the sum over code points. */
export function icuStringWidth(str: string): number {
  let width = 0;
  for (let i = 0; i < str.length; i++) {
    const cp = StringPrototypeCodePointAt(str, i);
    if (cp > 0xffff) i++;
    width += codePointWidth(cp);
  }
  return width;
}

export const inspectInternalBindings: Readonly<Record<string, unknown>> = {
  __proto__: null,
  config: { hasIntl: true },
  icu: { getStringWidth: icuStringWidth },
  util: {
    constants: { ALL_PROPERTIES: 0, ONLY_ENUMERABLE, kPending, kFulfilled, kRejected },
    getOwnNonIndexProperties,
    getPromiseDetails: (promise: object) => WeakMapPrototypeGet(promiseDetails, promise),
    getProxyDetails(value: unknown, showProxy: boolean) {
      const details = installedProxyIdentity()?.detailsOf(value);
      return showProxy || !details ? details : details[0];
    },
    getConstructorName,
    // Read only for a WeakMap, WeakSet or iterator, or an external: the epilogue answers the first
    // three (`<items unknown>`), and there are no externals.
    previewEntries: undefined,
    getExternalValue: undefined,
    nodeGlobals: NODE_GLOBALS,
  },
};

let pathToFileURL: (path: string) => { readonly href: string } = () => {
  throw new primordials.Error('util.inspect: no file-URL conversion installed');
};
/** Node's internal `pathToFileURL`, installed by the realm before guest code. */
export function setInspectPathToFileURL(convert: typeof pathToFileURL): void {
  pathToFileURL = convert;
}
const URLConstructor = globalThis.URL;
export const inspectModules: Readonly<Record<string, unknown>> = {
  __proto__: null,
  'internal/bootstrap/realm': {
    BuiltinModule: {
      exists: (id: string) => !StringPrototypeStartsWith(id, 'node:') && isNodeBuiltinSpecifier(id),
    },
  },
  'internal/url': {
    URL: URLConstructor,
    pathToFileURL: (path: string) => pathToFileURL(path),
  },
  'internal/util/types': inspectTypes,
};
