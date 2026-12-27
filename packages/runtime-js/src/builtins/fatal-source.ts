/**
 * The place, the line and the `^` above a fatal report: Node's `GetErrorSource` (`src/node_errors.cc`)
 * over V8's message location (`internal/throw-place.ts`). None where the location is not Node's for sure.
 */
import { primordials } from '@riftydev/io';
import { syncMirror } from '@riftydev/vfs/internal';
import { type AnyNode, type Expression, type Program, parse } from 'acorn';
import { modulePlace, moduleText } from '../internal/error-stack-hook.ts';
import { fileURLToPathPosix } from '../internal/posix-file-url.ts';
import { placeOf } from '../internal/throw-place.ts';
import { mappedErrorSource } from '../source-maps/index.ts';
import { isNativeError } from './util-types.ts';

const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const LINE = /\r\n|[\n\r\u2028\u2029]/g;
const NATIVE_ERROR = /^(?:Aggregate|Eval|Range|Reference|Syntax|Type|URI)?Error$/;

function textOf(file: string): string | undefined {
  return moduleText(file, () =>
    utf8.decode(
      syncMirror().readFileBytesSync(file.startsWith('file:') ? fileURLToPathPosix(file) : file),
    ),
  );
}

function programOf(text: string): Program {
  const options = {
    ecmaVersion: 'latest',
    allowHashBang: true,
    allowReturnOutsideFunction: true,
  } as const;
  try {
    return parse(text, { ...options, sourceType: 'script' });
  } catch {
    return parse(text, { ...options, sourceType: 'module' });
  }
}

/** What makes the thrown value, where the operand does: no error from before. */
function makerOf(node: Expression): Expression | undefined {
  switch (node.type) {
    case 'NewExpression':
    case 'ObjectExpression':
    case 'ArrayExpression':
    case 'Literal':
    case 'TemplateLiteral':
      return node;
    case 'CallExpression': {
      const { callee } = node;
      if (callee.type === 'Identifier') return NATIVE_ERROR.test(callee.name) ? node : undefined;
      const [first] = node.arguments;
      // `Object.assign(new Error(…), { code })`
      return callee.type === 'MemberExpression' &&
        callee.object.type === 'Identifier' &&
        callee.object.name === 'Object' &&
        first !== undefined &&
        first.type !== 'SpreadElement'
        ? makerOf(first)
        : undefined;
    }
    default:
      return undefined;
  }
}

const { DOMException, WebAssembly } = globalThis;
/** The classes of what the engine throws itself. */
const ENGINE = new Set<unknown>(
  [
    TypeError,
    RangeError,
    ReferenceError,
    SyntaxError,
    URIError,
    DOMException,
    WebAssembly?.CompileError,
    WebAssembly?.LinkError,
    WebAssembly?.RuntimeError,
  ].map((ctor) => ctor?.prototype),
);
const NATIVE = new Map<string, unknown>(
  [
    Error,
    AggregateError,
    EvalError,
    RangeError,
    ReferenceError,
    SyntaxError,
    TypeError,
    URIError,
    DOMException,
  ].map((ctor) => [ctor?.name, ctor?.prototype]),
);
const nativeMade = (maker: Expression): unknown =>
  (maker.type === 'NewExpression' || maker.type === 'CallExpression') &&
  maker.callee.type === 'Identifier'
    ? NATIVE.get(maker.callee.name)
    : undefined;
const isLiteral = ({ type }: Expression): boolean =>
  type !== 'NewExpression' && type !== 'CallExpression';

/** The engine's own words as `new TypeError(Symbol())` fails: the program may say them too. */
const EITHER = /^Cannot convert (?:a Symbol value to a string|object to primitive value)$/;

/**
 * Blink gives an error made in the script that threw it the place where it was made, or its stack taken.
 * The `throw` it left by is known in two cases (ADR-0445 2026-12-27): it stands at that place, or its
 * operand does and made the error. The engine's own error left by none. Each holds only in a script
 * that can throw no error from before. Else `undefined`.
 */
export function throwOffset(text: string, at: number, error: object): number | undefined {
  let own: { readonly at: number; readonly maker: Expression } | undefined;
  let stands = false;
  /** No other can throw an error from before; `natives`: nor hide one in a class of the program's. */
  let fresh = true;
  let natives = true;
  const visit = (node: AnyNode): void => {
    switch (node.type) {
      case 'ThrowStatement': {
        const maker = makerOf(node.argument);
        if (node.start === at) stands = true;
        if (maker === undefined) fresh = false;
        else if (!isLiteral(maker) && nativeMade(maker) === undefined) natives = false;
        if (maker?.start === at) own = { at: node.start, maker };
        break;
      }
      // Any other file may throw the error in there.
      case 'YieldExpression':
        fresh = false;
        break;
      case 'MemberExpression':
      case 'Property': {
        // `generator.throw(error)`, `signal.throwIfAborted()`
        const key = node.type === 'Property' ? node.key : node.property;
        const name = key.type === 'Identifier' ? key.name : key.type === 'Literal' ? key.value : '';
        if (name === 'throw' || name === 'throwIfAborted') fresh = false;
        break;
      }
      case 'NewExpression':
      case 'CallExpression':
        // V8's own place of a failed spread is another.
        if (
          at >= node.start &&
          at < node.end &&
          node.arguments.some(({ type }) => type === 'SpreadElement')
        )
          fresh = false;
        break;
      default:
    }
    for (const child of Object.values(node))
      for (const next of Array.isArray(child) ? child : [child])
        if (typeof next?.type === 'string') visit(next as AnyNode);
  };
  visit(programOf(text));
  if (stands) return at;
  if (!fresh) return undefined;
  const proto = primordials.ObjectGetPrototypeOf(error);
  if (own !== undefined) {
    if (proto === nativeMade(own.maker)) return EITHER.test(messageOf(error)) ? undefined : own.at;
    if (!ENGINE.has(proto)) return own.at;
  }
  return natives && ENGINE.has(proto) ? at : undefined;
}

/** Of an error made in another script Blink tells the `throw`. */
const madeOffset = (text: string, made: number): number | undefined =>
  /^throw\b/.test(text.slice(made, made + 6)) ? undefined : made;

/** Read as data: a program's accessor never runs. */
export function messageOf(error: object): string {
  const value = Object.getOwnPropertyDescriptor(error, 'message')?.value;
  return typeof value === 'string' ? value : '';
}

/** The line with `^` below column `at`: Node's has room for 1020 characters. */
export const caretAt = (line: string, at: number): string =>
  line.slice(0, Math.min(at, 1020)).replace(/[^\t]/g, ' ') + (at < 1020 ? '^' : '');

/** As Node writes it, the last line feed too; empty where the place is not known. */
export function fatalSource(error: unknown): string {
  try {
    return sourceAbove(error);
  } catch {
    return '';
  }
}

function sourceAbove(error: unknown): string {
  const place = placeOf(error);
  const own = place === null ? undefined : modulePlace(place.url, place.line, place.column);
  if (place === null || own === undefined) return '';
  const { file } = own;
  let { line } = place;
  let { column } = own;
  const text = textOf(file);
  if (text === undefined || column < 1) return '';
  const starts = [0];
  for (const { 0: end, index } of text.matchAll(LINE)) starts.push(index + end.length);
  const offsetOf = (at: number, col: number) => (starts[at - 1] ?? Number.NaN) + col - 1;
  const from = offsetOf(line, column);
  if (place.made || !/^throw\b/.test(text.slice(from, from + 6))) {
    // A value that is no object has no other place than its `throw`.
    if ((typeof error !== 'object' && typeof error !== 'function') || error === null) return '';
    // V8 has no place of its own for it.
    if (messageOf(error) === 'Maximum call stack size exceeded') return '';
    let at: number | undefined;
    if (!place.made) at = throwOffset(text, from, error);
    else if (isNativeError(error)) at = madeOffset(text, from);
    if (at === undefined) return '';
    line = starts.filter((start) => start <= at).length;
    column = at - (starts[line - 1] as number) + 1;
  }
  const mapped = mappedErrorSource(file, line, column - 1);
  if (mapped !== undefined) return mapped;
  const sourceLine = text.slice(starts[line - 1], starts[line]).replace(LINE, '');
  return `${file}:${line}\n${sourceLine}\n${caretAt(sourceLine, column - 1)}\n`;
}
