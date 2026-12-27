/**
 * Shared `vm` types + the {@link VmEngine} interface the dispatcher
 * (`vm/index.ts`) selects between (`host` default, `quickjs` opt-in — ADR-0674, ADR-0142 /
 * T17). `runInThisContext` is deliberately NOT on the engine: it always runs in
 * the host realm via `(0,eval)` and never goes through a sandbox engine.
 */

/**
 * Marks a contextified object. `Symbol.for` (cross-realm registry) keeps the key
 * stable across module instances so an object contextified by one path is still
 * recognised by another.
 */
export const VM_CONTEXT = Symbol.for('rifty.vm.context');

export interface ContextCodeGeneration {
  readonly strings: boolean;
  readonly wasm: boolean;
}

export type ContextObject = Record<string, unknown> & { [VM_CONTEXT]?: true };

/** Shared `vm.isContext` predicate (used by the public surface and the engines). */
export function isVmContext(value: unknown): boolean {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    (value as ContextObject)[VM_CONTEXT] === true
  );
}

/** A precompiled `vm.Script` payload. Engines memoise their own state by identity. */
export interface CompiledScript {
  readonly code: string;
  readonly filename?: string;
  readonly lineOffset?: number;
  readonly columnOffset?: number;
  /** `importModuleDynamically`: a function or `vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER`. */
  readonly importModule?: unknown;
  /** What the function gets as its `referrer`: the `vm.Script` or the compiled function. */
  readonly referrer?: object | undefined;
}

/** The `host` engine, which also compiles functions outside any context. */
export interface HostVmEngine extends VmEngine {
  createGlobal(codeGeneration?: ContextCodeGeneration): ContextObject;
  /** `vm.compileFunction`, its arguments' checks included; `mainLoader`: `USE_MAIN_CONTEXT_DEFAULT_LOADER`; `caller`: whose callers a `SyntaxError`'s stack starts at. */
  compileFunction(
    code: unknown,
    params: unknown,
    options: unknown,
    mainLoader: symbol,
    caller: (...args: never[]) => unknown,
    contextEngine: () => VmEngine,
  ): (...args: unknown[]) => unknown;
}

/** Sandbox-API engine. runInThisContext is NOT here — it stays host-realm in index.ts. */
export interface VmEngine {
  readonly name: 'quickjs' | 'host';
  /** Called when a fresh object is contextified (createContext). */
  initContext(context: ContextObject, codeGeneration?: ContextCodeGeneration): void;
  /** The global object of a new context made for no object (`DONT_CONTEXTIFY`), where the engine can. */
  createGlobal?(codeGeneration?: ContextCodeGeneration): ContextObject;
  /** Run a script against a contextified object; return the completion value. */
  run(script: CompiledScript, context: ContextObject): unknown;
  /**
   * Throws the engine's own error for `code` that is not a script; runs nothing. An engine that has it
   * also knows a script's offsets and `import()`; the dispatcher refuses these options otherwise.
   */
  readonly checkSyntax?: (script: CompiledScript) => void;
  /**
   * Release engine state when the context is torn down. Reserved seam: no
   * dispatcher/public caller today — production teardown is GC-only (the
   * ContextObject finalizer marks the lifetime controller pending, mirroring Node's
   * lack of vm-context teardown). Kept for the M11 embeddable sandbox teardown
   * contract. TODO(backlog: runtime-js/vm-unwired-seams)
   */
  disposeContext(context: ContextObject): void;
}
