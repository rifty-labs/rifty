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
import { inspectWithStacks } from '@riftydev/io/internal';
import { syncMirror } from '@riftydev/vfs/internal';
import type { Node as AcornNode } from 'acorn';
import { cjsLineOnePrefix } from '../module-loader/cjs-factory.ts';
import { inspect } from '../repl/inspect.ts';
import { enclosing, offsetOf, parseProgram } from './fatal-source.ts';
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
const objectGetPrototypeOf = Object.getPrototypeOf;
/** Stands for a stack whose every frame was rifty's: inspect brackets one without a frame, Node's has its own. */
const HAD_FRAMES = '\n    at \u{f0000}';
const withoutMark = (text: string): string => text.replace(/\n *at \u{f0000}/gu, '');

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
  const inner = /\(([^()]*)\)$/u.exec(body)?.[1] ?? body;
  const m = /^(.*):(\d+):(\d+)$/u.exec(inner);
  if (m === null) return null;
  return { file: m[1] as string, line: Number(m[2]), column: Number(m[3]) };
}

function filePath(file: string): string | null {
  if (file.startsWith('file://')) {
    try {
      return decodeURIComponent(file.slice('file://'.length));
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

function readGuestSource(file: string): string | null {
  if (file === '[eval]') return evalSource;
  const path = filePath(file);
  if (path === null) return null;
  try {
    const vfs = syncMirror();
    if (!vfs.existsSync(path)) return null;
    return new TextDecoder().decode(vfs.readFileBytesSync(path));
  } catch {
    return null;
  }
}

type FrameKind = 'user' | 'builtin' | 'runtime';

function frameKind(frame: string): FrameKind {
  // Code compiled from a string (`eval`, `Function`): guest code.
  if (frame.includes('(eval at ')) return 'user';
  const location = frameLocation(frame);
  if (location === null) {
    // `at JSON.parse (<anonymous>)`, `at async Promise.all (index 0)`, `native`.
    return /\((?:<anonymous>|native|index \d+)\)$/u.test(frame) ? 'builtin' : 'runtime';
  }
  if (location.file === '[eval]') return 'user';
  const path = filePath(location.file);
  // A location rifty's own code runs from (a served URL, the isolate bundle);
  // any other relative name is guest text (a hand-written `stack`): kept.
  if (path === null) return RUNTIME_LOCATION.test(location.file) ? 'runtime' : 'user';
  try {
    return syncMirror().existsSync(path) ? 'user' : 'runtime';
  } catch {
    return 'runtime';
  }
}

/**
 * One error's stack with rifty-runtime frames dropped; a builtin frame stays when
 * guest code called it. `from`: where frames may start (past the message).
 */
function guestStack(stack: string, from = 0): { readonly text: string; readonly frames: string[] } {
  const lines = stack.slice(from).split('\n');
  const kinds = lines.map((line) => (FRAME.test(line) ? frameKind(line) : null));
  const out: string[] = [];
  const frames: string[] = [];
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
    if (kind === 'runtime' || caller !== 'user') continue;
    const frame = kind === 'user' ? asNodeFrame(line) : line;
    out.push(frame);
    frames.push(frame);
  }
  return { text: stack.slice(0, from) + out.join('\n'), frames };
}

const EVAL_NAMED = /^(\s+at )(async )?(new )?(?:([^\s()]+)\.)?eval(?: \[as ([^\]]+)\])? \((.*)\)$/u;

/**
 * A CJS factory frame as Node's `compileFunction` script shows it: line 1
 * columns without the shared-line prefix, and V8's `eval` name for an
 * anonymous function of eval-compiled code removed (Node: no name).
 */
function asNodeFrame(frame: string): string {
  if (frame.includes('(eval at ')) {
    // rifty's Function routing is the origin V8 records: not a guest place.
    // A module compiled from a string records its eval origin without a position.
    return frame.replace(/eval at ([^\s(),]+) \(([^()]+)\)/gu, (whole, name: string, at: string) =>
      frameKind(`    at x (${/:\d+:\d+$/u.test(at) ? at : `${at}:1:1`})`) === 'runtime'
        ? `eval at ${name}`
        : whole,
    );
  }
  const location = frameLocation(frame);
  const prefix =
    location === null
      ? undefined
      : location.file === '[eval]'
        ? 0
        : cjsLineOnePrefix(location.file);
  if (location === null || prefix === undefined) return frame;
  let text = frame;
  if (prefix > 0 && location.line === 1 && location.column > prefix) {
    const at = `${location.file}:1:${location.column}`;
    text = `${text.slice(0, text.lastIndexOf(at))}${location.file}:1:${location.column - prefix}${text.slice(text.lastIndexOf(at) + at.length)}`;
  }
  const named = EVAL_NAMED.exec(text);
  const column = prefix > 0 && location.line === 1 ? location.column - prefix : location.column;
  if (named === null || namesEval(location.file, location.line, column)) return text;
  const at = named[1] as string;
  const async = named[2] ?? '';
  const ctor = named[3] ?? '';
  const type = named[4];
  const method = named[5];
  const place = named[6] as string;
  if (type === undefined)
    return ctor === '' ? `${at}${async}${place}` : `${at}${async}${ctor}<anonymous> (${place})`;
  return `${at}${async}${ctor}${type}.${method ?? '<anonymous>'} (${place})`;
}

function keyName(node: unknown): string | null {
  const key = (node as { key?: { type?: string; name?: string; value?: unknown } } | null)?.key;
  if (key?.type === 'Identifier') return key.name ?? null;
  return typeof key?.value === 'string' ? key.value : null;
}

/**
 * Whether the function running at `line:column` of `file` is itself named (or
 * inferred) `eval` — then V8's `eval` is its real name, not the eval-script
 * default for an anonymous function.
 */
function namesEval(file: string, line: number, column: number): boolean {
  const source = readGuestSource(file);
  const root = source === null ? null : parseProgram(source, file);
  const offset = source === null ? null : offsetOf(source, line, column - 1);
  if (root === null || offset === null) return true;
  const chain = enclosing(root, offset);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const node = chain[i] as AcornNode & { id?: { name?: string } | null };
    if (!/Function/u.test(node.type)) continue;
    if (node.id?.name !== undefined) return node.id.name === 'eval';
    const parent = chain[i - 1] as (AcornNode & { id?: { name?: string } }) | undefined;
    if (parent?.type === 'VariableDeclarator') return parent.id?.name === 'eval';
    return keyName(parent) === 'eval';
  }
  return false;
}

/** The first frame of `stack` located in guest code (`[eval]` or a guest file). */
export function firstGuestFrame(stack: string): string | null {
  return guestStack(stack).frames.find((frame) => frameKind(frame) === 'user') ?? null;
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

/** `guestStack` of an error's own stack: a message line that reads like a frame stays. */
function errorStack(stack: string, error: object): string {
  let message: unknown;
  for (
    let o: object | null = error;
    o !== null && message === undefined;
    o = objectGetPrototypeOf(o)
  )
    // A descriptor: a guest accessor never runs.
    message = objectGetOwnPropertyDescriptor(o, 'message')?.value;
  const at = typeof message === 'string' ? stack.indexOf(message) : -1;
  const from = at === -1 ? 0 : at + (message as string).length;
  const { text, frames } = guestStack(stack, from);
  return frames.length === 0 && text !== stack ? text + HAD_FRAMES : text;
}

/** Node's `afterInspector`: inspect without custom hooks, at least 5 levels deep. */
function report(value: unknown): string {
  const depth = inspect.defaultOptions.depth;
  const text = inspectWithStacks(errorStack, () =>
    inspect(value, { depth: Math.max(depth ?? Number.POSITIVE_INFINITY, 5), customInspect: false }),
  );
  return withoutMark(text);
}

function primitiveText(value: unknown): string {
  return typeof value === 'symbol' ? value.toString() : String(value);
}

/** The whole fatal report for `error`, ending in the trailer's newline. */
export function formatFatalReport(error: unknown): string {
  if (!isErrorLike(error)) {
    const body =
      (typeof error === 'object' && error !== null) || typeof error === 'function'
        ? report(error)
        : `${primitiveText(error)}\n${HINT}`;
    return `${body}\n${FATAL_TRAILER}`;
  }
  const stack = readStack(error);
  // Node: a `stack` that throws when read leaves the error's own text (empty when that
  // throws too: a `message` getter the default hook already met) and the hint.
  if (stack === STACK_THREW) return `${ownText(error)}\n${HINT}\n${FATAL_TRAILER}`;
  const text = report(error);
  // Node brackets a stack without frames; one `-e` decorated is printed as it is.
  const bracketed = decorated.has(error) && text.startsWith(`[${stack}]`);
  return `${bracketed ? `${stack}${text.slice(`[${stack}]`.length)}` : text}\n${FATAL_TRAILER}`;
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
  if (!isErrorLike(error)) return null;
  const stack = readStack(error);
  return typeof stack === 'string'
    ? `${withoutMark(errorStack(stack, error))}\n${FATAL_TRAILER}`
    : null;
}
