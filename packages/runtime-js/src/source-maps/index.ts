/**
 * Source maps as Node v24.16.0 has them (ADR-0670): off until `--enable-source-maps`,
 * `process.setSourceMapsEnabled()` or `module.setSourceMapsSupport()`. The start carries the switch and
 * the list of modules with a map; Node's reader and the maps are read by the first stack that needs them.
 */
import { setInternalPrepareStackTrace } from '../internal/error-stack-hook.ts';
import { validators } from '../internal/node-validators.ts';
import { publishRuntimeGlobal, readRuntimeGlobal } from '../internal/worker-globals.ts';
import type {
  MappedModule,
  SourceMapClass,
  SourceMaps,
  SourceMapsSupport,
} from './node-source-map.ts';
import { openSourceMaps } from './open.ts';

const { construct } = Reflect;
const { defineProperties, defineProperty, getOwnPropertyDescriptors, freeze } = Object;
const supportOf = (enabled: boolean, nodeModules: boolean, generatedCode: boolean) =>
  freeze({ __proto__: null, enabled, nodeModules, generatedCode }) as unknown as SourceMapsSupport;

/** The realm's, whichever bundle copy asks. */
export interface SourceMapsRecord {
  support: SourceMapsSupport;
  /** Loaded while maps were on, their maps not read yet. */
  pending: MappedModule[];
  /** Node's, once a map was needed. */
  node: SourceMaps | undefined;
  /** `module.SourceMap`: Node's class behind a function that is there before the file is. */
  readonly SourceMap: SourceMapClass;
  /** Said to this program: Node's reader could not be read, stacks show the built files. */
  told: boolean;
}

function createRecord(): SourceMapsRecord {
  const { SourceMap } = {
    SourceMap: function (payload: object, ...rest: object[]) {
      if (new.target === undefined)
        throw new TypeError("Class constructor SourceMap cannot be invoked without 'new'");
      return construct(node().SourceMap, [payload, ...rest], new.target);
    },
  } as unknown as { readonly SourceMap: SourceMapClass };
  defineProperty(SourceMap, 'prototype', { writable: false });
  return {
    support: supportOf(false, false, false),
    pending: [],
    node: undefined,
    SourceMap,
    told: false,
  };
}

function record(): SourceMapsRecord {
  const known = readRuntimeGlobal('sourceMaps');
  if (known !== null) return known;
  const created = createRecord();
  publishRuntimeGlobal('sourceMaps', created);
  return created;
}

/** Node's reader with every map a module load named; each under the support of its load. */
function node(): SourceMaps {
  const maps = record();
  maps.node ??= openSourceMaps((real) => {
    const { constructor: _, ...members } = getOwnPropertyDescriptors(real.prototype);
    defineProperties(maps.SourceMap.prototype, members);
    return maps.SourceMap;
  });
  maps.node.keep(maps.pending, maps.support);
  maps.pending = [];
  return maps.node;
}

const mapsNothing = ({ node, pending }: SourceMapsRecord): boolean =>
  node === undefined && pending.length === 0;

/** Node's `prepareStackTraceWithSourceMaps`; `undefined`, the default's text, where there is no map. */
function formatMapped(error: object, trace: readonly unknown[]): string | undefined {
  if (mapsNothing(record())) return undefined;
  let maps: SourceMaps;
  try {
    maps = node();
  } catch (cause) {
    // A read of `.stack` does not throw: it says why it shows the built files.
    if (!record().told) {
      record().told = true;
      const { process } = globalThis as { process?: { emitWarning?(message: string): void } };
      process?.emitWarning?.(`stack traces are not mapped: ${(cause as Error).message}`);
    }
    return undefined;
  }
  return maps.prepareStackTrace(error, trace);
}

export const sourceMapClass = (): SourceMapClass => record().SourceMap;

// Functions, not arrows: `module` hands these out, and Node's are constructible.
export function getSourceMapsSupport(): SourceMapsSupport {
  return record().support;
}

export function setSourceMapsSupport(enabled: unknown, options: unknown = {}): void {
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
  return mapsNothing(record()) ? undefined : node().findSourceMap(sourceURL);
}

/** A program starts: with the option's choice, without the maps of one that ran in this realm before. */
export function startSourceMaps(enabled: boolean): void {
  const maps = record();
  maps.pending = [];
  maps.told = false;
  maps.node?.forget();
  if (enabled || maps.support.enabled) setSourceMapsEnabled(enabled);
}

/** A module compiled from `source` under `file`, its name in a stack: Node keeps its map while source maps are on. */
export function keepSourceMap(file: string, source: string): void {
  const { pending, support } = record();
  if (support.enabled && source.includes('sourceMappingURL='))
    pending.push({ file, source, support });
}

/** Whether a kept map names `url` as a source: a frame there is a program's, file or not. */
export const isMappedSource = (url: string): boolean => record().node?.isSource(url) ?? false;
