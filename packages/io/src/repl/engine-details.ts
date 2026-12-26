/**
 * What Node's `inspect` asks V8 (`internalBinding('util')`), answered in JS. Declared where JS cannot
 * know (compat process.md «`util.inspect`»): a promise's state ({@link notePromise}),
 * the class V8 remembers of an object whose prototypes name none, the extra keys of an array or typed
 * array longer than {@link DENSE_KEYS_LIMIT}.
 */
import { primordials } from '../primordials/node-primordials.ts';
import { withCode } from '../util/primordial-error.ts';
import { installedProxyIdentity } from '../util/proxy-identity.ts';
import { isDataView, isNativeError, isPromise, isProxy, isTypedArray } from '../util/util-types.ts';
import { slotName } from './slot-class.ts';

type Uncurried<R, A extends unknown[] = []> = (self: unknown, ...args: A) => R;
const P = primordials as typeof primordials & {
  readonly ArrayIsArray: (value: unknown) => value is unknown[];
  readonly NumberPrototypeToString: Uncurried<string, [radix: number]>;
  readonly ObjectGetOwnPropertyNames: (value: object) => string[];
  readonly ObjectGetOwnPropertySymbols: (value: object) => symbol[];
  readonly ObjectPrototypeHasOwnProperty: Uncurried<boolean, [key: PropertyKey]>;
  readonly ObjectPrototypePropertyIsEnumerable: Uncurried<boolean, [key: PropertyKey]>;
  readonly RangeError: RangeErrorConstructor;
  readonly ReflectDefineProperty: (o: object, key: PropertyKey, d: PropertyDescriptor) => boolean;
  readonly ReflectDeleteProperty: (o: object, key: PropertyKey) => boolean;
  readonly RegExpPrototypeExec: (re: RegExp, text: string) => RegExpExecArray | null;
  readonly SymbolToStringTag: symbol;
  readonly TypedArrayPrototypeGetLength: Uncurried<number>;
  readonly TypedArrayPrototypeGetSymbolToStringTag: Uncurried<string | undefined>;
};

/** V8's `PropertyFilter`, and its `Promise::PromiseState`. */
export const constants = {
  ALL_PROPERTIES: 0,
  ONLY_ENUMERABLE: 2,
  kPending: 0,
  kFulfilled: 1,
  kRejected: 2,
} as const;

/**
 * Longest dense array or typed array whose string keys are listed for its non-index ones: V8 gives JS
 * no list of them without one string per index
 * (`backlog/runtime-js/inspect-long-typed-array-extra-keys`).
 */
const DENSE_KEYS_LIMIT = 2 ** 16;
/** Node lists the keys itself where one of the first `maxArrayLength` elements is a hole. */
const HEAD = 100;
const INDEX = /^(?:0|[1-9]\d*)$/;

/** An array index key (`0` … `2**32 - 2`): V8 orders these first among an object's keys. */
const isIndex = (key: string): boolean =>
  P.RegExpPrototypeExec(INDEX, key) !== null && P.Number(key) <= 2 ** 32 - 2;

export function getOwnNonIndexProperties(value: object, filter: number): (string | symbol)[] {
  const all = filter === constants.ALL_PROPERTIES;
  const typed = isTypedArray(value);
  const length = typed ? P.TypedArrayPrototypeGetLength(value) : (value as unknown[]).length;
  const out: (string | symbol)[] = [];
  let listed = length <= DENSE_KEYS_LIMIT;
  if (!listed && !typed)
    for (let i = 0; i < HEAD && !listed; i++) listed = !P.ObjectPrototypeHasOwnProperty(value, i);
  if (listed) {
    const keys = all ? P.ObjectGetOwnPropertyNames(value) : P.ObjectKeys(value);
    let first = keys.length;
    while (first > 0 && !isIndex(keys[first - 1] as string)) first--;
    for (; first < keys.length; first++) P.ArrayPrototypePush(out, keys[first]);
  } else if (all && !typed) P.ArrayPrototypePush(out, 'length');
  const symbols = P.ObjectGetOwnPropertySymbols(value);
  for (let i = 0; i < symbols.length; i++)
    if (all || P.ObjectPrototypePropertyIsEnumerable(value, symbols[i] as symbol))
      P.ArrayPrototypePush(out, symbols[i]);
  return out;
}

/** The first `count` bytes as hex, `count` read as Node's `hexSlice` reads an index. */
export function hexOf(bytes: Uint8Array, count: number, separator = ''): string {
  if (count <= -1) throw withCode(new P.RangeError('Index out of range'), 'ERR_OUT_OF_RANGE');
  let text = '';
  for (let i = 0; i + 1 <= count; i++) {
    const byte = bytes[i] as number;
    text += `${i > 0 ? separator : ''}${byte < 16 ? '0' : ''}${P.NumberPrototypeToString(byte, 16)}`;
  }
  return text;
}

/** Node's: `undefined` for no Proxy, `[target, handler]` (`full`) or the target, `null` once revoked. */
function getProxyDetails(value: unknown, full = true): unknown {
  const details = installedProxyIdentity()?.detailsOf(value);
  if (details === undefined) return undefined;
  if (details === null) return full ? [null, null] : null;
  return full ? details : details[0];
}

type PromiseDetails = readonly [state: number, result: unknown];
const promises = new P.SafeWeakMap<object, PromiseDetails>();
/**
 * A promise's state is V8's alone: JS learns it a turn later. The runtime notes the promises whose
 * state it was told (a rejection it reports, `node -p`'s value); any other prints `<state unknown>`.
 */
export function notePromise(
  promise: object,
  state: 'rejected' | 'fulfilled',
  result: unknown,
): void {
  promises.set(promise, [
    state === 'rejected' ? constants.kRejected : constants.kFulfilled,
    result,
  ]);
}
/**
 * {@link notePromise} of `value` from here on, pending until told otherwise; `false` where it is no
 * promise, nor a Proxy of one. `then` asks the promise's class for the promise it returns, which runs
 * the program's code, so an own `constructor` hides that class meanwhile. A frozen promise cannot take
 * one: its class runs (`backlog/runtime-js/inspect-differences-from-node`).
 */
export function followPromise(value: unknown): boolean {
  let promise = value;
  for (let of = getProxyDetails(promise, false); of !== undefined; of = getProxyDetails(of, false))
    promise = of;
  if (!isPromise(promise)) return false;
  if (promises.has(promise)) return true;
  const own = P.ObjectGetOwnPropertyDescriptor(promise, 'constructor');
  const hidden = P.ReflectDefineProperty(promise, 'constructor', {
    __proto__: null,
    configurable: true,
    value: undefined,
  } as PropertyDescriptor);
  try {
    P.PromisePrototypeThen(
      promise,
      (result) => notePromise(promise, 'fulfilled', result),
      (reason) => notePromise(promise, 'rejected', reason),
    );
  } catch {
    return false; // its prototypes say `Promise`, V8 does not
  } finally {
    if (hidden && own === undefined) P.ReflectDeleteProperty(promise, 'constructor');
    else if (hidden) P.ObjectDefineProperty(promise, 'constructor', own as PropertyDescriptor);
  }
  promises.set(promise, [constants.kPending, '<pending>']);
  return true;
}
const unknownState: PromiseDetails = [constants.kPending, '<state unknown>'];
const getPromiseDetails = (promise: object): PromiseDetails =>
  promises.get(promise) ?? unknownState;

/** The class of a value's internal slot, as V8 names an instance no prototype names. */
function slotClass(value: object): string {
  if (typeof value === 'function') return 'Function';
  if (P.ArrayIsArray(value)) return 'Array';
  if (isDataView(value)) return 'DataView';
  if (isNativeError(value)) return 'Error';
  if (isPromise(value)) return 'Promise';
  return P.TypedArrayPrototypeGetSymbolToStringTag(value) ?? slotName(value);
}

/**
 * V8's `JSReceiver::GetConstructorName` past the map's own constructor, which JS cannot read. Its
 * lookups end at a Proxy, whose traps do not run.
 */
function getConstructorName(value: object): string {
  if (isProxy(value)) return typeof value === 'function' ? 'Function' : 'Object';
  const known = slotClass(value);
  if (known !== '') return known;
  const data = (from: object | null, key: PropertyKey): unknown => {
    for (let o = from; o !== null && !isProxy(o); o = P.ObjectGetPrototypeOf(o)) {
      const own = P.ObjectGetOwnPropertyDescriptor(o, key);
      if (own !== undefined) return own.value;
    }
    return undefined;
  };
  const tag = data(value, P.SymbolToStringTag);
  if (typeof tag === 'string') return tag;
  const ctor = data(P.ObjectGetPrototypeOf(value), 'constructor');
  const name =
    typeof ctor === 'function' && !isProxy(ctor)
      ? P.ObjectGetOwnPropertyDescriptor(ctor, 'name')?.value
      : undefined;
  return typeof name === 'string' && name !== '' ? name : 'Object';
}

/** `internalBinding('util')`. Its readers of a collection's entries are `inspect.ts`'s own. */
export const engineDetails = {
  constants,
  getOwnNonIndexProperties,
  getPromiseDetails,
  getProxyDetails,
  getConstructorName,
} as const;
