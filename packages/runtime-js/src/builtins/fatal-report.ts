/**
 * Node v24's fatal report (`src/node_errors.cc` ReportFatalException) without
 * its `<file>:<line>` header: the error as `inspect(error, { customInspect:
 * false })` prints it, the `--trace-uncaught` hint for a primitive, and the
 * `Node.js <version>` trailer. The isolate guest's fatal text, behind its one
 * switch (`installNodeFatalReport()`); the browser hosts print main's
 * (ADR-0445 2026-11-23). The header is V8's message
 * location, which JS cannot read: never printed (compat process.md "Fatal
 * error stderr bytes"; only `-e`'s own `[eval]` decoration carries one).
 *
 * Frames: rifty's own runtime frames are dropped — a frame is kept when its
 * location is guest code (`[eval]`, a file in the guest VFS) or a V8 builtin
 * called from guest code.
 */
import { type SafeMapLike, primordials } from '@riftydev/io';
import { syncMirror } from '@riftydev/vfs/internal';
import { ModuleLoadError } from '../module-loader/errors.ts';
import { inspect } from '../repl/inspect.ts';
import { isMappedSource } from '../source-maps/index.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';

/** Node's `\nNode.js <version>\n` (`extra_info_on_fatal_exception`). */
export const FATAL_TRAILER = `\nNode.js ${NODE_PROCESS_IDENTITY.version}\n`;

const HINT = '(Use `node --trace-uncaught ...` to show where the exception was thrown)';
const FRAME = /^\s+at /u;
const RUNTIME_LOCATION =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|blob:|<isolated-vm>$)|rifty-isolate-guest\.js$/u;
const decorated = new WeakSet<object>();
const reflectApply = Reflect.apply;
const errorToString = Error.prototype.toString;
const objectToString = Object.prototype.toString;
const objectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const objectKeys = Object.keys;
const objectGetOwnPropertySymbols = Object.getOwnPropertySymbols;
const objectGetPrototypeOf = Object.getPrototypeOf;

/** Node `IsExceptionDecorated`: the error's stack already carries its header (`-e`). */
export function markFatalDecorated(error: object): void {
  decorated.add(error);
}

interface FrameLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/** `file:line:col` of a V8 frame line (`at f (loc)`, `at loc`, eval origins excluded). */
function frameLocation(frame: string): FrameLocation | null {
  const body = frame.replace(/^\s+at (?:async )?/u, '');
  // The second form: a named frame whose path has parentheses of its own.
  const inner = (/\(([^()]*)\)$/u.exec(body) ?? / \((.*)\)$/u.exec(body))?.[1] ?? body;
  const m = /^(.*):(\d+):(\d+)$/u.exec(inner);
  if (m === null) return null;
  return { file: m[1] as string, line: Number(m[2]), column: Number(m[3]) };
}

function filePath(file: string): string | null {
  if (file.startsWith('file://')) {
    try {
      return decodeURIComponent(file.slice('file://'.length).replace(/[?#].*$/su, ''));
    } catch {
      return null;
    }
  }
  return file.startsWith('/') ? file : null;
}

let evalSource: string | null = null;
let evalRejection: ((reason: unknown) => unknown) | null = null;

/** The running `-e` source: the report reads `[eval]` frames against it. */
export function setFatalEvalSource(source: string | null): void {
  evalSource = source;
  evalRejection = null;
}

/** Node's `getOptionValue('--eval')`: `''` for a file entry. */
export const runningEvalSource = (): string => evalSource ?? '';

/** The running `-e`'s `[eval]` decoration of a fatal rejection, for one its drain no longer claims. */
export function setFatalEvalRejection(project: (reason: unknown) => unknown): void {
  evalRejection = project;
}

/** A fatal rejection after the running `-e`'s drain (its natural exit's `'exit'` listeners), decorated. */
export function projectFatalEvalRejection(reason: unknown): unknown {
  return evalRejection === null ? reason : evalRejection(reason);
}

type FrameKind = 'user' | 'builtin' | 'runtime';
type MappedPlaces = SafeMapLike<string, boolean>;

function frameKind(frame: string, mapped: MappedPlaces): FrameKind {
  // Code compiled from a string (`eval`, `Function`): guest code.
  if (frame.includes('(eval at ')) return 'user';
  const location = frameLocation(frame);
  if (location === null) {
    // `at JSON.parse (<anonymous>)`, `at async Promise.all (index 0)`, `native`.
    return /\((?:<anonymous>|native|index \d+)\)$/u.test(frame) ? 'builtin' : 'runtime';
  }
  if (location.file === '[eval]') return 'user';
  const path = filePath(location.file);
  const place = path ?? location.file;
  let found = mapped.get(place);
  if (found === undefined) {
    found = isMappedSource(place);
    mapped.set(place, found);
  }
  if (found) return 'user';
  // A location rifty's own code runs from (a served URL, the isolate bundle);
  // any other relative name is guest text (a hand-written `stack`): kept.
  if (path === null) return RUNTIME_LOCATION.test(location.file) ? 'runtime' : 'user';
  try {
    return syncMirror().existsSync(path) ? 'user' : 'runtime';
  } catch {
    return 'runtime';
  }
}

/** Text after a frame's closing `)` (or its bare `file:line:col`), with balanced parens. */
function frameTail(line: string): string {
  // What inspecting adds, after a path with parentheses of its own too.
  const added = /^\s+at .*(?:\)|:\d+:\d+)([\s,{}[\]]*)$/u.exec(line);
  if (added !== null) return added[1] as string;
  let depth = 0;
  for (let i = line.indexOf(' at ') + 4; i < line.length; i += 1) {
    const c = line[i];
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return line.slice(i + 1);
    }
  }
  if (depth !== 0) return '';
  const bare = /^(\s+at (?:async )?\S+:\d+:\d+)(.*)$/u.exec(line);
  return bare?.[2] ?? '';
}

/** The stack with rifty-runtime frames dropped; a builtin frame stays when guest code called it. */
function guestStack(stack: string): { readonly text: string; readonly first: string | null } {
  // Every frame line of the text, a nested error's included (an inspected
  // prop, `[errors]`, an object holding an error).
  // A nested error's last frame may end in a comma before the next property
  // or ` {` before the error's own properties. Keep that suffix even if the frame goes.
  const lines = stack.split('\n');
  const suffixes = lines.map((line) => (FRAME.test(line) ? frameTail(line) : ''));
  for (let i = 0; i < lines.length; i += 1) {
    const suffix = suffixes[i] as string;
    if (suffix !== '') lines[i] = (lines[i] as string).slice(0, -suffix.length);
  }
  // Membership scans the loaded maps. A later report may see different maps.
  const mapped = new primordials.SafeMap<string, boolean>();
  const kinds = lines.map((line) => (FRAME.test(line) ? frameKind(line, mapped) : null));
  const out: string[] = [];
  let first: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string;
    const kind = kinds[i];
    if (kind === null || kind === undefined) {
      out.push(line);
      continue;
    }
    let caller: FrameKind | null | undefined = 'user';
    if (kind === 'builtin') {
      caller = null;
      for (let k = i + 1; k < kinds.length && kinds[k] !== null; k += 1) {
        if (kinds[k] !== 'builtin') {
          caller = kinds[k];
          break;
        }
      }
    }
    const suffix = suffixes[i] as string;
    if (kind === 'runtime' || caller !== 'user') {
      // The opener or comma of a dropped last frame moves up a line.
      if (suffix !== '' && out.length > 0) out.push(`${out.pop() as string}${suffix}`);
      continue;
    }
    const frame = kind === 'user' ? withoutRoutingOrigin(line, mapped) : line;
    out.push(`${frame}${suffix}`);
    if (kind === 'user') first ??= frame;
  }
  return { text: out.join('\n'), first };
}

/**
 * A frame of code compiled from a string: rifty's Function routing is the origin V8 records, not a
 * guest place. A module compiled from a string records its eval origin without a position.
 */
function withoutRoutingOrigin(frame: string, mapped: MappedPlaces): string {
  if (!frame.includes('(eval at ')) return frame;
  return frame.replace(/eval at ([^\s(),]+) \(([^()]+)\)/gu, (whole, name: string, at: string) =>
    frameKind(`    at x (${/:\d+:\d+$/u.test(at) ? at : `${at}:1:1`})`, mapped) === 'runtime'
      ? `eval at ${name}`
      : whole,
  );
}

/** The first frame of `stack` located in guest code (`[eval]` or a guest file). */
export function firstGuestFrame(stack: string): string | null {
  return guestStack(stack).first;
}

const STACK_THREW = Symbol('stack threw');

function readStack(error: object): string | null | typeof STACK_THREW {
  try {
    const stack = (error as { stack?: unknown }).stack;
    return typeof stack === 'string' ? stack : null;
  } catch {
    return STACK_THREW;
  }
}

function stackOf(error: object): string | null {
  const stack = readStack(error);
  return stack === STACK_THREW ? null : stack;
}

/** Node `IsNativeError`: only an Error is reported as one; any other object is inspected. */
function isErrorLike(value: unknown): value is object {
  if (value instanceof Error) return true;
  // Another realm's Error (a vm context) carries the [[ErrorData]] brand too.
  return (
    typeof value === 'object' &&
    value !== null &&
    reflectApply(objectToString, value, []) === '[object Error]'
  );
}

interface InspectState {
  readonly ancestors: object[];
  circular: boolean;
}

/** Node's report inspects at `depth: max(inspect.defaultOptions.depth, 5)`. */
const REPORT_DEPTH = 5;

/** Node's inspect of a value inside an error's props block, at `indent` columns, `depth` deep. */
function propValue(value: unknown, indent: number, state: InspectState, depth: number): string {
  if (typeof value === 'object' && value !== null && state.ancestors.includes(value)) {
    state.circular = true;
    return '[Circular *1]';
  }
  if (depth > REPORT_DEPTH && typeof value === 'object' && value !== null)
    return Array.isArray(value) ? '[Array]' : `[${constructorName(value) ?? 'Object'}]`;
  if (isErrorLike(value)) return inspectError(value, indent, state, depth);
  // Node counts the outer indentation against the width: the same as a narrower line here.
  const text = inspect(value, {
    depth: REPORT_DEPTH - depth,
    customInspect: false,
    breakLength: 80 - indent,
  });
  return text.replaceAll('\n', `\n${' '.repeat(indent)}`);
}

/** Node `getConstructorName` without running guest getters: the first own data `constructor`. */
function constructorName(error: object): string | null {
  for (let o: object | null = error; o !== null; o = objectGetPrototypeOf(o)) {
    const ctor = objectGetOwnPropertyDescriptor(o, 'constructor')?.value;
    if (typeof ctor !== 'function') continue;
    const name = objectGetOwnPropertyDescriptor(ctor, 'name')?.value;
    return typeof name === 'string' && name !== '' ? name : null;
  }
  return null;
}

/**
 * Node's internal errors read `Error [CODE]: message`; the loader's do too, but in a realm whose
 * `Error.prepareStackTrace` is not rifty's (removed by the guest, the in-process host; ADR-0581).
 */
function nodeInternalHead(stack: string, error: object): string {
  if (!(error instanceof ModuleLoadError)) return stack;
  // Read as data: a guest accessor on `code` never runs.
  const code = objectGetOwnPropertyDescriptor(error, 'code')?.value;
  if (typeof code !== 'string' || !code.startsWith('ERR_')) return stack;
  // After `-e`'s own `[eval]:N` decoration too.
  return stack.replace(/^((?:\[eval\]:\d+\n[^\n]*\n *\^\n\n)?)Error: /u, `$1Error [${code}]: `);
}

/**
 * Marks a message line that reads like a frame; removed once frames are
 * projected. Fresh per report and unguessable, so no guest text can hold it
 * and only inserted marks are removed.
 */
const randomPrimordial = Math.random;
let messageLine = '';
function newMessageLine(): string {
  messageLine = `\uFFFF${randomPrimordial().toString(36).slice(2)}${randomPrimordial().toString(36).slice(2)}\uFFFF`;
  return messageLine;
}

/**
 * The stack starts with the error's name and its whole message; frames follow.
 * A message line that reads like a frame (`    at config file`) is marked, so
 * `guestStack` never takes it for one.
 */
function protectMessage(stack: string, error: object): string {
  let message: unknown;
  for (
    let o: object | null = error;
    o !== null && message === undefined;
    o = objectGetPrototypeOf(o)
  )
    message = objectGetOwnPropertyDescriptor(o, 'message')?.value;
  if (typeof message !== 'string' || !message.includes('\n')) return stack;
  const at = stack.indexOf(message);
  if (at === -1) return stack;
  const end = at + message.length;
  return `${stack.slice(0, at)}${message.replace(/\n(?=\s+at )/gu, `\n${messageLine}`)}${stack.slice(end)}`;
}

const unmark = (text: string) => text.replaceAll(messageLine, '');

/** Node `improveStack`: `NotFound [Error]: …` when the class name hides the error's name. */
function improveStack(stack: string, error: object): string {
  let errorName: unknown;
  for (
    let o: object | null = error;
    o !== null && errorName === undefined;
    o = objectGetPrototypeOf(o)
  ) {
    errorName = objectGetOwnPropertyDescriptor(o, 'name')?.value;
  }
  const ctor = constructorName(error);
  if (typeof errorName !== 'string' || ctor === null || ctor === errorName) return stack;
  const len = errorName.length;
  if (!errorName.endsWith('Error') || !stack.startsWith(errorName)) return stack;
  if (stack.length !== len && stack[len] !== ':' && stack[len] !== '\n') return stack;
  return ctor.includes(errorName)
    ? `${ctor}${stack.slice(len)}`
    : `${ctor} [${errorName}]${stack.slice(len)}`;
}

/** Node `formatError` + `reduceToSingleString`; accessors read as `[Getter]`, never run. */
function inspectError(error: object, indent: number, state: InspectState, depth: number): string {
  const raw = protectMessage(
    stackOf(error) ?? (reflectApply(errorToString, error, []) as string),
    error,
  );
  state.ancestors.push(error);
  // Frames are projected once, over the whole report (`guestStack`).
  let base = improveStack(nodeInternalHead(raw, error), error);
  // Node brackets a stackless error; a runtime-decorated stack is not one.
  if (!/\n\s+at /u.test(raw) && !decorated.has(error)) base = `[${base}]`;
  if (indent > 0) base = base.replaceAll('\n', `\n${' '.repeat(indent)}`);
  const entries: string[] = [];
  // Own enumerable keys, then enumerable symbols (Node prints `Symbol(x): v`).
  const keys: (string | symbol)[] = objectKeys(error);
  const symbols = objectGetOwnPropertySymbols(error);
  for (let k = 0; k < symbols.length; k += 1) {
    const symbol = symbols[k] as symbol;
    if (objectGetOwnPropertyDescriptor(error, symbol)?.enumerable === true) keys.push(symbol);
  }
  for (let k = 0; k < keys.length; k += 1) {
    const own = keys[k] as string | symbol;
    if (own === 'stack') continue;
    // Node `formatProperty`: an identifier as is, any other string quoted.
    const key =
      typeof own === 'symbol'
        ? own.toString()
        : /^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(own)
          ? own
          : inspect(own);
    const descriptor = objectGetOwnPropertyDescriptor(error, own);
    if (descriptor === undefined) continue;
    if (descriptor.get !== undefined || descriptor.set !== undefined) {
      const kind =
        descriptor.get !== undefined && descriptor.set !== undefined
          ? 'Getter/Setter'
          : descriptor.get !== undefined
            ? 'Getter'
            : 'Setter';
      entries.push(`${key}: [${kind}]`);
      continue;
    }
    const value = descriptor.value;
    if ((key === 'name' || key === 'message') && typeof value === 'string' && raw.includes(value))
      continue;
    entries.push(`${key}: ${propValue(value, indent + 2, state, depth + 1)}`);
  }
  const hidden = ['cause', 'errors'] as const;
  for (let k = 0; k < hidden.length; k += 1) {
    const key = hidden[k] as (typeof hidden)[number];
    const descriptor = objectGetOwnPropertyDescriptor(error, key);
    if (descriptor?.enumerable !== false) continue;
    if ('value' in descriptor)
      entries.push(`[${key}]: ${propValue(descriptor.value, indent + 2, state, depth + 1)}`);
    // Node prints a hidden accessor `[cause]: [Getter]` (and runs it once; rifty never does).
    else if (descriptor.get !== undefined) entries.push(`[${key}]: [Getter]`);
  }
  state.ancestors.pop();
  if (indent === 0 && state.circular) base = `<ref *1> ${base}`;
  if (entries.length === 0) return base;
  const single = `${base} { ${entries.join(', ')} }`;
  if (!raw.includes('\n') && !single.includes('\n') && single.length + indent <= 80) return single;
  const pad = ' '.repeat(indent);
  return `${base} {\n${pad}  ${entries.join(`,\n${pad}  `)}\n${pad}}`;
}

function primitiveText(value: unknown): string {
  return typeof value === 'symbol' ? value.toString() : String(value);
}

/** The whole fatal report for `error`, ending in the trailer's newline. */
export function formatFatalReport(error: unknown): string {
  newMessageLine();
  if (!isErrorLike(error)) {
    const body =
      (typeof error === 'object' && error !== null) || typeof error === 'function'
        ? guestStack(inspect(error, { depth: REPORT_DEPTH, customInspect: false })).text
        : `${primitiveText(error)}\n${HINT}`;
    return `${body}\n${FATAL_TRAILER}`;
  }
  // Node: a `stack` that throws when read leaves the error's own text (empty when that
  // throws too: a `message` getter the default hook already met) and the hint.
  if (readStack(error) === STACK_THREW) return `${ownText(error)}\n${HINT}\n${FATAL_TRAILER}`;
  return `${unmark(guestStack(inspectError(error, 0, { ancestors: [], circular: false }, 0)).text)}\n${FATAL_TRAILER}`;
}

function ownText(error: object): string {
  try {
    return reflectApply(errorToString, error, []) as string;
  } catch {
    return '';
  }
}

/** Node's fallback where inspecting the error fails (a throwing Proxy trap): its stack alone. */
export function formatFatalStack(error: unknown): string | null {
  newMessageLine();
  if (!isErrorLike(error)) return null;
  const stack = stackOf(error);
  return stack === null
    ? null
    : `${unmark(guestStack(protectMessage(stack, error)).text)}\n${FATAL_TRAILER}`;
}
