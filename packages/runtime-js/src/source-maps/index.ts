/**
 * Source maps as Node v24.16.0 has them (ADR-0670): off until `--enable-source-maps`,
 * `process.setSourceMapsEnabled()` or `module.setSourceMapsSupport()`. The start carries the switch and
 * the list of modules with a map; Node's reader and the maps are read by the first stack that needs them.
 */
import { type SafeMapLike, type SafeWeakRefLike, primordials } from '@riftydev/io';
import { setInternalPrepareStackTrace } from '../internal/error-stack-hook.ts';
import { validators } from '../internal/node-validators.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { publishRuntimeGlobal, readRuntimeGlobal } from '../internal/worker-globals.ts';
import { coverage } from '../module-loader/coverage-edits.ts';
import { magicComment } from './mapping-url.ts';
import type {
  MappedFile,
  MappedModule,
  PendingMaps,
  ReadFile,
  SourceMapClass,
  SourceMapMembers,
  SourceMaps,
  SourceMapsSupport,
} from './node-source-map.ts';
import { openSourceMaps } from './open.ts';

const { ObjectFreeze, ReflectApply, SafeMap, SafeWeakMap, SafeWeakRef } = primordials;
const supportOf = (enabled: boolean, nodeModules: boolean, generatedCode: boolean) =>
  ObjectFreeze({
    __proto__: null,
    enabled,
    nodeModules,
    generatedCode,
  }) as unknown as SourceMapsSupport;

/** The realm's, whichever bundle copy asks. */
export interface SourceMapsRecord {
  support: SourceMapsSupport;
  /** Loaded while maps were on, their maps not read yet. */
  pending: PendingMaps;
  /** A CommonJS module lets go of its maps with itself; an ES module stays. */
  modules: SafeMapLike<object, MappedModule>;
  esModules: SafeMapLike<string, MappedModule> & { readonly size: number };
  /** Every name `pending` had, a URL: only a frame there can be mapped. */
  files: SafeMapLike<string, true>;
  /** Node's, once a map was needed. */
  node: SourceMaps | undefined;
  /** `module.SourceMap`: there before the file is. */
  readonly SourceMap: SourceMapClass;
  /** Said to this program: Node's reader could not be read, stacks show the built files. */
  told: boolean;
}

const newRecord = () => ({
  support: supportOf(false, false, false),
  pending: new SafeMap<string, SafeWeakRefLike<MappedModule>>(),
  modules: new SafeWeakMap<object, MappedModule>(),
  esModules: new SafeMap<string, MappedModule>(),
  files: new SafeMap<string, true>(),
  node: undefined,
  told: false,
});

function record(): SourceMapsRecord {
  const known = readRuntimeGlobal('sourceMaps');
  if (known !== null) return known;
  const created = { ...newRecord(), ...exposed };
  publishRuntimeGlobal('sourceMaps', created);
  return created;
}

/**
 * Node's class: its members are there from the start, its reader is behind them. No binding of the
 * name: a bundler would then rename the class in Node's own text, and V8's errors print that.
 */
const exposed: { readonly SourceMap: SourceMapClass } = {
  SourceMap: class {
    readonly #payload: SourceMapMembers;
    constructor(payload: object, options: object = { __proto__: null }) {
      this.#payload = new (node().SourceMap)(payload, options);
    }
    get payload() {
      return this.#payload.payload;
    }
    get lineLengths() {
      return this.#payload.lineLengths;
    }
    findEntry(lineOffset: number, columnOffset: number) {
      return this.#payload.findEntry(lineOffset, columnOffset);
    }
    findOrigin(lineNumber: number, columnNumber: number) {
      // Node's reads `this.findEntry`, which may be an heir's.
      const { findOrigin } = node().SourceMap.prototype as SourceMapMembers;
      return ReflectApply(findOrigin, this, [lineNumber, columnNumber]) as object;
    }
  },
};

/** Node's reader with every map a module load named; each under the support of its load. */
function node(): SourceMaps {
  const maps = record();
  maps.node ??= openSourceMaps(maps.SourceMap);
  maps.node.keep(maps.pending, maps.support);
  return maps.node;
}

const urlOf = (name: string): string =>
  name[0] === '/' ? fileURLFromResolvedPath(name).href : name;

function hasMappedFrame(files: SourceMapsRecord['files'], trace: readonly unknown[]): boolean {
  for (let index = 0; index < trace.length; index++) {
    try {
      const name = (trace[index] as { getFileName(): unknown }).getFileName();
      if (typeof name === 'string' && files.has(urlOf(name))) return true;
    } catch {} // A frame a hook made up: Node prints it as it is.
  }
  return false;
}

/** Node's `prepareStackTraceWithSourceMaps`; `undefined`, the default's text, where there is no map. */
function formatMapped(error: object, trace: readonly unknown[]): string | undefined {
  const { files, told, node: known } = record();
  if ((told && known === undefined) || !hasMappedFrame(files, trace)) return undefined;
  let maps: SourceMaps;
  try {
    maps = node();
  } catch (cause) {
    // A read of `.stack` does not throw: it says why it shows the built files.
    record().told = true;
    try {
      const { process } = globalThis as { process?: { emitWarning?(message: string): void } };
      process?.emitWarning?.(`stack traces are not mapped: ${(cause as Error).message}`);
    } catch {}
    return undefined;
  }
  return maps.prepareStackTrace(error, trace);
}

export const sourceMapClass = (): SourceMapClass => record().SourceMap;

// Functions, not arrows: `module` hands these out, and Node's are constructible.
export function getSourceMapsSupport(): SourceMapsSupport {
  return record().support;
}

export function setSourceMapsSupport(
  enabled: unknown,
  options: unknown = { __proto__: null },
): void {
  validators.validateBoolean(enabled, 'enabled');
  validators.validateObject(options, 'options');
  const { nodeModules = false, generatedCode = false } = options as Record<string, unknown>;
  validators.validateBoolean(nodeModules, 'options.nodeModules');
  validators.validateBoolean(generatedCode, 'options.generatedCode');
  setInternalPrepareStackTrace(enabled ? formatMapped : undefined);
  record().support = supportOf(
    enabled as boolean,
    nodeModules as boolean,
    generatedCode as boolean,
  );
}

/** `process.setSourceMapsEnabled()` and the option: `node_modules` and generated code too (Node). */
export function setSourceMapsEnabled(enabled: unknown): void {
  setSourceMapsSupport(enabled, { __proto__: null, nodeModules: enabled, generatedCode: enabled });
}

export function findSourceMap(sourceURL: unknown): object | undefined {
  const { node: known, pending } = record();
  return known === undefined && pending.size === 0 ? undefined : node().findSourceMap(sourceURL);
}

/** What Node's reader keeps, for the file of `NODE_V8_COVERAGE`. */
export function sourceMapCache(): object | undefined {
  const { node: known, pending } = record();
  return known === undefined && pending.size === 0 ? undefined : node().cache();
}

/** A line of a source of `map`, {@link findSourceMap}'s. */
export const getSourceLine: SourceMaps['getSourceLine'] = (map, source, line) =>
  node().getSourceLine(map, source, line);

/** A program starts: with the option's choice, without the maps of one that ran in this realm before. */
export function startSourceMaps(enabled: boolean): void {
  Object.assign(record(), newRecord());
  setSourceMapsEnabled(enabled);
}

/** Node's reader throws on it, so the load does: a data URL with no data. */
const NO_DATA = /^[Dd][Aa][Tt][Aa]:application\/json;(?:[^,?#]*;)?base64(?:[?#]|$)/;
/** Node `isUnderNodeModules`. */
const UNDER_NODE_MODULES = /(?:^|[/\\])node_modules[/\\]/;
const matches = (pattern: RegExp, text: string): boolean =>
  primordials.RegExpPrototypeExec(pattern, text) !== null;

/**
 * A module compiled from `source` under `file`, its name in a stack, read from `read`'s tree: Node keeps
 * its map while source maps are on or coverage is measured, for a CommonJS one as long as there is its
 * `module`. An ES module's is its URL's last compilation's: Node compiles a URL once, rifty again after
 * `loader.invalidate()`.
 */
export function keepSourceMap(file: string, source: string, read: ReadFile, module?: object): void {
  const { pending, files, modules, esModules, support } = record();
  const sourceType = module === undefined ? 'module' : 'commonjs';
  const mappingURL =
    (support.enabled || coverage.process !== undefined) &&
    (support.nodeModules || !matches(UNDER_NODE_MODULES, file))
      ? magicComment(source, 'sourceMappingURL', sourceType)
      : undefined;
  if (mappingURL === undefined) {
    // No work for a program without maps: none to forget.
    if (module === undefined && esModules.size > 0) forget(urlOf(file));
    return;
  }
  const url = urlOf(file);
  const throws = matches(NO_DATA, mappingURL);
  // What it fails to replace stays.
  if (throws) node();
  const alias = magicComment(source, 'sourceURL', sourceType);
  // With another alias it is another entry: Node's cache keeps the name of the one before.
  const name = alias === undefined ? url : `${url}\n${alias}`;
  pending.get(name)?.deref()?.delete(name);
  pending.delete(name);
  const known = module === undefined ? esModules.get(url) : modules.get(module);
  const maps = known ?? new SafeMap<string, MappedFile>();
  if (module === undefined) esModules.set(url, maps);
  else modules.set(module, maps);
  maps.set(name, { file, source, mappingURL, alias, support, read });
  pending.set(name, new SafeWeakRef(maps));
  files.set(url, true);
  if (alias !== undefined) files.set(urlOf(alias), true);
  // A program that measures may remove what it built before its end.
  if (throws || coverage.process !== undefined) node();
}

/** The ES module at `url` names no map now: its names find none, read or not. */
function forget(url: string): void {
  const { esModules, pending, node: known } = record();
  const maps = esModules.get(url);
  if (maps === undefined) return;
  for (const [name] of maps) {
    maps.delete(name);
    pending.delete(name);
  }
  known?.forget(maps);
}

/** Node's `getSourceMapErrorSource`: the place and the line of the source, the `^` below. */
export function mappedErrorSource(file: string, line: number, column: number): string | undefined {
  const { support, files } = record();
  if (!support.enabled || !files.has(urlOf(file))) return undefined;
  try {
    return node().getErrorSource(file, line, column);
  } catch {
    return undefined; // As Node's.
  }
}

/** Whether a kept map has a source a stack writes as `place`: a frame there is a program's, file or not. */
export const isMappedSource = (place: string): boolean => record().node?.isSource(place) ?? false;
