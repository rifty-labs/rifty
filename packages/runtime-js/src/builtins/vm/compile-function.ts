/** `vm.compileFunction`: its arguments, its text, and the function outside any context. */

import { NotImplementedError } from '@riftydev/io';
import { type AnyNode, parse } from 'acorn';
import { HostFunction } from '../../internal/host-function.ts';
import { outOfRange } from '../../internal/node-received.ts';
import { ERR_INVALID_ARG_TYPE, validators } from '../../internal/node-validators.ts';
import { eachChild } from './context-names.ts';
import { place } from './context-syntax.ts';
import { BODY, IMPORT, PREFIX } from './context-text.ts';
import type { Importer } from './import-callback.ts';
import { type CompiledScript, isVmContext } from './types.ts';

interface FunctionArguments {
  readonly code: string;
  readonly params: readonly string[];
  readonly context: object | undefined;
  readonly script: { -readonly [K in keyof CompiledScript]: CompiledScript[K] };
}

const { validateString, validateObject, validateBoolean, validateStringArray } = validators;

function validateInt32(value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number') throw new ERR_INVALID_ARG_TYPE(name, 'number', value);
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value);
  if (value !== (value | 0)) throw outOfRange(name, '>= -2147483648 && <= 2147483647', value);
}

/** Node's checks, in its order; what rifty lacks is named after them. */
export function readArguments(code: unknown, params: unknown, given: unknown): FunctionArguments {
  validateString(code, 'code');
  validateObject(given, 'options');
  if (params !== undefined) validateStringArray(params, 'params');
  const {
    filename = '',
    columnOffset = 0,
    lineOffset = 0,
    cachedData,
    produceCachedData = false,
    parsingContext,
    contextExtensions = [],
    importModuleDynamically: importModule,
  } = given as Record<string, unknown>;
  validateString(filename, 'options.filename');
  validateInt32(columnOffset, 'options.columnOffset');
  validateInt32(lineOffset, 'options.lineOffset');
  if (cachedData !== undefined && !ArrayBuffer.isView(cachedData))
    throw new ERR_INVALID_ARG_TYPE(
      'options.cachedData',
      ['Buffer', 'TypedArray', 'DataView'],
      cachedData,
    );
  validateBoolean(produceCachedData, 'options.produceCachedData');
  if (parsingContext !== undefined && !isVmContext(parsingContext))
    throw new ERR_INVALID_ARG_TYPE('options.parsingContext', 'Context', parsingContext);
  if (!Array.isArray(contextExtensions))
    throw new ERR_INVALID_ARG_TYPE('options.contextExtensions', 'Array', contextExtensions);
  contextExtensions.forEach((extension, index) => {
    if (extension !== null) validateObject(extension, `options.contextExtensions[${index}]`);
  });
  if (
    importModule !== undefined &&
    typeof importModule !== 'function' &&
    typeof importModule !== 'symbol'
  )
    throw new ERR_INVALID_ARG_TYPE('options.importModuleDynamically', 'function', importModule);
  for (const [name, used] of Object.entries({
    cachedData,
    produceCachedData,
    contextExtensions: contextExtensions.length > 0,
  }))
    if (used) throw new NotImplementedError(`vm.compileFunction.${name}`);
  const names = (params ?? []) as readonly string[];
  if (!names.every((name) => NAME.test(name))) throw new SyntaxError('Invalid or unexpected token');
  return {
    // As V8 reads the first line of a body.
    code: (code as string).replace(/^#!/, '//'),
    params: names,
    context: parsingContext as object | undefined,
    script: {
      code: code as string,
      filename: filename as string,
      lineOffset,
      columnOffset,
      importModule,
    },
  };
}

/** The body starts on the first line: lines stay Node's, `originalText` puts the break back. */
export const functionHead = (params: readonly string[]): string =>
  `(function (${params.join(', ')}) {${BODY}`;

/** Node's own assertion fails for any other parameter, and takes the process with it. */
const NAME =
  /^(?:[\p{ID_Start}$_]|\\u)(?:[\p{ID_Continue}$\u200c\u200d]|\\u[\da-f]{4}|\\u\{[\da-f]+\})*$/iu;

type Compiled = (...args: unknown[]) => unknown;
const { captureStackTrace } = Error as unknown as {
  captureStackTrace(error: object, below: (...args: never[]) => unknown): void;
};

/**
 * What `compileFunction` throws for `error`: the engine's `SyntaxError` for the body by itself, with
 * Node's place of it, from `caller`'s frame on; a named gap for syntax only the engine knows.
 */
export function unknownBody(
  code: string,
  params: readonly string[],
  error: unknown,
  script: CompiledScript,
  caller: (...args: never[]) => unknown,
): unknown {
  if (!(error instanceof SyntaxError)) return error;
  let refused: SyntaxError;
  try {
    new HostFunction(...params, code);
    return new NotImplementedError('vm.host.syntax', error.message);
  } catch (engines) {
    refused = engines as SyntaxError;
  }
  const { pos, inBody } = refusedAt(code, params) ?? {};
  // Asked with a brace before and behind the body, the engine stops at those.
  if (inBody && code[pos as number] === '}') refused = new SyntaxError("Unexpected token '}'");
  if (pos === code.length && /^Unexpected token '[)}]'$/.test(refused.message))
    refused = new SyntaxError('Unexpected end of input');
  captureStackTrace(refused, caller);
  if (pos !== undefined) place(refused, code, pos, script);
  return refused;
}

/** Where acorn stops: in the body by itself, else in the whole function (`let a` over a parameter `a`). */
function refusedAt(code: string, params: readonly string[]) {
  const head = functionHead(params);
  for (const [before, after] of [
    ['', ''],
    [head, '\n})'],
  ] as const) {
    try {
      parse(before + code + after, { ecmaVersion: 'latest', sourceType: 'commonjs' });
    } catch (error) {
      const { pos } = error as { pos?: number };
      return pos === undefined ? undefined : { pos: pos - before.length, inBody: before === '' };
    }
  }
  return undefined;
}

/** Whether `text`, `functionHead` with a body, is that one function: the body closes none. */
export function isOneFunction(
  program: { readonly body: readonly AnyNode[] },
  text: string,
): boolean {
  const [only, more] = program.body;
  if (more || only?.type !== 'ExpressionStatement') return false;
  const { type, start, end } = only.expression;
  return type === 'FunctionExpression' && start === 1 && end === text.length - 1;
}

const evaluate = new HostFunction('source', 'return (0, eval)(source)') as (
  source: string,
) => unknown;
/** The second holds what an inner function must keep alive. */
const MAIN_HEAD = `(${IMPORT},${PREFIX}k)=>{()=>${PREFIX}k;return `;
export const MAIN_HEAD_LENGTH = MAIN_HEAD.length;

/** `text`, a whole function, in the program's own global scope. */
export function mainFunction(
  text: string,
  url: string | undefined,
  importModule: Importer,
  kept: object,
): Compiled {
  const source = `${MAIN_HEAD}${routeImports(text)}}${url === undefined ? '' : `\n//# sourceURL=${url}`}`;
  const make = evaluate(source) as (importModule: Importer, kept: object) => Compiled;
  return make(importModule, kept);
}

function routeImports(text: string): string {
  if (!/\bimport\b/.test(text)) return text;
  let program: AnyNode;
  try {
    program = parse(text, { ecmaVersion: 'latest' });
  } catch (error) {
    throw new NotImplementedError('vm.host.syntax', (error as Error).message);
  }
  let routed = text;
  const walk = (node: AnyNode): void => {
    if (node.type === 'ImportExpression')
      routed = routed.slice(0, node.start) + IMPORT + routed.slice(node.start + IMPORT.length);
    eachChild(node, walk);
  };
  walk(program);
  return routed;
}
