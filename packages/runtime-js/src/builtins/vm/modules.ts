/**
 * `vm.Module`, `vm.SourceTextModule` and `vm.SyntheticModule` (`--experimental-vm-modules`): Node
 * v24.16.0's `lib/internal/vm/module.js`, its checks and their order, over `ModuleWrap`.
 */

import { NotImplementedError } from '@riftydev/io';
import { invalidArgValue, outOfRange } from '../../internal/node-received.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../../internal/node-validators.ts';
import type { TransformResult } from '../../module-loader/esm-ast.ts';
import type { EsmFactory } from '../../module-loader/esm-job-types.ts';
import { validateInt32 } from './compile-function.ts';
import { type Importer, NotModule, warnExperimental } from './import-callback.ts';
import { type ModuleSource, helperArguments } from './module-source.ts';
import { type ModuleRequest, ModuleWrap, moduleWraps } from './module-wrap.ts';
import { type CompiledScript, type VmEngine, isVmContext } from './types.ts';

const { validateString, validateObject, validateBoolean } = validators;

const ModuleStatusError = nodeError(
  Error,
  'ERR_VM_MODULE_STATUS',
  (_: Error, must: string) => `Module status ${must}`,
);
const AlreadyLinked = nodeError(
  Error,
  'ERR_VM_MODULE_ALREADY_LINKED',
  () => 'Module has already been linked',
);
const DifferentContext = nodeError(
  Error,
  'ERR_VM_MODULE_DIFFERENT_CONTEXT',
  () => 'Linked modules must use the same context',
);
const LinkFailure = nodeError(
  Error,
  'ERR_VM_MODULE_LINK_FAILURE',
  (_: Error, text: string) => text,
);
const LinkMismatch = nodeError(
  TypeError,
  'ERR_MODULE_LINK_MISMATCH',
  (_: Error, text: string) => text,
);
const CachedDataRejected = nodeError(
  Error,
  'ERR_VM_MODULE_CACHED_DATA_REJECTED',
  () => 'cachedData buffer was rejected',
);
const NoCachedData = nodeError(
  Error,
  'ERR_VM_MODULE_CANNOT_CREATE_CACHED_DATA',
  () => 'Cached data cannot be created for a module which has been evaluated',
);
const InvalidThis = nodeError(
  TypeError,
  'ERR_INVALID_THIS',
  (_: Error, type: string) => `Value of "this" must be of type ${type}`,
);

function validateFunction(value: unknown, name: string): void {
  if (typeof value !== 'function') throw new ERR_INVALID_ARG_TYPE(name, 'function', value);
}

function wrapOf(module: object, type: string): ModuleWrap {
  const wrap = moduleWraps.get(module);
  if (!wrap) throw new InvalidThis(type);
  return wrap;
}

let mainIds = 0;
const contextIds = new WeakMap<object, number>();
/** Node counts the modules of each context, and those of the program's own. */
function nextIdentifier(context: object | undefined): string {
  if (!context) return `vm:module(${mainIds++})`;
  const id = contextIds.get(context) ?? 0;
  contextIds.set(context, id + 1);
  return `vm:module(${id})`;
}

const NO_CODE: Omit<TransformResult, 'linkedExports'> = {
  body: '',
  columnShifts: [],
  staticImports: [],
  hasTopLevelAwait: false,
  asyncContext: undefined,
  instantiationBody: '',
  needsGeneratorInstantiation: true,
  helpers: {} as TransformResult['helpers'],
};

function syntheticWrap(url: string, names: readonly string[], evaluate: () => void): ModuleWrap {
  const linkedExports = {
    explicitNames: new Set(names),
    localExports: names.map((name) => ({ local: name, exported: name })),
    importBindings: [],
    importRequirements: [],
    namedReexports: [],
    namespaceReexports: [],
    starSpecifiers: [],
  };
  const wrap = new ModuleWrap(
    url,
    [],
    { ...NO_CODE, linkedExports },
    {
      factory: () =>
        function* () {
          yield;
          evaluate();
        } as never,
    },
    '',
    Object.fromEntries(names.map((name) => [name, undefined])),
  );
  wrap.link([]);
  wrap.instantiate();
  return wrap;
}

interface ModuleOptions {
  readonly identifier?: unknown;
  readonly context?: unknown;
}

/** Compiles a module's text; `make`: the function `helperArguments` call. */
export type CompileModule = (
  script: CompiledScript,
  context: object | undefined,
) => {
  readonly source: ModuleSource;
  readonly importModule: Importer;
  readonly make: (...helpers: unknown[]) => unknown;
};

const LINK = Symbol('kLink');
type Linker = (specifier: string, referrer: object, extra: object) => unknown;

/** Made once, by the file's first use; `contextEngine`: the engine that has the contexts. */
let classes: Readonly<Record<string, unknown>> | undefined;
export function moduleClasses(
  contextEngine: () => VmEngine,
  compile: CompileModule,
): Readonly<Record<string, unknown>> {
  classes ??= makeClasses(contextEngine, compile);
  return classes;
}

function makeClasses(contextEngine: () => VmEngine, compile: CompileModule) {
  /** `make`: the wrap, once Node's checks of the options have passed. */
  type Make = (module: object, identifier: string, context: object | undefined) => ModuleWrap;

  class Module {
    readonly #context: object | undefined;

    // Its own classes pass `make`; Node's constructor has one parameter.
    constructor(options: ModuleOptions, make: Make = undefined as never) {
      warnExperimental('VM Modules');
      if (new.target === Module) throw new TypeError('Module is not a constructor');
      const { context, identifier } = options;
      if (context !== undefined) {
        validateObject(context, 'context');
        if (!isVmContext(context))
          throw new ERR_INVALID_ARG_TYPE('options.context', 'vm.Context', context);
        if (contextEngine().name !== 'host')
          throw new NotImplementedError(
            `vm.${new.target.name}.context`,
            'the quickjs engine runs scripts only; modules need the default vm engine',
          );
      }
      if (identifier !== undefined) validateString(identifier, 'options.identifier');
      this.#context = context as object | undefined;
      const url = (identifier as string | undefined) ?? nextIdentifier(this.#context);
      moduleWraps.set(this, make(this, url, this.#context));
    }

    get identifier(): string {
      return wrapOf(this, 'Module').url;
    }

    get context(): object | undefined {
      wrapOf(this, 'Module');
      return this.#context;
    }

    get namespace(): object {
      const { status, namespace } = wrapOf(this, 'Module');
      if (status === 'unlinked') throw new ModuleStatusError('must not be unlinked or linking');
      return namespace;
    }

    get status(): string {
      return wrapOf(this, 'Module').status;
    }

    get error(): unknown {
      const { status, error } = wrapOf(this, 'Module');
      if (status !== 'errored') throw new ModuleStatusError('must be errored');
      return error;
    }

    async link(linker: Linker): Promise<void> {
      const wrap = wrapOf(this, 'Module');
      validateFunction(linker, 'linker');
      if (this.status === 'linked') throw new AlreadyLinked();
      if (this.status !== 'unlinked') throw new ModuleStatusError('must be unlinked');
      await (this as unknown as SourceTextModule)[LINK](linker);
      instantiate(wrap);
    }

    evaluate(options: Record<string, unknown> = {}): Promise<undefined> {
      try {
        const wrap = wrapOf(this, 'Module');
        validateObject(options, 'options');
        const { timeout, breakOnSigint = false } = options;
        if (timeout !== undefined) validateTimeout(timeout);
        validateBoolean(breakOnSigint, 'options.breakOnSigint');
        const { status } = wrap;
        if (status !== 'linked' && status !== 'evaluated' && status !== 'errored')
          throw new ModuleStatusError('must be one of linked, evaluated, or errored');
        if (timeout !== undefined) throw new NotImplementedError('vm.Module.evaluate.timeout');
        if (breakOnSigint) throw new NotImplementedError('vm.Module.evaluate.breakOnSigint');
        return wrap.evaluate();
      } catch (error) {
        return Promise.reject(error);
      }
    }

    [Symbol.for('nodejs.util.inspect.custom')](
      depth: unknown,
      options: object,
      inspect: (value: unknown, options: object) => string,
    ): unknown {
      wrapOf(this, 'Module');
      if (typeof depth === 'number' && depth < 0) return this;
      const { status, identifier, context, constructor } = this;
      const shown = Object.assign(Object.create(Object.getPrototypeOf(this)) as object, {});
      for (const [key, value] of Object.entries({ status, identifier, context }))
        Object.defineProperty(shown, key, { value, enumerable: true });
      Object.defineProperty(shown, Symbol.toStringTag, { value: constructor.name });
      return inspect(shown, { ...options, customInspect: false });
    }
  }

  const NO_ERROR = Symbol('kNoError');

  class SourceTextModule extends Module {
    #error: unknown = NO_ERROR;
    #linking = false;
    #dependencySpecifiers: readonly string[] | undefined;

    constructor(sourceText: string, options: Record<string, unknown> = {}) {
      validateString(sourceText, 'sourceText');
      validateObject(options, 'options');
      const {
        lineOffset = 0,
        columnOffset = 0,
        initializeImportMeta,
        importModuleDynamically,
        context,
        identifier,
        cachedData,
      } = options;
      validateInt32(lineOffset, 'options.lineOffset');
      validateInt32(columnOffset, 'options.columnOffset');
      if (initializeImportMeta !== undefined)
        validateFunction(initializeImportMeta, 'options.initializeImportMeta');
      if (importModuleDynamically !== undefined)
        validateFunction(importModuleDynamically, 'options.importModuleDynamically');
      if (cachedData !== undefined && !ArrayBuffer.isView(cachedData))
        throw new ERR_INVALID_ARG_TYPE(
          'options.cachedData',
          ['Buffer', 'TypedArray', 'DataView'],
          cachedData,
        );
      super({ context, identifier }, (module, filename, inContext) => {
        const script: CompiledScript = {
          code: sourceText,
          filename,
          lineOffset,
          columnOffset,
          importModule: importModuleDynamically,
          referrer: module,
        };
        const wrap = sourceWrap(
          script,
          compile(script, inContext),
          initializeImportMeta as InitializeMeta,
        );
        // V8's code cache is out of JS's reach: none given can fit.
        if (cachedData !== undefined) throw new CachedDataRejected();
        return wrap;
      });
    }

    async [LINK](linker: Linker): Promise<void> {
      const wrap = wrapOf(this, 'SourceTextModule');
      this.#linking = true;
      const link = async (result: unknown, specifier: string): Promise<ModuleWrap> => {
        const module = (await result) as SourceTextModule;
        const linked = linkable(module, this);
        if (module.status === 'errored')
          throw Object.assign(
            new LinkFailure(`request for '${specifier}' resolved to an errored module`),
            { cause: module.error },
          );
        if (module.status === 'unlinked') await module[LINK](linker);
        return linked;
      };
      const modules: Promise<ModuleWrap>[] = [];
      // A `linker` that throws here leaves the module `linking`, as Node.
      for (const { specifier, attributes } of wrap.requests)
        modules.push(link(linker(specifier, this, { attributes, assert: attributes }), specifier));
      try {
        wrap.link(await Promise.all(modules));
      } catch (error) {
        this.#error = error;
        throw error;
      } finally {
        this.#linking = false;
      }
    }

    linkRequests(modules: readonly unknown[]): void {
      const wrap = wrapOf(this, 'SourceTextModule');
      if (this.status !== 'unlinked') throw new ModuleStatusError('must be unlinked');
      if (!Array.isArray(modules)) throw new ERR_INVALID_ARG_TYPE('modules', 'Array', modules);
      const { length } = wrap.requests;
      if (modules.length !== length)
        throw new LinkMismatch(`Expected ${length} modules, got ${modules.length}`);
      wrap.link(modules.map((module) => linkable(module, this)));
    }

    instantiate(): void {
      const wrap = wrapOf(this, 'SourceTextModule');
      if (this.status !== 'unlinked') throw new ModuleStatusError('must be unlinked');
      instantiate(wrap);
    }

    get dependencySpecifiers(): readonly string[] {
      this.#dependencySpecifiers ??= Object.freeze(
        this.moduleRequests.map(({ specifier }) => specifier),
      );
      return this.#dependencySpecifiers;
    }

    get moduleRequests(): readonly ModuleRequest[] {
      return wrapOf(this, 'SourceTextModule').requests;
    }

    override get status(): string {
      if (this.#error !== NO_ERROR) return 'errored';
      return this.#linking ? 'linking' : super.status;
    }

    override get error(): unknown {
      return this.#error === NO_ERROR ? super.error : this.#error;
    }

    hasAsyncGraph(): boolean {
      const wrap = wrapOf(this, 'SourceTextModule');
      if (wrap.status === 'unlinked') throw new ModuleStatusError('must be instantiated');
      return wrap.hasAsyncGraph;
    }

    hasTopLevelAwait(): boolean {
      return wrapOf(this, 'SourceTextModule').hasTopLevelAwait;
    }

    createCachedData(): never {
      const { status } = this;
      if (status === 'evaluating' || status === 'evaluated' || status === 'errored')
        throw new NoCachedData();
      throw new NotImplementedError('vm.SourceTextModule.createCachedData');
    }
  }

  class SyntheticModule extends Module {
    constructor(
      exportNames: readonly string[],
      evaluateCallback: (this: object) => unknown,
      options: Record<string, unknown> = {},
    ) {
      if (!Array.isArray(exportNames) || exportNames.some((name) => typeof name !== 'string'))
        throw new ERR_INVALID_ARG_TYPE('exportNames', 'Array of unique strings', exportNames);
      for (const [i, name] of exportNames.entries())
        if (exportNames.includes(name, i + 1))
          throw invalidArgValue(`exportNames.${name}`, name, 'is duplicated');
      validateFunction(evaluateCallback, 'evaluateCallback');
      validateObject(options, 'options');
      const { context, identifier } = options;
      super({ context, identifier }, (module, url) =>
        syntheticWrap(url, exportNames, () => {
          Reflect.apply(evaluateCallback, module, []);
        }),
      );
    }

    /** Nothing to link; not `async`, as Node's. */
    override link(): Promise<void> {
      wrapOf(this, 'SyntheticModule');
      return undefined as unknown as Promise<void>;
    }

    setExport(name: string, value: unknown): void {
      const wrap = wrapOf(this, 'SyntheticModule');
      validateString(name, 'name');
      wrap.setExport(name, value);
    }
  }

  function linkable(module: unknown, importer: Module): ModuleWrap {
    const wrap = moduleWraps.get(module as object);
    if (!wrap) throw new NotModule();
    if ((module as Module).context !== importer.context) throw new DifferentContext();
    return wrap;
  }

  // Node's classes are enumerable properties of `node:vm`, in this order.
  return { Module, SourceTextModule, SyntheticModule };
}

function validateTimeout(value: unknown): void {
  const name = 'options.timeout';
  if (typeof value !== 'number') throw new ERR_INVALID_ARG_TYPE(name, 'number', value);
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value);
  if (value < 1 || value > 4294967295) throw outOfRange(name, '>= 1 && <= 4294967295', value);
}

function instantiate(wrap: ModuleWrap): void {
  const failure = wrap.notLinked();
  if (failure) throw new LinkFailure(failure);
  wrap.instantiate();
}

type InitializeMeta = ((meta: object, module: object) => unknown) | undefined;

function sourceWrap(
  script: CompiledScript,
  { source, importModule, make }: ReturnType<CompileModule>,
  initialize: InitializeMeta,
): ModuleWrap {
  const { transformed, requests } = source;
  const importMeta = Object.create(null) as object;
  // V8 asks at the first `import.meta`; here as the module starts, if it has one.
  let asks = initialize !== undefined && transformed.body.includes(transformed.helpers.importMeta);
  const factory: EsmFactory = (_import, importStatic, slots, _resolve, rebuild) => {
    const rebuildExports = () => {
      if (asks) {
        asks = false;
        initialize?.(importMeta, script.referrer as object);
      }
      rebuild();
    };
    return make(
      ...helperArguments({
        importStatic,
        slots,
        rebuildExports,
        importMeta,
        runtimeObject: Object,
        dynamicImport: importModule,
      }),
    ) as ReturnType<EsmFactory>;
  };
  const run = source.direct ? { directFactory: factory as never } : { factory };
  return new ModuleWrap(script.filename as string, requests, transformed, run, script.code);
}
