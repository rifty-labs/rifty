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
 *  - `table(data[, columns])` — box-drawing table with an `(index)` column, a
 *    `Values` column for primitive rows, the union of own keys across object
 *    rows, left-aligned cells, and fall-back to `log` for non-tabular input.
 *    Matches Node v24's `lib/internal/cli_table.js` byte-for-byte (ASCII).
 *  - `clear` — no-op (`backlog/terminal/console-auto-colour`: Node clears a TTY).
 *
 * The module-level export is Node-shaped: a default `Console` instance (routed
 * at `process.stdout` / `process.stderr`) augmented with the `Console`
 * constructor as a property, so both `require('node:console').log` and
 * `const { Console } = require('node:console')` work.
 */
import { primordials } from '@riftydev/io';
import { invalidArgType, invalidArgValue } from '../internal/node-received.ts';
import { withCode } from '../internal/primordial-error.ts';
import { inspect } from '../repl/inspect.ts';
import { publicNodeProcess } from './process-public.ts';
import { shouldColorize } from './tty-colors.ts';
import { isMap } from './util-types.ts';
import { formatWithOptions, stripVTControlCharacters } from './util.ts';

const { ArrayIsArray, ArrayPrototypeUnshift, MapPrototypeGet, MapPrototypeValues, SafeMap } =
  primordials as unknown as {
    ArrayIsArray(value: unknown): boolean;
    ArrayPrototypeUnshift(list: unknown[], value: unknown): number;
    MapPrototypeGet<V>(map: Map<unknown, V>, key: unknown): V | undefined;
    MapPrototypeValues<V>(map: Map<unknown, V>): Iterable<V>;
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

/** Node's `getStringWidth` for the ASCII and SGR cells rifty renders: escapes take no column. */
const width = (text: string): number => stripVTControlCharacters(text).length;

/**
 * Re-implements Node's `lib/internal/cli_table.js`. Each column carries a header
 * plus already-stringified cells aligned by row index (missing cells empty).
 * Box-drawing table, left-aligned cells wrapped in one leading and one trailing space.
 */
function renderTable(columns: readonly TableColumn[]): string {
  const rows = columns.length === 0 ? 0 : Math.max(...columns.map((c) => c.cells.length));
  const widths = columns.map((col) => {
    let w = width(col.header);
    for (const cell of col.cells) if (width(cell) > w) w = width(cell);
    return w;
  });

  const HORIZ = '─';
  const pad = (s: string, w: number): string => ` ${s}${' '.repeat(w - width(s))} `;
  const line = (left: string, mid: string, right: string): string =>
    left + widths.map((w) => HORIZ.repeat(w + 2)).join(mid) + right;

  let out = `${line('┌', '┬', '┐')}\n`;
  out += `│${columns.map((col, i) => pad(col.header, widths[i] as number)).join('│')}│\n`;
  out += `${line('├', '┼', '┤')}\n`;
  for (let r = 0; r < rows; r++) {
    out += `│${columns.map((col, i) => pad(col.cells[r] ?? '', widths[i] as number)).join('│')}│\n`;
  }
  out += line('└', '┴', '┘');
  return out;
}

/** One rendered table column: a header plus already-stringified row cells. */
interface TableColumn {
  header: string;
  cells: string[];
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
      return created;
    };
  }

  // Node's reads and checks, in its order (`lib/internal/console/constructor.js`).
  constructor(options?: unknown, stderrArg?: unknown) {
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

  trace = (...args: unknown[]): void => {
    const message = this.#format('stderr', args);
    const stack = new Error('Trace').stack ?? '';
    const tail = stack.slice(stack.indexOf('\n') + 1);
    this.error(`Trace${message ? `: ${message}` : ''}\n${tail}`);
  };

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

  count = (label = 'default'): void => {
    const next = (this.#counts.get(label) ?? 0) + 1;
    this.#counts.set(label, next);
    this.log(`${label}: ${next}`);
  };

  countReset = (label = 'default'): void => {
    this.#counts.delete(label);
  };

  time = (label = 'default'): void => {
    if (this.#times.has(label)) {
      this.#write('stderr', `Warning: Label '${label}' already exists for console.time()`);
      return;
    }
    this.#times.set(label, performanceNow());
  };

  timeEnd = (label = 'default'): void => {
    const start = this.#times.get(label);
    if (start === undefined) {
      this.#write('stderr', `Warning: No such label '${label}' for console.timeEnd()`);
      return;
    }
    this.#times.delete(label);
    this.log('%s: %s', label, formatDuration(performanceNow() - start));
  };

  timeLog = (label = 'default', ...data: unknown[]): void => {
    const start = this.#times.get(label);
    if (start === undefined) {
      this.#write('stderr', `Warning: No such label '${label}' for console.timeLog()`);
      return;
    }
    const list: unknown[] = ['%s: %s', label, formatDuration(performanceNow() - start)];
    for (let i = 0; i < data.length; i++) list[i + 3] = data[i];
    ReflectApply(this.log, this, list);
  };

  clear = (): void => {
    // Backing streams are not TTYs, so — like Node — nothing to clear.
  };

  table = (data: unknown, columns?: readonly string[]): void => {
    // Non-tabular (primitive/null) input falls back to `log`, matching Node.
    if (data === null || typeof data !== 'object') {
      this.log(data);
      return;
    }

    const INDEX_HEADER = '(index)';
    const VALUES_HEADER = 'Values';
    // Node's `_inspect`: each cell through inspect with stdout's options (colours included).
    const cell = (value: unknown): string => inspect(value, { ...this.#options('stdout') });

    const entries: Array<[string, unknown]> = Array.isArray(data)
      ? (data as unknown[]).map((v, i) => [String(i), v])
      : Object.entries(data as Record<string, unknown>);

    // Union of inner-object keys (first-seen order); a primitive row needs the
    // `Values` column.
    const innerKeys: string[] = [];
    const seen = new Set<string>();
    let hasPrimitiveRow = false;
    for (const [, value] of entries) {
      if (value !== null && typeof value === 'object') {
        for (const k of Object.keys(value as Record<string, unknown>)) {
          if (!seen.has(k)) {
            seen.add(k);
            innerKeys.push(k);
          }
        }
      } else {
        hasPrimitiveRow = true;
      }
    }

    const dataKeys = columns ? [...columns] : innerKeys;

    // Column 0 = indices; middle = per-key cells; last (optional) = primitive
    // values. Cells filled per row so columns stay aligned (absent key → empty).
    const indexCol: TableColumn = { header: INDEX_HEADER, cells: [] };
    const keyCols: TableColumn[] = dataKeys.map((k) => ({ header: k, cells: [] }));
    const valuesCol: TableColumn = { header: VALUES_HEADER, cells: [] };

    for (const [indexKey, value] of entries) {
      indexCol.cells.push(indexKey);
      if (value !== null && typeof value === 'object') {
        const rec = value as Record<string, unknown>;
        dataKeys.forEach((k, i) => {
          keyCols[i]?.cells.push(k in rec ? cell(rec[k]) : '');
        });
        if (hasPrimitiveRow) valuesCol.cells.push('');
      } else {
        for (const col of keyCols) col.cells.push('');
        if (hasPrimitiveRow) valuesCol.cells.push(cell(value));
      }
    }

    const cols: TableColumn[] = [indexCol, ...keyCols];
    if (hasPrimitiveRow) cols.push(valuesCol);

    this.log(renderTable(cols));
  };
}

/** Monotonic millisecond clock for `time`/`timeEnd`. */
function performanceNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** Format a millisecond duration the way Node's `console.timeEnd` does. */
function formatDuration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(3)}s`;
  return `${ms.toFixed(3)}ms`;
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
