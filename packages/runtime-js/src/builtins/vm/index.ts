/**
 * `node:vm` public surface (dispatcher). Sandbox operations
 * (`runInContext`/`runInNewContext`/`Script.runInContext*`) delegate to the
 * selected {@link VmEngine} (`host` default, `quickjs` opt-in: ADR-0674). `runInThisContext` is NOT an engine op — it always runs in the host
 * realm via `(0,eval)`.
 *
 * The `host` engine is `scope-engine.ts`, read as a file on first use (`scope-engine-file.ts`); shared types in `types.ts`.
 */

import { NotImplementedError } from '@riftydev/io';
import {
  endlessScriptURL,
  setEndlessText,
  setScriptFrames,
} from '../../internal/error-stack-hook.ts';
import { invalidArgValue, outOfRange } from '../../internal/node-received.ts';
import { ERR_INVALID_ARG_TYPE, validators } from '../../internal/node-validators.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { recordDivergence } from '../../telemetry/divergence-sink.ts';
import { selectEngine } from './engine-config.ts';
import { scopeEngine } from './scope-engine-file.ts';
import { hostScriptSourceURL } from './script-offsets.ts';
import {
  type CompiledScript,
  type ContextCodeGeneration,
  type ContextObject,
  isVmContext,
  vmContexts,
} from './types.ts';

/** The engine of a run in a context; one that is not Node's in every way leaves a telemetry hit. */
function selectEngineForRun(): ReturnType<typeof selectEngine> {
  const engine = selectEngine();
  if (engine.name === 'host') recordDivergence('vm.engine.host-active');
  return engine;
}

export interface RunningScriptOptions {
  filename?: string;
  displayErrors?: boolean;
  timeout?: number;
  breakOnSigint?: boolean;
  microtaskMode?: string;
  contextExtensions?: object[];
}

export interface ScriptOptions extends RunningScriptOptions {
  lineOffset?: number;
  columnOffset?: number;
  cachedData?: Uint8Array;
  produceCachedData?: boolean;
  importModuleDynamically?: unknown;
}

export interface CompileFunctionOptions extends ScriptOptions {
  parsingContext?: object;
}

export interface CreateContextOptions {
  name?: string;
  origin?: string;
  codeGeneration?: {
    strings?: boolean;
    wasm?: boolean;
  };
  microtaskMode?: string;
  importModuleDynamically?: unknown;
}

type VmOptions = string | ScriptOptions | undefined;

const runGlobalScript = new Function('source', 'return (0, eval)(source);') as (
  source: string,
) => unknown;

const { validateObject, validateString, validateBoolean } = validators;
const { set } = Reflect;

function assertContextified(value: unknown): void {
  if (!isContext(value)) throw new ERR_INVALID_ARG_TYPE('contextifiedObject', 'vm.Context', value);
}

function assertObject(value: unknown): void {
  if (typeof value !== 'object' || value === null)
    throw new ERR_INVALID_ARG_TYPE('object', 'Object', value);
}

function normalizeOptions(options?: VmOptions): ScriptOptions {
  if (options === undefined) return {};
  if (typeof options === 'string') return { filename: options };
  validateObject(options, 'options');
  return options;
}

function assertSupportedRunOptions(options: RunningScriptOptions, feature: string): void {
  if (options.timeout !== undefined) {
    throw new NotImplementedError(`${feature}.timeout`);
  }
  if (options.breakOnSigint) {
    throw new NotImplementedError(`${feature}.breakOnSigint`);
  }
  if (options.microtaskMode !== undefined) {
    throw new NotImplementedError(`${feature}.microtaskMode`);
  }
  if (options.contextExtensions !== undefined && options.contextExtensions.length > 0) {
    throw new NotImplementedError(`${feature}.contextExtensions`);
  }
}

/**
 * Node takes them where a script runs; `Script`'s constructor and `compileFunction` ignore them. rifty
 * decorates no stack either way (compat ❌ default `displayErrors` decoration).
 */
function validateRunOptions(options: RunningScriptOptions): void {
  const { displayErrors = true, breakOnSigint = false } = options;
  validateBoolean(displayErrors, 'options.displayErrors');
  validateBoolean(breakOnSigint, 'options.breakOnSigint');
}

function validateImportCallback({ importModuleDynamically }: ScriptOptions): void {
  if (
    importModuleDynamically !== undefined &&
    importModuleDynamically !== constants.USE_MAIN_CONTEXT_DEFAULT_LOADER &&
    typeof importModuleDynamically !== 'function'
  ) {
    throw new ERR_INVALID_ARG_TYPE(
      'options.importModuleDynamically',
      'function',
      importModuleDynamically,
    );
  }
}

function validateCompileOptions(options: ScriptOptions): void {
  if (options.filename !== undefined) validateString(options.filename, 'options.filename');
  validateInt32(options.lineOffset, 'options.lineOffset');
  validateInt32(options.columnOffset, 'options.columnOffset');
  const { cachedData, produceCachedData = false } = options;
  if (cachedData !== undefined && !ArrayBuffer.isView(cachedData))
    throw new ERR_INVALID_ARG_TYPE(
      'options.cachedData',
      ['Buffer', 'TypedArray', 'DataView'],
      cachedData,
    );
  validateBoolean(produceCachedData, 'options.produceCachedData');
  validateImportCallback(options);
}

/** What Node refuses first, then what rifty lacks. */
function assertScriptOptions(options: ScriptOptions, feature: string): void {
  validateCompileOptions(options);
  validateRunOptions(options);
  assertSupportedRunOptions(options, feature);
}

function refuseImportCallback(options: ScriptOptions, feature: string): void {
  if (options.importModuleDynamically !== undefined) {
    throw new NotImplementedError(`${feature}.importModuleDynamically`);
  }
}

/** Offsets need a script V8 runs (ADR-0450); QuickJS has none, so a non-zero one is a named gap. */
function assertNoOffsets(
  options: Pick<ScriptOptions, 'lineOffset' | 'columnOffset'>,
  feature: string,
): void {
  if (options.lineOffset) throw new NotImplementedError(`${feature}.lineOffset`);
  if (options.columnOffset) throw new NotImplementedError(`${feature}.columnOffset`);
}

/** Node `validateInt32`; `undefined` is the option's default 0. */
function validateInt32(value: unknown, name: string): void {
  if (value === undefined) return;
  if (typeof value !== 'number') throw new ERR_INVALID_ARG_TYPE(name, 'number', value);
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value);
  if (value < -2147483648 || value > 2147483647) {
    throw outOfRange(name, '>= -2147483648 && <= 2147483647', value);
  }
}

function assertRunOptions(feature: string, options: RunningScriptOptions = {}): void {
  validateObject(options, 'options');
  validateRunOptions(options);
  assertSupportedRunOptions(options, feature);
}

function normalizeContextCodeGeneration(
  options?: CreateContextOptions,
): ContextCodeGeneration | undefined {
  if (options === undefined) return undefined;
  validateObject(options, 'options');
  const { name, origin, codeGeneration, microtaskMode } = options;
  if (name !== undefined) validateString(name, 'options.name');
  if (origin !== undefined) validateString(origin, 'options.origin');
  if (codeGeneration !== undefined) validateObject(codeGeneration, 'options.codeGeneration');
  const { strings = true, wasm = true } = codeGeneration ?? {};
  validateBoolean(strings, 'options.codeGeneration.strings');
  validateBoolean(wasm, 'options.codeGeneration.wasm');
  if (microtaskMode !== undefined && microtaskMode !== 'afterEvaluate')
    throw invalidArgValue(
      'options.microtaskMode',
      microtaskMode,
      "must be one of: 'afterEvaluate', undefined",
    );
  validateImportCallback(options);
  if (origin !== undefined) throw new NotImplementedError('vm.createContext.origin');
  if (microtaskMode !== undefined) {
    throw new NotImplementedError('vm.createContext.microtaskMode');
  }
  return codeGeneration && { strings, wasm };
}

function runScriptInThisContext(
  code: string,
  filename: string | undefined,
  lineOffset: number,
  columnOffset: number,
): unknown {
  const named = hostScriptSourceURL(code, filename, lineOffset, columnOffset);
  // Before the name is taken: a text it refuses is not kept.
  const { source, shifts } = rewriteScript(code, false, undefined, filename);
  const sourceURL = named && endlessScriptURL(named, code);
  if (sourceURL) {
    setScriptFrames(sourceURL, code, shifts);
    setEndlessText(sourceURL, code);
  }
  return runGlobalScript(sourceURL ? `${source}\n//# sourceURL=${sourceURL}` : source);
}

const DONT_CONTEXTIFY = Symbol('vm_context_no_contextify');

/** Node's `vm.constants`. */
const constants: {
  readonly USE_MAIN_CONTEXT_DEFAULT_LOADER: symbol;
  readonly DONT_CONTEXTIFY: symbol;
} = Object.freeze(
  Object.assign(Object.create(null) as object, {
    USE_MAIN_CONTEXT_DEFAULT_LOADER: Symbol('vm_dynamic_import_main_context_default'),
    DONT_CONTEXTIFY,
  }),
);

export function createContext<T extends Record<string, unknown> = Record<string, unknown>>(
  contextObject?: T | symbol,
  options?: CreateContextOptions,
): T {
  if (isVmContext(contextObject)) return contextObject as T;
  const ordinary = contextObject === DONT_CONTEXTIFY;
  if (!ordinary && contextObject !== undefined) assertObject(contextObject);
  const codeGeneration = normalizeContextCodeGeneration(options);
  const engine = selectEngine();
  if (ordinary && !engine.createGlobal)
    throw new NotImplementedError(
      'vm.createContext.DONT_CONTEXTIFY',
      'the quickjs engine contextifies a given object only',
    );
  const context = (ordinary ? engine.createGlobal?.(codeGeneration) : (contextObject ?? {})) as T &
    ContextObject;
  if (!ordinary) engine.initContext(context, codeGeneration);
  vmContexts.add(context);
  return context;
}

export function isContext(value: unknown): boolean {
  assertObject(value);
  return isVmContext(value);
}

export function runInThisContext(code: string, options?: VmOptions): unknown {
  const normalized = normalizeOptions(options);
  assertScriptOptions(normalized, 'vm.runInThisContext');
  refuseImportCallback(normalized, 'vm.runInThisContext');
  return runScriptInThisContext(
    `${code}`,
    normalized.filename,
    normalized.lineOffset ?? 0,
    normalized.columnOffset ?? 0,
  );
}

export function runInContext(
  code: string,
  contextifiedObject: Record<string, unknown>,
  options?: VmOptions,
): unknown {
  assertContextified(contextifiedObject);
  const normalized = typeof options === 'string' ? { filename: options } : { ...options };
  assertScriptOptions(normalized, 'vm.runInContext');
  // Its callback is given the script.
  if (normalized.importModuleDynamically)
    return new Script(code, normalized).runInContext(contextifiedObject);
  return runContextScript(
    toContextScript(`${code}`, normalized),
    contextifiedObject,
    'vm.runInContext',
  );
}

function toContextScript(code: string, options: ScriptOptions, referrer?: Script): CompiledScript {
  const { filename, lineOffset, columnOffset, importModuleDynamically } = options;
  return {
    code,
    filename,
    lineOffset,
    columnOffset,
    importModule: importModuleDynamically,
    referrer,
  };
}

function runContextScript(script: CompiledScript, context: object, feature: string): unknown {
  const engine = selectEngineForRun();
  if (!engine.checkSyntax) {
    assertNoOffsets(script, feature);
    if (script.importModule) throw new NotImplementedError(`${feature}.importModuleDynamically`);
  }
  return engine.run(script, context as ContextObject);
}

export function runInNewContext(
  code: string,
  contextObject?: Record<string, unknown> | symbol,
  options?: VmOptions,
): unknown {
  const context = createContext(contextObject);
  return runInContext(code, context, options);
}

export class Script {
  readonly #script: CompiledScript;
  // V8's code cache is out of JS's reach: none given fits, none is made. Node's fields say so.
  declare cachedDataRejected?: boolean;
  declare cachedDataProduced?: boolean;

  constructor(code: string, options?: VmOptions) {
    const text = `${code}`;
    // As Node: each read once, all before the first check; a run's options are not looked at.
    const {
      filename,
      lineOffset,
      columnOffset,
      cachedData,
      produceCachedData,
      importModuleDynamically,
    } = normalizeOptions(options);
    const read = {
      filename,
      lineOffset,
      columnOffset,
      cachedData,
      produceCachedData,
      importModuleDynamically,
    } as ScriptOptions;
    validateCompileOptions(read);
    this.#script = toContextScript(text, read, this);
    const engine = selectEngine();
    if (engine.checkSyntax) engine.checkSyntax(this.#script);
    else refuseImportCallback(read, 'vm.Script');
    // Node's native `Set`: a subclass's getter without a setter is no error.
    if (cachedData !== undefined) set(this, 'cachedDataRejected', true);
    if (produceCachedData) set(this, 'cachedDataProduced', false);
  }

  createCachedData(): never {
    throw new NotImplementedError('vm.Script.createCachedData');
  }

  runInThisContext(options?: RunningScriptOptions): unknown {
    assertRunOptions('vm.runInThisContext', options);
    const { code, filename, lineOffset, columnOffset, importModule } = this.#script;
    if (importModule) throw new NotImplementedError('vm.Script.importModuleDynamically');
    return runScriptInThisContext(code, filename, lineOffset ?? 0, columnOffset ?? 0);
  }

  runInContext(
    contextifiedObject: Record<string, unknown>,
    options?: RunningScriptOptions,
  ): unknown {
    assertContextified(contextifiedObject);
    assertRunOptions('vm.Script', options);
    return runContextScript(this.#script, contextifiedObject, 'vm.Script');
  }

  runInNewContext(
    contextObject?: Record<string, unknown> | symbol,
    options?: RunningScriptOptions,
  ): unknown {
    assertRunOptions('vm.Script', options);
    const context = createContext(contextObject);
    return runContextScript(this.#script, context, 'vm.Script');
  }
}

/** All of it is the `host` engine's: the file is read at the first call, not with this module. */
export function compileFunction(
  code: string,
  params?: readonly string[],
  options: CompileFunctionOptions = {},
): (...args: unknown[]) => unknown {
  const { USE_MAIN_CONTEXT_DEFAULT_LOADER: mainLoader } = constants;
  return scopeEngine.compileFunction(
    code,
    params,
    options,
    mainLoader,
    compileFunction,
    selectEngineForRun,
  );
}

const vmModule = {
  Script,
  compileFunction,
  constants,
  createContext,
  isContext,
  runInContext,
  runInNewContext,
  runInThisContext,
};

export default vmModule;
