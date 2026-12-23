/**
 * Node-compatible `node:util` (subset). `inspect` is backed by our REPL
 * inspector; `format` shims the printf-style %s/%d/%j specifiers.
 */
import { admitTick } from '@riftydev/io';
import {
  bindDebugProcess,
  debug,
  debuglog,
  format,
  formatWithOptions,
  utilInvalidArgType as invalidArgType,
} from '@riftydev/io/internal';
import { invalidArgTypeMessage } from '../internal/node-received.ts';
import { withCode } from '../internal/primordial-error.ts';
import { kCustomPromisifyArgs } from '../internal/promisify-args.ts';
import { inspect as inspectImpl } from '../repl/inspect.ts';
import { isDeepStrictEqual as nodeIsDeepStrictEqual } from './deep-equal/bindings.ts';
import { runningEvalSource } from './fatal-report.ts';
import { createParseArgs } from './perf/parse-args.ts';
import { runNodeCallback } from './process-lifecycle-events.ts';
// Loaded here it also binds `tty-colors.ts`'s `process` before `styleText` reads it.
import { publicNodeProcess } from './process-public.ts';
import { NodeProcess, riftyProcess } from './process.ts';
import { shouldColorize } from './tty-colors.ts';
import { aborted } from './util-aborted.ts';
import { types as utilTypes } from './util-types.ts';

export const inspect = inspectImpl;

// Read the ACTIVE realm process (the spec-seeded one in a kernel child, ADR-0157)
// so `debuglog` honours NODE_DEBUG / pid / stderr of THIS process — not the
// no-spec singleton. Falls back to `riftyProcess` (REPL / in-process harness).
function activeProcess(): NodeProcess {
  const proc = (globalThis as { process?: unknown }).process;
  return proc instanceof NodeProcess ? proc : riftyProcess;
}

bindDebugProcess(activeProcess);
export { debug, debuglog, format, formatWithOptions };
export type { DebugLogFunction } from '@riftydev/io/internal';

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

const VT_CONTROL_PATTERN = [
  String.raw`(?:\x1B\][^\x07]*(?:\x07|\x1B\\)|`,
  String.raw`\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]))`,
].join('');
const VT_CONTROL_RE = new RegExp(VT_CONTROL_PATTERN, 'g');

export function stripVTControlCharacters(str: unknown): string {
  if (typeof str !== 'string') throw invalidArgType('str', 'string', str);
  return str.replace(VT_CONTROL_RE, '');
}

function isDotEnvSpace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n';
}

function trimDotEnvSpaces(input: string): string {
  let start = 0;
  while (start < input.length && isDotEnvSpace(input.charAt(start))) start++;
  let end = input.length;
  while (end > start && isDotEnvSpace(input.charAt(end - 1))) end--;
  return input.slice(start, end);
}

function firstDotEnvSeparator(content: string): number {
  const equals = content.indexOf('=');
  const newline = content.indexOf('\n');
  if (equals === -1) return newline;
  if (newline === -1) return equals;
  return Math.min(equals, newline);
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const sharedLength = Math.min(left.length, right.length);
  for (let i = 0; i < sharedLength; i++) {
    const leftByte = left[i]!;
    const rightByte = right[i]!;
    if (leftByte !== rightByte) return leftByte - rightByte;
  }
  return left.length - right.length;
}

/** Node's `.env` parser, matching `src/node_dotenv.cc` in Node 24. */
export function parseEnv(input: unknown): Record<string, string> {
  if (typeof input !== 'string') throw invalidArgType('content', 'string', input);

  const encoder = new globalThis.TextEncoder();
  const decoder = new globalThis.TextDecoder('utf-8', { ignoreBOM: true });
  let content = trimDotEnvSpaces(decoder.decode(encoder.encode(input)).replaceAll('\r', ''));
  const store = new Map<string, string>();

  while (content.length > 0) {
    if (content[0] === '\n' || content[0] === '#') {
      const newline = content.indexOf('\n');
      content = newline === -1 ? '' : content.slice(newline + 1);
      continue;
    }

    const separator = firstDotEnvSeparator(content);
    if (separator === -1 || content[separator] === '\n') {
      if (separator === -1) break;
      content = trimDotEnvSpaces(content.slice(separator + 1));
      continue;
    }

    let key = trimDotEnvSpaces(content.slice(0, separator));
    content = content.slice(separator + 1);
    if (content.length === 0 || content[0] === '\n') {
      store.set(key, '');
      continue;
    }

    content = trimDotEnvSpaces(content);
    if (key.length === 0) continue;
    if (key.startsWith('export ')) key = trimDotEnvSpaces(key.slice(7));
    if (content.length === 0) {
      store.set(key, '');
      break;
    }

    if (content[0] === '"') {
      const closingQuote = content.indexOf('"', 1);
      if (closingQuote !== -1) {
        const value = content.slice(1, closingQuote).replaceAll('\\n', '\n');
        store.set(key, value);
        const newline = content.indexOf('\n', closingQuote + 1);
        content = newline === -1 ? '' : content.slice(newline + 1);
        continue;
      }
    }

    if (content[0] === "'" || content[0] === '"' || content[0] === '`') {
      const closingQuote = content.indexOf(content[0], 1);
      if (closingQuote === -1) {
        const newline = content.indexOf('\n');
        if (newline === -1) {
          store.set(key, content);
          break;
        }
        store.set(key, content.slice(0, newline));
        content = content.slice(newline + 1);
      } else {
        store.set(key, content.slice(1, closingQuote));
        const newline = content.indexOf('\n', closingQuote + 1);
        content = newline === -1 ? '' : content.slice(newline + 1);
        continue;
      }
    } else {
      const newline = content.indexOf('\n');
      const line = newline === -1 ? content : content.slice(0, newline);
      const hash = line.indexOf('#');
      const value = trimDotEnvSpaces(hash === -1 ? line : line.slice(0, hash));
      store.set(key, value);
      content = newline === -1 ? '' : content.slice(newline + 1);
    }
    content = trimDotEnvSpaces(content);
  }

  const entries = [...store].map(([key, value]) => ({ key, value, bytes: encoder.encode(key) }));
  entries.sort((left, right) => compareBytes(left.bytes, right.bytes));
  const result: Record<string, string> = {};
  for (const { key, value } of entries) result[key] = value;
  return result;
}

/** Node v24.16.0's: `skipPrototype` compares no prototypes; a throwing getter propagates. */
export function isDeepStrictEqual(val1: unknown, val2: unknown, skipPrototype?: unknown): boolean {
  return nodeIsDeepStrictEqual(val1, val2, skipPrototype);
}

const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom');

export function promisify<T extends (...a: unknown[]) => unknown>(
  fn: T,
): (...args: unknown[]) => Promise<unknown> {
  if (typeof fn !== 'function') throw invalidArgType('original', 'function', fn);
  const custom = Reflect.get(fn, PROMISIFY_CUSTOM);
  if (custom) {
    if (typeof custom !== 'function') {
      throw invalidArgType('util.promisify.custom', 'function', custom);
    }
    Object.defineProperty(custom, PROMISIFY_CUSTOM, {
      configurable: true,
      value: custom,
    });
    return custom as (...args: unknown[]) => Promise<unknown>;
  }

  const names = Reflect.get(fn, kCustomPromisifyArgs) as readonly string[] | undefined;
  const promisified = (...args: unknown[]): Promise<unknown> =>
    new Promise((resolve, reject) => {
      (fn as unknown as (...a: unknown[]) => void)(
        ...args,
        (err: unknown, ...values: unknown[]) => {
          if (err) return reject(err);
          if (names === undefined || values.length <= 1) return resolve(values[0]);
          const named: Record<string, unknown> = {};
          for (let i = 0; i < names.length; i++) named[names[i] as string] = values[i];
          resolve(named);
        },
      );
    });
  Object.defineProperties(promisified, {
    name: { configurable: true, value: (fn as { readonly name?: string }).name ?? '' },
    length: { configurable: true, value: fn.length },
    [PROMISIFY_CUSTOM]: { configurable: true, value: promisified },
  });
  return promisified;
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

const notFunction = (name: string, value: unknown): TypeError =>
  withCode(new TypeError(invalidArgTypeMessage(name, 'function', value)), 'ERR_INVALID_ARG_TYPE');

export function callbackify<T extends (...a: unknown[]) => Promise<unknown>>(
  fn: T,
): (...args: unknown[]) => void {
  if (typeof fn !== 'function') throw notFunction('original', fn);
  return (...args: unknown[]) => {
    const cb = args.pop() as (err: unknown, value?: unknown) => void;
    if (typeof cb !== 'function') throw notFunction('last argument', cb);
    // Node calls back on a tick.
    fn(...args).then(
      (v) => admitTick(() => runNodeCallback(cb, null, v)),
      (e) => admitTick(() => runNodeCallback(cb, e || falsyRejection(e))),
    );
  };
}

export function deprecate<T extends (...a: unknown[]) => unknown>(fn: T, msg: string): T {
  let warned = false;
  return ((...args: unknown[]) => {
    if (!warned) {
      warned = true;
      console.warn(`DeprecationWarning: ${msg}`);
    }
    return (fn as unknown as (...a: unknown[]) => unknown)(...args);
  }) as T;
}

export function inherits(ctor: unknown, superCtor: unknown): void {
  if (typeof ctor !== 'function' || typeof superCtor !== 'function') {
    throw new TypeError('util.inherits expects constructors');
  }
  const child = ctor as { prototype: object; super_?: unknown };
  const parent = superCtor as { prototype: object };
  child.super_ = superCtor;
  Object.setPrototypeOf(child.prototype, parent.prototype);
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

const parseArgs = createParseArgs(
  () => (publicNodeProcess() as { argv: unknown }).argv,
  runningEvalSource,
);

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
