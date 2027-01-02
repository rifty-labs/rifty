/**
 * A prepared ESM transform's plan as text, for a transform store (`esm-transform-store.ts`):
 * everything `finishPreparation` needs but the body, which `renderEsmTransform` remakes from the
 * module's own source. A record is plain JSON; edits ride as tuples (`[start, end, text]` and a name's `read` and `call`, a wrap
 * `[start, end, open, close]`, and `1` for its `value`), decided by `Object.hasOwn(edit, 'open')` as `applyEdits` decides.
 * `decodeEsmPlanRecord` checks every field's type and gives `null` for anything else: a record a
 * caller cannot use is a miss, never a throw.
 */
import type { EsmTransformPlan, TransformHelperNames } from './esm-ast.ts';
import type { EsmEdit, EsmReplacement, EsmWrap } from './esm-edits.ts';

/** `PreparedEsmTransform` without the rendered body. */
export interface EsmPlanRecord {
  readonly plan: EsmTransformPlan;
  readonly functionHelper: string;
}

type EditTuple =
  | readonly [number, number, string]
  | readonly [number, number, string, number]
  | readonly [number, number, string, number, number]
  | readonly [number, number, string, string]
  | readonly [number, number, string, string, 1];

const HELPER_KEYS: readonly (keyof TransformHelperNames)[] = [
  'dynamicImport',
  'importStatic',
  'slots',
  'importMeta',
  'importMetaUrl',
  'metaDirname',
  'metaFilename',
  'metaMain',
  'assetPath',
  'metaResolve',
  'runtimeObject',
  'topLevelAwait',
];

const objectHasOwn = Object.hasOwn;
const jsonStringify = JSON.stringify;
const jsonParse = JSON.parse;
const isArray = Array.isArray;
const isSafeInteger = Number.isSafeInteger;
const SetCtor = Set;
const setAdd = Set.prototype.add;
const reflectApply = Reflect.apply;

export function encodeEsmPlanRecord(record: EsmPlanRecord): string {
  const { plan } = record;
  const linked = plan.linkedExports;
  return jsonStringify([
    plan.producers.map((edits) =>
      edits.map((edit): EditTuple => {
        if (!objectHasOwn(edit, 'open')) {
          const { start, end, text, read, call } = edit as EsmReplacement;
          if (read === undefined) return [start, end, text];
          return call === undefined ? [start, end, text, read] : [start, end, text, read, call];
        }
        const { start, end, open, close, value } = edit as EsmWrap;
        return value ? [start, end, open, close, 1] : [start, end, open, close];
      }),
    ),
    plan.staticImports,
    plan.hasTopLevelAwait,
    [
      [...linked.explicitNames],
      linked.localExports.map((e) => [e.local, e.exported]),
      linked.importBindings.map((e) => [e.specifier, e.imported, e.local]),
      linked.namedReexports.map((e) => [e.specifier, e.imported, e.exported]),
      linked.namespaceReexports.map((e) => [e.specifier, e.exported]),
      linked.starSpecifiers,
    ],
    plan.instantiationBody,
    plan.needsGeneratorInstantiation,
    HELPER_KEYS.map((key) => plan.helpers[key]),
    record.functionHelper,
    plan.asyncContext ?? [],
  ]);
}

const isIndex = (value: unknown): value is number =>
  typeof value === 'number' &&
  value >= 0 &&
  (value <= 0x7fffffff ? (value | 0) === value : isSafeInteger(value));

function isStringArray(value: unknown, width?: number): value is string[] {
  if (!isArray(value)) return false;
  const len = value.length;
  if (width !== undefined && len !== width) return false;
  for (let i = 0; i < len; i++) {
    if (typeof value[i] !== 'string') return false;
  }
  return true;
}

/** Validate and convert a producer's edit tuples in place on the freshly JSON-parsed array. */
function decodeEditsInPlace(value: unknown): value is EsmEdit[] {
  if (!isArray(value)) return false;
  for (let i = 0, len = value.length; i < len; i++) {
    const tuple = value[i];
    if (!isArray(tuple)) return false;
    const tlen = tuple.length;
    if (tlen < 3 || tlen > 5) return false;
    const start = tuple[0];
    const end = tuple[1];
    const third = tuple[2];
    if (!isIndex(start) || !isIndex(end) || typeof third !== 'string') return false;
    if (tlen === 3) {
      value[i] = { start, end, text: third };
    } else if (tlen === 4) {
      const fourth = tuple[3];
      if (isIndex(fourth)) value[i] = { start, end, text: third, read: fourth };
      else if (typeof fourth === 'string') value[i] = { start, end, open: third, close: fourth };
      else return false;
    } else {
      const fourth = tuple[3];
      const fifth = tuple[4];
      if (isIndex(fourth) && isIndex(fifth)) {
        value[i] = { start, end, text: third, read: fourth, call: fifth };
      } else if (typeof fourth === 'string' && fifth === 1) {
        value[i] = { start, end, open: third, close: fourth, value: true };
      } else {
        return false;
      }
    }
  }
  return true;
}

/** The record, or `null` for text that is not one this code wrote. */
export function decodeEsmPlanRecord(text: string): EsmPlanRecord | null {
  let value: unknown;
  try {
    value = jsonParse(text);
  } catch {
    return null;
  }
  if (!isArray(value) || value.length !== 9) return null;
  const rawProducers = value[0];
  const rawImports = value[1];
  const tla = value[2];
  const rawLinked = value[3];
  const instantiation = value[4];
  const generator = value[5];
  const rawHelpers = value[6];
  const fn = value[7];
  const rawContext = value[8];
  if (
    typeof tla !== 'boolean' ||
    typeof generator !== 'boolean' ||
    typeof instantiation !== 'string' ||
    typeof fn !== 'string' ||
    !isArray(rawProducers) ||
    rawProducers.length !== 5 ||
    !isArray(rawLinked) ||
    rawLinked.length !== 6 ||
    !isStringArray(rawImports) ||
    !isStringArray(rawHelpers, HELPER_KEYS.length) ||
    !isStringArray(rawContext) ||
    (rawContext.length !== 0 && rawContext.length !== 2)
  ) {
    return null;
  }
  for (let p = 0; p < 5; p++) {
    if (!decodeEditsInPlace(rawProducers[p])) return null;
  }

  const rawExplicit = rawLinked[0];
  if (!isArray(rawExplicit)) return null;
  const explicitNames = new SetCtor<string>();
  for (let i = 0, len = rawExplicit.length; i < len; i++) {
    const item = rawExplicit[i];
    if (typeof item !== 'string') return null;
    reflectApply(setAdd, explicitNames, [item]);
  }

  const rawLocal = rawLinked[1];
  if (!isArray(rawLocal)) return null;
  for (let i = 0, len = rawLocal.length; i < len; i++) {
    const row = rawLocal[i];
    if (!isArray(row) || row.length !== 2) return null;
    const local = row[0];
    const exported = row[1];
    if (typeof local !== 'string' || typeof exported !== 'string') return null;
    rawLocal[i] = { local, exported };
  }

  const rawBindings = rawLinked[2];
  if (!isArray(rawBindings)) return null;
  for (let i = 0, len = rawBindings.length; i < len; i++) {
    const row = rawBindings[i];
    if (!isArray(row) || row.length !== 3) return null;
    const specifier = row[0];
    const imported = row[1];
    const local = row[2];
    if (typeof specifier !== 'string' || typeof imported !== 'string' || typeof local !== 'string')
      return null;
    rawBindings[i] = { specifier, imported, local };
  }

  const rawNamed = rawLinked[3];
  if (!isArray(rawNamed)) return null;
  for (let i = 0, len = rawNamed.length; i < len; i++) {
    const row = rawNamed[i];
    if (!isArray(row) || row.length !== 3) return null;
    const specifier = row[0];
    const imported = row[1];
    const exported = row[2];
    if (
      typeof specifier !== 'string' ||
      typeof imported !== 'string' ||
      typeof exported !== 'string'
    )
      return null;
    rawNamed[i] = { specifier, imported, exported };
  }

  const rawNamespaces = rawLinked[4];
  if (!isArray(rawNamespaces)) return null;
  for (let i = 0, len = rawNamespaces.length; i < len; i++) {
    const row = rawNamespaces[i];
    if (!isArray(row) || row.length !== 2) return null;
    const specifier = row[0];
    const exported = row[1];
    if (typeof specifier !== 'string' || typeof exported !== 'string') return null;
    rawNamespaces[i] = { specifier, exported };
  }

  const rawStars = rawLinked[5];
  if (!isStringArray(rawStars)) return null;

  // Positional indices must stay aligned with `HELPER_KEYS` above.
  const helpers: TransformHelperNames = {
    dynamicImport: rawHelpers[0] as string,
    importStatic: rawHelpers[1] as string,
    slots: rawHelpers[2] as string,
    importMeta: rawHelpers[3] as string,
    importMetaUrl: rawHelpers[4] as string,
    metaDirname: rawHelpers[5] as string,
    metaFilename: rawHelpers[6] as string,
    metaMain: rawHelpers[7] as string,
    assetPath: rawHelpers[8] as string,
    metaResolve: rawHelpers[9] as string,
    runtimeObject: rawHelpers[10] as string,
    topLevelAwait: rawHelpers[11] as string,
  };
  return {
    plan: {
      producers: rawProducers as EsmEdit[][],
      staticImports: rawImports,
      hasTopLevelAwait: tla,
      asyncContext: rawContext.length === 0 ? undefined : (rawContext as [string, string]),
      linkedExports: {
        explicitNames,
        localExports: rawLocal,
        importBindings: rawBindings,
        namedReexports: rawNamed,
        namespaceReexports: rawNamespaces,
        starSpecifiers: rawStars,
      },
      instantiationBody: instantiation,
      needsGeneratorInstantiation: generator,
      helpers,
    },
    functionHelper: fn,
  };
}
