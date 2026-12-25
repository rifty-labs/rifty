/**
 * `node:vm` public surface (dispatcher). Sandbox operations
 * (`runInContext`/`runInNewContext`/`Script.runInContext*`) delegate to the
 * selected {@link VmEngine} (quickjs default; rewrite opt-in after the T17 cutover —
 * ADR-0142). `runInThisContext` is NOT an engine op — it always runs in the host
 * realm via `(0,eval)`.
 *
 * The `rewrite` engine is `scope-engine.ts`, read as a file on first use (`scope-engine-file.ts`); shared types in `types.ts`.
 */

import { NotImplementedError } from '@riftydev/io';
import { setColumnShifts } from '../../internal/error-stack-hook.ts';
import { HostFunction } from '../../internal/host-function.ts';
import { outOfRange } from '../../internal/node-received.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { recordDivergence } from '../../telemetry/divergence-sink.ts';
import { selectEngine } from './engine-config.ts';
import { hostScriptSourceURL } from './script-offsets.ts';
import {
  type CompiledScript,
  type ContextCodeGeneration,
  type ContextObject,
  VM_CONTEXT,
  isVmContext,
} from './types.ts';

/**
 * Select the engine for a SANDBOX RUN (`runInContext`/`runInNewContext`/
 * `Script.runIn*Context`). When it resolves to the opt-in `rewrite` engine,
 * record a divergence hit and emit ONE loud stderr line per process/worker.
 *
 * Stderr path: `process.stderr.write` is available BOTH in the worker (rifty's
 * `process` → `console.error` → the worker stderr message bridge) and in plain
 * Node (conformance/parity → real fd 2). The parity runner diffs STDOUT and
 * only intercepts `console.*`, so the warning never leaks into parity stdout.
 *
 * NOT called from `createContext` (a contextify op, not a run) — the warning is
 * about EXECUTING under the divergent engine.
 */
function selectEngineForRun(): ReturnType<typeof selectEngine> {
  const engine = selectEngine();
  if (
    engine.name === 'rewrite' &&
    recordDivergence('vm.engine.rewrite-active', { warnOnce: true })
  ) {
    process.stderr.write(
      "[rifty] node:vm runs contexts in the page's own V8 (the 'rewrite' engine, opt-in). Known " +
        'divergence vs Node: contexts share the built-in classes (Array, Object, Error, …), so ' +
        'instanceof is true across contexts and a patched prototype is seen by all. See docs.\n',
    );
  }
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
}

type VmOptions = string | ScriptOptions | undefined;

const runGlobalScript = new Function('source', 'return (0, eval)(source);') as (
  source: string,
) => unknown;

function asSource(code: string): string {
  if (typeof code !== 'string') {
    throw new TypeError('The "code" argument must be of type string.');
  }
  return code;
}

/**
 * Engine-agnostic guard for the two entry points that take an ALREADY-contextified
 * object (`runInContext`, `Script.runInContext`). Node throws a TypeError for a
 * value that never went through `createContext`. The rewrite engine checked this
 * internally; the quickjs engine did not, so the assertion lives here at the shared
 * surface. Message wording matches real Node: a non-object value (null/primitive)
 * fails the "object" arg check first; a wrong-kind OBJECT fails the vm.Context check
 * ("must be an vm.Context. Received an instance of <Ctor>").
 */
function assertContextified(value: unknown): void {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError(
      `The "object" argument must be of type object. Received ${describeNonObject(value)}`,
    );
  }
  if (!isVmContext(value)) {
    const ctor = (value as { constructor?: { name?: string } }).constructor?.name ?? 'Object';
    throw new TypeError(
      `The "contextifiedObject" argument must be an vm.Context. Received an instance of ${ctor}`,
    );
  }
}

/**
 * Node ERR_INVALID_ARG_TYPE tail for a non-object value. `null`/`undefined`
 * render BARE; everything else as `type <t> (<inspected>)`. The inspected value
 * matches `util.inspect` for primitives (verified byte-for-byte vs real Node):
 * a `bigint` keeps its `n` suffix, `-0` stays `-0`, a `symbol` is its
 * `toString()`, and a `string` is quote-escaped + truncated like Node's helper.
 */
function describeNonObject(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  return `type ${typeof value} (${inspectPrimitive(value)})`;
}

/** `util.inspect`-equivalent rendering of a non-object primitive (Node-exact). */
function inspectPrimitive(value: unknown): string {
  switch (typeof value) {
    case 'bigint':
      return `${value}n`;
    case 'number':
      return Object.is(value, -0) ? '-0' : String(value);
    case 'string':
      return quoteString(value);
    case 'symbol':
      return (value as symbol).toString();
    default:
      // boolean (true/false) and any residual primitive
      return String(value);
  }
}

/**
 * Node's error-helper string rendering (the part real vm callers can hit): prefer
 * single quotes, switch to double when the string holds a single quote, escape the
 * ACTIVE quote char, then truncate the rendered literal to 25 chars + `...` once it
 * exceeds 28 (matches real Node v24 for plain text). Pathological strings mixing
 * backslashes / control chars are NOT modelled byte-exact here — that is full
 * `util.inspect` `strEscape` territory, out of scope for a context-arg-type error
 * (a non-object context arg is itself a programmer mistake); see the T19 divergence
 * note. The type rendering (bigint `n`, `-0`, symbol) above IS exact.
 */
function quoteString(value: string): string {
  const quote = value.includes("'") ? '"' : "'";
  let body = quote === '"' ? value.replaceAll('"', '\\"') : value;
  if (body.length > 28) body = `${body.slice(0, 25)}...`;
  return `${quote}${body}${quote}`;
}

function normalizeOptions(options?: VmOptions): ScriptOptions {
  if (options === undefined) return {};
  if (typeof options === 'string') return { filename: options };
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('The "options" argument must be a string or object.');
  }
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
 * Node takes it where a script runs; `Script`'s constructor and `compileFunction` ignore it. rifty
 * decorates no stack either way (compat ❌ default `displayErrors` decoration).
 */
function validateDisplayErrors({ displayErrors }: RunningScriptOptions): void {
  if (displayErrors === undefined || typeof displayErrors === 'boolean') return;
  throw invalidArgumentType(
    `The "options.displayErrors" property must be of type boolean. Received ${describeInvalidType(displayErrors)}`,
  );
}

function assertSupportedScriptOptions(options: ScriptOptions, feature: string): void {
  validateInt32(options.lineOffset, 'options.lineOffset');
  validateInt32(options.columnOffset, 'options.columnOffset');
  assertSupportedRunOptions(options, feature);
  if (options.cachedData !== undefined) {
    throw new NotImplementedError(`${feature}.cachedData`);
  }
  if (options.produceCachedData) {
    throw new NotImplementedError(`${feature}.produceCachedData`);
  }
  const { importModuleDynamically } = options;
  if (importModuleDynamically === undefined) return;
  if (importModuleDynamically === constants.USE_MAIN_CONTEXT_DEFAULT_LOADER) {
    throw new NotImplementedError(`${feature}.importModuleDynamically`);
  }
  if (typeof importModuleDynamically !== 'function') {
    throw invalidArgumentType(
      `The "options.importModuleDynamically" property must be of type function. Received ${describeInvalidType(importModuleDynamically)}`,
    );
  }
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
  if (typeof value !== 'number') {
    throw invalidArgumentType(
      `The "${name}" property must be of type number. Received ${describeInvalidType(value)}`,
    );
  }
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value);
  if (value < -2147483648 || value > 2147483647) {
    throw outOfRange(name, '>= -2147483648 && <= 2147483647', value);
  }
}

function assertRunOptions(options: VmOptions | undefined, feature: string): void {
  const normalized = normalizeOptions(options);
  assertSupportedRunOptions(normalized, feature);
  validateDisplayErrors(normalized);
}

function assertSupportedCompileOptions(options: CompileFunctionOptions): void {
  // Node's compileFunction validates columnOffset before lineOffset.
  validateInt32(options.columnOffset, 'options.columnOffset');
  assertSupportedScriptOptions(options, 'vm.compileFunction');
  assertNoOffsets(options, 'vm.compileFunction');
  refuseImportCallback(options, 'vm.compileFunction');
  if (options.parsingContext !== undefined) {
    throw new NotImplementedError('vm.compileFunction.parsingContext');
  }
}

function normalizeContextCodeGeneration(
  options?: CreateContextOptions,
): ContextCodeGeneration | undefined {
  if (options === undefined) return undefined;
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw invalidArgumentType(
      `The "options" argument must be of type object. Received ${describeInvalidType(options)}`,
    );
  }
  const { name, origin, codeGeneration, microtaskMode } = options;
  if (name !== undefined && typeof name !== 'string') {
    throw invalidArgumentType(
      `The "options.name" property must be of type string. Received ${describeInvalidType(name)}`,
    );
  }
  if (origin !== undefined && typeof origin !== 'string') {
    throw invalidArgumentType(
      `The "options.origin" property must be of type string. Received ${describeInvalidType(origin)}`,
    );
  }
  if (
    codeGeneration !== undefined &&
    (typeof codeGeneration !== 'object' || codeGeneration === null || Array.isArray(codeGeneration))
  ) {
    throw invalidArgumentType(
      `The "options.codeGeneration" property must be of type object. Received ${describeInvalidType(codeGeneration)}`,
    );
  }
  if (microtaskMode !== undefined && microtaskMode !== 'afterEvaluate') {
    throw invalidArgumentValue(
      `The property 'options.microtaskMode' must be one of: 'afterEvaluate', undefined. Received ${inspectPrimitive(microtaskMode)}`,
    );
  }
  const { strings, wasm } = codeGeneration ?? {};
  if (strings !== undefined && typeof strings !== 'boolean') {
    throw invalidArgumentType(
      `The "options.codeGeneration.strings" property must be of type boolean. Received ${describeInvalidType(strings)}`,
    );
  }
  if (wasm !== undefined && typeof wasm !== 'boolean') {
    throw invalidArgumentType(
      `The "options.codeGeneration.wasm" property must be of type boolean. Received ${describeInvalidType(wasm)}`,
    );
  }
  if (origin !== undefined) throw new NotImplementedError('vm.createContext.origin');
  if (microtaskMode !== undefined) {
    throw new NotImplementedError('vm.createContext.microtaskMode');
  }
  if (codeGeneration === undefined) return undefined;
  return {
    strings: strings !== false,
    wasm: wasm !== false,
  };
}

function invalidArgumentType(message: string): TypeError {
  return Object.assign(new TypeError(message), { code: 'ERR_INVALID_ARG_TYPE' });
}

function invalidArgumentValue(message: string): TypeError {
  return Object.assign(new TypeError(message), { code: 'ERR_INVALID_ARG_VALUE' });
}

function describeInvalidType(value: unknown): string {
  if (Array.isArray(value)) return 'an instance of Array';
  if (typeof value === 'function') {
    return `function ${(value as { readonly name?: string }).name ?? ''}`;
  }
  if (typeof value === 'object' && value !== null) {
    const ctor = (value as { readonly constructor?: { readonly name?: string } }).constructor;
    return `an instance of ${ctor?.name ?? 'Object'}`;
  }
  return describeNonObject(value);
}

function runScriptInThisContext(
  code: string,
  filename: string | undefined,
  lineOffset: number,
  columnOffset: number,
): unknown {
  const sourceURL = hostScriptSourceURL(code, filename, lineOffset, columnOffset);
  const { source, shifts } = rewriteScript(code);
  if (sourceURL) setColumnShifts(sourceURL, shifts);
  return runGlobalScript(sourceURL ? `${source}\n//# sourceURL=${sourceURL}` : source);
}

const DONT_CONTEXTIFY = Symbol('vm_context_no_contextify');

/** Node's `vm.constants` (data). As an `importModuleDynamically` value it hits that option's throw. */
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
  const codeGeneration = normalizeContextCodeGeneration(options);
  if (contextObject === DONT_CONTEXTIFY) {
    throw new NotImplementedError(
      'vm.createContext.DONT_CONTEXTIFY',
      "the vm engines contextify a given object only; handing out a fresh realm's own global is not supported",
    );
  }
  if (contextObject === null) {
    throw new TypeError('The "object" argument must be of type object. Received null');
  }
  const context = (contextObject === undefined ? {} : contextObject) as T & ContextObject;
  Object.defineProperty(context, VM_CONTEXT, {
    configurable: false,
    enumerable: false,
    value: true,
  });
  selectEngine().initContext(context, codeGeneration);
  return context;
}

export function isContext(value: unknown): boolean {
  return isVmContext(value);
}

export function runInThisContext(code: string, options?: VmOptions): unknown {
  const normalized = normalizeOptions(options);
  assertSupportedScriptOptions(normalized, 'vm.runInThisContext');
  refuseImportCallback(normalized, 'vm.runInThisContext');
  validateDisplayErrors(normalized);
  return runScriptInThisContext(
    asSource(code),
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
  const normalized = normalizeOptions(options);
  assertSupportedScriptOptions(normalized, 'vm.runInContext');
  validateDisplayErrors(normalized);
  return runContextScript(
    toContextScript(asSource(code), normalized),
    contextifiedObject,
    'vm.runInContext',
  );
}

function toContextScript(code: string, options: ScriptOptions): CompiledScript {
  const { filename, lineOffset, columnOffset, importModuleDynamically } = options;
  return {
    code,
    filename,
    lineOffset,
    columnOffset,
    importCallback: importModuleDynamically !== undefined,
  };
}

function runContextScript(script: CompiledScript, context: object, feature: string): unknown {
  const engine = selectEngineForRun();
  if (!engine.checkSyntax) {
    assertNoOffsets(script, feature);
    if (script.importCallback) throw new NotImplementedError(`${feature}.importModuleDynamically`);
  }
  return engine.run(script, context as ContextObject);
}

export function runInNewContext(
  code: string,
  contextObject?: Record<string, unknown> | symbol,
  options?: VmOptions,
): unknown {
  if (contextObject === null) {
    throw new TypeError('The "object" argument must be of type object. Received null');
  }
  const context = createContext(contextObject === undefined ? {} : contextObject);
  return runInContext(code, context, options);
}

export class Script {
  readonly #script: CompiledScript;

  constructor(code: string, options?: VmOptions) {
    const normalized = normalizeOptions(options);
    assertSupportedScriptOptions(normalized, 'vm.Script');
    this.#script = toContextScript(asSource(code), normalized);
    const engine = selectEngine();
    if (engine.checkSyntax) engine.checkSyntax(this.#script);
    else refuseImportCallback(normalized, 'vm.Script');
  }

  runInThisContext(options?: VmOptions): unknown {
    assertRunOptions(options, 'vm.runInThisContext');
    const { code, filename, lineOffset, columnOffset, importCallback } = this.#script;
    if (importCallback) throw new NotImplementedError('vm.Script.importModuleDynamically');
    return runScriptInThisContext(code, filename, lineOffset ?? 0, columnOffset ?? 0);
  }

  runInContext(contextifiedObject: Record<string, unknown>, options?: VmOptions): unknown {
    assertContextified(contextifiedObject);
    assertRunOptions(options, 'vm.Script');
    return runContextScript(this.#script, contextifiedObject, 'vm.Script');
  }

  runInNewContext(contextObject?: Record<string, unknown> | symbol, options?: VmOptions): unknown {
    if (contextObject === null) {
      throw new TypeError('The "object" argument must be of type object. Received null');
    }
    assertRunOptions(options, 'vm.Script');
    const context = createContext(contextObject === undefined ? {} : contextObject);
    return runContextScript(this.#script, context, 'vm.Script');
  }
}

export function compileFunction(
  code: string,
  params: string[] = [],
  options?: CompileFunctionOptions,
): (...args: unknown[]) => unknown {
  assertSupportedCompileOptions(options ?? {});
  for (const param of params) {
    if (typeof param !== 'string') {
      throw new TypeError('Function parameters must be strings.');
    }
  }
  return new HostFunction(...params, rewriteScript(asSource(code)).source) as (
    ...args: unknown[]
  ) => unknown;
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
