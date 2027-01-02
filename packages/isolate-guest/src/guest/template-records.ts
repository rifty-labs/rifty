/**
 * The loader's records of a template (ADR-0572 Corrections 2026-12-21, pack v5 ESM transform plans)
 * looked up for the guest's runs, and the lookups counted.
 *
 * All decoding uses load-time captured intrinsics and null-prototype containers so guest mutations
 * to `Object.prototype`, `Array.prototype`, `JSON.parse`, `WeakMap.prototype.get`, `Set.prototype`,
 * or `String.fromCharCode` cannot poison or crash ESM plan lookup or decoding.
 */
import type {
  EsmPlanRecord,
  EsmTransformSource,
  ModuleAnalysis,
  ModuleAnalysisLookup,
} from '@riftydev/runtime-js/internal';
import { LayeredFsSync } from '@riftydev/vfs/internal';
import type { TemplateIndex } from '../template-layer.ts';
import { decodeUtf8 } from './text-codec.ts';

function capturePrimordials() {
  const {
    Array: NativeArray,
    JSON: { parse: JSONParse },
    Number: { isSafeInteger: NumberIsSafeInteger },
    Object: { freeze: ObjectFreeze, setPrototypeOf: ObjectSetPrototypeOf },
    Reflect: { apply: reflectApply },
    Set: NativeSet,
    WeakMap: NativeWeakMap,
  } = globalThis;
  const bindFn = Function.prototype.bind;
  const callFn = Function.prototype.call;
  return {
    ownRead: LayeredFsSync.prototype.readFileBytesSync,
    bindFn,
    reflectApply,
    JSONParse,
    ArrayIsArray: NativeArray.isArray,
    ArrayPrototype: NativeArray.prototype,
    NumberIsSafeInteger,
    ObjectFreeze,
    ObjectSetPrototypeOf,
    NativeSet,
    NativeWeakMap,
    setAdd: bindFn.call(callFn, NativeSet.prototype.add) as <T>(s: Set<T>, v: T) => Set<T>,
    weakMapGet: bindFn.call(callFn, NativeWeakMap.prototype.get) as <K extends object, V>(
      m: WeakMap<K, V>,
      k: K,
    ) => V | undefined,
    weakMapSet: bindFn.call(callFn, NativeWeakMap.prototype.set) as <K extends object, V>(
      m: WeakMap<K, V>,
      k: K,
      v: V,
    ) => WeakMap<K, V>,
  };
}
const P = capturePrimordials();

const bare = <T>(): T[] => P.ObjectSetPrototypeOf([], null) as T[];
const finishArray = <T>(arr: T[]): readonly T[] => {
  P.ObjectSetPrototypeOf(arr, P.ArrayPrototype);
  return P.ObjectFreeze(arr);
};

const isString = (v: unknown): v is string => typeof v === 'string';
const isIndex = (v: unknown): v is number =>
  typeof v === 'number' && P.NumberIsSafeInteger(v) && v >= 0;

function decodeStrings(value: unknown, width?: number): readonly string[] | null {
  if (!P.ArrayIsArray(value) || (width !== undefined && value.length !== width)) return null;
  const out = bare<string>();
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isString(item)) return null;
    out[i] = item;
  }
  return finishArray(out);
}

function decodeRows(value: unknown, width: number): readonly (readonly string[])[] | null {
  if (!P.ArrayIsArray(value)) return null;
  const out = bare<readonly string[]>();
  for (let i = 0; i < value.length; i++) {
    const fields = decodeStrings(value[i], width);
    if (fields === null) return null;
    out[i] = fields;
  }
  return finishArray(out);
}

type PlanEdit = EsmPlanRecord['plan']['producers'][number][number];

function decodeEdits(value: unknown): readonly PlanEdit[] | null {
  if (!P.ArrayIsArray(value)) return null;
  const out = bare<PlanEdit>();
  for (let i = 0; i < value.length; i++) {
    const tuple = value[i];
    if (!P.ArrayIsArray(tuple)) return null;
    const len = tuple.length;
    if (len < 3 || len > 5 || !isIndex(tuple[0]) || !isIndex(tuple[1]) || !isString(tuple[2]))
      return null;
    if (len === 3) {
      out[i] = P.ObjectFreeze({
        __proto__: null,
        start: tuple[0],
        end: tuple[1],
        text: tuple[2],
      }) as unknown as PlanEdit;
    } else if (len === 4 && isIndex(tuple[3])) {
      out[i] = P.ObjectFreeze({
        __proto__: null,
        start: tuple[0],
        end: tuple[1],
        text: tuple[2],
        read: tuple[3],
      }) as unknown as PlanEdit;
    } else if (len === 5 && isIndex(tuple[3]) && isIndex(tuple[4])) {
      out[i] = P.ObjectFreeze({
        __proto__: null,
        start: tuple[0],
        end: tuple[1],
        text: tuple[2],
        read: tuple[3],
        call: tuple[4],
      }) as unknown as PlanEdit;
    } else if (len === 4 && isString(tuple[3])) {
      out[i] = P.ObjectFreeze({
        __proto__: null,
        start: tuple[0],
        end: tuple[1],
        open: tuple[2],
        close: tuple[3],
      }) as unknown as PlanEdit;
    } else if (len === 5 && isString(tuple[3]) && tuple[4] === 1) {
      out[i] = P.ObjectFreeze({
        __proto__: null,
        start: tuple[0],
        end: tuple[1],
        open: tuple[2],
        close: tuple[3],
        value: true,
      }) as unknown as PlanEdit;
    } else {
      return null;
    }
  }
  return finishArray(out);
}

/**
 * Primordial-safe decoder for UTF-8 encoded `encodeEsmPlanRecord` JSON bytes (pack v5).
 * Returns `null` for any invalid shape; never consults `Object.prototype`, `Array.prototype`,
 * `JSON.parse`, or `Set.prototype` mutations.
 */
export function decodeEsmPlanBytes(planBytes: Uint8Array): EsmPlanRecord | null {
  let value: unknown;
  try {
    value = P.JSONParse(decodeUtf8(planBytes, true, true));
  } catch {
    return null;
  }
  if (!P.ArrayIsArray(value) || value.length !== 9) return null;
  const rawProducers = value[0];
  const rawImports = value[1];
  const tla = value[2];
  const rawLinked = value[3];
  const instantiation = value[4];
  const generator = value[5];
  const rawHelpers = value[6];
  const fn = value[7];
  const rawContext = value[8];
  if (!P.ArrayIsArray(rawProducers) || rawProducers.length !== 5) return null;
  const producers = bare<readonly PlanEdit[]>();
  for (let i = 0; i < 5; i++) {
    const list = decodeEdits(rawProducers[i]);
    if (list === null) return null;
    producers[i] = list;
  }
  const staticImports = decodeStrings(rawImports);
  const helperValues = decodeStrings(rawHelpers, 12);
  const context = decodeStrings(rawContext);
  if (
    staticImports === null ||
    helperValues === null ||
    context === null ||
    (context.length !== 0 && context.length !== 2) ||
    typeof tla !== 'boolean' ||
    typeof generator !== 'boolean' ||
    !isString(instantiation) ||
    !isString(fn) ||
    !P.ArrayIsArray(rawLinked) ||
    rawLinked.length !== 6
  )
    return null;
  const explicit = decodeStrings(rawLinked[0]);
  const local = decodeRows(rawLinked[1], 2);
  const bindings = decodeRows(rawLinked[2], 3);
  const named = decodeRows(rawLinked[3], 3);
  const namespaces = decodeRows(rawLinked[4], 2);
  const stars = decodeStrings(rawLinked[5]);
  if (
    explicit === null ||
    local === null ||
    bindings === null ||
    named === null ||
    namespaces === null ||
    stars === null
  )
    return null;
  const explicitNames = new P.NativeSet<string>();
  for (let i = 0; i < explicit.length; i++) P.setAdd(explicitNames, explicit[i] as string);
  const localExports = bare<{ readonly local: string; readonly exported: string }>();
  for (let i = 0; i < local.length; i++) {
    const r = local[i] as readonly string[];
    localExports[i] = P.ObjectFreeze({
      __proto__: null,
      local: r[0] as string,
      exported: r[1] as string,
    }) as unknown as { readonly local: string; readonly exported: string };
  }
  const importBindings = bare<{
    readonly specifier: string;
    readonly imported: string;
    readonly local: string;
  }>();
  for (let i = 0; i < bindings.length; i++) {
    const r = bindings[i] as readonly string[];
    importBindings[i] = P.ObjectFreeze({
      __proto__: null,
      specifier: r[0] as string,
      imported: r[1] as string,
      local: r[2] as string,
    }) as unknown as {
      readonly specifier: string;
      readonly imported: string;
      readonly local: string;
    };
  }
  const namedReexports = bare<{
    readonly specifier: string;
    readonly imported: string;
    readonly exported: string;
  }>();
  for (let i = 0; i < named.length; i++) {
    const r = named[i] as readonly string[];
    namedReexports[i] = P.ObjectFreeze({
      __proto__: null,
      specifier: r[0] as string,
      imported: r[1] as string,
      exported: r[2] as string,
    }) as unknown as {
      readonly specifier: string;
      readonly imported: string;
      readonly exported: string;
    };
  }
  const namespaceReexports = bare<{ readonly specifier: string; readonly exported: string }>();
  for (let i = 0; i < namespaces.length; i++) {
    const r = namespaces[i] as readonly string[];
    namespaceReexports[i] = P.ObjectFreeze({
      __proto__: null,
      specifier: r[0] as string,
      exported: r[1] as string,
    }) as unknown as { readonly specifier: string; readonly exported: string };
  }
  const helpers = P.ObjectFreeze({
    __proto__: null,
    dynamicImport: helperValues[0] as string,
    importStatic: helperValues[1] as string,
    slots: helperValues[2] as string,
    importMeta: helperValues[3] as string,
    importMetaUrl: helperValues[4] as string,
    metaDirname: helperValues[5] as string,
    metaFilename: helperValues[6] as string,
    metaMain: helperValues[7] as string,
    assetPath: helperValues[8] as string,
    metaResolve: helperValues[9] as string,
    runtimeObject: helperValues[10] as string,
    topLevelAwait: helperValues[11] as string,
  });
  const linkedExports = P.ObjectFreeze({
    __proto__: null,
    explicitNames,
    localExports: finishArray(localExports),
    importBindings: finishArray(importBindings),
    namedReexports: finishArray(namedReexports),
    namespaceReexports: finishArray(namespaceReexports),
    starSpecifiers: stars,
  });
  const plan = P.ObjectFreeze({
    __proto__: null,
    producers: finishArray(producers),
    staticImports,
    hasTopLevelAwait: tla,
    asyncContext: context.length === 0 ? undefined : (context as readonly [string, string]),
    linkedExports,
    instantiationBody: instantiation,
    needsGeneratorInstantiation: generator,
    helpers,
  });
  return P.ObjectFreeze({
    __proto__: null,
    plan,
    functionHelper: fn,
  }) as unknown as EsmPlanRecord;
}

/**
 * The loader's lookups since load: a record found (`hits`) or none (`misses`), plus ESM transform
 * outcomes (`esmPlanHits`, `liveEsmTransforms`). An observation only, read by an embedder's test
 * ({@link records}): the recorded and the live path are equal by design, so a lookup that silently
 * misses shows nowhere else; nothing here decides on it.
 */
const lookups = { hits: 0, misses: 0, esmPlanHits: 0, liveEsmTransforms: 0 };

/** Record an ESM transform outcome from `ModuleLoaderOptions.onEsmTransform`. */
export function recordEsmTransform(source: EsmTransformSource): void {
  if (source === 'precomputed') lookups.esmPlanHits++;
  else if (source === 'live') lookups.liveEsmTransforms++;
}

/**
 * A read hands the loader a copy (`copyOnReadFs`, ADR-0626): its record is the one of `fs`'s own
 * bytes at the read's real path, looked up in the read's step; that view goes to the index alone.
 * Both CJS analysis and raw pack ESM plan bytes are captured immediately at read time so later
 * mutations cannot cause TOCTOU, while ESM plan JSON decoding stays lazy until ESM load.
 * Bound before guest code (`restoreLayered`).
 */
export function recordLookup(index: TemplateIndex, fs: LayeredFsSync): ModuleAnalysisLookup {
  const own = P.reflectApply(P.bindFn, P.ownRead, [fs]) as (path: string) => Uint8Array;
  const decodedPlans = new P.NativeWeakMap<Uint8Array, EsmPlanRecord | null>();
  return (_copy, path) => {
    const bytes = own(path);
    const found = index.analysis(bytes);
    const planBytes = index.esmPlanBytes(bytes);
    if (found === undefined && planBytes === undefined) {
      lookups.misses++;
      return undefined;
    }
    lookups.hits++;
    if (planBytes === undefined) return found;
    const esmPlanRecord = (): EsmPlanRecord | undefined => {
      const cached = P.weakMapGet(decodedPlans, bytes);
      if (cached !== undefined) return cached ?? undefined;
      const decoded = decodeEsmPlanBytes(planBytes);
      P.weakMapSet(decodedPlans, bytes, decoded);
      return decoded ?? undefined;
    };
    if (found === undefined) {
      return P.ObjectFreeze({
        __proto__: null,
        esmPlanRecord,
      }) as unknown as ModuleAnalysis;
    }
    return P.ObjectFreeze({
      __proto__: null,
      syntax: found.syntax,
      cjs: found.cjs,
      esmPlanRecord,
    }) as unknown as ModuleAnalysis;
  };
}

/** {@link lookups} as they stand. */
export function records(): {
  hits: number;
  misses: number;
  esmPlanHits: number;
  liveEsmTransforms: number;
} {
  return {
    hits: lookups.hits,
    misses: lookups.misses,
    esmPlanHits: lookups.esmPlanHits,
    liveEsmTransforms: lookups.liveEsmTransforms,
  };
}
