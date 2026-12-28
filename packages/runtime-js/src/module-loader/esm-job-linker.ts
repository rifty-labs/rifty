import { getLineInfo, parse } from 'acorn';
import { setFatalPlace } from '../builtins/fatal-source.ts';
import { missingExportError } from '../builtins/node-members/index.ts';
import { getSourceMapsSupport } from '../source-maps/index.ts';
import { magicComment } from '../source-maps/mapping-url.ts';
import { WHOLE_NAMESPACE } from './esm-declaration-plan.ts';
import { currentJob, rebuildExports } from './esm-job-state.ts';
import {
  AMBIGUOUS_EXPORT,
  type EsmJob,
  type EsmLoaderDeps,
  type PreparedDependency,
  UNINITIALIZED_EXPORT,
} from './esm-job-types.ts';
import { moduleUrl } from './module-url.ts';
import { type ResolvedModule, isTypeScriptFile, moduleKey } from './resolved-module-read.ts';

export function predeclareLinkedExports(job: EsmJob): void {
  const linked = job.prepared?.transformed.linkedExports;
  if (!linked) return;
  for (const name of linked.explicitNames) {
    if (Object.prototype.hasOwnProperty.call(job.record.slots, name)) continue;
    Object.defineProperty(job.record.slots, name, {
      value: UNINITIALIZED_EXPORT,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}

function linkedDependencyJob(
  job: EsmJob,
  specifier: string,
  deps: EsmLoaderDeps,
): EsmJob | undefined {
  const dependency = job.prepared?.dependencies.find(
    (candidate) => candidate.specifier === specifier,
  );
  if (!dependency || dependency.resolved.kind !== 'esm') return undefined;
  const record = deps.registry.get(moduleKey(dependency.resolved));
  return record ? currentJob(record, deps) : undefined;
}

function preparedDependency(job: EsmJob, specifier: string): PreparedDependency | undefined {
  return job.prepared?.dependencies.find((candidate) => candidate.specifier === specifier);
}

/** The graph in source order; `onCjs` gets each CommonJS file as the walk meets it. */
export function collectLinkedJobs(
  job: EsmJob,
  deps: EsmLoaderDeps,
  seen: Set<EsmJob>,
  out: EsmJob[],
  onCjs?: (file: ResolvedModule) => void,
): void {
  if (seen.has(job)) return;
  seen.add(job);
  out.push(job);
  for (const dependency of job.prepared?.dependencies ?? []) {
    if (dependency.resolved.kind === 'cjs') onCjs?.(dependency.resolved);
    if (dependency.resolved.kind !== 'esm') continue;
    const record = deps.registry.get(moduleKey(dependency.resolved));
    const child = record ? currentJob(record, deps) : undefined;
    if (child) collectLinkedJobs(child, deps, seen, out, onCjs);
  }
}

type LinkedExportResolution = string | typeof AMBIGUOUS_EXPORT | null;

function resolveNonEsmExport(
  job: EsmJob,
  specifier: string,
  name: string,
  deps: EsmLoaderDeps,
): LinkedExportResolution {
  const dependency = preparedDependency(job, specifier);
  if (!dependency || dependency.resolved.kind === 'esm') return null;
  const key = moduleKey(dependency.resolved);
  if (name === WHOLE_NAMESPACE) return `namespace:${key}`;
  if (name === 'default') return `non-esm:${key}:default`;
  const names = deps.staticImportNames(dependency.resolved);
  return names.has(name) ? `non-esm:${key}:${name}` : null;
}

function primeNonEsmNamespace(
  job: EsmJob,
  specifier: string,
  deps: EsmLoaderDeps,
): Record<string, unknown> | undefined {
  const dependency = preparedDependency(job, specifier);
  if (!dependency || dependency.resolved.kind === 'esm') return undefined;
  return deps.primeSyncImport(dependency.resolved);
}

function resolveLinkedExport(
  job: EsmJob,
  name: string,
  deps: EsmLoaderDeps,
  resolving: Set<string>,
): LinkedExportResolution {
  const key = `${job.record.id}\0${name}`;
  if (resolving.has(key)) return null;
  const nextResolving = new Set(resolving).add(key);
  const linked = job.prepared?.transformed.linkedExports;
  if (!linked) return null;

  const local = linked.localExports.find((candidate) => candidate.exported === name);
  if (local) {
    const imported = linked.importBindings.find((candidate) => candidate.local === local.local);
    if (!imported) return `local:${job.record.id}:${local.local}`;
    const child = linkedDependencyJob(job, imported.specifier, deps);
    if (!child) return resolveNonEsmExport(job, imported.specifier, imported.imported, deps);
    return imported.imported === WHOLE_NAMESPACE
      ? `namespace:${child.record.id}`
      : resolveLinkedExport(child, imported.imported, deps, nextResolving);
  }

  const named = linked.namedReexports.find((candidate) => candidate.exported === name);
  if (named) {
    const child = linkedDependencyJob(job, named.specifier, deps);
    return child
      ? resolveLinkedExport(child, named.imported, deps, nextResolving)
      : resolveNonEsmExport(job, named.specifier, named.imported, deps);
  }

  const namespace = linked.namespaceReexports.find((candidate) => candidate.exported === name);
  if (namespace) {
    const child = linkedDependencyJob(job, namespace.specifier, deps);
    return child
      ? `namespace:${child.record.id}`
      : resolveNonEsmExport(job, namespace.specifier, WHOLE_NAMESPACE, deps);
  }

  if (linked.explicitNames.has(name) || name === 'default') return null;
  let starResolution: LinkedExportResolution = null;
  for (const specifier of linked.starSpecifiers) {
    const child = linkedDependencyJob(job, specifier, deps);
    const resolution = child
      ? resolveLinkedExport(child, name, deps, nextResolving)
      : resolveNonEsmExport(job, specifier, name, deps);
    if (resolution === AMBIGUOUS_EXPORT) return AMBIGUOUS_EXPORT;
    if (resolution === null) continue;
    if (starResolution === null) starResolution = resolution;
    else if (starResolution !== resolution) return AMBIGUOUS_EXPORT;
  }
  return starResolution;
}

interface Asked {
  readonly specifier: string;
  readonly imported: string;
  readonly local?: string;
  readonly exported?: string;
}

function resolveAsked(
  job: EsmJob,
  { specifier, imported }: Asked,
  deps: EsmLoaderDeps,
): LinkedExportResolution {
  const child = linkedDependencyJob(job, specifier, deps);
  return child
    ? resolveLinkedExport(child, imported, deps, new Set())
    : resolveNonEsmExport(job, specifier, imported, deps);
}

/** Where V8 throws for a missing name: past every module that only hands it on by name. */
function originOf(from: EsmJob, first: Asked, deps: EsmLoaderDeps): [EsmJob, Asked] {
  const seen = new Set<Asked>();
  let job = from;
  let asked = first;
  while (!seen.has(asked)) {
    seen.add(asked);
    const { imported } = asked;
    const child = linkedDependencyJob(job, asked.specifier, deps);
    const linked = child?.prepared?.transformed.linkedExports;
    if (!child || !linked) return [job, asked];
    const own = linked.localExports.find((each) => each.exported === imported)?.local;
    const next =
      own === undefined
        ? linked.namedReexports.find((each) => each.exported === imported)
        : linked.importBindings.find((each) => each.local === own);
    if (!next) return [job, asked];
    job = child;
    asked = next;
  }
  return [from, first];
}

/** Every name a module asks of another, its dependencies' first: whose failure V8 tells. */
function checkNames(job: EsmJob, root: EsmJob, deps: EsmLoaderDeps, seen: Set<EsmJob>): void {
  if (seen.has(job)) return;
  seen.add(job);
  const { prepared } = job;
  if (!prepared) return;
  for (const { specifier } of prepared.dependencies) {
    const child = linkedDependencyJob(job, specifier, deps);
    if (child) checkNames(child, root, deps, seen);
  }
  const missing = (each: Asked): boolean => {
    const resolution = resolveAsked(job, each, deps);
    return resolution === null || resolution === AMBIGUOUS_EXPORT;
  };
  const { importBindings, namedReexports } = prepared.transformed.linkedExports;
  let first: Asked | undefined;
  // V8 keeps a module's imports by their local names.
  for (const each of importBindings) {
    if (each.imported === WHOLE_NAMESPACE || !missing(each)) continue;
    if (first?.local === undefined || each.local < first.local) first = each;
  }
  first ??= namedReexports.find(missing);
  if (!first) return;
  const [origin, asked] = originOf(job, first, deps);
  const { source, resolved } = origin.prepared ?? prepared;
  const byImport = root.mode === 'async';
  const { error, place, finish } = missingExportError({
    ...asked,
    source,
    url: magicComment(source, 'sourceURL', 'module') ?? moduleUrl(resolved),
    ambiguous: resolveAsked(origin, asked, deps) === AMBIGUOUS_EXPORT,
    byImport,
    advised:
      byImport &&
      !getSourceMapsSupport().enabled &&
      isCommonJs(preparedDependency(root, asked.specifier)),
    acorn: { parse, getLineInfo },
  });
  if (finish) unfinished.set(error, finish);
  else setFatalPlace(error, place);
  throw error;
}

type Finish = NonNullable<ReturnType<typeof missingExportError>['finish']>;
const unfinished = new WeakMap<object, Finish>();
// Captured: guest code may have replaced them by the time an `import()` fails.
const { apply } = Reflect;
const { get, delete: forget } = WeakMap.prototype;

/**
 * A link error as `import()` rejects with it. Call it behind an `await`, as Node links: V8 then has
 * the program's `at async …` frames.
 */
export function finishLinkError(error: unknown): void {
  const finish: Finish | undefined = apply(get, unfinished, [error]);
  if (!finish) return;
  apply(forget, unfinished, [error]);
  finish(finishLinkError);
}

/** Node's `ModuleWrap.isCommonJS`: not a TypeScript file. */
function isCommonJs(dependency: PreparedDependency | undefined): boolean {
  if (dependency?.resolved.kind !== 'cjs') return false;
  const { id, hooked, written } = dependency.resolved;
  return written === undefined && (hooked !== undefined || !isTypeScriptFile(id));
}

function linkedExportCandidates(jobs: readonly EsmJob[], deps: EsmLoaderDeps) {
  const candidates = new Map<EsmJob, Set<string>>();
  for (const job of jobs) {
    candidates.set(job, new Set(job.prepared?.transformed.linkedExports.explicitNames ?? []));
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const job of jobs) {
      const own = candidates.get(job);
      const linked = job.prepared?.transformed.linkedExports;
      if (!own || !linked) continue;
      for (const specifier of linked.starSpecifiers) {
        const child = linkedDependencyJob(job, specifier, deps);
        let childNames: ReadonlySet<string> | undefined = child ? candidates.get(child) : undefined;
        if (!childNames) {
          const dependency = preparedDependency(job, specifier);
          if (!dependency || dependency.resolved.kind === 'esm') continue;
          childNames = deps.staticImportNames(dependency.resolved);
        }
        for (const name of childNames) {
          if (name === 'default' || own.has(name)) continue;
          own.add(name);
          changed = true;
        }
      }
    }
  }
  return candidates;
}

/** Resolve and publish the complete export-name graph before any body executes. */
export function linkPreparedGraph(root: EsmJob, deps: EsmLoaderDeps): void {
  const jobs: EsmJob[] = [];
  // As Node's link: names in a cycle of re-exports depend on the file read first.
  const read = new Set<string>();
  collectLinkedJobs(root, deps, new Set(), jobs, (file) => {
    const key = moduleKey(file);
    if (read.has(key)) return;
    read.add(key);
    deps.staticImportNames(file);
  });
  const candidates = linkedExportCandidates(jobs, deps);

  for (const job of jobs) predeclareLinkedExports(job);
  checkNames(root, root, deps, new Set());

  for (const job of jobs) {
    const linked = job.prepared?.transformed.linkedExports;
    if (!linked) continue;

    for (const local of linked.localExports) {
      const imported = linked.importBindings.find((candidate) => candidate.local === local.local);
      if (!imported) continue;
      const child = linkedDependencyJob(job, imported.specifier, deps);
      const nonEsmNamespace = child
        ? undefined
        : primeNonEsmNamespace(job, imported.specifier, deps);
      if (!child && !nonEsmNamespace) continue;
      Object.defineProperty(job.record.slots, local.exported, {
        configurable: true,
        enumerable: true,
        get: () =>
          imported.imported === WHOLE_NAMESPACE
            ? (child?.record.exports ?? nonEsmNamespace)
            : (child?.record.exports ?? nonEsmNamespace)?.[imported.imported],
      });
    }

    for (const reexport of linked.namedReexports) {
      const child = linkedDependencyJob(job, reexport.specifier, deps);
      const nonEsmNamespace = child
        ? undefined
        : primeNonEsmNamespace(job, reexport.specifier, deps);
      if (!child && !nonEsmNamespace) continue;
      Object.defineProperty(job.record.slots, reexport.exported, {
        configurable: true,
        enumerable: true,
        get: () => (child?.record.exports ?? nonEsmNamespace)?.[reexport.imported],
      });
    }

    for (const reexport of linked.namespaceReexports) {
      const child = linkedDependencyJob(job, reexport.specifier, deps);
      const nonEsmNamespace = child
        ? undefined
        : primeNonEsmNamespace(job, reexport.specifier, deps);
      if (!child && !nonEsmNamespace) continue;
      Object.defineProperty(job.record.slots, reexport.exported, {
        configurable: true,
        enumerable: true,
        get: () => child?.record.exports ?? nonEsmNamespace,
      });
    }

    for (const name of candidates.get(job) ?? []) {
      if (linked.explicitNames.has(name)) continue;
      const resolution = resolveLinkedExport(job, name, deps, new Set());
      if (resolution === null) continue;
      Reflect.deleteProperty(job.record.slots, name);
      if (resolution === AMBIGUOUS_EXPORT) {
        Object.defineProperty(job.record.slots, name, {
          value: AMBIGUOUS_EXPORT,
          configurable: true,
        });
        continue;
      }
      const source = linked.starSpecifiers
        .map((specifier) => linkedDependencyJob(job, specifier, deps))
        .find((child) => child && resolveLinkedExport(child, name, deps, new Set()) === resolution);
      if (source) {
        Object.defineProperty(job.record.slots, name, {
          configurable: true,
          enumerable: true,
          get: () => source.record.exports[name],
        });
        continue;
      }
      const nonEsmSpecifier = linked.starSpecifiers.find(
        (specifier) => resolveNonEsmExport(job, specifier, name, deps) === resolution,
      );
      if (!nonEsmSpecifier) continue;
      const namespace = primeNonEsmNamespace(job, nonEsmSpecifier, deps);
      if (!namespace) continue;
      Object.defineProperty(job.record.slots, name, {
        configurable: true,
        enumerable: true,
        get: () => namespace[name],
      });
    }
    rebuildExports(job.record);
  }
}
