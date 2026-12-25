/**
 * Which internal slot an object has, for `inspect`: Node asks V8, JS a method that throws without the
 * slot (`util/util-types.ts`). A throw costs ~3 µs and `inspect` asks for ten slots per object, so the
 * object's prototypes say which one to try.
 */
import { primordials } from '../primordials/node-primordials.ts';
import { types } from '../util/util-types.ts';

type Predicate = (value: unknown) => boolean;
const P = primordials;
const { Error: ErrorCtor, ObjectPrototype } = primordials as unknown as {
  Error: { stackTraceLimit: number };
  ObjectPrototype: object;
};

/** The classes whose check throws. */
const CHECKS: Readonly<Record<string, Predicate>> = {
  __proto__: null as never,
  Map: types.isMap,
  Set: types.isSet,
  Date: types.isDate,
  RegExp: types.isRegExp,
  ArrayBuffer: types.isArrayBuffer,
  SharedArrayBuffer: types.isSharedArrayBuffer,
  WeakMap: types.isWeakMap,
  WeakSet: types.isWeakSet,
  Number: types.isNumberObject,
  String: types.isStringObject,
  Boolean: types.isBooleanObject,
  BigInt: types.isBigIntObject,
  Symbol: types.isSymbolObject,
};
const NAMES = P.ObjectKeys(CHECKS);
/** This realm's prototypes of them, and a `node:vm` context's own `Date.prototype`. */
const nameOfPrototype = new P.SafeWeakMap<object, string>();
const realm = globalThis as unknown as Record<string, { prototype: object } | undefined>;
for (let i = 0; i < NAMES.length; i++) {
  const name = NAMES[i] as string;
  const ctor = realm[name];
  if (ctor !== undefined) nameOfPrototype.set(ctor.prototype, name);
}

/** `prototype` is another prototype of the built-in class `name` of {@link CHECKS}. */
export function noteBuiltInPrototype(prototype: object, name: 'Date'): void {
  nameOfPrototype.set(prototype, name);
}

const probed = new P.SafeWeakMap<object, string>();
/** Every check, for an object whose prototypes do not tell. No frames are taken for the throws. */
function probe(value: object): string {
  let found = probed.get(value);
  if (found !== undefined) return found;
  found = '';
  const limit = P.ObjectGetOwnPropertyDescriptor(ErrorCtor, 'stackTraceLimit');
  if (limit?.writable === true) ErrorCtor.stackTraceLimit = 0;
  for (let i = 0; i < NAMES.length && found === ''; i++)
    if ((CHECKS[NAMES[i] as string] as Predicate)(value)) found = NAMES[i] as string;
  if (limit?.writable === true) ErrorCtor.stackTraceLimit = limit.value as number;
  probed.set(value, found);
  return found;
}

/**
 * The name of the slot `value` has among {@link CHECKS}, `''` for none. Declared (compat process.md
 * «`util.inspect`»): a built-in given prototypes that end in this realm's `Object.prototype` and name
 * no built-in reads as an ordinary object.
 */
export function slotName(value: object): string {
  for (let link = P.ObjectGetPrototypeOf(value) as object | null; link !== null; ) {
    if (link === ObjectPrototype) return '';
    const name = nameOfPrototype.get(link);
    if (name !== undefined) return (CHECKS[name] as Predicate)(value) ? name : probe(value);
    if (types.isProxy(link)) break;
    link = P.ObjectGetPrototypeOf(link) as object | null;
  }
  // None, another realm's, or behind a Proxy.
  return probe(value);
}
const has =
  (...names: readonly string[]): Predicate =>
  (value) => {
    if (typeof value !== 'object' || value === null) return false;
    const own = slotName(value);
    for (let i = 0; i < names.length; i++) if (names[i] === own) return true;
    return false;
  };

/** `require('internal/util/types')` as `inspect` reads it. */
export const inspectTypes = {
  ...types,
  isExternal: () => false,
  isMap: has('Map'),
  isSet: has('Set'),
  isDate: has('Date'),
  isRegExp: has('RegExp'),
  isArrayBuffer: has('ArrayBuffer'),
  isAnyArrayBuffer: has('ArrayBuffer', 'SharedArrayBuffer'),
  isWeakMap: has('WeakMap'),
  isWeakSet: has('WeakSet'),
  isNumberObject: has('Number'),
  isStringObject: has('String'),
  isBooleanObject: has('Boolean'),
  isBigIntObject: has('BigInt'),
  isBoxedPrimitive: has('Number', 'String', 'Boolean', 'BigInt', 'Symbol'),
};
