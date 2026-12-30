/** `vm.compileFunction`: its arguments, its text, and the function outside any context. */

import { NotImplementedError } from '@riftydev/io';
import type { AnyNode } from 'acorn';
import { HostFunction } from '../../internal/host-function.ts';
import { outOfRange } from '../../internal/node-received.ts';
import { ERR_INVALID_ARG_TYPE, validators } from '../../internal/node-validators.ts';
import { HASHBANG, IMPORT, PREFIX } from './context-text.ts';
import type { Importer } from './import-callback.ts';
import { type CompiledScript, isVmContext } from './types.ts';

interface FunctionArguments {
  readonly code: string;
  readonly params: readonly string[];
  readonly context: object | undefined;
  /** What Node tells on the function; V8's code cache is out of JS's reach. */
  readonly cache: { readonly cachedDataProduced?: false; readonly cachedDataRejected?: true };
  readonly script: { -readonly [K in keyof CompiledScript]: CompiledScript[K] };
}

const { validateString, validateObject, validateBoolean, validateStringArray } = validators;

function validateInt32(value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number') throw new ERR_INVALID_ARG_TYPE(name, 'number', value);
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value);
  if (value !== (value | 0)) throw outOfRange(name, '>= -2147483648 && <= 2147483647', value);
}

/** Node's checks, in its order; what rifty lacks is named after them. */
export function readArguments(
  code: unknown,
  params: unknown,
  given: unknown,
  mainLoader: symbol,
): FunctionArguments {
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
    importModule !== mainLoader
  )
    throw new ERR_INVALID_ARG_TYPE('options.importModuleDynamically', 'function', importModule);
  if (contextExtensions.length > 0)
    throw new NotImplementedError('vm.compileFunction.contextExtensions');
  const names = (params ?? []) as readonly string[];
  if (!names.every((name) => NAME.test(name))) throw new SyntaxError('Invalid or unexpected token');
  return {
    // As V8 reads the first line of a body.
    code: (code as string).replace(/^#!/, HASHBANG),
    params: names,
    context: parsingContext as object | undefined,
    cache: {
      ...(produceCachedData ? { cachedDataProduced: false } : undefined),
      ...(cachedData !== undefined ? { cachedDataRejected: true } : undefined),
    },
    script: {
      code: code as string,
      filename: filename as string,
      lineOffset,
      columnOffset,
      importModule,
    },
  };
}

/** Node's own assertion fails for any other parameter, and takes the process with it. */
const NAME =
  /^(?:[\p{ID_Start}$_]|\\u)(?:[\p{ID_Continue}$\u200c\u200d]|\\u[\da-f]{4}|\\u\{[\da-f]+\})*$/iu;

type Compiled = (...args: unknown[]) => unknown;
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

/** `text`, a whole function with {@link IMPORT} for `import`, in the program's own global scope. */
export function mainFunction(
  text: string,
  url: string | undefined,
  importModule: Importer,
  kept: object,
): Compiled {
  const source = `${MAIN_HEAD}${text}}${url === undefined ? '' : `\n//# sourceURL=${url}`}`;
  const make = evaluate(source) as (importModule: Importer, kept: object) => Compiled;
  return make(importModule, kept);
}
