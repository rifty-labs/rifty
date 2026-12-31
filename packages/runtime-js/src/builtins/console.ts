/**
 * Node-compatible `node:console`.
 *
 * Pure-JS re-implementation of Node's `Console` class. There is no native
 * binding behind `node:console` — it is a JS class over two writable streams
 * (`lib/internal/console/constructor.js`) — so we mirror the observable
 * contract (printf formatting, `table` box-drawing, group indentation, the
 * counter/timer maps) rather than stub it (CLAUDE.md "no silent stubs").
 *
 * Surface implemented:
 *  - `new Console(stdout[, stderr])` / `new Console({ stdout, stderr,
 *    inspectOptions, colorMode, groupIndentation, ignoreErrors })`.
 *  - Colours as Node's `kGetInspectOptions`: `colorMode` `'auto'` decides per
 *    stream (`shouldColorize`), `true`/`false` force; `inspectOptions` (an
 *    object or a per-stream Map) gets the decided `colors` if it has none.
 *  - `log` / `info` / `debug` / `dir` → stdout; `warn` / `error` / `trace` →
 *    stderr. `log`-family apply `util.formatWithOptions` printf semantics.
 *  - `assert(value, ...message)` — `warn`s `Assertion failed[: message]`
 *    when `value` is falsy (no throw — Node's never throws).
 *  - `group` / `groupCollapsed` / `groupEnd` — indent tracking, configurable
 *    `groupIndentation` (default 2 spaces).
 *  - `count` / `countReset` — per-label monotonic counter, `label: n` to stdout.
 *  - `time` / `timeEnd` / `timeLog` — per-label timers using the realm clock.
 *  - `table(data[, columns])` — Node's `table` and `lib/internal/cli_table.js`.
 *  - `clear` — no-op (`backlog/terminal/console-auto-colour`: Node clears a TTY).
 *
 * The module-level export is Node-shaped: a default `Console` instance (routed
 * at `process.stdout` / `process.stderr`) augmented with the `Console`
 * constructor as a property, so both `require('node:console').log` and
 * `const { Console } = require('node:console')` work.
 */
import { primordials } from '@riftydev/io';
import { getStringWidth } from '@riftydev/io/internal';
import { invalidArgType, invalidArgValue, outOfRange } from '../internal/node-received.ts';
import { withCode } from '../internal/primordial-error.ts';
import { inspect } from '../repl/inspect.ts';
import { publicNodeProcess } from './process-public.ts';
import { shouldColorize } from './tty-colors.ts';
import { isMap, isSet, isTypedArray } from './util-types.ts';
import { formatWithOptions } from './util.ts';

const {
  ArrayIsArray,
  ArrayPrototypeUnshift,
  ErrorCaptureStackTrace,
  FunctionPrototypeBind,
  MapPrototypeGet,
  MapPrototypeValues,
  ObjectAssign,
  ObjectDefineProperty,
  ObjectKeys,
  ObjectPrototypeHasOwnProperty,
  SafeMap,
} = primordials as unknown as {
  ArrayIsArray(value: unknown): boolean;
  ObjectDefineProperty(target: object, key: PropertyKey, descriptor: object): object;
  ObjectKeys(value: object): string[];
  ObjectAssign(target: object, source: object): object;
  FunctionPrototypeBind(method: unknown, receiver: object): object;
  ObjectPrototypeHasOwnProperty(value: unknown, key: PropertyKey): boolean;
  ArrayPrototypeUnshift(list: unknown[], value: unknown): number;
  MapPrototypeGet<V>(map: Map<unknown, V>, key: unknown): V | undefined;
  MapPrototypeValues<V>(map: Map<unknown, V>): Iterable<V>;
  ErrorCaptureStackTrace(target: object, above: unknown): void;
  SafeMap: new <K, V>(entries?: readonly (readonly [K, V])[]) => Map<K, V>;
};
const { ReflectApply } = primordials;

/** A writable-stream-shaped sink: anything exposing `write(chunk)`. */
interface WritableLike {
  write(chunk: string): unknown;
}

type StreamName = 'stdout' | 'stderr';
type InspectOptions = Record<string, unknown>;

/** A console's two streams: the one it decides colours by, and how a line reaches it. */
interface ConsoleStreams {
  stream(name: StreamName): unknown;
  write(name: StreamName, text: string): unknown;
}

// Node's shared `kColorInspectOptions` / `kNoColorInspectOptions`.
const COLOR_OPTIONS: InspectOptions = { colors: true };
const NO_COLOR_OPTIONS: InspectOptions = {};

/**
 * Node's `kGetInspectOptions`: the one colour decision for a console stream. `'auto'` asks
 * `shouldColorize(stream)`; the stream's own options get that value as `colors` when they have
 * none (kept from then on, as Node's).
 */
function inspectOptionsFor(
  colorMode: unknown,
  optionsMap: Map<unknown, InspectOptions> | undefined,
  stream: unknown,
): InspectOptions {
  const color = colorMode === 'auto' ? shouldColorize(stream) : colorMode;
  const options = optionsMap === undefined ? undefined : MapPrototypeGet(optionsMap, stream);
  if (options) {
    if (options.colors === undefined) options.colors = color;
    return options;
  }
  return color ? COLOR_OPTIONS : NO_COLOR_OPTIONS;
}

/** `node -p`: the global console's stdout decision (`'auto'`, no `inspectOptions`). */
export function autoInspectOptions(stream: unknown): InspectOptions {
  return inspectOptionsFor('auto', undefined, stream);
}

function consoleWritableStream(name: StreamName): TypeError {
  return withCode(
    new TypeError(`Console expects a writable stream instance for ${name}`),
    'ERR_CONSOLE_WRITABLE_STREAM',
  );
}

/** Node's `lib/internal/cli_table.js`: `columns[i]` are the cells under `head[i]`, a missing one empty. */
function renderTable(head: readonly string[], columns: readonly (readonly string[])[]): string {
  let rows = 0;
  for (const column of columns) rows = Math.max(rows, column.length);
  const widths = head.map((title, i) => {
    let width = getStringWidth(title);
    for (let r = 0; r < rows; r++) width = Math.max(width, getStringWidth(columns[i]?.[r] ?? ''));
    return width;
  });
  const row = (cell: (i: number) => string): string =>
    `│ ${widths.map((w, i) => cell(i) + ' '.repeat(w - getStringWidth(cell(i)))).join(' │ ')} │\n`;
  const divider = (left: string, middle: string, right: string): string =>
    left + widths.map((w) => '─'.repeat(w + 2)).join(middle) + right;
  let out = `${divider('┌', '┬', '┐')}\n${row((i) => head[i] as string)}${divider('├', '┼', '┤')}\n`;
  for (let r = 0; r < rows; r++) out += row((i) => columns[i]?.[r] ?? '');
  return out + divider('└', '┴', '┘');
}

/** Node's `isArray` of `table`: a typed array and a Buffer too. */
const isList = (value: unknown): boolean => ArrayIsArray(value) || isTypedArray(value);

const MAX_GROUP_INDENTATION = 1000;

/** What Node keeps in the `_stdout`, `_times`, `kCounts`, … properties of a console. */
interface ConsoleState {
  readonly streams: ConsoleStreams;
  /** What a program put in place of `_stdout` or `_stderr`. */
  readonly replaced: Partial<Record<StreamName, WritableLike>>;
  readonly colorMode: unknown;
  readonly inspectOptions: Map<unknown, InspectOptions> | undefined;
  readonly groupIndentation: number;
  indent: string;
  readonly counts: Map<string, number>;
  readonly times: Map<string, Hrtime>;
}
const kState = Symbol('kState');

function hide(target: object, key: symbol, value: unknown, writable = true): void {
  ObjectDefineProperty(target, key, {
    __proto__: null,
    configurable: true,
    value,
    writable,
  } as object);
}

/** Node's mark, read by `instanceof Console`: through a prototype or a Proxy too. */
export const kIsConsole = Symbol('kIsConsole');
export function markConsole(target: object): void {
  hide(target, kIsConsole, true);
}

function consoleStreams(stdout: WritableLike, stderr: WritableLike): ConsoleStreams {
  const streams = { stdout, stderr };
  return { stream: (name) => streams[name], write: (name, text) => streams[name].write(text) };
}

/** Node's `kBindStreamsLazy`: `_stdout` or `_stderr`. */
function bindStream(
  target: object,
  name: StreamName,
  streams: ConsoleStreams,
  replaced: ConsoleState['replaced'],
): void {
  ObjectDefineProperty(target, `_${name}`, {
    __proto__: null,
    configurable: true,
    get: () => replaced[name] ?? streams.stream(name),
    // Its own put back: its lines take their way again.
    set: (stream: WritableLike) => {
      replaced[name] = stream === streams.stream(name) ? undefined : stream;
    },
  } as object);
}

/** Node's `kBindProperties`. */
function bindState(
  target: object,
  streams: ConsoleStreams,
  colorMode: unknown = 'auto',
  inspectOptions?: Map<unknown, InspectOptions>,
  groupIndentation = 2,
): void {
  const replaced = { __proto__: null } as ConsoleState['replaced'];
  bindStream(target, 'stdout', streams, replaced);
  bindStream(target, 'stderr', streams, replaced);
  hide(target, kState, {
    streams,
    replaced,
    colorMode,
    inspectOptions,
    groupIndentation,
    indent: '',
    counts: new SafeMap<string, number>(),
    times: new SafeMap<string, Hrtime>(),
  } satisfies ConsoleState);
  markConsole(target);
  hide(target, Symbol.toStringTag, 'console', false);
}

function bindMethod(target: object, key: string, method: unknown): void {
  const methods = target as Record<string, object>;
  methods[key] = FunctionPrototypeBind(method, target);
  ObjectDefineProperty(methods[key], 'name', { __proto__: null, value: key } as object);
}

function optionsOf(console: Console, name: StreamName): InspectOptions {
  const { colorMode, inspectOptions, streams, replaced } = console[kState];
  return inspectOptionsFor(colorMode, inspectOptions, replaced[name] ?? streams.stream(name));
}

/** Node's `kFormatForStdout` / `kFormatForStderr`: one string as is, else formatted. */
function format(console: Console, name: StreamName, args: readonly unknown[]): string {
  if (args.length === 1 && typeof args[0] === 'string') return args[0];
  // No spread: it reads the guest-replaceable array iterator (Node's console reads none).
  const list: unknown[] = [optionsOf(console, name)];
  for (let i = 0; i < args.length; i++) list[i + 1] = args[i];
  return ReflectApply(formatWithOptions, undefined, list) as string;
}

/** Node's `kWriteToConsole`: the group indent on every line, then a newline. */
function write(console: Console, name: StreamName, text: string): void {
  const { indent, streams, replaced } = console[kState];
  const line = `${indent ? indent + text.replaceAll('\n', `\n${indent}`) : text}\n`;
  const own = replaced[name];
  if (own === undefined) streams.write(name, line);
  else writeToConsole(own, line);
}

function logTime(console: Console, name: string, caller: string, data: readonly unknown[]): void {
  const start = console[kState].times.get(name);
  if (start === undefined) {
    warn(`No such label '${name}' for ${caller}`);
    return;
  }
  const passed = hrtime(start);
  const list: unknown[] = ['%s: %s', name, formatTime(passed[0] * 1000 + passed[1] / 1e6)];
  for (let i = 0; i < data.length; i++) list[i + 3] = data[i];
  ReflectApply(console.log, console, list);
}

/** Node's order: `Object.keys` of a console shows it. */
interface ConsoleMethods {
  log(...args: unknown[]): void;
  info(...args: unknown[]): void;
  debug(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  dir(value: unknown, options?: unknown): void;
  time(label?: unknown): void;
  timeEnd(label?: unknown): void;
  timeLog(label?: unknown, ...data: unknown[]): void;
  trace(...args: unknown[]): void;
  assert(value?: unknown, ...message: unknown[]): void;
  clear(): void;
  count(label?: unknown): void;
  countReset(label?: unknown): void;
  group(...label: unknown[]): void;
  groupEnd(): void;
  table(data: unknown, properties?: unknown): unknown;
  dirxml(...args: unknown[]): void;
  groupCollapsed(...label: unknown[]): void;
}

export interface Console extends ConsoleMethods {
  readonly [kState]: ConsoleState;
}

const consoleMethods = {
  log(...args) {
    write(this, 'stdout', format(this, 'stdout', args));
  },

  info(...args) {
    write(this, 'stdout', format(this, 'stdout', args));
  },

  debug(...args) {
    write(this, 'stdout', format(this, 'stdout', args));
  },

  warn(...args) {
    write(this, 'stderr', format(this, 'stderr', args));
  },

  error(...args) {
    write(this, 'stderr', format(this, 'stderr', args));
  },

  dir(value: unknown, options?: unknown) {
    write(
      this,
      'stdout',
      inspect(value, {
        customInspect: false,
        ...optionsOf(this, 'stdout'),
        ...(options as InspectOptions | undefined),
      }),
    );
  },

  time(label: unknown = 'default') {
    const name = timerLabel(label);
    if (this[kState].times.has(name)) warn(`Label '${name}' already exists for console.time()`);
    else this[kState].times.set(name, hrtime());
  },

  timeEnd(label: unknown = 'default') {
    const name = timerLabel(label);
    logTime(this, name, 'console.timeEnd()', []);
    this[kState].times.delete(name);
  },

  timeLog(label: unknown = 'default', ...data: unknown[]) {
    logTime(this, timerLabel(label), 'console.timeLog()', data);
  },

  trace(...args) {
    const err = { name: 'Trace', message: format(this, 'stderr', args) } as Error;
    // Its own reference: `this.trace` is a bound one, or the program's.
    ErrorCaptureStackTrace(err, consoleMethods.trace);
    this.error(err.stack);
  },

  assert(value: unknown, ...message: unknown[]) {
    if (value) return;
    if (message.length > 0 && typeof message[0] === 'string') {
      message[0] = `Assertion failed: ${message[0]}`;
    } else {
      ArrayPrototypeUnshift(message, 'Assertion failed');
    }
    ReflectApply(this.warn, this, message);
  },

  clear() {
    // Backing streams are not TTYs, so — like Node — nothing to clear.
  },

  count(label: unknown = 'default') {
    const name = `${label}`;
    const next = (this[kState].counts.get(name) ?? 0) + 1;
    this[kState].counts.set(name, next);
    this.log(`${name}: ${next}`);
  },

  countReset(label: unknown = 'default') {
    // Node looks up the label as given: a number's counter is not found.
    if (!this[kState].counts.delete(label as string)) warn(`Count for '${label}' does not exist`);
  },

  group(...label: unknown[]) {
    if (label.length > 0) ReflectApply(this.log, this, label);
    this[kState].indent += ' '.repeat(this[kState].groupIndentation);
  },

  groupEnd() {
    const next = this[kState].indent.length - this[kState].groupIndentation;
    this[kState].indent = this[kState].indent.slice(0, Math.max(0, next));
  },

  // Node v24.16.0 `lib/internal/console/constructor.js` `table`. A Map or Set iterator's entries JS
  // cannot read without using them up: an empty table (compat process.md `console`).
  table(data: unknown, properties?: unknown) {
    if (properties !== undefined && !ArrayIsArray(properties)) {
      throw invalidArgType('"properties" argument', 'an instance of Array', properties);
    }
    if (data === null || typeof data !== 'object') return this.log(data);
    const cell = (value: unknown): string => {
      const wide =
        value !== null &&
        typeof value === 'object' &&
        !isList(value) &&
        ObjectKeys(value).length > 2;
      return inspect(value, {
        depth: wide ? -1 : 0,
        maxArrayLength: 3,
        breakLength: Number.POSITIVE_INFINITY,
        ...optionsOf(this, 'stdout'),
      });
    };
    const final = (head: readonly string[], columns: readonly (readonly string[])[]): void =>
      this.log(renderTable(head, columns));

    if (isMap(data) || isSet(data)) {
      const at: string[] = [];
      const keys: string[] = [];
      const values: string[] = [];
      const pairs = isMap(data);
      for (const item of data) {
        // Node reads both before a hook of either runs.
        const { 0: key, 1: value } = pairs ? (item as [unknown, unknown]) : [undefined, item];
        if (pairs) keys[keys.length] = cell(key);
        values[values.length] = cell(value);
        at[at.length] = cell(at.length);
      }
      return pairs
        ? final(['(iteration index)', 'Key', 'Values'], [at, keys, values])
        : final(['(iteration index)', 'Values'], [at, values]);
    }

    const keysOf = properties as readonly PropertyKey[] | undefined;
    const map = { __proto__: null } as unknown as Record<PropertyKey, string[]>;
    let hasPrimitives = false;
    const primitives: string[] = [];
    const index = ObjectKeys(data);
    for (let i = 0; i < index.length; i++) {
      const item = (data as Record<string, unknown>)[index[i] as string];
      const primitive = item === null || (typeof item !== 'function' && typeof item !== 'object');
      if (keysOf === undefined && primitive) {
        hasPrimitives = true;
        primitives[i] = cell(item);
      } else {
        for (const key of keysOf ?? ObjectKeys(item as object)) {
          map[key] ??= [];
          (map[key] as string[])[i] =
            (primitive && keysOf) || !ObjectPrototypeHasOwnProperty(item, key)
              ? ''
              : cell((item as Record<PropertyKey, unknown>)[key]);
        }
      }
    }
    const head = ['(index)', ...ObjectKeys(map)];
    const columns = [index, ...ObjectKeys(map).map((key) => map[key] as string[])];
    if (hasPrimitives) {
      head.push('Values');
      columns.push(primitives);
    }
    return final(head, columns);
  },
} as ConsoleMethods & ThisType<Console>;
consoleMethods.dirxml = consoleMethods.log;
consoleMethods.groupCollapsed = consoleMethods.group;

interface ConsoleConstructor {
  new (options?: unknown, stderr?: unknown): Console;
  (options?: unknown, stderr?: unknown): Console;
  readonly prototype: Console;
}

/**
 * Node v24.16.0 `lib/internal/console/constructor.js` `Console` (MIT): the methods stand on the
 * prototype, and each console binds those it finds on itself, so a subclass's own win.
 */
export const Console = function (this: Console, options?: unknown, ...rest: unknown[]) {
  if (new.target === undefined) return new Console(options, rest[0]);
  let optionsMap: Map<unknown, InspectOptions> | undefined;
  const opts = (
    !options || typeof (options as Partial<WritableLike>).write === 'function'
      ? { stdout: options, stderr: rest[0] }
      : options
  ) as Record<string, unknown>;
  const { stdout, stderr = stdout, colorMode = 'auto', inspectOptions, groupIndentation } = opts;
  const out = stdout as Partial<WritableLike> | null | undefined;
  const err = stderr as Partial<WritableLike> | null | undefined;
  if (!out || typeof out.write !== 'function') throw consoleWritableStream('stdout');
  if (!err || typeof err.write !== 'function') throw consoleWritableStream('stderr');
  if (colorMode !== 'auto' && colorMode !== true && colorMode !== false) {
    throw invalidArgValue('colorMode', colorMode, "must be one of: 'auto', true, false");
  }
  if (groupIndentation !== undefined) {
    if (typeof groupIndentation !== 'number')
      throw invalidArgType('"groupIndentation" argument', 'of type number', groupIndentation);
    const whole = Number.isInteger(groupIndentation);
    if (!whole || groupIndentation < 0 || groupIndentation > MAX_GROUP_INDENTATION)
      throw outOfRange(
        'groupIndentation',
        whole ? `>= 0 && <= ${MAX_GROUP_INDENTATION}` : 'an integer',
        groupIndentation,
      );
  }
  if (inspectOptions !== undefined) {
    if (
      inspectOptions === null ||
      typeof inspectOptions !== 'object' ||
      ArrayIsArray(inspectOptions)
    ) {
      throw invalidArgType('"options.inspectOptions" property', 'of type object', inspectOptions);
    }
    const map = (
      isMap(inspectOptions)
        ? inspectOptions
        : new SafeMap([
            [stdout, inspectOptions],
            [stderr, inspectOptions],
          ])
    ) as Map<unknown, InspectOptions>;
    for (const each of MapPrototypeValues(map)) {
      if (each.colors !== undefined && opts.colorMode !== undefined) {
        throw withCode(
          new TypeError(
            'Option "options.inspectOptions.color" cannot be used in combination with option "colorMode"',
          ),
          'ERR_INCOMPATIBLE_OPTION_PAIR',
        );
      }
    }
    optionsMap = map;
  }
  const keys = ObjectKeys(Console.prototype);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as string;
    bindMethod(this, key, (this as unknown as Record<string, unknown>)[key]);
  }
  const streams = consoleStreams(out as WritableLike, err as WritableLike);
  bindState(this, streams, colorMode, optionsMap, groupIndentation);
} as unknown as ConsoleConstructor;
ObjectDefineProperty(Console, 'name', { __proto__: null, value: 'Console' } as object);
ObjectDefineProperty(Console, Symbol.hasInstance, {
  __proto__: null,
  value: (value: Record<symbol, unknown>) => value[kIsConsole],
} as object);
ObjectAssign(Console.prototype, consoleMethods);

/**
 * A console over streams no constructor argument names: as Node's global one
 * (`lib/internal/console/global.js`), a plain object that got the methods.
 */
function consoleOver(streams: ConsoleStreams): Console {
  const created = { __proto__: {} } as unknown as Console;
  // Not of `Console.prototype`: a program run earlier in this realm may have changed it.
  const keys = ObjectKeys(consoleMethods) as (keyof ConsoleMethods)[];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as keyof ConsoleMethods;
    bindMethod(created, key, consoleMethods[key]);
  }
  bindState(created, streams);
  return created;
}

/** Node reads a timer's label twice: first for its trace event's name. */
function timerLabel(label: unknown): string {
  void `${label}`;
  return `${label}`;
}

const warn = (message: string): void => {
  (publicNodeProcess() as { emitWarning(message: string): void }).emitWarning(message);
};

type Hrtime = [seconds: number, nanoseconds: number];
/** For `time`/`timeEnd`: Node asks the program's `process.hrtime`, a fake one too. */
function hrtime(start?: Hrtime): Hrtime {
  const process = publicNodeProcess() as { hrtime(start?: Hrtime): Hrtime };
  return start ? process.hrtime(start) : process.hrtime();
}

/** Node's `formatTime` (`lib/internal/util/debuglog.js`). */
function formatTime(total: number): string {
  if (total < 1000) return `${Number(total.toFixed(3))}ms`;
  if (total < 60_000) return `${(total / 1000).toFixed(3)}s`;
  const pad = (value: number | string): string => `${value}`.padStart(2, '0');
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const [seconds, ms] = ((total % 60_000) / 1000).toFixed(3).split('.') as [string, string];
  const start = hours === 0 ? minutes : `${hours}:${pad(minutes)}`;
  return `${start}:${pad(seconds)}.${ms} (${hours === 0 ? '' : 'h:m'}m:ss.mmm)`;
}

/**
 * Default module-level `Console`, routed at `process.stdout` / `process.stderr`.
 * `process.stdout.write` forwards to the realm's global `console.log` (see
 * `builtins/process.ts`), preserving existing stdout/stderr wiring.
 */
// Same-realm children share this module, but each process owns its lazy console sinks.
// `SafeWeakMap`s: a guest's `WeakMap.prototype.get = …` loses no log (Node's console reads none).
const defaultStreams = new primordials.SafeWeakMap<
  object,
  Partial<Record<'stdout' | 'stderr', WritableLike>>
>();
/** The process's stream, read once per process (Node's `kBindStreamsLazy`). */
function defaultStream(stream: StreamName): WritableLike {
  const process = publicNodeProcess() as { stdout: WritableLike; stderr: WritableLike };
  let streams = defaultStreams.get(process);
  if (!streams) {
    streams = {};
    defaultStreams.set(process, streams);
  }
  streams[stream] ??= process[stream];
  return streams[stream];
}

interface CoreWritable {
  readonly _writableState: { readonly errorEmitted: boolean };
  write(chunk: string, cb: WriteErrorHandler): unknown;
  listenerCount(name: 'error'): number;
  once(name: 'error', listener: () => void): unknown;
  removeListener(name: 'error', listener: () => void): unknown;
}
const noop = (): void => {};
type WriteErrorHandler = (err: Error | null | undefined) => void;
/** One per stream, as Node's per console: the core batches the after-write ticks of one callback. */
const errorHandlers = new primordials.SafeWeakMap<CoreWritable, WriteErrorHandler>();
function errorHandlerOf(stream: CoreWritable): WriteErrorHandler {
  let handler = errorHandlers.get(stream);
  if (handler === undefined) {
    handler = (err) => {
      if (
        err !== null &&
        !stream._writableState.errorEmitted &&
        stream.listenerCount('error') === 0
      )
        stream.once('error', noop);
    };
    errorHandlers.set(stream, handler);
  }
  return handler;
}
/**
 * Node's console write to a core stream (`kWriteToConsole`, `ignoreErrors` its default): a write's error,
 * thrown or emitted, is swallowed (`end()` then `console.log`: no uncaught `'error'`). A process stream that
 * is not a core one (browser hosts): its `write`.
 */
function writeToConsole(stream: WritableLike, text: string): unknown {
  const state = (stream as Partial<CoreWritable>)._writableState;
  if (typeof state !== 'object' || state === null) return stream.write(text);
  const core = stream as unknown as CoreWritable;
  try {
    if (core.listenerCount('error') === 0) core.once('error', noop);
    core.write(text, errorHandlerOf(core));
  } catch (error) {
    // Node's `isStackOverflowError`: the one it rethrows.
    if (error instanceof RangeError && error.message === 'Maximum call stack size exceeded')
      throw error;
  } finally {
    core.removeListener('error', noop);
  }
  return undefined;
}
const defaultConsole = consoleOver({
  stream: defaultStream,
  write: (name, text) => writeToConsole(defaultStream(name), text),
});

/** The global console of a child process in this realm, over the child's streams. */
export function childConsole(stdout: WritableLike, stderr: WritableLike): Console {
  return consoleOver(consoleStreams(stdout, stderr));
}

/** Where the program's global console puts a line (`repl/console.ts` `installConsole`). */
export interface ConsoleSink {
  stdout(chunk: string): void;
  stderr(chunk: string): void;
}

/**
 * Node's global console (`internal/console/global`, `colorMode: 'auto'`) for a host that carries
 * its lines: written through `sink`, colours decided by the process's stream it first read.
 */
export function globalConsole(sink: ConsoleSink): Console {
  // Node's `kBindStreamsLazy`, per console (a reused realm's next process reads its own): a stream
  // is read at its first line, one string included, and kept.
  const bound = { __proto__: null } as Partial<Record<StreamName, unknown>>;
  const stream = (name: StreamName): unknown => {
    bound[name] ??= (publicNodeProcess() as Record<StreamName, unknown>)[name];
    return bound[name];
  };
  return consoleOver({
    stream,
    write: (name, text) => {
      stream(name);
      sink[name](text);
    },
  });
}

// Node's module export is the default instance augmented with the `Console`
// constructor as a property.
const consoleModule = defaultConsole as Console & { Console: ConsoleConstructor };
consoleModule.Console = Console;

export default consoleModule;
