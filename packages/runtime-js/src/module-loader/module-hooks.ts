/**
 * Port of Node.js v24.16.0 `lib/internal/modules/customization_hooks.js`, Copyright Node.js
 * contributors, MIT (`node-cli-info/generated/node.LICENSE`): the chains of
 * `module.registerHooks()`, one set per loader generation (Node: per thread). Last registered runs
 * first; the loader's own step ends the chain (`hooked-loading.ts`).
 */
import { ERR_INVALID_ARG_TYPE, nodeError } from '../internal/node-validators.ts';

export interface HookResolveContext {
  parentURL: string | undefined;
  importAttributes: ImportAttributes | undefined;
  conditions: readonly string[];
}
export interface HookLoadContext {
  format: string | null | undefined;
  importAttributes: ImportAttributes | undefined;
  conditions: readonly string[];
}
export type ImportAttributes = Readonly<Record<string, string>>;
export interface HookResolveResult {
  readonly url: string;
  readonly format?: string | null | undefined;
  readonly importAttributes?: ImportAttributes | undefined;
}
export type HookSource = string | ArrayBuffer | ArrayBufferView | null | undefined;
export interface HookLoadResult {
  readonly format?: string | null | undefined;
  source?: HookSource;
  readonly shouldBeReloadedByCJSLoader?: unknown;
}

type Step<C> = (subject: string, context: C) => unknown;
type Hook = (subject: string, context: object, next: Step<object>) => unknown;
type HookName = 'resolve' | 'load';
interface Registered {
  readonly resolve: Hook | undefined;
  readonly load: Hook | undefined;
}

/** Node `determineSpecificType`, `type …` in this message. */
const ERR_INVALID_RETURN_PROPERTY_VALUE = nodeError(
  TypeError,
  'ERR_INVALID_RETURN_PROPERTY_VALUE',
  (_: Error, input: string, name: string, prop: string, value: unknown) => {
    const received = new ERR_INVALID_ARG_TYPE('v', 'x', value).message;
    const type = received.slice(received.indexOf('Received ') + 'Received '.length);
    return `Expected ${input} to be returned for the "${prop}" from the "${name}" hook but got ${type}.`;
  },
);

const isBinary = (value: unknown): value is ArrayBuffer | ArrayBufferView =>
  ArrayBuffer.isView(value) ||
  value instanceof ArrayBuffer ||
  (typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer);

function buildChain<C extends object>(
  hooks: readonly Registered[],
  name: HookName,
  defaultStep: Step<C>,
  validate: (subject: string, result: unknown) => unknown,
  merged: C,
): Step<C> {
  let lastRun = hooks.length;
  const wrap = (index: number, step: Hook | Step<C>, next?: Step<C>): Step<C> =>
    function nextStep(subject, context) {
      lastRun = index;
      if (context && context !== merged) Object.assign(merged, context);
      const result = (step as Hook)(subject, merged, next as Step<object>) as {
        shortCircuit?: unknown;
      };
      if (lastRun > 0 && lastRun === index && !result.shortCircuit)
        throw new ERR_INVALID_RETURN_PROPERTY_VALUE(
          'true',
          name,
          'shortCircuit',
          result.shortCircuit,
        );
      return validate(subject, result);
    };
  let chain = wrap(0, defaultStep);
  hooks.forEach((hook, index) => {
    chain = wrap(index + 1, hook[name] as Hook, chain);
  });
  return chain;
}

function validateResolve(_specifier: string, result: unknown): HookResolveResult {
  const { url, format, importAttributes } = result as Record<string, unknown>;
  if (typeof url !== 'string')
    throw new ERR_INVALID_RETURN_PROPERTY_VALUE('a URL string', 'resolve', 'url', url);
  if (format && typeof format !== 'string')
    throw new ERR_INVALID_RETURN_PROPERTY_VALUE('a string', 'resolve', 'format', format);
  if (importAttributes && typeof importAttributes !== 'object')
    throw new ERR_INVALID_RETURN_PROPERTY_VALUE(
      'an object',
      'resolve',
      'importAttributes',
      importAttributes,
    );
  return { __proto__: null, url, format, importAttributes } as unknown as HookResolveResult;
}

/** `import` takes a nullish CommonJS source: the file is read again (Node `validateLoadSloppy`). */
const validateLoad =
  (route: 'import' | 'require') =>
  (url: string, result: unknown): unknown => {
    const { source, format } = result as Record<string, unknown>;
    const reread = route === 'import' && format === 'commonjs' && source == null;
    if (
      !reread &&
      !url.startsWith('node:') &&
      typeof source !== 'string' &&
      !isBinary(source) &&
      format !== 'addon'
    )
      throw new ERR_INVALID_RETURN_PROPERTY_VALUE(
        'a string, an ArrayBuffer, or a TypedArray',
        'load',
        'source',
        source,
      );
    if (typeof format !== 'string' && format !== undefined)
      throw new ERR_INVALID_RETURN_PROPERTY_VALUE('a string', 'load', 'format', format);
    return result;
  };

const TEXT_FORMATS: ReadonlySet<unknown> = new Set([
  undefined,
  'module',
  'commonjs',
  'json',
  'module-typescript',
  'commonjs-typescript',
  'typescript',
  // rifty's own (ADR-0067).
  'text',
]);

export class ModuleHookChains {
  /**
   * The loader's one question on its fast path: whether any hook was ever registered. One that has
   * gone leaves modules that load on under it, and URLs only it could name.
   */
  active = false;
  #resolve: Registered[] = [];
  #load: Registered[] = [];

  get resolves(): boolean {
    return this.#resolve.length > 0;
  }

  /** Whether a `load` hook is registered now. */
  get loads(): boolean {
    return this.#load.length > 0;
  }

  register(hooks: unknown): object {
    // As Node, its destructuring of nothing is the error.
    const { resolve, load } = hooks as { readonly resolve?: unknown; readonly load?: unknown };
    for (const [name, hook] of [
      ['resolve', resolve],
      ['load', load],
    ] as const)
      if (hook && typeof hook !== 'function')
        throw new ERR_INVALID_ARG_TYPE(`hooks.${name}`, 'function', hook);
    const remove = (entry: object): void => {
      this.#resolve = this.#resolve.filter((own) => own !== entry);
      this.#load = this.#load.filter((own) => own !== entry);
    };
    // Named by a property key: a bundler renames a class declaration (ADR-0571).
    const { ModuleHooks } = {
      ModuleHooks: class {
        readonly resolve = resolve as Hook | undefined;
        readonly load = load as Hook | undefined;
        deregister(): void {
          remove(this);
        }
      },
    };
    const entry = new ModuleHooks();
    // New arrays: a chain that runs now keeps its own.
    if (resolve) this.#resolve = [...this.#resolve, entry];
    if (load) this.#load = [...this.#load, entry];
    this.active ||= Boolean(resolve || load);
    return Object.freeze(entry);
  }

  resolve(
    specifier: string,
    context: HookResolveContext,
    defaultStep: Step<HookResolveContext>,
  ): HookResolveResult {
    if (this.#resolve.length === 0) return defaultStep(specifier, context) as HookResolveResult;
    const chain = buildChain(this.#resolve, 'resolve', defaultStep, validateResolve, context);
    return chain(specifier, context) as HookResolveResult;
  }

  /** Text formats come back as text. */
  load(
    url: string,
    context: HookLoadContext,
    defaultStep: Step<HookLoadContext>,
    route: 'import' | 'require',
  ): HookLoadResult {
    if (this.#load.length === 0) return defaultStep(url, context) as HookLoadResult;
    const chain = buildChain(this.#load, 'load', defaultStep, validateLoad(route), context);
    const result = chain(url, context) as HookLoadResult;
    if (isBinary(result.source) && TEXT_FORMATS.has(result.format))
      result.source = new TextDecoder().decode(result.source);
    return result;
  }
}
