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
  'rebuildExports',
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
      linked.importRequirements.map((e) => [e.specifier, e.imported]),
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

const isString = (value: unknown): value is string => typeof value === 'string';
const isIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function strings(value: unknown, width?: number): readonly string[] | null {
  if (!isArray(value) || (width !== undefined && value.length !== width)) return null;
  for (const item of value) if (!isString(item)) return null;
  return value as string[];
}

function rows(value: unknown, width: number): (readonly string[])[] | null {
  if (!isArray(value)) return null;
  const out: (readonly string[])[] = [];
  for (const row of value) {
    const fields = strings(row, width);
    if (fields === null) return null;
    out.push(fields);
  }
  return out;
}

function edits(value: unknown): EsmEdit[] | null {
  if (!isArray(value)) return null;
  const out: EsmEdit[] = [];
  for (const tuple of value) {
    if (!isArray(tuple) || !isIndex(tuple[0]) || !isIndex(tuple[1]) || !isString(tuple[2]))
      return null;
    if (tuple.length === 3) out.push({ start: tuple[0], end: tuple[1], text: tuple[2] });
    else if (tuple.length === 4 && isIndex(tuple[3]))
      out.push({ start: tuple[0], end: tuple[1], text: tuple[2], read: tuple[3] });
    else if (tuple.length === 5 && isIndex(tuple[3]) && isIndex(tuple[4]))
      out.push({ start: tuple[0], end: tuple[1], text: tuple[2], read: tuple[3], call: tuple[4] });
    else if (tuple.length === 4 && isString(tuple[3]))
      out.push({ start: tuple[0], end: tuple[1], open: tuple[2], close: tuple[3] });
    else if (tuple.length === 5 && isString(tuple[3]) && tuple[4] === 1)
      out.push({ start: tuple[0], end: tuple[1], open: tuple[2], close: tuple[3], value: true });
    else return null;
  }
  return out;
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
  const [
    rawProducers,
    rawImports,
    tla,
    rawLinked,
    instantiation,
    generator,
    rawHelpers,
    fn,
    rawContext,
  ] = value as unknown[];
  if (!isArray(rawProducers) || rawProducers.length !== 5) return null;
  const producers: EsmEdit[][] = [];
  for (const raw of rawProducers) {
    const list = edits(raw);
    if (list === null) return null;
    producers.push(list);
  }
  const staticImports = strings(rawImports);
  const helperValues = strings(rawHelpers, HELPER_KEYS.length);
  const context = strings(rawContext);
  if (
    staticImports === null ||
    helperValues === null ||
    context === null ||
    (context.length !== 0 && context.length !== 2) ||
    typeof tla !== 'boolean' ||
    typeof generator !== 'boolean' ||
    !isString(instantiation) ||
    !isString(fn) ||
    !isArray(rawLinked) ||
    rawLinked.length !== 7
  )
    return null;
  const explicit = strings(rawLinked[0]);
  const local = rows(rawLinked[1], 2);
  const bindings = rows(rawLinked[2], 3);
  const requirements = rows(rawLinked[3], 2);
  const named = rows(rawLinked[4], 3);
  const namespaces = rows(rawLinked[5], 2);
  const stars = strings(rawLinked[6]);
  if (
    explicit === null ||
    local === null ||
    bindings === null ||
    requirements === null ||
    named === null ||
    namespaces === null ||
    stars === null
  )
    return null;
  const helpers = {} as Record<keyof TransformHelperNames, string>;
  HELPER_KEYS.forEach((name, at) => {
    helpers[name] = helperValues[at] as string;
  });
  return {
    plan: {
      producers,
      staticImports,
      hasTopLevelAwait: tla,
      asyncContext: context.length === 0 ? undefined : (context as [string, string]),
      linkedExports: {
        explicitNames: new Set(explicit),
        localExports: local.map(([l, exported]) => ({ local: l!, exported: exported! })),
        importBindings: bindings.map(([specifier, imported, l]) => ({
          specifier: specifier!,
          imported: imported!,
          local: l!,
        })),
        importRequirements: requirements.map(([specifier, imported]) => ({
          specifier: specifier!,
          imported: imported!,
        })),
        namedReexports: named.map(([specifier, imported, exported]) => ({
          specifier: specifier!,
          imported: imported!,
          exported: exported!,
        })),
        namespaceReexports: namespaces.map(([specifier, exported]) => ({
          specifier: specifier!,
          exported: exported!,
        })),
        starSpecifiers: stars,
      },
      instantiationBody: instantiation,
      needsGeneratorInstantiation: generator,
      helpers,
    },
    functionHelper: fn,
  };
}
