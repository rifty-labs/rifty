import { type InspectOptions, inspect as inspectImpl } from '../repl/inspect.ts';

export function format(fmt: unknown, ...args: unknown[]): string {
  return formatWithInspectOptions(undefined, fmt, args);
}

export function formatWithOptions(inspectOptions: InspectOptions, ...args: unknown[]): string {
  if (inspectOptions === null || typeof inspectOptions !== 'object') {
    throw invalidArgType('inspectOptions', 'object', inspectOptions);
  }
  if (args.length === 0) return '';
  const [fmt, ...formatArgs] = args;
  return formatWithInspectOptions(inspectOptions, fmt, formatArgs);
}

function formatWithInspectOptions(
  inspectOptions: InspectOptions | undefined,
  fmt: unknown,
  args: unknown[],
): string {
  if (typeof fmt !== 'string') {
    return [fmt, ...args]
      .map((a) => (typeof a === 'string' ? a : inspectImpl(a, inspectOptions)))
      .join(' ');
  }
  let i = 0;
  let result = '';
  let cursor = 0;
  while (cursor < fmt.length) {
    const idx = fmt.indexOf('%', cursor);
    if (idx === -1 || idx === fmt.length - 1) {
      result += fmt.slice(cursor);
      break;
    }
    result += fmt.slice(cursor, idx);
    const spec = fmt[idx + 1];
    if (spec === '%') {
      result += '%';
      cursor = idx + 2;
      continue;
    }
    if (i >= args.length) {
      result += `%${spec}`;
      cursor = idx + 2;
      continue;
    }
    const arg = args[i++];
    switch (spec) {
      case 's':
        // Node's `formatWithOptionsInternal` `%s`.
        if (typeof arg === 'number') result += objectIsPrimordial(arg, -0) ? '-0' : `${arg}`;
        else if (typeof arg === 'bigint') result += `${arg}n`;
        else if (typeof arg !== 'object' || arg === null || !hasBuiltInToString(arg))
          result += StringPrimordial(arg);
        else result += inspectImpl(arg, { ...inspectOptions, depth: 0, colors: false });
        break;
      case 'd':
      case 'i':
        result += Number(arg).toString();
        break;
      case 'f':
        result += Number(arg).toString();
        break;
      case 'j':
        try {
          result += JSON.stringify(arg);
        } catch {
          result += '[Circular]';
        }
        break;
      case 'o':
        result += inspectImpl(arg, { ...inspectOptions, depth: 4 });
        break;
      case 'O':
        result += inspectImpl(arg, inspectOptions);
        break;
      case 'c':
        // CSS directive: outside a browser console Node CONSUMES the arg (already
        // taken via `args[i++]`) and emits nothing. Was falling through to
        // `default`, which kept the literal `%c` AND un-consumed the arg.
        break;
      default:
        result += `%${spec}`;
        i--; // unknown spec consumed no arg
    }
    cursor = idx + 2;
  }
  // Trailing args get space-appended, like console.log.
  while (i < args.length) {
    const a = args[i++];
    result += ` ${typeof a === 'string' ? a : inspectImpl(a, inspectOptions)}`;
  }
  return result;
}

/**
 * Node v24.16.0 `builtInObjects`: the `globalThis` names matching `/^[A-Z][a-zA-Z0-9]+$/`
 * when `lib/internal/util/inspect.js` loads — not `Buffer`, `URL`, `Float16Array`,
 * `SharedArrayBuffer`, … (live-Node list, parity `util/format-percent-s`).
 */
const NODE_BUILTIN_OBJECTS: ReadonlySet<string> = new Set(
  (
    'Object Function Array Number Infinity NaN Boolean String Symbol Date Promise RegExp Error ' +
    'AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError JSON Math ' +
    'Intl ArrayBuffer Atomics Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array ' +
    'BigUint64Array BigInt64Array Uint8ClampedArray Float32Array Float64Array DataView Map BigInt ' +
    'Set Iterator WeakMap WeakSet Proxy Reflect FinalizationRegistry WeakRef'
  ).split(' '),
);
const toPrimitivePrimordial: typeof Symbol.toPrimitive = Symbol.toPrimitive;
const setHasPrimordial = Set.prototype.has;
const objectIsPrimordial = Object.is;
const StringPrimordial = String;
const hasOwnPropertyPrimordial = Object.prototype.hasOwnProperty;
const getPrototypeOfPrimordial = Object.getPrototypeOf;
const getOwnPropertyDescriptorPrimordial = Object.getOwnPropertyDescriptor;
type HasOwn = (o: unknown, key: PropertyKey) => boolean;
const reflectApplyPrimordial = Reflect.apply;
const hasOwn: HasOwn = (o, key) => reflectApplyPrimordial(hasOwnPropertyPrimordial, o, [key]);
const returnFalse: HasOwn = () => false;

/**
 * Node's `hasBuiltInToString`: does the `toString`/`Symbol.toPrimitive` `%s` would call come
 * from a built-in prototype? Node first unwraps a Proxy without running its traps; rifty cannot
 * reach a Proxy's target (`internal/proxy-identity.ts` keeps identity only), so here its traps
 * run (`backlog/runtime-js/format-inspect-proxy-traps`).
 */
function hasBuiltInToString(value: object): boolean {
  const v = value as { toString?: unknown; [toPrimitivePrimordial]?: unknown };
  let hasOwnToString = hasOwn;
  let hasOwnToPrimitive = hasOwn;
  if (typeof v.toString !== 'function') {
    if (typeof v[toPrimitivePrimordial] !== 'function') return true;
    if (hasOwn(value, toPrimitivePrimordial)) return false;
    hasOwnToString = returnFalse;
  } else if (hasOwn(value, 'toString')) {
    return false;
  } else if (typeof v[toPrimitivePrimordial] !== 'function') {
    hasOwnToPrimitive = returnFalse;
  } else if (hasOwn(value, toPrimitivePrimordial)) {
    return false;
  }
  // The prototype owning that `toString`/`Symbol.toPrimitive`. Deviation: a walk ending in null
  // counts as built-in (inspect), where Node throws. Node unwraps a top-level Proxy value and
  // reaches null only through a Proxy inside the chain; rifty reaches it on ordinary values Node
  // inspects (vm membrane arrays, a top-level Proxy's `getPrototypeOf` trap). Price: a chain
  // Proxy over a null-prototype object prints where Node throws (both pinned:
  // `backlog/runtime-js/format-inspect-proxy-traps`).
  let pointer: object | null = value;
  do {
    pointer = getPrototypeOfPrimordial(pointer) as object | null;
    if (pointer === null) return true;
  } while (
    !hasOwnToString(pointer, 'toString') &&
    !hasOwnToPrimitive(pointer, toPrimitivePrimordial)
  );
  const descriptor = getOwnPropertyDescriptorPrimordial(pointer, 'constructor');
  return (
    descriptor !== undefined &&
    typeof descriptor.value === 'function' &&
    reflectApplyPrimordial(setHasPrimordial, NODE_BUILTIN_OBJECTS, [
      (descriptor.value as { name: unknown }).name,
    ]) === true
  );
}

export function invalidArgType(name: string, expected: string, value: unknown): TypeError {
  const received =
    value === null
      ? 'null'
      : typeof value === 'object'
        ? `an instance of ${value.constructor?.name ?? 'Object'}`
        : `type ${typeof value}${typeof value === 'number' ? ` (${value})` : ''}`;
  return Object.assign(
    new TypeError(`The "${name}" argument must be of type ${expected}. Received ${received}`),
    {
      code: 'ERR_INVALID_ARG_TYPE',
    },
  );
}
