/**
 * The place, the line and the `^` above a fatal report: Node's `GetErrorSource` (`src/node_errors.cc`)
 * over V8's message location (`internal/throw-place.ts`). None where the location is not Node's for sure.
 */
import { primordials } from '@riftydev/io';
import { syncMirror } from '@riftydev/vfs/internal';
import { type AnyNode, type Expression, type Program, parse } from 'acorn';
import { firstReadOf, modulePlace, moduleText } from '../internal/error-stack-hook.ts';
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

const MAKES_ERROR = /(?:Error|Exception)$|^captureStackTrace$/;
/** `new SomeError(…)`, `Error(…)`, `new assert.AssertionError(…)`, `Error.captureStackTrace(this)`, `super(…)`. */
function makesError({ callee }: { readonly callee: AnyNode }): boolean {
  const name = callee.type === 'MemberExpression' ? callee.property : callee;
  return name.type === 'Super' || (name.type === 'Identifier' && MAKES_ERROR.test(name.name));
}

const NOT_A = / is not a /;
const makesNative = (node: Expression): boolean =>
  (node.type === 'NewExpression' || node.type === 'CallExpression') &&
  node.callee.type === 'Identifier' &&
  NATIVE_ERROR.test(node.callee.name);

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

/**
 * Blink gives an error made in the script that threw it the place where it was made, or its stack taken.
 * The `throw` it left by is known when no other could have thrown it: the one that makes it (`frames`:
 * where the callers of its constructor stand), or the only one of a value from before; the engine's
 * own left by none. Else `undefined`.
 */
export function throwOffset(
  text: string,
  made: number,
  error: object,
  frames: readonly number[] | undefined,
): number | undefined {
  const message = messageOf(error);
  const throws: { readonly at: number; readonly maker: Expression | undefined }[] = [];
  let engine = ENGINE.has(primordials.ObjectGetPrototypeOf(error));
  let known = true;
  const visit = (node: AnyNode): void => {
    switch (node.type) {
      case 'ThrowStatement':
        throws.push({ at: node.start, maker: makerOf(node.argument) });
        break;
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
        if (node.start === made && makesError(node) && !NOT_A.test(message)) engine = false;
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
  if (throws.some(({ at }) => at === made)) return made;
  if (!known) return undefined;
  const makes = (place: number) => throws.find(({ maker }) => maker?.start === place);
  const own = makes(made);
  // `new x.Missing()` made no error of its own.
  if (own?.maker !== undefined)
    return NOT_A.test(message) && !makesNative(own.maker) ? undefined : own.at;
  const stale = throws.filter(({ maker }) => maker === undefined);
  if (engine) return stale.length === 0 ? made : undefined;
  for (const place of frames ?? []) {
    const outer = makes(place);
    if (outer !== undefined) return outer.at;
  }
  const left =
    frames === undefined
      ? throws.filter(({ maker }) => maker === undefined || !makesNative(maker))
      : stale;
  return left.length === 1 ? left[0]?.at : undefined;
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

/** Where the frames of `error` stand in the script `url`; none once a program read its stack. */
function framesIn(
  url: string,
  error: object,
  offsetOf: (line: number, column: number) => number,
): number[] | undefined {
  const sites = firstReadOf(error) as readonly NodeJS.CallSite[] | undefined;
  return sites?.flatMap((site) => {
    if (site.getScriptNameOrSourceURL() !== url) return [];
    const line = site.getLineNumber() ?? 0;
    const place = modulePlace(url, line, site.getColumnNumber() ?? 0);
    return place === undefined ? [] : [offsetOf(line, place.column)];
  });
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
    if (!place.made) at = throwOffset(text, from, error, framesIn(place.url, error, offsetOf));
    else if (isNativeError(error)) at = madeOffset(text, from);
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
