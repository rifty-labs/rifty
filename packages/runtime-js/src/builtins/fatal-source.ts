/**
 * The place, the line and the `^` above a fatal report: Node's `GetErrorSource` (`src/node_errors.cc`)
 * over V8's message location (`internal/throw-place.ts`). None where the location is not Node's for sure.
 */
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

const ERROR_NAME = /(?:Error|Exception)$/;

/** The callee of `new SomeError(…)`, `Error(…)`, `new assert.AssertionError(…)`. */
function makesError({ callee }: { readonly callee: AnyNode }): boolean {
  const name = callee.type === 'MemberExpression' ? callee.property : callee;
  return name.type === 'Identifier' && ERROR_NAME.test(name.name);
}

const NOT_A = / is not a /;
const makesNative = (node: Expression): boolean =>
  (node.type === 'NewExpression' || node.type === 'CallExpression') &&
  node.callee.type === 'Identifier' &&
  NATIVE_ERROR.test(node.callee.name);

/**
 * Blink gives an error made in the script that threw it the place where it was made. The `throw` it
 * left by is known when no other could have thrown it: its own, with none in the script that throws a
 * value from before, or the only such one. Else `undefined`.
 */
export function throwOffset(text: string, made: number, message: string): number | undefined {
  /** The `throw` of what `made` makes; `throw`s of a value from before. */
  let own: number | undefined;
  const stale: number[] = [];
  let created = false;
  let known = true;
  const visit = (node: AnyNode): void => {
    switch (node.type) {
      case 'ThrowStatement': {
        const maker = makerOf(node.argument);
        if (maker === undefined) stale.push(node.start);
        if (node.start === made) own = made;
        else if (maker?.start === made) {
          own = node.start;
          // `new x.Missing()` made no error of its own.
          if (NOT_A.test(message) && !makesNative(maker)) known = false;
        }
        break;
      }
      case 'MemberExpression':
      case 'Property': {
        // `generator.throw(error)`, `signal.throwIfAborted()`
        const key = node.type === 'Property' ? node.key : node.property;
        const name = key.type === 'Identifier' ? key.name : key.type === 'Literal' ? key.value : '';
        if (name === 'throw' || name === 'throwIfAborted') known = false;
        break;
      }
      case 'NewExpression':
      case 'CallExpression':
        if (node.start === made && makesError(node)) created = !NOT_A.test(message);
        // V8's own place of a failed spread is another.
        if (
          made >= node.start &&
          made < node.end &&
          node.arguments.some(({ type }) => type === 'SpreadElement')
        )
          known = false;
        break;
      default:
    }
    for (const child of Object.values(node))
      for (const next of Array.isArray(child) ? child : [child])
        if (typeof next?.type === 'string') visit(next as AnyNode);
  };
  visit(programOf(text));
  if (own === made) return made;
  if (!known) return undefined;
  if (stale.length === 0) return own ?? (created ? undefined : made);
  return created && own === undefined && stale.length === 1 ? stale[0] : undefined;
}

/** Of an error made in another script Blink tells the `throw`. */
const madeOffset = (text: string, made: number): number | undefined =>
  /^throw\b/.test(text.slice(made, made + 6)) ? undefined : made;

/** Read as data: a program's accessor never runs. */
export function messageOf(error: object): string {
  const value = Object.getOwnPropertyDescriptor(error, 'message')?.value;
  return typeof value === 'string' ? value : '';
}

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
  const native = isNativeError(error);
  if (place.made && !native) return '';
  if (native) {
    const message = messageOf(error);
    // V8 has no place of its own for it.
    if (message === 'Maximum call stack size exceeded') return '';
    const from = (starts[line - 1] ?? Number.NaN) + column - 1;
    const at = place.made ? madeOffset(text, from) : throwOffset(text, from, message);
    if (at === undefined) return '';
    line = starts.filter((start) => start <= at).length;
    column = at - (starts[line - 1] as number) + 1;
  }
  const mapped = mappedErrorSource(file, line, column - 1);
  if (mapped !== undefined) return mapped;
  const sourceLine = text.slice(starts[line - 1], starts[line]).replace(LINE, '');
  const before = sourceLine.slice(0, column - 1).replace(/[^\t]/g, ' ');
  return `${file}:${line}\n${sourceLine}\n${before}^\n`;
}
