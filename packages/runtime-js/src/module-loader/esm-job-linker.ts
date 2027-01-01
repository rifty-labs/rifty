import { type LinkedImportBinding, WHOLE_NAMESPACE } from './esm-declaration-plan.ts';
import { currentJob, foreignReads, rebuildExports } from './esm-job-state.ts';
import {
  AMBIGUOUS_EXPORT,
  type EsmJob,
  type EsmLoaderDeps,
  UNINITIALIZED_EXPORT,
} from './esm-job-types.ts';
import { type ExportBinding, LinkedExportGraph, type Request } from './linked-exports.ts';
import { type ResolvedModule, moduleKey } from './resolved-module-read.ts';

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

/** The graph in source order; `onCjs` gets each CommonJS file as the walk meets it, `past`: nothing to do from there on. */
export function collectLinkedJobs(
  job: EsmJob,
  deps: EsmLoaderDeps,
  seen: Set<EsmJob>,
  out: EsmJob[],
  onCjs?: (file: ResolvedModule) => void,
  past?: (job: EsmJob) => boolean,
): void {
  if (seen.has(job) || past?.(job)) return;
  seen.add(job);
  out.push(job);
  for (const dependency of job.prepared?.dependencies ?? []) {
    if (dependency.resolved.kind === 'cjs') onCjs?.(dependency.resolved);
    if (dependency.resolved.kind !== 'esm') continue;
    const record = deps.registry.get(moduleKey(dependency.resolved));
    const child = record ? currentJob(record, deps) : undefined;
    if (child) collectLinkedJobs(child, deps, seen, out, onCjs, past);
  }
}

function linkedExportSyntaxError(
  importer: EsmJob,
  imported: string,
  sourceId: string,
): SyntaxError {
  return new SyntaxError(
    `The requested module '${sourceId}' does not provide an export named '${imported}' (imported by ${importer.resolved.id})`,
  );
}

/** Every name a module asks of another, its dependencies' first: whose failure V8 tells. */
function checkNames(job: EsmJob, graph: LinkedExportGraph, unchecked: Set<EsmJob>): void {
  if (!unchecked.delete(job)) return;
  const { prepared } = job;
  if (!prepared) return;
  for (const { specifier } of prepared.dependencies) {
    const child = graph.dependency(job, specifier)?.job;
    if (child) checkNames(child, graph, unchecked);
  }
  const { importBindings, namedReexports } = prepared.transformed.linkedExports;
  const missing = (request: Request): boolean => {
    const resolution = graph.resolveRequest(job, request);
    return resolution === null || resolution === AMBIGUOUS_EXPORT;
  };
  let first: LinkedImportBinding | undefined;
  // V8 keeps a module's imports by their local names.
  for (const each of importBindings) {
    if (each.imported === WHOLE_NAMESPACE || !missing(each)) continue;
    if (first === undefined || each.local < first.local) first = each;
  }
  const refused = first ?? namedReexports.find(missing);
  if (!refused) return;
  const [origin, { specifier, imported }] = graph.originOf(job, refused);
  const source = graph.dependency(origin, specifier);
  throw linkedExportSyntaxError(origin, imported, source?.resolved.id ?? specifier);
}

/** How an export reads what its name stands for; none: nothing is loaded there. */
function bindingReader(
  { job, name, specifier }: ExportBinding,
  graph: LinkedExportGraph,
  deps: EsmLoaderDeps,
): (() => unknown) | undefined {
  let namespaceOf = () => job.record.exports;
  if (specifier !== undefined) {
    const resolved = graph.dependency(job, specifier)?.resolved;
    if (!resolved) return undefined;
    const primed = deps.primeSyncImport(resolved);
    // A file that ran again while it loaded has another by the time its importer runs; one reset since, by now.
    namespaceOf = job.importNamespaces
      ? () => primed
      : () => job.importNamespaces?.get(specifier) ?? primed;
  }
  return name === WHOLE_NAMESPACE ? namespaceOf : () => namespaceOf()[name];
}

/** Resolve and publish the complete export-name graph before any body executes. */
export function linkPreparedGraph(root: EsmJob, deps: EsmLoaderDeps): void {
  const graph = new LinkedExportGraph(deps);
  const jobs: EsmJob[] = [];
  // As Node's link: names in a cycle of re-exports depend on the file read first.
  const read = new Set<string>();
  const onCjs = (file: ResolvedModule) => {
    const key = moduleKey(file);
    if (read.has(key)) return;
    read.add(key);
    deps.staticImportNames(file);
  };
  collectLinkedJobs(root, deps, new Set(), jobs, onCjs, (job) => graph.isLinked(job));

  for (const job of jobs) predeclareLinkedExports(job);
  checkNames(root, graph, new Set(jobs));

  for (const job of jobs) {
    const linked = job.prepared?.transformed.linkedExports;
    if (!linked) continue;
    for (const [name, resolution] of graph.tableOf(job)) {
      if (resolution === AMBIGUOUS_EXPORT) {
        Reflect.deleteProperty(job.record.slots, name);
        Object.defineProperty(job.record.slots, name, {
          value: AMBIGUOUS_EXPORT,
          configurable: true,
        });
        continue;
      }
      // The module's own: its body writes the slot.
      if (resolution.job === job && resolution.specifier === undefined && resolution.name === name)
        continue;
      const get = bindingReader(resolution, graph, deps);
      if (!get) continue;
      if (resolution.specifier !== undefined) foreignReads.add(get);
      Reflect.deleteProperty(job.record.slots, name);
      Object.defineProperty(job.record.slots, name, { configurable: true, enumerable: true, get });
    }
    rebuildExports(job.record);
  }
  // Node makes the namespace of what it imports or requires, and each `import * as` one's.
  graph.madeNamespace(root);
  for (const job of jobs) {
    const linked = job.prepared?.transformed.linkedExports;
    if (!linked) continue;
    const whole = linked.importBindings.filter(({ imported }) => imported === WHOLE_NAMESPACE);
    for (const { specifier } of [...whole, ...linked.namespaceReexports]) {
      const target = graph.dependency(job, specifier)?.job;
      if (target) graph.madeNamespace(target);
    }
  }
}

/** An `import()` or `require()` of a linked module: Node makes its namespace. */
export function madeNamespace(job: EsmJob, deps: EsmLoaderDeps): void {
  new LinkedExportGraph(deps).madeNamespace(job);
}
