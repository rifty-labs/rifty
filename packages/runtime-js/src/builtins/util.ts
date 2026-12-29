/**
 * Node-compatible `node:util` (subset). `inspect` and `format*` are Node's own
 * (`io/src/repl/inspect.ts`).
 */
import { NotImplementedError, deferTick, primordials } from '@riftydev/io';
import {
  bindDebugProcess,
  debug,
  debuglog,
  format,
  formatWithOptions,
  stripVTControlCharacters,
} from '@riftydev/io/internal';
import { invalidArgTypeMessage } from '../internal/node-received.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { withCode } from '../internal/primordial-error.ts';
import { kCustomPromisifyArgs } from '../internal/promisify-args.ts';
import { inspect as inspectImpl } from '../repl/inspect.ts';
import { comparisons } from './deep-equal/bindings.ts';
import { parseEnv } from './dotenv.ts';
import { runningEvalSource } from './fatal-report.ts';
import { runNodeCallback } from './node-callback.ts';
import { host, lateMembers } from './node-members/index.ts';
import { sameRealmCallbacks } from './process-bootstrap-identity.ts';
// Loaded here it also binds `tty-colors.ts`'s `process` before `styleText` reads it.
import { publicNodeProcess } from './process-public.ts';
import type { NodeProcess } from './process.ts';
import { shouldColorize } from './tty-colors.ts';
import { aborted } from './util-aborted.ts';
import { types as utilTypes } from './util-types.ts';

const { ObjectDefineProperty, ReflectApply, ReflectConstruct, SafeSet, SafeWeakMap } = primordials;
const { ObjectGetOwnPropertyDescriptor, ObjectSetPrototypeOf } = primordials as unknown as {
  ObjectGetOwnPropertyDescriptor: typeof Object.getOwnPropertyDescriptor;
  ObjectSetPrototypeOf: typeof Object.setPrototypeOf;
};

export const inspect = inspectImpl;

/** The running program's process: a same-realm child's own, a kernel child's spec-seeded one (ADR-0157). */
const activeProcess = publicNodeProcess as () => NodeProcess;

bindDebugProcess(activeProcess);
export { parseEnv };
export { debug, debuglog, format, formatWithOptions, stripVTControlCharacters };
export type { DebugLogFunction } from '@riftydev/io/internal';

const invalidArgType = (name: string, expected: string | string[], value: unknown): TypeError =>
  withCode(new TypeError(invalidArgTypeMessage(name, expected, value)), 'ERR_INVALID_ARG_TYPE');

const STYLE_CODES = {
  none: null,
  reset: [0, 0],
  bold: [1, 22],
  dim: [2, 22],
  faint: [2, 22],
  italic: [3, 23],
  underline: [4, 24],
  blink: [5, 25],
  inverse: [7, 27],
  swapColors: [7, 27],
  swapcolors: [7, 27],
  hidden: [8, 28],
  conceal: [8, 28],
  strikethrough: [9, 29],
  strikeThrough: [9, 29],
  crossedout: [9, 29],
  crossedOut: [9, 29],
  doubleunderline: [21, 24],
  doubleUnderline: [21, 24],
  framed: [51, 54],
  overlined: [53, 55],
  black: [30, 39],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  blue: [34, 39],
  magenta: [35, 39],
  cyan: [36, 39],
  white: [37, 39],
  gray: [90, 39],
  grey: [90, 39],
  blackBright: [90, 39],
  redBright: [91, 39],
  greenBright: [92, 39],
  yellowBright: [93, 39],
  blueBright: [94, 39],
  magentaBright: [95, 39],
  cyanBright: [96, 39],
  whiteBright: [97, 39],
  bgBlack: [40, 49],
  bgRed: [41, 49],
  bgGreen: [42, 49],
  bgYellow: [43, 49],
  bgBlue: [44, 49],
  bgMagenta: [45, 49],
  bgCyan: [46, 49],
  bgWhite: [47, 49],
  bgGray: [100, 49],
  bgGrey: [100, 49],
  bgBlackBright: [100, 49],
  bgRedBright: [101, 49],
  bgGreenBright: [102, 49],
  bgYellowBright: [103, 49],
  bgBlueBright: [104, 49],
  bgMagentaBright: [105, 49],
  bgCyanBright: [106, 49],
  bgWhiteBright: [107, 49],
} as const;

type StyleName = keyof typeof STYLE_CODES;

interface StyleTextOptions {
  readonly validateStream?: unknown;
  readonly stream?: unknown;
}

function invalidStyle(format: unknown): TypeError {
  const received =
    typeof format === 'string'
      ? `'${format}'`
      : format === null
        ? 'null'
        : Array.isArray(format)
          ? inspectImpl(format)
          : String(format);
  return Object.assign(
    new TypeError(
      `The argument 'format' must be one of: ${Object.keys(STYLE_CODES)
        .map((name) => `'${name}'`)
        .join(', ')}. Received ${received}`,
    ),
    { code: 'ERR_INVALID_ARG_VALUE' },
  );
}

function normalizeStyles(format: unknown): StyleName[] {
  const raw = Array.isArray(format) ? format : [format];
  const styles: StyleName[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !(item in STYLE_CODES)) throw invalidStyle(item);
    styles.push(item as StyleName);
  }
  return styles;
}

/** Node's `options?.stream ?? process.stdout` (read once), a Node or web stream. */
function styleTextStream(options: unknown): unknown {
  const stream = (options as StyleTextOptions | undefined)?.stream ?? activeProcess().stdout;
  if (!isReadableStream(stream) && !isWritableStream(stream) && !isNodeStream(stream)) {
    const expected = ['ReadableStream', 'WritableStream', 'Stream'];
    const message = invalidArgTypeMessage('stream', expected, stream);
    throw Object.assign(new TypeError(message), { code: 'ERR_INVALID_ARG_TYPE' });
  }
  return stream;
}

function wrapStyles(styles: readonly StyleName[], text: string): string {
  let open = '';
  let close = '';
  for (const style of styles) {
    const code = STYLE_CODES[style];
    if (code === null) continue;
    const [start, end] = code;
    open += `\x1B[${start}m`;
    close = `\x1B[${end}m${close}`;
  }
  return `${open}${text}${close}`;
}

type StreamLike = Record<string, unknown> | null | undefined;

// Node's `internal/streams/utils` predicates, read for read.
function isNodeStream(stream: unknown): unknown {
  const s = stream as StreamLike;
  return (
    s &&
    (s._readableState ||
      s._writableState ||
      (typeof s.write === 'function' && typeof s.on === 'function') ||
      (typeof s.pipe === 'function' && typeof s.on === 'function'))
  );
}

function isReadableStream(stream: unknown): boolean {
  const s = stream as StreamLike;
  return !!(
    s &&
    !isNodeStream(s) &&
    typeof s.pipeThrough === 'function' &&
    typeof s.getReader === 'function' &&
    typeof s.cancel === 'function'
  );
}

function isWritableStream(stream: unknown): boolean {
  const s = stream as StreamLike;
  return !!(
    s &&
    !isNodeStream(s) &&
    typeof s.getWriter === 'function' &&
    typeof s.abort === 'function'
  );
}

export function styleText(format: unknown, text: unknown, options?: StyleTextOptions): string {
  const validateStream = (options as StyleTextOptions | null | undefined)?.validateStream ?? true;
  // Node's fast path: no stream, one known format, before any other check.
  if (!validateStream && typeof format === 'string' && typeof text === 'string') {
    if (format === 'none') return text;
    if (Object.hasOwn(STYLE_CODES, format)) return wrapStyles([format as StyleName], text);
  }
  if (typeof text !== 'string') throw invalidArgType('text', 'string', text);
  if (
    options !== undefined &&
    (options === null || Array.isArray(options) || typeof options !== 'object')
  ) {
    throw invalidArgType('options', 'object', options);
  }
  if (typeof validateStream !== 'boolean') {
    const message = invalidArgTypeMessage('options.validateStream', 'boolean', validateStream);
    throw Object.assign(new TypeError(message), { code: 'ERR_INVALID_ARG_TYPE' });
  }
  // Node's order: the stream, `shouldColorize` (its warning), then the format.
  const apply = !validateStream || shouldColorize(styleTextStream(options));
  const styles = normalizeStyles(format);
  if (styles.length === 0 || !apply) return text;
  return wrapStyles(styles, text);
}

/** Node v24.16.0's: `skipPrototype` compares no prototypes; a throwing getter propagates. */
export function isDeepStrictEqual(val1: unknown, val2: unknown, skipPrototype?: unknown): boolean {
  const { isDeepStrictEqual } = comparisons();
  return isDeepStrictEqual(val1, val2, skipPrototype);
}

const { Promise: NativePromise } = primordials;
const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom');

/** `promisify` and `callbackify`: Node v24.16.0's `lib/internal/util.js` and `lib/util.js` (MIT). */
export function promisify<T extends (...a: unknown[]) => unknown>(
  original: T,
): (...args: unknown[]) => Promise<unknown> {
  if (typeof original !== 'function') throw invalidArgType('original', 'function', original);
  const hooks = original as { [PROMISIFY_CUSTOM]?: unknown; [kCustomPromisifyArgs]?: string[] };
  if (hooks[PROMISIFY_CUSTOM]) {
    const custom = hooks[PROMISIFY_CUSTOM];
    if (typeof custom !== 'function') {
      throw invalidArgType('util.promisify.custom', 'function', custom);
    }
    return asOwnPromisified(custom as typeof fn);
  }

  const names = hooks[kCustomPromisifyArgs];
  function fn(this: unknown, ...args: unknown[]): Promise<unknown> {
    return new NativePromise((resolve, reject) => {
      args.push((err: unknown, ...values: unknown[]) => {
        if (err) return reject(err);
        if (names === undefined || values.length <= 1) return resolve(values[0]);
        const named: Record<string, unknown> = {};
        for (let i = 0; i < names.length; i++) named[names[i] as string] = values[i];
        resolve(named);
      });
      if (utilTypes.isPromise(Reflect.apply(original, this, args))) {
        activeProcess().emitWarning(
          'Calling promisify on a function that returns a Promise is likely a mistake.',
          'DeprecationWarning',
          'DEP0174',
        );
      }
    });
  }
  Object.setPrototypeOf(fn, Object.getPrototypeOf(original));
  return Object.defineProperties(asOwnPromisified(fn), ownDescriptors(original));
}

/** An absent module's function: a read of its `prototype` throws its name (ADR-0621 §2). */
function prototypeRefused(fn: object): boolean {
  const own = Object.getOwnPropertyDescriptor(fn, 'prototype');
  if (own?.get === undefined || own.configurable) return false;
  try {
    Reflect.apply(own.get, fn, []);
    return false;
  } catch (error) {
    return error instanceof NotImplementedError;
  }
}

/** The original's, for its wrapper; an absent one leaves the wrapper its own `prototype`. */
function ownDescriptors(original: object): PropertyDescriptorMap {
  const own = Object.getOwnPropertyDescriptors(original) as PropertyDescriptorMap;
  if (prototypeRefused(original)) Reflect.deleteProperty(own, 'prototype');
  return own;
}

function asOwnPromisified<F extends object>(fn: F): F {
  return Object.defineProperty(fn, PROMISIFY_CUSTOM, {
    value: fn,
    enumerable: false,
    writable: false,
    configurable: true,
  });
}

Object.defineProperty(promisify, 'custom', {
  configurable: true,
  enumerable: true,
  value: PROMISIFY_CUSTOM,
  writable: true,
});

/** Node's `callbackifyOnRejected`: a callback's error is truthy. */
function falsyRejection(reason: unknown): Error {
  const error = new Error('Promise was rejected with falsy value');
  return Object.assign(error, { code: 'ERR_FALSY_VALUE_REJECTION', reason });
}

type NodeCallback = (err: unknown, value?: unknown) => void;

export function callbackify<T extends (...a: unknown[]) => Promise<unknown>>(
  original: T,
): (...args: unknown[]) => void {
  if (typeof original !== 'function') throw invalidArgType('original', 'function', original);
  function callbackified(this: unknown, ...args: unknown[]): void {
    const last = args.pop();
    if (typeof last !== 'function') throw invalidArgType('last argument', 'function', last);
    const bound = Reflect.apply(Function.prototype.bind, last, [this]) as NodeCallback;
    const owner = sameRealmCallbacks();
    const cb: NodeCallback = owner ? (...given) => owner.invoke(() => bound(...given)) : bound;
    // Node calls back on a tick.
    (Reflect.apply(original, this, args) as Promise<unknown>).then(
      (v) => deferTick(() => runNodeCallback(cb, null, v)),
      (e) => deferTick(() => runNodeCallback(cb, e || falsyRejection(e))),
    );
  }
  const descriptors = ownDescriptors(original);
  // A deleted one throws, as in Node.
  const { length, name } = descriptors as Record<'length' | 'name', PropertyDescriptor>;
  if (typeof length.value === 'number') length.value++;
  if (typeof name.value === 'string') name.value += 'Callbackified';
  return Object.defineProperties(callbackified, descriptors);
}

type Deprecatable = (...args: unknown[]) => unknown;
/** What a program has warned of, by its code or itself: once each. A started program has its own record, a same-realm child too. */
const warnedOf = new (SafeWeakMap as WeakMapConstructor)<object, Set<unknown>>();

/** Node's `internal/util.deprecate`: the program's warning, as the command line's flags have it. */
export function deprecate<T extends Deprecatable>(
  fn: T,
  msg: string,
  code?: string,
  { modifyPrototype = true }: { readonly modifyPrototype?: boolean } = {},
): T {
  if (code !== undefined && typeof code !== 'string') throw invalidArgType('code', 'string', code);
  const warn = (process: NodeProcess): void => {
    const program = sameRealmCallbacks() ?? nodeStartupOptions();
    const warned: Set<unknown> = warnedOf.get(program) ?? new (SafeSet as SetConstructor)();
    warnedOf.set(program, warned);
    const shared = code !== undefined && code !== 'ExperimentalWarning';
    const what = shared ? code : deprecated;
    if (warned.has(what)) return;
    warned.add(what);
    if (shared) process.emitWarning(msg, 'DeprecationWarning', code, deprecated);
    else process.emitWarning(msg, code ?? 'DeprecationWarning', deprecated);
  };
  function deprecated(this: unknown, ...args: unknown[]): unknown {
    const process = publicNodeProcess() as NodeProcess;
    if (!(process as { noDeprecation?: boolean }).noDeprecation) warn(process);
    return new.target
      ? ReflectConstruct(fn as never, args as never[], new.target)
      : ReflectApply(fn, this, args);
  }
  if (modifyPrototype) {
    ObjectSetPrototypeOf(deprecated, fn);
    if (!prototypeRefused(fn) && fn.prototype) deprecated.prototype = fn.prototype;
    ObjectDefineProperty(deprecated, 'length', { ...ObjectGetOwnPropertyDescriptor(fn, 'length') });
  }
  return deprecated as unknown as T;
}

export function inherits(ctor: unknown, superCtor: unknown): void {
  if (ctor === undefined || ctor === null) throw invalidArgType('ctor', 'Function', ctor);
  if (superCtor === undefined || superCtor === null) {
    throw invalidArgType('superCtor', 'Function', superCtor);
  }
  const base = superCtor as { prototype?: object };
  if (base.prototype === undefined) {
    throw invalidArgType('superCtor.prototype', 'Object', base.prototype);
  }
  Object.defineProperty(ctor, 'super_', { value: superCtor, writable: true, configurable: true });
  Object.setPrototypeOf((ctor as { prototype: object }).prototype, base.prototype as object);
}

// Full predicate set lives in its own module (also registered as the standalone
// `node:util/types` builtin). Re-exported here as `util.types`, matching Node.
export { types } from './util-types.ts';
export { aborted, parseArgs };

// Not named like the classes: a bundle symbol `TextDecoder` makes esbuild rename the isolate guest's
// own class (`Class constructor TextDecoder2 …`, ADR-0577).
const utilTextEncoder = globalThis.TextEncoder;
const utilTextDecoder = globalThis.TextDecoder;
export { utilTextEncoder as TextEncoder, utilTextDecoder as TextDecoder };

type ParseArgs = (config?: object) => {
  values: Record<string, unknown>;
  positionals: string[];
  tokens?: object[];
};
/** Over `argv()` of one process and the `-e` source it runs (`''`: a file). */
function createParseArgs(argv: () => unknown, evalSource: () => string): ParseArgs {
  const process = {
    get argv() {
      return argv();
    },
  };
  return lateMembers((all) => all.parseArgs(process, evalSource), 'parseArgs', true)
    .parseArgs as ParseArgs;
}

const parseArgs = createParseArgs(
  () => (publicNodeProcess() as { argv: unknown }).argv,
  runningEvalSource,
);

host.deprecate = deprecate;

const util = {
  aborted,
  inspect,
  format,
  formatWithOptions,
  styleText,
  stripVTControlCharacters,
  parseArgs,
  parseEnv,
  isDeepStrictEqual,
  debuglog,
  debug,
  promisify,
  callbackify,
  deprecate,
  inherits,
  types: utilTypes,
  TextEncoder: utilTextEncoder,
  TextDecoder: utilTextDecoder,
  ...lateMembers(
    (all) => all.util,
    '_extend isArray toUSVString getSystemErrorMap getSystemErrorName getSystemErrorMessage getCallSites diff MIMEType MIMEParams transferableAbortController transferableAbortSignal',
  ),
};
/** A same-realm child's: `parseArgs` over its own `argv`, a file's even under an `-e` parent. */
export function childUtilModule(process: { argv: unknown }) {
  return {
    ...util,
    parseArgs: createParseArgs(
      () => process.argv,
      () => '',
    ),
  };
}

export default { ...util };
