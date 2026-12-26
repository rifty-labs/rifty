/**
 * Source maps as Node v24.16.0 has them (ADR-0670): off until `--enable-source-maps`,
 * `process.setSourceMapsEnabled()` or `module.setSourceMapsSupport()`. The start carries the switch and
 * the list of modules with a map; Node's reader and the maps are read by the first stack that needs them.
 */
import { type SafeMapLike, primordials } from '@riftydev/io';
import { setInternalPrepareStackTrace } from '../internal/error-stack-hook.ts';
import { validators } from '../internal/node-validators.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { publishRuntimeGlobal, readRuntimeGlobal } from '../internal/worker-globals.ts';
import type {
  MappedModule,
  SourceMapClass,
  SourceMapMembers,
  SourceMaps,
  SourceMapsSupport,
} from './node-source-map.ts';
import { openSourceMaps } from './open.ts';

const { ObjectFreeze, SafeMap } = primordials;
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
  /** Loaded while maps were on, their maps not read yet; by URL, a later load in place of the one before. */
  pending: Map<string, MappedModule>;
  /** Every URL `pending` had: only a frame there can be mapped. */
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
  pending: new Map<string, MappedModule>(),
  files: new SafeMap<string, true>(),
  node: undefined,
  told: false,
});

function record(): SourceMapsRecord {
  const known = readRuntimeGlobal('sourceMaps');
  if (known !== null) return known;
  const created = { ...newRecord(), SourceMap };
  publishRuntimeGlobal('sourceMaps', created);
  return created;
}

/** Node's class: its members are there from the start, its reader is behind them. */
const { SourceMap } = {
  SourceMap: class {
    readonly #payload: SourceMapMembers;
    constructor(payload: object, options: object = {}) {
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
      return this.#payload.findOrigin(lineNumber, columnNumber);
    }
  },
} as { readonly SourceMap: SourceMapClass };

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
    const name = (trace[index] as { getFileName?(): unknown } | null | undefined)?.getFileName?.();
    if (typeof name === 'string' && files.has(urlOf(name))) return true;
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

/** A program starts: with the option's choice, without the maps of one that ran in this realm before. */
export function startSourceMaps(enabled: boolean): void {
  Object.assign(record(), newRecord());
  setSourceMapsEnabled(enabled);
}

const NAMES_MAP = /\/\/[#@]\ssourceMappingURL=/;
/** Node's reader throws on it, so the load does: a data URL with no data. */
const NO_DATA = /\/\/[#@]\ssourceMappingURL=\s*data:application\/json(?:;[^,\s]*)?;base64\s*$/m;
/** Node `isUnderNodeModules`. */
const UNDER_NODE_MODULES = /(?:^|[/\\])node_modules[/\\]/i;

/**
 * A module compiled from `source` under `file`, its name in a stack: Node keeps its map while source
 * maps are on, for a CommonJS one as long as there is its `module`.
 */
export function keepSourceMap(file: string, source: string, module?: object): void {
  const { pending, files, support } = record();
  if (!support.enabled || !source.includes('sourceMappingURL=') || !NAMES_MAP.test(source)) return;
  if (!support.nodeModules && UNDER_NODE_MODULES.test(file)) return;
  const url = urlOf(file);
  pending.set(url, { file, source, support, module });
  files.set(url, true);
  if (NO_DATA.test(source)) node();
}

/** Whether a kept map names `url` as a source: a frame there is a program's, file or not. */
export const isMappedSource = (url: string): boolean => record().node?.isSource(url) ?? false;
