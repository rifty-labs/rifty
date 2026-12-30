import { parse as acornParse } from 'acorn';
import {
  firstGuestFrame,
  markFatalDecorated,
  markThrownByScript,
} from '../builtins/fatal-report.ts';
import { caretAt, throwOffset } from '../builtins/fatal-source.ts';
import { isNativeError } from '../builtins/util-types.ts';
import { nodeOptionsFile } from '../internal/node-options/index.ts';
import { tellsPlaces } from '../internal/throw-place.ts';

/** Node's file name of a program with no file: `-e`/`-p` source, the one stdin delivers, an eval Worker's. */
export type NodeEvalName = '[eval]' | '[stdin]' | '[worker eval]';

export function parsesAsJavaScriptScript(source: string): boolean {
  try {
    acornParse(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowAwaitOutsideFunction: false,
      allowReturnOutsideFunction: false,
      allowHashBang: true,
    });
    return true;
  } catch {
    return false;
  }
}

function sourceOffset(source: string, line: number, column: number): number | null {
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const newline = source.indexOf('\n', offset);
    if (newline === -1) return null;
    offset = newline + 1;
  }
  return offset + column;
}

/** A timer or a tick called the code that threw, not a promise job: Node tells the `throw`. */
const CALLED_BY_LOOP =
  /^\s+at (?:(?:Timeout|Immediate)\.|runTicks \(|.*\/builtins\/timers\.[cm]?[jt]s:\d+:\d+\)?$)/mu;

/** None where the syntax file did not come: the program's error is told without its place. */
function scriptPlace(name: string, source: string, words: string) {
  try {
    return nodeOptionsFile().sourceSyntax.placeOf(name, source, 'script', words);
  } catch {
    return null;
  }
}

/** What Node writes above the `stack` of an error of `-e`'s (stdin's) code, where the report cannot. */
export function projectNodeEvalError(
  error: unknown,
  source: string,
  origin: 'sync' | 'unhandled' | 'uncaught' = 'sync',
  name: NodeEvalName = '[eval]',
  refusal?: string,
): unknown {
  if (origin === 'sync' && Object(error) === error) markThrownByScript(error as object);
  // Nor a Proxy of an error: its traps are the program's.
  if (!isNativeError(error)) return error;
  // `stack` is read once. The report reads a throwing `stack` as Node
  // does (the error's own text and the hint): leave such an error to it.
  let ownStack: string | undefined;
  try {
    ownStack = error.stack;
  } catch {
    return error;
  }
  // A program's own `prepareStackTrace` answered: Node adds the refusal to its text.
  if (ownStack !== undefined && typeof ownStack !== 'string') {
    if (refusal !== undefined) error.stack = `${ownStack}\n${refusal}`;
    return error;
  }
  const firstLine = (ownStack ?? `${error.name}: ${error.message}`).split('\n')[0] ?? error.message;
  if (error instanceof SyntaxError) {
    const place = scriptPlace(name, source, error.message);
    if (place !== null) {
      const head = refusal === undefined ? place.head : `${place.head.slice(0, -1)}${refusal}\n\n`;
      error.stack = `${head}${firstLine}`;
      markFatalDecorated(error);
      return error;
    }
  }
  // Where the realm tells the place the report reads it there; else, by where the error was made.
  if (tellsPlaces()) return error;
  const stack = ownStack ?? firstLine;
  // A file's frame leads (a required module threw): the report heads it.
  if (!/\[(?:eval|stdin)\]|^$/u.test(firstGuestFrame(stack) ?? '')) return error;
  const frame = /\[(?:eval|stdin)\]:(\d+):(\d+)/u.exec(stack);
  if (frame === null) return error;
  // Made by a builtin of ours or in `JSON.parse`'s text: Node's place is there.
  const above = stack.slice(0, frame.index).split('\n').slice(0, -1);
  const elsewhere = error instanceof SyntaxError ? /^\s+at / : /^\s+at .*(?<!<anonymous>\))$/;
  if (above.some((line) => elsewhere.test(line))) return error;
  const made = sourceOffset(source, +(frame[1] as string), +(frame[2] as string) - 1);
  if (made === null) return error;
  let at: number | undefined;
  try {
    at = origin === 'unhandled' ? made : throwOffset(source, made, error);
  } catch {
    // Not acorn's JavaScript.
  }
  // Of a promise job Node tells where the error was made; a deep stack does not show who called.
  if (at !== undefined && origin === 'uncaught' && !CALLED_BY_LOOP.test(stack))
    at = source.slice(at, made).includes('\n') || at > made ? undefined : made;
  if (at === undefined) return error;
  const start = source.lastIndexOf('\n', at - 1) + 1;
  const line = source.slice(0, start).split('\n').length;
  const text = source.slice(start).split('\n', 1)[0] as string;
  markFatalDecorated(error);
  error.stack = `${name}:${line}\n${text}\n${caretAt(text, at - start)}\n\n${stack}`;
  return error;
}
