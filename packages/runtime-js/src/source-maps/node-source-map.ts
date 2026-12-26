/**
 * What `node-source-map.js` carries beside Node v24.16.0's `internal/source_map/*` (ADR-0670): their
 * inputs from outside the generated set, and rifty's use of them. No import of a value: the generator
 * prints this file into that one, and the runtime hands its own parts over ({@link SourceMapHost}).
 */
import type { StackFormat } from '../internal/error-stack-hook.ts';
import { magicComment } from './mapping-url.ts';

type RuntimePrimordials = typeof import('@riftydev/io').primordials;

export interface SourceMapsSupport {
  readonly enabled: boolean;
  readonly nodeModules: boolean;
  readonly generatedCode: boolean;
}

/** A module that names a map, loaded while `support` held. */
export interface MappedModule {
  readonly file: string;
  readonly source: string;
  readonly support: SourceMapsSupport;
  /** A CommonJS one: Node lets go of the map with it. */
  readonly module: object | undefined;
}

/** `module.SourceMap`'s. */
export interface SourceMapMembers {
  readonly payload: object;
  readonly lineLengths: number[] | undefined;
  findEntry(lineOffset: number, columnOffset: number): object;
  findOrigin(lineNumber: number, columnNumber: number): object;
}
export type SourceMapClass = new (payload: object, options?: object) => SourceMapMembers;

/** The members of `internal/source_map/source_map_cache` rifty calls. */
interface NodeSourceMaps {
  findSourceMap(sourceURL: unknown): object | undefined;
  setSourceMapsSupport(enabled: boolean, options: SourceMapsSupport): void;
  maybeCacheSourceMap(
    filename: string,
    content: string,
    moduleInstance: object,
    isGeneratedSource: boolean,
    sourceURL: string | undefined,
    sourceMapURL: string,
  ): void;
  /** Every module's map, by its URL. */
  sourceMapCacheToObject():
    | Record<string, { readonly data: { readonly sources: readonly string[] } | null }>
    | undefined;
}

export type CreateNodeSourceMap = (
  primordials: RuntimePrimordials,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
) => (id: string) => unknown;

/** The runtime's parts, by reference. */
export interface SourceMapHost {
  readonly primordials: RuntimePrimordials;
  /** The built-in, for what esbuild prints: a program may have replaced its own by now. */
  readonly Object: ObjectConstructor;
  readonly buffer: object;
  readonly kIsNodeError: symbol;
  /** A file of the program, as Node's `utf8`. */
  readonly readText: (path: string) => string;
  readonly validators: { readonly validateObject: unknown; readonly validateBoolean: unknown };
  readonly URLConstructor: typeof URL;
  readonly pathToFileURL: (path: string) => URL;
  readonly fileURLToPath: (url: string | URL) => string;
  readonly parse: typeof import('acorn').parse;
  /** Takes the place of Node's `SourceMap`: `module.SourceMap`, there before the file is. */
  readonly exposed: SourceMapClass;
}

export interface SourceMaps {
  readonly SourceMap: SourceMapClass;
  readonly findSourceMap: NodeSourceMaps['findSourceMap'];
  readonly prepareStackTrace: StackFormat;
  /** Takes `modules` out and reads their maps, each as Node did at its load; then `now` holds. */
  keep(modules: Map<string, MappedModule>, now: SourceMapsSupport): void;
  /** Whether a kept map names `url` as a source. */
  isSource(url: string): boolean;
}

export function openSourceMaps(create: CreateNodeSourceMap, host: SourceMapHost): SourceMaps {
  const { URLConstructor, pathToFileURL, fileURLToPath, validators } = host;
  const { SafeMap, SafeWeakMap, Symbol } = host.primordials;
  const isAbsolute = (path: string): boolean => path[0] === '/';
  const parseURL = (input: string, base?: string): URL | null => {
    try {
      return new URLConstructor(input, base);
    } catch {
      return null;
    }
  };
  const bindings: Readonly<Record<string, unknown>> = {
    buffer: host.buffer,
    fs: { readFileSync: (path: string) => host.readText(path) },
    'internal/errors': {
      kIsNodeError: host.kIsNodeError,
      // The switch is the start's (`index.ts`), which asks for the formatter.
      defaultPrepareStackTrace: undefined,
      setInternalPrepareStackTrace() {},
    },
    'internal/modules/helpers': {
      normalizeReferrerURL(name: string | null | undefined): string | undefined {
        if (name === null || name === undefined) return undefined;
        if (isAbsolute(name)) return pathToFileURL(name).href;
        return name.startsWith('file://') || parseURL(name) !== null ? name : undefined;
      },
    },
    'internal/url': {
      URL: URLConstructor,
      URLParse: parseURL,
      fileURLToPath,
      pathToFileURL,
    },
    // `NODE_DEBUG=source_map` prints nothing (compat modules.md "Source maps").
    'internal/util/debuglog': { debuglog: () => () => {} },
    // Read by the source line above a fatal report only, which rifty does not print.
    'internal/util/inspect': { getStringWidth: undefined },
    'internal/validators': validators,
    path: { isAbsolute },
  };
  const internalBindings: Readonly<Record<string, unknown>> = {
    errors: { setSourceMapsEnabled() {}, setGetSourceMapErrorSource() {} },
    util: { privateSymbols: { source_map_data_private_symbol: Symbol('source_map_data') } },
  };
  const require = create(
    host.primordials,
    (id) => internalBindings[id],
    (id) => bindings[id],
    // `NODE_V8_COVERAGE` collects nothing here.
    { env: {} },
  );
  const own = require('internal/source_map/source_map') as { SourceMap: SourceMapClass };
  const { SourceMap } = own;
  own.SourceMap = host.exposed;
  const node = require('internal/source_map/source_map_cache') as NodeSourceMaps;
  const { prepareStackTraceWithSourceMaps } =
    require('internal/source_map/prepare_stack_trace') as {
      prepareStackTraceWithSourceMaps: StackFormat;
    };
  const setSupport = (support: SourceMapsSupport): void =>
    node.setSourceMapsSupport(support.enabled, support);
  /** What Node's cache holds weakly and puts the map on: an ES module's stays, a `module` keeps its own. */
  const esm = new SafeMap<string, object>();
  const cjs = new SafeWeakMap<object, object>();
  function instanceOf(url: string, module: object | undefined): object {
    const instance = (module && cjs.get(module)) ?? {};
    if (module === undefined) esm.set(url, instance);
    else cjs.set(module, instance);
    return instance;
  }
  return {
    SourceMap,
    findSourceMap: node.findSourceMap,
    prepareStackTrace: prepareStackTraceWithSourceMaps,
    keep(modules, now) {
      try {
        for (const [url, { file, source, support, module }] of modules) {
          modules.delete(url);
          const mappingURL = magicComment(host, source, 'sourceMappingURL');
          if (mappingURL === undefined) continue;
          setSupport(support);
          const named = magicComment(host, source, 'sourceURL');
          const instance = instanceOf(url, module);
          node.maybeCacheSourceMap(file, source, instance, false, named, mappingURL);
        }
      } finally {
        setSupport(now);
      }
    },
    isSource: (source) =>
      Object.values(node.sourceMapCacheToObject() ?? {}).some(({ data }) =>
        data?.sources.includes(source),
      ),
  };
}
