/**
 * Node v24's fatal report (`src/node_errors.cc` ReportFatalException), one on every host (ADR-0445
 * 2026-12-26): the source line of the throw (`fatal-source.ts`), the error as `inspect(error,
 * { customInspect: false })` prints it, the `--trace-uncaught` hint for a value without a stack,
 * and the `Node.js <version>` trailer.
 *
 * Frames: rifty's own are dropped, where Node prints `node:internal/…`. A frame is kept when its
 * location is guest code (`[eval]`, a file in the guest VFS) or a V8 builtin called from guest code.
 */
import { kEnhanceStackBeforeInspector } from '@riftydev/io';
import { inspectWithStacks } from '@riftydev/io/internal';
import { syncMirror } from '@riftydev/vfs/internal';
import { ModuleLoadError } from '../module-loader/errors.ts';
import { inspect } from '../repl/inspect.ts';
import { isMappedSource } from '../source-maps/index.ts';
import { fatalSource } from './fatal-source.ts';
import { isRiftyProcessExit } from './process-exit-code.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';
import { isNativeError } from './util-types.ts';

/** Node's `\nNode.js <version>\n` (`extra_info_on_fatal_exception`). */
export const FATAL_TRAILER = `\nNode.js ${NODE_PROCESS_IDENTITY.version}\n`;

const HINT = '(Use `node --trace-uncaught ...` to show where the exception was thrown)';
const FRAME = /^\s+at /u;
/** The top level of `-e`: `eval`'s own frame, which Node gives no name. */
const EVAL_TOP = /^(\s+at )eval \((\[(?:eval|stdin)\]:\d+:\d+)\)$/u;
const RUNTIME_LOCATION =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|node:internal\/|blob:|<isolated-vm>$)|rifty-isolate-guest\.js$/u;
const decorated = new WeakSet<object>();
const leftScript = new WeakSet<object>();
const MathMax = Math.max;
const objectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const objectGetPrototypeOf = Object.getPrototypeOf;

/** Node `IsExceptionDecorated`: rifty wrote the error's `stack`, its header with it. */
export function markFatalDecorated(error: object): void {
  decorated.add(error);
}

/** An object `-e`'s own run threw: Node's `vm` writes the place on it, as on an error. */
export function markThrownByScript(value: object): void {
  leftScript.add(value);
}

/** The file of a V8 frame line (`at f (file:line:col)`, `at file:line:col`, eval origins excluded). */
function frameFile(frame: string): string | null {
  const body = frame.replace(/^\s+at (?:async )?/u, '');
  // The second form: a named frame whose path has parentheses of its own.
  const inner = (/\(([^()]*)\)$/u.exec(body) ?? / \((.*)\)$/u.exec(body))?.[1] ?? body;
  return /^(.*):\d+:\d+$/u.exec(inner)?.[1] ?? null;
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

function frameKind(frame: string): FrameKind {
  // Code compiled from a string (`eval`, `Function`): guest code.
  if (frame.includes('(eval at ')) return 'user';
  const file = frameFile(frame);
  if (file === null) {
    // `at JSON.parse (<anonymous>)`, `at async Promise.all (index 0)`, `native`; else a program's text.
    return /(?: |\()(?:<anonymous>|native|index \d+)\)?$/u.test(frame) ? 'builtin' : 'user';
  }
  if (file === '[eval]') return 'user';
  const path = filePath(file);
  if (isMappedSource(path ?? file)) return 'user';
  // A location rifty's own code runs from (a served URL, the isolate bundle);
  // any other relative name is guest text (a hand-written `stack`): kept.
  if (path === null) return RUNTIME_LOCATION.test(file) ? 'runtime' : 'user';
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
      out[out.length] = line;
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
    const frame = kind === 'user' ? withoutRoutingOrigin(line).replace(EVAL_TOP, '$1$2') : line;
    out[out.length] = frame;
    frames[frames.length] = frame;
  }
  return { text: stack.slice(0, from) + out.join('\n'), frames };
}

/**
 * A frame of code compiled from a string: rifty's Function routing is the origin V8 records, not a
 * guest place. A module compiled from a string records its eval origin without a position.
 */
function withoutRoutingOrigin(frame: string): string {
  if (!frame.includes('(eval at ')) return frame;
  return frame.replace(/eval at ([^\s(),]+) \(([^()]+)\)/gu, (whole, name: string, at: string) =>
    frameKind(`    at x (${/:\d+:\d+$/u.test(at) ? at : `${at}:1:1`})`) === 'runtime'
      ? `eval at ${name}`
      : whole,
  );
}

/** The first frame of `stack` located in guest code (`[eval]` or a guest file). */
export function firstGuestFrame(stack: string): string | null {
  return guestStack(stack).frames.find((frame) => frameKind(frame) === 'user') ?? null;
}

interface Enhanceable {
  stack?: unknown;
  [kEnhanceStackBeforeInspector]?: () => unknown;
}

/** Stands for the frames of a stack that lost them all: Node brackets an error without any. */
const NO_FRAME = '\n    at \u{f0000}';
const NO_FRAME_PRINTED = /\n *at \u{f0000}/gu;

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

/** An error's stack without rifty's frames; its message is never read as one. */
function shownStack(raw: string, error: object): string {
  const stack = nodeInternalHead(raw, error);
  let message: unknown;
  for (
    let o: object | null = error;
    o !== null && message === undefined;
    o = objectGetPrototypeOf(o)
  )
    // A descriptor: a guest accessor never runs.
    message = objectGetOwnPropertyDescriptor(o, 'message')?.value;
  const own = typeof message === 'string' ? message : '';
  const at = stack.indexOf(own);
  // It begins in the first line; past it, the program wrote another text.
  const past = at === -1 || at > stack.indexOf('\n') ? 0 : at + own.length;
  const { text, frames } = guestStack(stack, past);
  return frames.length === 0 && (text !== stack || decorated.has(error)) ? text + NO_FRAME : text;
}

/** What a program's hook or getter threw counts for nothing, but its `exit()`: the program reads no more. */
function unlessExit(thrown: unknown): void {
  if (isRiftyProcessExit(thrown)) throw thrown;
}

/** Node's `fatalExceptionStackEnhancers.beforeInspector`. */
function beforeInspector(error: Enhanceable): string | undefined {
  const enhance = error[kEnhanceStackBeforeInspector];
  if (typeof enhance === 'function')
    try {
      error.stack = enhance();
    } catch (thrown) {
      unlessExit(thrown);
    }
  return stackAlone(error.stack);
}

const stackAlone = (stack: unknown): string | undefined =>
  stack === undefined ? undefined : guestStack(String(stack)).text;

/** Node's `afterInspector`; its fallback, the stack alone, where inspecting throws. `head`: what the `stack` begins with. */
function inspected(error: Enhanceable, head: string): string | undefined {
  const { stack } = error;
  try {
    const text = inspectWithStacks(
      (raw, of) => (of === error ? head : '') + shownStack(raw, of),
      () =>
        inspect(error, {
          customInspect: false,
          // As Node's: a `depth` of null gives 5.
          depth: MathMax(inspect.defaultOptions.depth as number, 5),
        }),
    );
    return text.replace(NO_FRAME_PRINTED, '');
  } catch (thrown) {
    unlessExit(thrown);
    return stackAlone(stack);
  }
}

/** Node's `Utf8Value`: empty for a symbol or where `toString` throws. */
const textOf = (value: unknown): string => {
  try {
    return `${value as string}`;
  } catch (thrown) {
    unlessExit(thrown);
    return '';
  }
};

/** Node's text for a value with no stack to print. */
function ownText(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    let name: unknown;
    let message: unknown;
    try {
      ({ name, message } = error as { name?: unknown; message?: unknown });
    } catch (thrown) {
      unlessExit(thrown); // Else as absent.
    }
    if (name !== undefined && message !== undefined) return `${textOf(name)}: ${textOf(message)}`;
  }
  return textOf(error);
}

/** The whole fatal report for `error`, ending in the trailer's newline. Throws rifty's exit signal alone. */
export function formatFatalReport(error: unknown): string {
  // Ahead of the read of `stack`: a program's `prepareStackTrace` runs then.
  const source = fatalSource(error);
  // A blank line sets the place off: below it, or above for a value that is no error.
  let head = '';
  if (source !== '' && !decorated.has(error as object))
    head = isNativeError(error) || leftScript.has(error as object) ? `${source}\n` : `\n${source}`;
  let text: string | undefined;
  if ((typeof error === 'object' && error !== null) || typeof error === 'function') {
    // Node's two enhancers: each reads `stack`, a throw leaves what is there.
    try {
      text = beforeInspector(error as Enhanceable);
    } catch (thrown) {
      unlessExit(thrown);
    }
    try {
      text = inspected(
        error as Enhanceable,
        // Node's `vm` wrote it into the `stack`.
        isNativeError(error) && leftScript.has(error) ? head : '',
      );
    } catch (thrown) {
      unlessExit(thrown);
    }
  }
  if (text?.startsWith(head)) head = '';
  return `${head}${text ?? `${ownText(error)}\n${HINT}`}\n${FATAL_TRAILER}`;
}
