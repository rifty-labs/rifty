/**
 * What `node-source-map.js` carries beside Node v24.16.0's `internal/source_map/*` (ADR-0670): their
 * inputs from outside the generated set, and rifty's use of them. No import of a value: the generator
 * prints this file into that one, and the runtime hands its own parts over ({@link SourceMapHost}).
 */
import type { SafeMapLike, SafeWeakRefLike } from '@riftydev/io';
import type { StackFormat } from '../internal/error-stack-hook.ts';

type RuntimePrimordials = typeof import('@riftydev/io').primordials;

export interface SourceMapsSupport {
  readonly enabled: boolean;
  readonly nodeModules: boolean;
  readonly generatedCode: boolean;
}

/** A file of the tree a module was read from. */
export type ReadFile = (path: string) => Uint8Array;

/** One load of a file that names a map, while `support` held. */
export interface MappedFile {
  readonly file: string;
  readonly source: string;
  readonly mappingURL: string;
  /** Its `sourceURL`: a second name of the map. */
  readonly alias: string | undefined;
  readonly support: SourceMapsSupport;
  /** Its loader's tree: a map beside it and the map's sources are read there. */
  readonly read: ReadFile;
}

/** The files compiled as one module, by URL and alias, until they are read; Node puts the map on it. */
export type MappedModule = SafeMapLike<string, MappedFile> & Iterable<[string, MappedFile]>;

/** By URL and alias, a later load in place of the one before; weak, as Node's cache. */
export type PendingMaps = SafeMapLike<string, SafeWeakRefLike<MappedModule>> &
  Iterable<[string, SafeWeakRefLike<MappedModule>]> & { readonly size: number };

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
  getSourceLine(map: object, source: string, line: number): string | undefined;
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
    | Record<
        string,
        { readonly data: { readonly sources: readonly string[] } | null; readonly url: unknown }
      >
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
  /** Its `from`, taken before a program's own. */
  readonly Buffer: {
    from(data: string, encoding: 'base64'): { toString(encoding: 'utf8'): string };
  };
  readonly kIsNodeError: symbol;
  /** A file of a program, as Node's `utf8`. */
  readonly decode: (bytes: Uint8Array) => string;
  readonly getStringWidth: (text: string) => number;
  readonly validators: { readonly validateObject: unknown; readonly validateBoolean: unknown };
  readonly URLConstructor: typeof URL;
  readonly pathToFileURL: (path: string) => URL;
  readonly fileURLToPath: (url: string | URL) => string;
  /** `NODE_V8_COVERAGE`: the maps are kept for its file, whether stacks use them or not. */
  readonly covers: boolean;
  /** Takes the place of Node's `SourceMap`: `module.SourceMap`, there before the file is. */
  readonly exposed: SourceMapClass;
}

/** `column` from 0. */
type ErrorSource = (file: string, line: number, column: number) => string | undefined;

export interface SourceMaps {
  readonly SourceMap: SourceMapClass;
  readonly findSourceMap: NodeSourceMaps['findSourceMap'];
  readonly getSourceLine: NodeSourceMaps['getSourceLine'];
  readonly prepareStackTrace: StackFormat;
  readonly getErrorSource: ErrorSource;
  /** Takes `modules` out and reads their maps, each as Node did at its load; then `now` holds. */
  keep(modules: PendingMaps, now: SourceMapsSupport): void;
  /** `module` was compiled again and named no map: none of its names finds one. */
  forget(module: MappedModule): void;
  /** For the file of `NODE_V8_COVERAGE`. */
  cache(): object | undefined;
  /** Whether a kept map has a source a stack writes as `place`. */
  isSource(place: string): boolean;
}

export function openSourceMaps(create: CreateNodeSourceMap, host: SourceMapHost): SourceMaps {
  const { URLConstructor, pathToFileURL, fileURLToPath, validators } = host;
  const { SafeWeakMap, Symbol } = host.primordials;
  const isAbsolute = (path: string): boolean => path[0] === '/';
  const parseURL = (input: string, base?: string): URL | null => {
    try {
      return new URLConstructor(input, base);
    } catch {
      return null;
    }
  };
  /** The tree of the module whose map, or a source of it, is read. */
  let tree: ReadFile | undefined;
  /** By a map's data, and by the map Node makes of it at the first look. */
  const trees = new SafeWeakMap<object, ReadFile>();
  function within<T>(map: object | undefined, read: () => T): T {
    tree = map && trees.get(map);
    try {
      return read();
    } finally {
      tree = undefined;
    }
  }
  const bindings: Readonly<Record<string, unknown>> = {
    buffer: { Buffer: host.Buffer },
    fs: { readFileSync: (path: string) => host.decode((tree as ReadFile)(path)) },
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
    'internal/util/inspect': { getStringWidth: host.getStringWidth },
    'internal/validators': validators,
    path: { isAbsolute },
  };
  let getErrorSource!: ErrorSource;
  const mapData = Symbol('source_map_data');
  /** No data and no URL: Node writes no such entry, so `cache()` knows `forget`'s. */
  const FORGOTTEN = { __proto__: null, data: null, sourceMapURL: null };
  const entryOf = (module: MappedModule) =>
    module as unknown as Record<symbol, { readonly data: object | null } | undefined>;
  const internalBindings: Readonly<Record<string, unknown>> = {
    errors: {
      setSourceMapsEnabled() {},
      setGetSourceMapErrorSource(read: ErrorSource) {
        getErrorSource = read;
      },
    },
    util: { privateSymbols: { source_map_data_private_symbol: mapData } },
  };
  const require = create(
    host.primordials,
    (id) => internalBindings[id],
    (id) => bindings[id],
    { env: host.covers ? { NODE_V8_COVERAGE: '1' } : {} },
  );
  const own = require('internal/source_map/source_map') as { SourceMap: SourceMapClass };
  const { SourceMap } = own;
  // `new` gives what it returns: an instance of `module.SourceMap`.
  own.SourceMap = function mapOf(data: object, options: object) {
    const map = new host.exposed(data, options);
    trees.set(map, trees.get(data) as ReadFile);
    return map;
  } as unknown as SourceMapClass;
  const node = require('internal/source_map/source_map_cache') as NodeSourceMaps;
  const { prepareStackTraceWithSourceMaps } =
    require('internal/source_map/prepare_stack_trace') as {
      prepareStackTraceWithSourceMaps: StackFormat;
    };
  const setSupport = (support: SourceMapsSupport): void =>
    node.setSourceMapsSupport(support.enabled, support);
  /** As Node's `serializeJSStackFrame` writes it. */
  function placeOf(source: string): string {
    try {
      return source.startsWith('file://') ? fileURLToPath(source) : source;
    } catch {
      return source;
    }
  }
  return {
    SourceMap,
    findSourceMap: node.findSourceMap,
    getSourceLine: (map, source, line) => within(map, () => node.getSourceLine(map, source, line)),
    prepareStackTrace: prepareStackTraceWithSourceMaps,
    getErrorSource: (file, line, column) =>
      within(node.findSourceMap(file), () => getErrorSource(file, line, column)),
    keep(modules, now) {
      try {
        for (const [url, held] of modules) {
          modules.delete(url);
          const module = held.deref();
          const found = module?.get(url);
          if (module === undefined || found === undefined) continue;
          module.delete(url);
          setSupport(found.support);
          const { file, source, alias, mappingURL } = found;
          tree = found.read;
          node.maybeCacheSourceMap(file, source, module, false, alias, mappingURL);
          const data = entryOf(module)[mapData]?.data;
          if (data) trees.set(data, tree);
        }
      } finally {
        tree = undefined;
        setSupport(now);
      }
    },
    forget(module) {
      const own = entryOf(module);
      if (own[mapData] !== undefined) own[mapData] = FORGOTTEN;
    },
    cache() {
      const all = node.sourceMapCacheToObject();
      let forgotten = false;
      let kept = false;
      for (const name in all) {
        const { data, url } = all[name] as { data: unknown; url: unknown };
        if (data !== null || url !== null) kept = true;
        else forgotten = delete all[name];
      }
      // Node's cache without them may be empty: it says so with no object.
      return forgotten && !kept ? undefined : all;
    },
    isSource: (place) =>
      Object.values(node.sourceMapCacheToObject() ?? {}).some(({ data }) =>
        data?.sources.some((source) => placeOf(source) === place),
      ),
  };
}
