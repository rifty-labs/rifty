/**
 * What `node-source-map.js` carries beside Node v24.16.0's `internal/source_map/*` (ADR-0670): their
 * inputs from outside the generated set, and rifty's use of them. No import of a value: the generator
 * prints this file into that one, and the runtime hands its own parts over ({@link SourceMapHost}).
 */
import type { StackFormat } from '../internal/error-stack-hook.ts';
import { sourceMappingURLOf } from './mapping-url.ts';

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
}

export type SourceMapClass = new (payload: object, options?: object) => object;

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
  primordials: object,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
) => (id: string) => unknown;

/** The runtime's parts, by reference. */
export interface SourceMapHost {
  readonly primordials: object;
  readonly loadBuiltin: (id: string) => unknown;
  readonly kIsNodeError: symbol;
  /** A file of the program, as Node's `utf8`. */
  readonly readText: (path: string) => string;
  readonly validators: { readonly validateObject: unknown; readonly validateBoolean: unknown };
  readonly URLConstructor: typeof URL;
  readonly parse: typeof import('acorn').parse;
  /** Takes the place of Node's `SourceMap`, so `module.SourceMap` is there before the file is. */
  readonly exposed: (real: SourceMapClass) => SourceMapClass;
}

export interface SourceMaps {
  readonly SourceMap: SourceMapClass;
  readonly findSourceMap: NodeSourceMaps['findSourceMap'];
  readonly prepareStackTrace: StackFormat;
  /** Reads the maps of `modules`, each as Node did at its load; then `now` holds. */
  keep(modules: readonly MappedModule[], now: SourceMapsSupport): void;
  /** Without the maps kept so far: their program ended. */
  forget(): void;
  /** Whether a kept map names `url` as a source. */
  isSource(url: string): boolean;
}

/** Where Node's cache keeps a module's map: on the object rifty gives it for that module. */
const DATA = Symbol('source_map_data');

export function openSourceMaps(create: CreateNodeSourceMap, host: SourceMapHost): SourceMaps {
  const { URLConstructor, loadBuiltin, validators } = host;
  const url = loadBuiltin('url') as Pick<
    typeof import('../builtins/url.ts'),
    'pathToFileURL' | 'fileURLToPath'
  >;
  const isAbsolute = (path: string): boolean => path[0] === '/';
  const parseURL = (input: string, base?: string): URL | null => {
    try {
      return new URLConstructor(input, base);
    } catch {
      return null;
    }
  };
  const bindings: Readonly<Record<string, unknown>> = {
    buffer: loadBuiltin('buffer'),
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
        if (isAbsolute(name)) return url.pathToFileURL(name).href;
        return name.startsWith('file://') || parseURL(name) !== null ? name : undefined;
      },
    },
    'internal/url': {
      URL: URLConstructor,
      URLParse: parseURL,
      fileURLToPath: url.fileURLToPath,
      pathToFileURL: url.pathToFileURL,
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
    util: { privateSymbols: { source_map_data_private_symbol: DATA } },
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
  own.SourceMap = host.exposed(SourceMap);
  const node = require('internal/source_map/source_map_cache') as NodeSourceMaps;
  const { prepareStackTraceWithSourceMaps } =
    require('internal/source_map/prepare_stack_trace') as {
      prepareStackTraceWithSourceMaps: StackFormat;
    };
  const setSupport = (support: SourceMapsSupport): void =>
    node.setSourceMapsSupport(support.enabled, support);
  /** What Node's cache holds weakly, by file: its last module, as the frames' record keeps. */
  const instances = new Map<string, object>();
  return {
    SourceMap,
    findSourceMap: node.findSourceMap,
    prepareStackTrace: prepareStackTraceWithSourceMaps,
    keep(modules, now) {
      for (const { file, source, support } of modules) {
        const mappingURL = sourceMappingURLOf(host.parse, source);
        if (mappingURL === undefined) continue;
        setSupport(support);
        const instance = {};
        node.maybeCacheSourceMap(file, source, instance, false, undefined, mappingURL);
        instances.set(file, instance);
      }
      setSupport(now);
    },
    forget() {
      for (const instance of instances.values()) Reflect.set(instance, DATA, { data: null });
      instances.clear();
    },
    isSource: (source) =>
      Object.values(node.sourceMapCacheToObject() ?? {}).some(({ data }) =>
        data?.sources.includes(source),
      ),
  };
}
