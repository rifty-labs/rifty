/** What rifty says and checks of the packages it puts in others' places. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type {
  BuiltinShadowSubstitutionRecipe,
  ShadowRegistryDependencyProjection,
} from '@riftydev/shadow-registry/internal';
import { matchesRange } from '../../semver.ts';

/**
 * Per-install substitution-provenance reporter (ADR-0188). Lines stay ordered
 * and staged until lock commit. `redirect` dedupes the same baked redirect
 * surfacing through both the top-level pre-pass and walk.
 */
export interface SubstitutionReporter {
  redirect(source: string, range: string | null, target: string, version: string): void;
  line(text: string): void;
  flush(): void;
}

export function createSubstitutionReporter(sink: (line: string) => void): SubstitutionReporter {
  const seen = new Set<string>();
  const staged: string[] = [];
  return {
    redirect(source, range, target, version): void {
      const key = `${source}@${range ?? '*'}→${target}@${version}`;
      if (seen.has(key)) return;
      seen.add(key);
      staged.push(
        `npm: ${source}@${range ?? '*'} → ${target}@${version} (substituted from shadow registry, ADR-0051)`,
      );
    },
    line(text): void {
      staged.push(text);
    },
    flush(): void {
      for (const line of staged) sink(line);
      staged.length = 0;
    },
  };
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The `node`-condition target for one load kind (Node's conditional exports order, one level of nesting). */
function nodeEntryTarget(exportsField: unknown, kind: 'import' | 'require'): string | undefined {
  const root =
    isRecord(exportsField) && Object.keys(exportsField).some((key) => key.startsWith('.'))
      ? exportsField['.']
      : exportsField;
  const pick = (value: unknown, depth: number): string | undefined => {
    if (typeof value === 'string') return value;
    if (!isRecord(value) || depth > 2) return undefined;
    for (const [condition, target] of Object.entries(value)) {
      if (condition === kind || condition === 'default') return pick(target, depth + 1);
    }
    return undefined;
  };
  return isRecord(root) ? pick(root.node, 0) : undefined;
}

/**
 * The facade loads the twin through the twin's tarball `package.json` — the authority that cannot
 * differ from what runs (a packument can; replay reads none). Every load kind the recipe's facade
 * uses must get a file from the `node` condition of `exports['.']` (an ESM node entry is required
 * as Node 24 does, `require(esm)`). Checked on the extracted tarball, before any tree write, on
 * fresh, npm-lock and traced installs alike.
 */
function assertNodeEntry(
  recipe: BuiltinShadowSubstitutionRecipe,
  files: Readonly<Record<string, Uint8Array>>,
  twin: string,
): void {
  const kinds =
    recipe.acquisition.kind === 'registry'
      ? recipe.acquisition.dependencyProjection?.nodeEntry
      : undefined;
  if (kinds === undefined) return;
  let manifest: Record<string, unknown> | undefined;
  try {
    const value = JSON.parse(new TextDecoder().decode(files['package.json'])) as unknown;
    if (isRecord(value)) manifest = value as Record<string, unknown>;
  } catch {
    // An unreadable manifest has no node entry; refused below by name.
  }
  const missing = kinds.filter((kind) => {
    const target = nodeEntryTarget(manifest?.exports, kind);
    return target === undefined || !target.startsWith('./') || files[target.slice(2)] === undefined;
  });
  if (missing.length === 0) return;
  throw new NotImplementedError(
    `${recipe.trigger.name}.node-entry`,
    `${twin} has no node entry the ${recipe.trigger.name} facade can ${missing.join(' and ')} (exports['.'].node in its package.json)`,
  );
}

/**
 * What the twin needs beside what the replaced package needed: a lock that lost one of them would
 * end in a tree whose program does not start. npm goes on, for the replaced package names its own.
 */
function assertNamesAll(
  recipe: BuiltinShadowSubstitutionRecipe,
  { dependencies, optionalDependencies }: ShadowRegistryDependencyProjection,
  files: Readonly<Record<string, Uint8Array>>,
  twin: string,
): void {
  if (recipe.acquisition.kind !== 'registry' || recipe.acquisition.dependencyProjection) return;
  const manifest: unknown = JSON.parse(new TextDecoder().decode(files['package.json']));
  if (!isRecord(manifest) || !isRecord(manifest.dependencies)) return;
  // One named in both is optional to npm; the registry's metadata has it there alone.
  const optional = isRecord(manifest.optionalDependencies) ? manifest.optionalDependencies : {};
  const known = { ...optional, ...dependencies, ...optionalDependencies };
  const lost = Object.keys(manifest.dependencies).filter((name) => !(name in known));
  if (lost.length === 0) return;
  throw Object.assign(
    new Error(
      `EBROKENLOCK: package-lock.json does not name ${lost.join(', ')} for ${twin}, the substitute of ${recipe.trigger.name}, which needs it. Nothing was installed. Delete package-lock.json and run install again: installed versions may change.`,
    ),
    { code: 'EBROKENLOCK' as const },
  );
}

/** Whether a twin's tarball has what its recipe stands on: the entries it loads, what it bundles. */
export function assertTwinTarball(
  recipe: BuiltinShadowSubstitutionRecipe,
  projection: ShadowRegistryDependencyProjection,
  files: Readonly<Record<string, Uint8Array>>,
  twin: string,
): void {
  assertNodeEntry(recipe, files, twin);
  assertNamesAll(recipe, projection, files, twin);
  for (const name of projection.bundledDependencies) {
    const range = projection.dependencies[name] ?? projection.optionalDependencies[name];
    let manifest: unknown;
    try {
      manifest = JSON.parse(new TextDecoder().decode(files[`node_modules/${name}/package.json`]));
    } catch {
      // Refused below by name.
    }
    if (
      isRecord(manifest) &&
      range !== undefined &&
      manifest.name === name &&
      typeof manifest.version === 'string' &&
      matchesRange(manifest.version, range)
    )
      continue;
    throw new NotImplementedError(
      projection.unsupportedFeature,
      `shadow recipe ${recipe.id} embedded dependency ${name} drifted`,
    );
  }
}

/** A package someone asked for and the twin its files come from. */
export interface SubstitutedPackage {
  readonly recipeId: string;
  /** `name@version`, as the lock has them. */
  readonly locked: string;
  readonly substitute: string;
  readonly resolved: string;
}

/** rifty's own need: no reason to leave out even an optional package npm would install. */
export function companionError(
  owner: string,
  companion: { readonly name: string; readonly version: string },
  cause: unknown,
): Error {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new Error(
    `${companion.name}@${companion.version}, which ${owner} needs here, could not be downloaded: ${reason}`,
    { cause },
  );
}

/** The bytes came, and are no tarball. */
export const BAD_ARCHIVE = 'TAR_BAD_ARCHIVE';

/** Whose lock has the twin; null: it is new to the tree. */
export type TwinOrigin = 'project' | 'eddy' | null;

/**
 * Why a twin's tarball is not there: names the package the user knows, the cause, and the exit that
 * works in that state (ADR-0547 2026-12-07).
 */
export function twinDownloadError(
  { recipeId, locked, substitute, resolved }: SubstitutedPackage,
  origin: TwinOrigin,
  hasRegistry: boolean,
  error: unknown,
): unknown {
  const reason = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && (error as { code?: unknown }).code === 'EINTEGRITY') {
    error.message = reason.replace(
      substitute,
      `${substitute} (substitute of ${locked}, shadow recipe ${recipeId})`,
    );
    return error;
  }
  if (origin === null || (error as { code?: unknown }).code === BAD_ARCHIVE) return error;
  const cause = hasRegistry
    ? `Downloading it from ${resolved} failed (${reason})`
    : 'No registry is configured to download it from';
  const installs = `installs ${locked} from its substitute ${substitute} (shadow recipe ${recipeId}), but the tarball cache`;
  const message =
    origin === 'eddy'
      ? `the lockfile Eddy resolved ${installs} lost its intact copy after Eddy seeded it. ${cause}. No project file was written; run install again to seed the cache from Eddy again.`
      : `package-lock.json ${installs} holds no intact copy of it. ${cause}. ${
          hasRegistry
            ? 'The lockfile is unchanged: run install again once that URL serves the tarball. If it no longer will, delete package-lock.json and run install again: it re-resolves through the registry, and installed versions may change.'
            : `Deleting package-lock.json does not help: re-resolving needs a registry too. It installs once a registry is configured or the tarball cache holds ${substitute}.`
        }`;
  return Object.assign(new Error(`EBROKENLOCK: ${message}`, hasRegistry ? { cause: error } : {}), {
    code: 'EBROKENLOCK' as const,
    packageName: substitute.slice(0, substitute.lastIndexOf('@')),
    reason: 'shadow-replay-cache-miss' as const,
  });
}
