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
  MapPrototypeGet,
  MapPrototypeValues,
  ObjectDefineProperty,
  ObjectKeys,
  ObjectPrototypeHasOwnProperty,
  ObjectSetPrototypeOf,
  SafeMap,
} = primordials as unknown as {
  ArrayIsArray(value: unknown): boolean;
  ObjectDefineProperty(target: object, key: PropertyKey, descriptor: object): object;
  ObjectKeys(value: object): string[];
  ObjectSetPrototypeOf(target: object, prototype: object): object;
  ObjectPrototypeHasOwnProperty(value: unknown, key: PropertyKey): boolean;
  ArrayPrototypeUnshift(list: unknown[], value: unknown): number;
  MapPrototypeGet<V>(map: Map<unknown, V>, key: unknown): V | undefined;
  MapPrototypeValues<V>(map: Map<unknown, V>): Iterable<V>;
  ErrorCaptureStackTrace(target: object, above: unknown): void;
  SafeMap: new <K, V>(entries: readonly (readonly [K, V])[]) => Map<K, V>;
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

/** Node's mark, read by `instanceof Console`: through a prototype or a Proxy too. */
export const kIsConsole = Symbol('kIsConsole');
export function markConsole(target: object): void {
  ObjectDefineProperty(target, kIsConsole, {
    __proto__: null,
    configurable: true,
    value: true,
    writable: true,
  } as object);
}

/** Set in `Console`'s static block: a console over streams no constructor argument names. */
let consoleOver: (streams: ConsoleStreams) => Console;

export class Console {
  #streams: ConsoleStreams;
  #colorMode: unknown = 'auto';
  #inspectOptions: Map<unknown, InspectOptions> | undefined;
  #groupIndentation: number;
  #indent = '';
  #counts = new Map<string, number>();
  #times = new Map<string, number>();

  static {
    consoleOver = (streams) => {
      const created = new Console({ write: () => undefined });
      created.#streams = streams;
      // Node's global console is a plain object that got the methods.
      ObjectSetPrototypeOf(created, {});
      return created;
    };
    // A bundler renames a class whose static block names it.
    ObjectDefineProperty(Console, 'name', { __proto__: null, value: 'Console' } as object);
  }

  static [Symbol.hasInstance](value: unknown): boolean {
    return (value as Record<symbol, boolean>)[kIsConsole] as boolean;
  }

  // Node's reads and checks, in its order (`lib/internal/console/constructor.js`).
  constructor(options?: unknown, stderrArg?: unknown) {
    ObjectDefineProperty(this, Symbol.toStringTag, {
      __proto__: null,
      configurable: true,
      value: 'console',
    } as object);
    markConsole(this);
    const opts = (
      !options || typeof (options as Partial<WritableLike>).write === 'function'
        ? { stdout: options, stderr: stderrArg }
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
      this.#inspectOptions = map;
    }
    const streams = { stdout: out as WritableLike, stderr: err as WritableLike };
    this.#streams = {
      stream: (name) => streams[name],
      write: (name, text) => streams[name].write(text),
    };
    this.#colorMode = colorMode;
    this.#groupIndentation = typeof groupIndentation === 'number' ? groupIndentation : 2;
  }

  #options(name: StreamName): InspectOptions {
    return inspectOptionsFor(this.#colorMode, this.#inspectOptions, this.#streams.stream(name));
  }

  /** Node's `kFormatForStdout` / `kFormatForStderr`: one string as is, else formatted. */
  #format(name: StreamName, args: readonly unknown[]): string {
    if (args.length === 1 && typeof args[0] === 'string') return args[0];
    // No spread: it reads the guest-replaceable array iterator (Node's console reads none).
    const list: unknown[] = [this.#options(name)];
    for (let i = 0; i < args.length; i++) list[i + 1] = args[i];
    return ReflectApply(formatWithOptions, undefined, list) as string;
  }

  /** Node's `kWriteToConsole`: the group indent on every line, then a newline. */
  #write(name: StreamName, text: string): void {
    const line = this.#indent ? this.#indent + text.replaceAll('\n', `\n${this.#indent}`) : text;
    this.#streams.write(name, `${line}\n`);
  }

  log = (...args: unknown[]): void => {
    this.#write('stdout', this.#format('stdout', args));
  };

  info = (...args: unknown[]): void => {
    this.#write('stdout', this.#format('stdout', args));
  };

  debug = (...args: unknown[]): void => {
    this.#write('stdout', this.#format('stdout', args));
  };

  dir = (value: unknown, options?: unknown): void => {
    this.#write(
      'stdout',
      inspect(value, {
        customInspect: false,
        ...this.#options('stdout'),
        ...(options as InspectOptions | undefined),
      }),
    );
  };

  // Node's `dirxml` is `log` itself (for non-DOM data).
  dirxml = (...args: unknown[]): void => {
    this.#write('stdout', this.#format('stdout', args));
  };

  warn = (...args: unknown[]): void => {
    this.#write('stderr', this.#format('stderr', args));
  };

  error = (...args: unknown[]): void => {
    this.#write('stderr', this.#format('stderr', args));
  };

  trace = ((): ((...args: unknown[]) => void) => {
    // Its own reference: `installConsole` puts a forwarder at `this.trace`.
    const trace = (...args: unknown[]): void => {
      const err = { name: 'Trace', message: this.#format('stderr', args) } as Error;
      ErrorCaptureStackTrace(err, trace);
      this.error(err.stack);
    };
    return trace;
  })();

  assert = (value: unknown, ...message: unknown[]): void => {
    if (value) return;
    if (message.length > 0 && typeof message[0] === 'string') {
      message[0] = `Assertion failed: ${message[0]}`;
    } else {
      ArrayPrototypeUnshift(message, 'Assertion failed');
    }
    ReflectApply(this.warn, this, message);
  };

  group = (...label: unknown[]): void => {
    if (label.length > 0) ReflectApply(this.log, this, label);
    this.#indent += ' '.repeat(this.#groupIndentation);
  };

  // Node's `groupCollapsed` is `group` itself.
  groupCollapsed = (...label: unknown[]): void => {
    if (label.length > 0) ReflectApply(this.log, this, label);
    this.#indent += ' '.repeat(this.#groupIndentation);
  };

  groupEnd = (): void => {
    const next = this.#indent.length - this.#groupIndentation;
    this.#indent = this.#indent.slice(0, Math.max(0, next));
  };

  count = (label: unknown = 'default'): void => {
    const name = `${label}`;
    const next = (this.#counts.get(name) ?? 0) + 1;
    this.#counts.set(name, next);
    this.log(`${name}: ${next}`);
  };

  countReset = (label: unknown = 'default'): void => {
    // Node looks up the label as given: a number's counter is not found.
    if (!this.#counts.delete(label as string)) warn(`Count for '${label}' does not exist`);
  };

  time = (label: unknown = 'default'): void => {
    const name = timerLabel(label);
    if (this.#times.has(name)) warn(`Label '${name}' already exists for console.time()`);
    else this.#times.set(name, performanceNow());
  };

  timeEnd = (label: unknown = 'default'): void => {
    const name = timerLabel(label);
    this.#logTime(name, 'console.timeEnd()', []);
    this.#times.delete(name);
  };

  timeLog = (label: unknown = 'default', ...data: unknown[]): void => {
    this.#logTime(timerLabel(label), 'console.timeLog()', data);
  };

  #logTime(name: string, caller: string, data: readonly unknown[]): void {
    const start = this.#times.get(name);
    if (start === undefined) {
      warn(`No such label '${name}' for ${caller}`);
      return;
    }
    const list: unknown[] = ['%s: %s', name, formatTime(performanceNow() - start)];
    for (let i = 0; i < data.length; i++) list[i + 3] = data[i];
    ReflectApply(this.log, this, list);
  }

  clear = (): void => {
    // Backing streams are not TTYs, so — like Node — nothing to clear.
  };

  // Node v24.16.0 `lib/internal/console/constructor.js` `table`. A Map or Set iterator's entries JS
  // cannot read without using them up: an empty table (compat process.md `console`).
  table = (data: unknown, properties?: unknown): unknown => {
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
        ...this.#options('stdout'),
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
  };
}

/** Node reads a timer's label twice: first for its trace event's name. */
function timerLabel(label: unknown): string {
  void `${label}`;
  return `${label}`;
}

const warn = (message: string): void => {
  (publicNodeProcess() as { emitWarning(message: string): void }).emitWarning(message);
};

/** Monotonic millisecond clock for `time`/`timeEnd`. */
function performanceNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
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
const consoleModule = defaultConsole as Console & { Console: typeof Console };
consoleModule.Console = Console;

export default consoleModule;
