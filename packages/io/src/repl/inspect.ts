/**
 * Minimal Node-style inspector for REPL output. Not as comprehensive as
 * `util.inspect`, but covers the common cases: primitives, objects, arrays,
 * functions, Errors, Buffers, and circular references.
 */

import { Buffer, getInspectMaxBytes } from '../buffer.ts';
import { primordials } from '../primordials/node-primordials.ts';
import { isDate } from '../util/util-types.ts';
import { type Stylize, colorTables, markStackFrames } from './inspect-colors.ts';

// rifty's historical default nesting cap. Node's own default is 2; matching that
// (plus getters/sorted/breakLength) is the broader inspect-options work
// owned by `util-surface-completions` — this module honours an explicit
// `options.depth` (the active divergence fixed here) and keeps the prior default.
const DEFAULT_DEPTH = 3;
const MAX_ARRAY_ITEMS = 30;
/** Longest dense array or typed array whose own keys are enumerated for its non-index keys. */
const DENSE_KEYS_LIMIT = 2 ** 16;
const MAX_OBJECT_KEYS = 30;
const MAX_STRING_LEN = 120;
const PromiseConstructorPrimordial = Promise;
const promiseThenPrimordial = Promise.prototype.then;
const promiseResolvePrimordial = Promise.resolve;
const reflectApplyPrimordial = Reflect.apply;
const getOwnPropertyDescriptorPrimordial = Object.getOwnPropertyDescriptor;
const getPrototypeOfPrimordial = Object.getPrototypeOf;

const SafeMap = primordials.SafeMap as MapConstructor;
const datePrototype = Date.prototype;
const objectPrototype = Object.prototype;
const datePrimordialGetTime = Date.prototype.getTime;
const datePrimordialToISOString = Date.prototype.toISOString;
const numberIsNaNPrimordial = Number.isNaN;
const toStringTagPrimordial = Symbol.toStringTag;
const symbolToStringPrimordial = Symbol.prototype.toString;
const symbolsOf = Object.getOwnPropertySymbols;
const filterSymbols = primordials.ArrayPrototypeFilter as (
  symbols: symbol[],
  keep: (key: symbol) => boolean,
) => ArrayLike<symbol>;
const appendSymbols = primordials.ArrayPrototypePushApply as (
  keys: (string | symbol)[],
  symbols: ArrayLike<symbol>,
) => number;
const regExpPrimordialToString = RegExp.prototype.toString;
const { colors: inspectColors, styles: inspectStyles } = colorTables();

/**
 * An accessor as Node's `formatProperty`: `[Getter]`/`[Setter]`/`[Getter/Setter]`,
 * never run — unless the `getters` option asks (`[Getter: <value>]`).
 */
function accessorText(
  descriptor: PropertyDescriptor,
  holder: object,
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string | null {
  const { get, set } = descriptor;
  if (get === undefined && set === undefined) return null;
  const label =
    get !== undefined && set !== undefined ? 'Getter/Setter' : get ? 'Getter' : 'Setter';
  const run =
    get !== undefined &&
    (context.getters === true ||
      (context.getters === 'get' && set === undefined) ||
      (context.getters === 'set' && set !== undefined));
  const s = context.stylize;
  if (!run) return s(`[${label}]`, 'special');
  // main's shape (the value's text joined inside the `try`); the label is styled first.
  try {
    return `${s(`[${label}:`, 'special')} ${inspectValue(reflectApplyPrimordial(get, holder, []), depth, context, maxDepth)}${s(']', 'special')}`;
  } catch (error) {
    return `${s(`[${label}:`, 'special')} <Inspection threw (${(error as Error)?.message})>${s(']', 'special')}`;
  }
}

/**
 * A typed array past {@link DENSE_KEYS_LIMIT}: its length and its first keys, else null. Its string
 * keys are not listed: V8 gives JS no list of them without one string per index
 * (`getOwnNonIndexProperties` is native), so its non-index keys do not print
 * (`backlog/runtime-js/inspect-long-typed-array-extra-keys`). One top-level name: each costs
 * `guest.js` heap (`backlog/perf/isolate-guest-bundle-minify-whitespace`).
 */
const longTypedArray = (() => {
  const prototype = getPrototypeOfPrimordial(Uint8Array.prototype) as object;
  const getter = (key: PropertyKey) =>
    getOwnPropertyDescriptorPrimordial(prototype, key)?.get as () => unknown;
  const tag = getter(Symbol.toStringTag);
  const lengthOf = getter('length');
  // Made at load and frozen: no guest setter or replaced intrinsic builds it, none can alter it.
  const firstKeys = Object.freeze(Object.keys(new Uint8Array(MAX_OBJECT_KEYS)));
  return (value: object): { length: number; firstKeys: readonly string[] } | null => {
    if (reflectApplyPrimordial(tag, value, []) === undefined) return null;
    const length = reflectApplyPrimordial(lengthOf, value, []) as number;
    return length > DENSE_KEYS_LIMIT ? { length, firstKeys } : null;
  };
})();

/** The first data `constructor` up the chain, read without running a getter. */
function constructorNameOf(obj: object): string {
  for (let o: object | null = obj; o !== null; o = getPrototypeOfPrimordial(o)) {
    const ctor = getOwnPropertyDescriptorPrimordial(o, 'constructor')?.value;
    if (typeof ctor !== 'function') continue;
    const name = getOwnPropertyDescriptorPrimordial(ctor, 'name')?.value;
    return typeof name === 'string' ? name : '';
  }
  return '';
}

interface InspectContext {
  readonly ancestors: WeakSet<object>;
  readonly referenceIds: WeakMap<object, number>;
  nextReferenceId: number;
  readonly getters?: boolean | 'get' | 'set' | undefined;
  readonly customInspect: boolean;
  readonly customDepth: number;
  /** Node's `ctx.colors` as given (truthy = colour); gates the stack-frame marks. */
  readonly colors: unknown;
  readonly stackText?: StackText;
  stylize: Stylize;
}

/** An error's `stack` as read, to the text printed for it. */
type StackText = (error: Error, stack: string) => string;

export interface InspectOptions {
  /** Nesting levels to render before collapsing to `[Object]`/`[Array]`. `null` = unlimited. */
  depth?: number | null;
  /** Node `getters`: run accessors and print `[Getter: <value>]`. */
  getters?: boolean | 'get' | 'set';
  /** Node `customInspect`; false (the fatal report's) skips Buffer's custom property reads. */
  customInspect?: boolean;
  /** Node `colors`: style each part through `inspect.styles` → `inspect.colors` (read live). */
  colors?: unknown;
}

const stylizeNoColor: Stylize = (text) => text;

/** Node's `stylizeWithColor`: `inspect.styles` and `inspect.colors` read per call. */
function stylizeWithColor(text: string, styleType: string): string {
  const style = inspect.styles[styleType];
  if (style !== undefined) {
    const color = inspect.colors[style as string] as [unknown, unknown] | undefined;
    if (color !== undefined) return `\u001b[${color[0]}m${text}\u001b[${color[1]}m`;
  }
  return text;
}

/**
 * `util.inspect(value[, options])`. The 2nd argument is an OPTIONS object, NOT
 * the internal recursion counter — `util.inspect(obj, { depth: null })` no
 * longer misreads `{ depth: null }` as `depth = NaN`. `depth: null` = unlimited.
 * Options read as main (`depth`, `getters`, `customInspect`), then `colors`: the option, else Node's
 * legacy 4th argument `inspect(value, showHidden, depth, colors)` (read by index; `inspect.length`
 * stays 2). The legacy `depth`, an own `stylize` and the other options (sorted/breakLength/…) are
 * declared (`inspect-colors-ceilings`, `util-surface-completions`).
 */
export function inspect(
  value: unknown,
  options?: InspectOptions,
  ...legacy: [depth?: unknown, colors?: unknown]
): string {
  const depthOpt = options?.depth;
  const maxDepth =
    depthOpt === null
      ? Number.POSITIVE_INFINITY
      : typeof depthOpt === 'number'
        ? depthOpt
        : DEFAULT_DEPTH;
  // main's evaluation order; `colors` is read last.
  const context: InspectContext = {
    ancestors: new WeakSet(),
    referenceIds: new WeakMap(),
    nextReferenceId: 1,
    getters: options?.getters,
    customInspect: options?.customInspect !== false,
    customDepth: depthOpt === undefined ? 2 : maxDepth,
    colors: optionsColors(options, legacy),
    stylize: stylizeNoColor,
  };
  if (context.colors) context.stylize = stylizeWithColor;
  return inspectValue(value, 0, context, maxDepth);
}

/** `inspect` of the fatal report (`depth`, no custom inspect), each error's stack through `stackText`. */
export function inspectForReport(value: unknown, depth: number, stackText: StackText): string {
  const context: InspectContext = {
    ancestors: new WeakSet(),
    referenceIds: new WeakMap(),
    nextReferenceId: 1,
    customInspect: false,
    customDepth: depth,
    colors: false,
    stackText,
    stylize: stylizeNoColor,
  };
  return inspectValue(value, 0, context, depth);
}

/** The `colors` option, else Node's legacy 4th argument (read by index). */
function optionsColors(options: InspectOptions | undefined, legacy: unknown[]): unknown {
  const colors = options?.colors;
  if (colors !== undefined) return colors;
  return legacy.length > 1 && legacy[1] !== undefined ? legacy[1] : false;
}

function inspectValue(
  value: unknown,
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string {
  const s = context.stylize;
  if (value === undefined) return s('undefined', 'undefined');
  if (value === null) return s('null', 'null');
  const type = typeof value;
  if (type === 'string') return s(quoteString(value as string), 'string');
  // Node prints negative zero as `-0` (`String(-0)` is `'0'`).
  if (type === 'number') return s(Object.is(value, -0) ? '-0' : String(value), 'number');
  if (type === 'boolean') return s(String(value), 'boolean');
  // Node renders bigints with a trailing `n` at every depth (`3n`, `{ a: 3n }`).
  if (type === 'bigint') return s(`${String(value)}n`, 'bigint');
  if (type === 'symbol') return s((value as symbol).toString(), 'symbol');
  if (type === 'function')
    return s(formatFunction(value as (...args: unknown[]) => unknown), 'special');
  if (value instanceof Error) return formatError(value, context);
  const date = isDate(value);
  if (
    date ||
    value === datePrototype ||
    primordials.ObjectPrototypeIsPrototypeOf(datePrototype, value)
  ) {
    return formatDate(value as object, date, depth, context, maxDepth);
  }
  if (value instanceof RegExp)
    return s(reflectApplyPrimordial(regExpPrimordialToString, value, []), 'regexp');
  if (value instanceof Promise) return `Promise { ${s('<pending>', 'special')} }`;
  // Buffer renders as Node's `<Buffer 01 02 …>` hex, truncated at the live
  // `buffer.INSPECT_MAX_BYTES`. Checked before the generic Uint8Array/object
  // paths so a Buffer never falls through to a key dump.
  if (Buffer.isBuffer(value)) return formatBuffer(value as Uint8Array, depth, context, maxDepth);
  // Node's `SafeMap` (a monitor's `percentiles`) is no `instanceof Map`.
  if (value instanceof Map || value instanceof SafeMap)
    return formatMap(value, depth, context, maxDepth);
  if (value instanceof Set) return formatSet(value, depth, context, maxDepth);
  if (Array.isArray(value)) return formatArray(value, depth, context, maxDepth);
  if (type === 'object') return formatObject(value as object, depth, context, maxDepth);
  return String(value);
}

function circularReference(value: object, context: InspectContext): string | null {
  if (!context.ancestors.has(value)) return null;
  let id = context.referenceIds.get(value);
  if (id === undefined) {
    id = context.nextReferenceId++;
    context.referenceIds.set(value, id);
  }
  return context.stylize(`[Circular *${id}]`, 'special');
}

function referencePrefix(value: object, context: InspectContext): string {
  const id = context.referenceIds.get(value);
  return id === undefined ? '' : `${context.stylize(`<ref *${id}>`, 'special')} `;
}

// Per-codepoint control-character escapes, matching Node's `strEscape` meta map.
const CONTROL_ESCAPES: Record<number, string> = {
  8: '\\b',
  9: '\\t',
  10: '\\n',
  12: '\\f',
  13: '\\r',
};

/**
 * Quote a string the way Node's inspector does: single quotes by default; double
 * quotes when the string holds a `'` but no `"`; backticks when it holds both
 * but no backtick; otherwise single quotes with `'` escaped. Backslash and
 * control characters are escaped.
 */
function quoteString(raw: string): string {
  const s = raw.length > MAX_STRING_LEN ? `${raw.slice(0, MAX_STRING_LEN)}…` : raw;
  let quote = "'";
  if (s.includes("'")) {
    if (!s.includes('"')) quote = '"';
    else if (!s.includes('`')) quote = '`';
  }
  return quote + escapeText(s, quote) + quote;
}

function escapeText(s: string, quote: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\\') out += '\\\\';
    else if (ch === quote) out += `\\${quote}`;
    else if (CONTROL_ESCAPES[code] !== undefined) out += CONTROL_ESCAPES[code];
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f))
      out += `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`;
    else out += ch;
  }
  return out;
}

/** `<Buffer 01 02 …>` hex dump, truncated at the live `buffer.INSPECT_MAX_BYTES`. */
function formatBuffer(
  buf: Uint8Array,
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string {
  const max = getInspectMaxBytes();
  const shown = Math.min(buf.length, max);
  let hex = '';
  for (let i = 0; i < shown; i++) {
    hex += (i ? ' ' : '') + (buf[i] ?? 0).toString(16).padStart(2, '0');
  }
  const more = buf.length > max ? `${hex ? ' ' : ''}... ${buf.length - max} more bytes` : '';
  // Node appends own ENUMERABLE non-index properties after the hex
  // (`<Buffer 01 02, foo: 'bar'>`); the integer indices are not shown.
  const extra = (longTypedArray(buf) === null ? Object.keys(buf) : [])
    .filter((k) => !/^\d+$/.test(k))
    .map((k) => {
      // Node's Buffer custom inspect reads each by value (a getter runs).
      const key = context.stylize(k, 'name');
      if (context.customInspect)
        return `${key}: ${inspectValue((buf as unknown as Record<string, unknown>)[k], depth + 1, context, maxDepth)}`;
      const d = getOwnPropertyDescriptorPrimordial(buf, k);
      const text =
        d === undefined
          ? context.stylize('undefined', 'undefined')
          : (accessorText(d, buf, depth + 1, context, maxDepth) ??
            inspectValue(d.value, depth + 1, context, maxDepth));
      return `${key}: ${text}`;
    });
  const props = extra.length > 0 ? `, ${extra.join(', ')}` : '';
  return `<Buffer ${hex}${more}${props}>`;
}

function formatFunction(fn: (...args: unknown[]) => unknown): string {
  const name = fn.name || '(anonymous)';
  return `[Function: ${name}]`;
}

function formatError(err: Error, context: InspectContext): string {
  const stack = err.stack ?? `${err.name}: ${err.message}`;
  if (typeof stack === 'string' && context.stackText) return context.stackText(err, stack);
  if (!context.colors || typeof stack !== 'string') return stack;
  let message: unknown;
  try {
    message = err.message;
  } catch {}
  return markStackFrames(stack, message, context.stylize);
}

function formatArray(
  arr: readonly unknown[],
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string {
  const circular = circularReference(arr, context);
  if (circular !== null) return circular;
  const s = context.stylize;
  if (depth > maxDepth) return s('[Array]', 'special');
  context.ancestors.add(arr);
  const element = (key: number | string | symbol): string => {
    const d = getOwnPropertyDescriptorPrimordial(arr, key);
    if (d === undefined) return s('undefined', 'undefined');
    return (
      accessorText(d, arr, depth + 1, context, maxDepth) ??
      inspectValue(d.value, depth + 1, context, maxDepth)
    );
  };
  const items: string[] = [];
  const length = arr.length;
  let index = 0;
  while (index < length && items.length < MAX_ARRAY_ITEMS) {
    if (getOwnPropertyDescriptorPrimordial(arr, index) === undefined) break;
    items.push(element(index));
    index += 1;
  }
  const more = (n: number) => `... ${n} more item${n > 1 ? 's' : ''}`;
  const holes = (n: number) => s(`<${n} empty item${n > 1 ? 's' : ''}>`, 'undefined');
  // Own keys are enumerated only where Node's output needs them: a hole, or an
  // array short enough to list its non-index keys (a longer dense one hides them).
  const sparse = index < length && items.length < MAX_ARRAY_ITEMS;
  const keys = sparse || length <= DENSE_KEYS_LIMIT ? Object.keys(arr) : null;
  if (keys !== null && sparse) {
    // Node `formatSpecialArray`: walk the own index keys; a run of holes is one entry.
    for (let k = index; k < keys.length && items.length < MAX_ARRAY_ITEMS; k += 1) {
      const key = keys[k] as string;
      if (!isArrayIndex(key)) break;
      const at = Number(key);
      if (at !== index) {
        items.push(holes(at - index));
        index = at;
        if (items.length === MAX_ARRAY_ITEMS) break;
      }
      items.push(element(key));
      index += 1;
    }
    const remaining = length - index;
    if (items.length !== MAX_ARRAY_ITEMS) {
      if (remaining > 0) items.push(holes(remaining));
    } else if (remaining > 0) items.push(more(remaining));
  } else if (index < length) items.push(more(length - index));
  // Node then lists the non-index own enumerable keys and symbols.
  for (const key of keys ?? []) {
    if (!isArrayIndex(key)) items.push(`${propertyKeyText(key, s)}: ${element(key)}`);
  }
  for (const symbol of Object.getOwnPropertySymbols(arr)) {
    if (getOwnPropertyDescriptorPrimordial(arr, symbol)?.enumerable)
      items.push(`${s(symbol.toString(), 'symbol')}: ${element(symbol)}`);
  }
  context.ancestors.delete(arr);
  if (items.length === 0) return `${referencePrefix(arr, context)}[]`;
  return `${referencePrefix(arr, context)}[ ${items.join(', ')} ]`;
}

/** An array index key (`0` … `2**32 - 2`), as V8 orders it first in `Object.keys`. */
function isArrayIndex(key: string): boolean {
  return /^(?:0|[1-9]\d*)$/u.test(key) && Number(key) <= 2 ** 32 - 2;
}

/** Node `formatProperty` key text: an identifier as is (style `name`), else quoted (`string`). */
function propertyKeyText(key: string, s: Stylize): string {
  return /^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(key) ? s(key, 'name') : s(quoteString(key), 'string');
}

/** Node trusts inherited built-in prototypes, but tests other constructor candidates. */
function dateConstructorName(value: object): string | null {
  for (let p: object | null = value; p !== null; p = getPrototypeOfPrimordial(p)) {
    if (p === datePrototype && p !== value) return 'Date';
    if (p === objectPrototype) return 'Object';
    const ctor: unknown = getOwnPropertyDescriptorPrimordial(p, 'constructor')?.value;
    if (typeof ctor !== 'function' || ctor.name === '') continue;
    try {
      if (!(value instanceof ctor)) continue;
    } catch {
      continue;
    }
    return primordials.String(ctor.name);
  }
  return null;
}

/** Node reads the tag before collecting keys, even with getters off or past depth. */
function dateTag(value: object): string {
  let text: unknown;
  try {
    text = primordials.ReflectGet(value, toStringTagPrimordial);
  } catch {
    return '';
  }
  return typeof text === 'string' &&
    text &&
    !getOwnPropertyDescriptorPrimordial(value, toStringTagPrimordial)?.enumerable
    ? text
    : '';
}

function datePrefix(name: string | null, text: string, fallback: string): string {
  if (name === null) {
    const extra = text && text !== fallback ? ` [${text}]` : '';
    return `[${fallback}: null prototype]${extra}`;
  }
  if (!text) return name;
  // Node getPrefix omits a tag already ending a word of the constructor name.
  const at = name.indexOf(text);
  const next = name[at + text.length];
  if (at >= 0 && (next === undefined || next !== next.toLowerCase())) return name;
  return `${name} [${text}]`;
}

/** Node's getKeys runs ArraySpeciesCreate only for a nonempty list of symbols. */
function dateKeys(value: object): (string | symbol)[] {
  const symbols = symbolsOf(value);
  const keys: (string | symbol)[] = primordials.ObjectKeys(value);
  if (symbols.length !== 0) {
    const visible = filterSymbols(
      symbols,
      (key) => getOwnPropertyDescriptorPrimordial(value, key)?.enumerable === true,
    );
    appendSymbols(keys, visible);
  }
  return keys;
}

function dateKeyText(key: string | symbol, s: Stylize): string {
  if (typeof key === 'string')
    return key === '__proto__' ? "['__proto__']" : propertyKeyText(key, s);
  const text = reflectApplyPrimordial(symbolToStringPrimordial, key, []);
  const escaped = escapeText(text, "'").replace(
    /[\ud800-\udfff]/gu,
    (ch) => `\\u${ch.charCodeAt(0).toString(16)}`,
  );
  return s(escaped, 'symbol');
}

/** Date.prototype in the chain gives a name, but only a Date slot gives a timestamp. */
function formatDate(
  value: object,
  hasSlot: boolean,
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string {
  const circular = circularReference(value, context);
  if (circular !== null) return circular;
  const constructor = dateConstructorName(value);
  const tag = dateTag(value);
  const keys = dateKeys(value);
  const collapsed = keys.length > 0 && depth > maxDepth;
  const fallback = hasSlot && !(collapsed && tag === 'Date') ? 'Date' : 'Object';
  const name = datePrefix(constructor, tag, fallback);
  const s = context.stylize;
  if (collapsed) return s(constructor === null ? name : `[${name}]`, 'special');
  let base = name === 'Object' ? '' : name;
  if (hasSlot && constructor !== 'Object') {
    const time = reflectApplyPrimordial(datePrimordialGetTime, value, []);
    const stamp = numberIsNaNPrimordial(time)
      ? 'Invalid Date'
      : reflectApplyPrimordial(datePrimordialToISOString, value, []);
    base = name === 'Date' ? stamp : `${name} ${stamp}`;
    if (keys.length === 0) return s(base, 'date');
  }
  const prefix = base ? `${base} ` : '';
  if (keys.length === 0) return `${prefix}{}`;
  context.ancestors.add(value);
  let items = '';
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as string | symbol;
    if (i) items += ', ';
    items += `${dateKeyText(key, s)}: ${propertyValue(value, key, depth, context, maxDepth)}`;
  }
  context.ancestors.delete(value);
  return `${referencePrefix(value, context)}${prefix}{ ${items} }`;
}

function propertyValue(
  obj: object,
  key: PropertyKey,
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string {
  const descriptor = getOwnPropertyDescriptorPrimordial(obj, key);
  if (descriptor === undefined) return context.stylize('undefined', 'undefined');
  return (
    accessorText(descriptor, obj, depth + 1, context, maxDepth) ??
    inspectValue(descriptor.value, depth + 1, context, maxDepth)
  );
}

const customInspect = Symbol.for('nodejs.util.inspect.custom');
// Node v24 internal/timers. Share the method by identity with the formatter.
export function timeoutInspect(this: object, _: number, options: InspectOptions): string {
  return inspect(this, { ...options, depth: 0, customInspect: false });
}

const histogramHooks = new (primordials.SafeWeakSet as WeakSetConstructor)<object>();
/** Node's own `Histogram.prototype[inspect.custom]`, called by the formatter; a guest's hook is not. */
export function readHistogramHook(hook: object): void {
  histogramHooks.add(hook);
}
/** The hook, two prototypes up from a histogram of either kind. */
function isHistogram(proto: object): boolean {
  const base = getPrototypeOfPrimordial(proto);
  const hook = base && getOwnPropertyDescriptorPrimordial(base, customInspect)?.value;
  return typeof hook === 'function' && histogramHooks.has(hook);
}

function formatObject(
  obj: object,
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string {
  const circular = circularReference(obj, context);
  if (circular !== null) return circular;
  const proto = getPrototypeOfPrimordial(obj);
  const timeout =
    proto !== null &&
    getOwnPropertyDescriptorPrimordial(proto, customInspect)?.value === timeoutInspect;
  if (timeout || (proto !== null && isHistogram(proto))) {
    const hook = context.customInspect && primordials.ReflectGet(obj, customInspect);
    if (typeof hook === 'function') {
      // With colours, Node's `getUserOptions` (`stylize` and `colors` too); without, main's object,
      // plus the resolved `colors` for rifty's own hook (its re-inspection must not read it anew).
      const options = context.colors
        ? {
            stylize: context.stylize,
            depth: context.customDepth,
            colors: context.colors,
            customInspect: true,
            getters: context.getters,
          }
        : hook === timeoutInspect
          ? {
              depth: context.customDepth,
              getters: context.getters,
              customInspect: true,
              colors: context.colors,
            }
          : { depth: context.customDepth, getters: context.getters, customInspect: true };
      const result = reflectApplyPrimordial(hook, obj, [options.depth - depth, options, inspect]);
      if (typeof result === 'string') return result;
      if (result !== obj) return inspectValue(result, depth, context, options.depth);
    }
    if (timeout && depth === 0 && maxDepth === 0) {
      const s = context.stylize;
      const keys = dateKeys(obj);
      let body = '';
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const value = getOwnPropertyDescriptorPrimordial(obj, key)?.value;
        // main's sequence (a function's `name` read three times, as Node).
        let text = propertyValue(obj, key, depth, context, maxDepth);
        // Node's depth marker names the constructor (`[TimersList]`).
        if (text === s('[Object]', 'special'))
          text = s(`[${constructorNameOf(value) || 'Object'}]`, 'special');
        if (typeof value === 'function') {
          const kind = constructorNameOf(value) || 'Function';
          text = s(value.name ? `[${kind}: ${value.name}]` : `[${kind} (anonymous)]`, 'special');
        }
        body += `${i ? ',\n  ' : ''}${dateKeyText(key, s)}: ${text}`;
      }
      return `Timeout {\n  ${body}\n}`;
    }
  }
  if (depth > maxDepth) return context.stylize('[Object]', 'special');
  context.ancestors.add(obj);
  const long = longTypedArray(obj);
  const keys = long === null ? Object.keys(obj) : long.firstKeys;
  const count = long === null ? keys.length : long.length;
  const name = constructorNameOf(obj);
  const ctor = name !== 'Object' ? name : '';
  const items = keys
    .slice(0, MAX_OBJECT_KEYS)
    .map(
      (k) => `${context.stylize(k, 'name')}: ${propertyValue(obj, k, depth, context, maxDepth)}`,
    );
  if (count > MAX_OBJECT_KEYS) items.push(`... ${count - MAX_OBJECT_KEYS} more keys`);
  context.ancestors.delete(obj);
  const prefix = ctor ? `${ctor} ` : '';
  const body = items.some((item) => item.includes('\n'))
    ? `{\n  ${items.join(',\n').replaceAll('\n', '\n  ')}\n}`
    : items.length === 0
      ? '{}'
      : `{ ${items.join(', ')} }`;
  return `${referencePrefix(obj, context)}${prefix}${body}`;
}

function formatMap(
  map: Map<unknown, unknown>,
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string {
  const circular = circularReference(map, context);
  if (circular !== null) return circular;
  if (depth > maxDepth) return context.stylize('[Map]', 'special');
  context.ancestors.add(map);
  const items: string[] = [];
  let i = 0;
  for (const [k, v] of map) {
    if (i >= MAX_ARRAY_ITEMS) {
      items.push(`... ${map.size - MAX_ARRAY_ITEMS} more`);
      break;
    }
    items.push(
      `${inspectValue(k, depth + 1, context, maxDepth)} => ${inspectValue(
        v,
        depth + 1,
        context,
        maxDepth,
      )}`,
    );
    i += 1;
  }
  context.ancestors.delete(map);
  const name = map instanceof Map ? 'Map' : constructorNameOf(map);
  return `${referencePrefix(map, context)}${name}(${map.size}) { ${items.join(', ')} }`;
}

function formatSet(
  set: Set<unknown>,
  depth: number,
  context: InspectContext,
  maxDepth: number,
): string {
  const circular = circularReference(set, context);
  if (circular !== null) return circular;
  if (depth > maxDepth) return context.stylize('[Set]', 'special');
  context.ancestors.add(set);
  const items: string[] = [];
  let i = 0;
  for (const v of set) {
    if (i >= MAX_ARRAY_ITEMS) {
      items.push(`... ${set.size - MAX_ARRAY_ITEMS} more`);
      break;
    }
    items.push(inspectValue(v, depth + 1, context, maxDepth));
    i += 1;
  }
  context.ancestors.delete(set);
  return `${referencePrefix(set, context)}Set(${set.size}) { ${items.join(', ')} }`;
}

type PromiseSnapshot =
  | { readonly kind: 'pending' }
  | { readonly kind: 'fulfilled'; readonly value: unknown }
  | { readonly kind: 'rejected'; readonly reason: unknown };

async function snapshotPromise(promise: Promise<unknown>): Promise<PromiseSnapshot> {
  let snapshot: PromiseSnapshot = { kind: 'pending' };
  reflectApplyPrimordial(promiseThenPrimordial, promise, [
    (value: unknown) => {
      snapshot = { kind: 'fulfilled', value };
    },
    (reason: unknown) => {
      snapshot = { kind: 'rejected', reason };
    },
  ]);
  await reflectApplyPrimordial(promiseResolvePrimordial, PromiseConstructorPrimordial, []);
  return snapshot;
}

function formatNodeEvalRejectedReason(reason: unknown, options: InspectOptions): string {
  if (!(reason instanceof Error)) return inspect(reason, options);
  const stack = reason.stack ?? `${reason.name}: ${reason.message}`;
  const title = stack.split('\n', 1)[0] ?? `${reason.name}: ${reason.message}`;
  const frame = /(?:^|\n)\s+at (?:eval \()?(\[(?:eval|stdin)\]:\d+:\d+)\)?(?:\n|$)/u.exec(stack);
  if (frame === null) return inspect(reason, options);
  return `${title}\n    at ${frame[1]}`;
}

/**
 * Node CLI `-p`'s line for a promise, `options` the console's for stdout: Node's `log` reads its
 * state at once, rifty in a snapshot turn. Any other value goes to the console's `log` itself.
 */
export async function formatNodeEvalPrintValue(
  value: Promise<unknown>,
  options: InspectOptions,
): Promise<string> {
  const snapshot = await snapshotPromise(value);
  const s = options.colors ? stylizeWithColor : stylizeNoColor;
  if (snapshot.kind === 'pending') return `Promise { ${s('<pending>', 'special')} }`;
  if (snapshot.kind === 'fulfilled') return `Promise { ${inspect(snapshot.value, options)} }`;
  const reason = formatNodeEvalRejectedReason(snapshot.reason, options).replaceAll('\n', '\n  ');
  return `Promise {\n  ${s('<rejected>', 'special')} ${reason}\n}`;
}

inspect.colors = inspectColors;
inspect.styles = inspectStyles;
