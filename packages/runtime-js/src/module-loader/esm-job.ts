import {
  evaluateAsyncJob,
  evaluateSyncJob,
  instantiateAsyncGraph,
  instantiateSyncGraph,
} from './esm-job-evaluation.ts';
import { linkPreparedGraph, predeclareLinkedExports } from './esm-job-linker.ts';
import { type OnResolved, finishPreparation } from './esm-job-preparation.ts';
import {
  createEsmJob,
  currentJob,
  dropPreparation,
  hasEsmJob,
  isActivelyEvaluating,
  observeAsyncJob,
  rebuildExports,
  releaseAsyncGraph,
  requireAsyncModuleError,
  requireCycleError,
  requireRaceError,
  requireResult,
  rollbackAsyncGraph,
  rollbackJobs,
  settleJobFailure,
  settlePreparationSuccess,
} from './esm-job-state.ts';
import type { AsyncGraph, EsmJob, EsmLoaderDeps, PreparedEsm, SyncGraph } from './esm-job-types.ts';
import { type NamespaceBox, boxNamespace } from './namespace-box.ts';
import type { ModuleRecord } from './registry.ts';
import { deleteInstances, moduleKey } from './resolved-module-read.ts';
import type { ResolvedModule } from './resolver.ts';

export type { EsmLoaderDeps } from './esm-job-types.ts';
export { rebuildExports } from './esm-job-state.ts';

/** The record of an ES module; a CommonJS run of the file before it was rewritten leaves the name. */
function recordOf(resolved: ResolvedModule, { registry }: EsmLoaderDeps): ModuleRecord | undefined {
  const record = registry.get(moduleKey(resolved));
  if (record?.state !== 'loaded' || hasEsmJob(registry, record.id)) return record;
  registry.invalidate(record.id);
}

function getOrCreateDependencyJob(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
  mode: 'async' | 'sync',
): { readonly job: EsmJob; readonly created: boolean } {
  const existingRecord = recordOf(resolved, deps);
  if (existingRecord) {
    const job = currentJob(existingRecord, deps);
    if (job) return { job, created: false };
    if (existingRecord.kind !== 'esm' && existingRecord.state === 'loading') {
      throw requireCycleError(resolved.id);
    }
    return { job: createEsmJob(existingRecord, resolved, mode), created: false };
  }
  const record = deps.registry.getOrCreate(moduleKey(resolved), 'esm');
  return { job: createEsmJob(record, resolved, mode), created: true };
}

function preparationSucceeded(job: EsmJob, deps: EsmLoaderDeps, prepared: PreparedEsm): void {
  job.prepared = prepared;
  if (prepared.unresolved) {
    preparationFailed(job, deps, prepared.unresolved.error);
    return;
  }
  predeclareLinkedExports(job);
  rebuildExports(job.record);
  job.phase = 'prepared';
  settlePreparationSuccess(job);
}

/** Dead, whoever observes it: its waiters fail, a later import prepares it again (ADR-0348 D1). */
function preparationFailed(job: EsmJob, deps: EsmLoaderDeps, error: unknown): void {
  job.preparationError = { error };
  dropPreparation(job, deps, error);
}

/** {@link OnResolved} of one graph; undefined where nobody sees the order. */
function linkingInOrder(deps: EsmLoaderDeps, graph: AsyncGraph): OnResolved | undefined {
  if (!deps.hooks?.inOrder) return undefined;
  return (dependency) => {
    if (dependency.kind !== 'esm' || graph.jobs.has(moduleKey(dependency))) return undefined;
    const child = joinDependencyJob(dependency, deps, graph);
    gatherClosure(child, deps, graph);
    return child.preparationError;
  };
}

/** Starts the module's own preparation; its outcome lands on `preparedPromise`. */
function startPreparation(job: EsmJob, deps: EsmLoaderDeps, graph: AsyncGraph): void {
  try {
    const inOrder = linkingInOrder(deps, graph);
    preparationSucceeded(job, deps, finishPreparation(job.resolved, deps, 'async', inOrder));
  } catch (error) {
    preparationFailed(job, deps, error);
  }
}

/**
 * Starts the preparation of `job` and, as each settles, of all it reaches: concurrently, in any
 * completion order. Nothing here decides the outcome (`firstPreparationFailure` does).
 */
function gatherClosure(job: EsmJob, deps: EsmLoaderDeps, graph: AsyncGraph): void {
  if (deps.registry.readyEsm.has(job)) return;
  if (graph.owned.has(job) && !job.preparationSettled && job.phase === 'preparing') {
    startPreparation(job, deps, graph);
  }
  const gather = (): void => gatherDependencies(job, deps, graph);
  if (job.preparationSettled) {
    gather();
    return;
  }
  void job.preparedPromise.then(gather, gather);
}

function gatherDependencies(job: EsmJob, deps: EsmLoaderDeps, graph: AsyncGraph): void {
  if (job.phase === 'errored') return;
  for (const dependency of job.prepared?.dependencies ?? []) {
    if (dependency.resolved.kind !== 'esm') continue;
    if (graph.jobs.has(moduleKey(dependency.resolved))) continue;
    gatherClosure(joinDependencyJob(dependency.resolved, deps, graph), deps, graph);
  }
}

type Failure = { readonly error: unknown } | undefined;

/**
 * The graph's outcome, as Node's `ModuleJob.syncLink`: the first failure in a source-order DFS,
 * whatever order preparations complete in. Waits for a module's preparation only when the walk
 * reaches it, so a failure is final before later modules finish (Node stops linking there).
 */
function firstPreparationFailure(
  job: EsmJob,
  deps: EsmLoaderDeps,
  graph: AsyncGraph,
  seen: Set<EsmJob>,
): Failure | Promise<Failure> {
  if (seen.has(job) || deps.registry.readyEsm.has(job)) return undefined;
  seen.add(job);
  // `gatherClosure` reacted first: the job's dependencies are joined when this runs.
  if (!job.preparationSettled) {
    const settled = (): Failure | Promise<Failure> => settledFailure(job, deps, graph, seen);
    return job.preparedPromise.then(settled, settled);
  }
  return settledFailure(job, deps, graph, seen);
}

function settledFailure(
  job: EsmJob,
  deps: EsmLoaderDeps,
  graph: AsyncGraph,
  seen: Set<EsmJob>,
): Failure | Promise<Failure> {
  // A module whose evaluation threw links fine (Node): its error comes at evaluation.
  if (job.phase === 'errored') return job.prepared ? undefined : { error: job.error };
  const children: EsmJob[] = [];
  for (const dependency of job.prepared?.dependencies ?? []) {
    const child =
      dependency.resolved.kind === 'esm'
        ? graph.jobs.get(moduleKey(dependency.resolved))
        : undefined;
    if (child) children.push(child);
  }
  const walk = (from: number): Failure | Promise<Failure> => {
    for (let i = from; i < children.length; i++) {
      const failure = firstPreparationFailure(children[i] as EsmJob, deps, graph, seen);
      if (failure instanceof Promise) return failure.then((found) => found ?? walk(i + 1));
      if (failure) return failure;
    }
    // After the imports resolved before it, for an unresolvable one (`PreparedEsm.unresolved`).
    return job.preparationError;
  };
  return walk(0);
}

function prepareSyncGraph(job: EsmJob, deps: EsmLoaderDeps, graph: SyncGraph): void {
  if (job.phase === 'loaded' || job.phase === 'errored' || job.prepared) return;
  if (graph.visiting.has(job)) return;
  graph.visiting.add(job);
  const prepareDependency = (dependency: ResolvedModule): undefined => {
    if (dependency.kind !== 'esm') return;
    const found = getOrCreateDependencyJob(dependency, deps, 'sync');
    if (found.job.phase === 'preparing' && found.job.mode === 'async') {
      throw requireRaceError(found.job.resolved.id);
    }
    if (found.job.phase === 'evaluating') {
      throw found.job.mode === 'async'
        ? requireRaceError(found.job.resolved.id)
        : requireCycleError(found.job.resolved.id);
    }
    if (found.created) graph.owned.add(found.job);
    if (graph.owned.has(found.job)) prepareSyncGraph(found.job, deps, graph);
  };
  const hooked = deps.hooks?.inOrder;
  try {
    const onResolved = hooked ? prepareDependency : undefined;
    const prepared = finishPreparation(job.resolved, deps, 'sync', onResolved);
    job.prepared = prepared;
    if (!prepared.unresolved) {
      predeclareLinkedExports(job);
      rebuildExports(job.record);
      job.phase = 'prepared';
      settlePreparationSuccess(job);
    }
    if (!hooked) {
      for (const dependency of prepared.dependencies) prepareDependency(dependency.resolved);
    }
    if (prepared.unresolved) throw prepared.unresolved.error;
  } finally {
    graph.visiting.delete(job);
  }
}

/**
 * Marks jobs whose transitive ESM closure is intact in the registry, prepared without error,
 * and instantiated. Callers guard this with `deps.registry.esmEpoch` across async turns.
 */
function markClosureReady(
  jobs: Iterable<EsmJob>,
  deps: EsmLoaderDeps,
  requireEvaluated: boolean,
): void {
  const { registry } = deps;
  const { readyEsm } = registry;
  const fresh = new Set<EsmJob>();
  for (const job of jobs) {
    if (readyEsm.has(job)) continue;
    if (!job.prepared || !job.preparationSettled || job.preparationError) return;
    if (requireEvaluated && job.phase !== 'loaded' && job.phase !== 'errored') return;
    fresh.add(job);
  }
  if (fresh.size === 0) return;
  let syncOnly = true;
  for (const job of fresh) {
    if (job.prepared?.transformed.hasTopLevelAwait) syncOnly = false;
    for (const dependency of job.prepared?.dependencies ?? []) {
      if (dependency.resolved.kind !== 'esm') continue;
      const record = registry.get(moduleKey(dependency.resolved));
      const child = record ? currentJob(record, deps) : undefined;
      if (!child || (!readyEsm.has(child) && !fresh.has(child))) return;
      if (!fresh.has(child) && registry.esmHasTla.get(child) !== false) syncOnly = false;
    }
  }
  for (const job of fresh) {
    readyEsm.add(job);
    if (syncOnly) registry.esmHasTla.set(job, false);
  }
}

function graphHasTopLevelAwait(root: EsmJob, deps: EsmLoaderDeps): boolean {
  const cache = deps.registry.esmHasTla;
  const cached = cache.get(root);
  if (cached !== undefined) return cached;

  const seen = new Set<EsmJob>();
  let complete = true;
  const visit = (job: EsmJob): boolean => {
    const known = cache.get(job);
    if (known !== undefined) return known;
    if (seen.has(job)) return false;
    seen.add(job);
    if (!job.prepared) {
      complete = false;
      return false;
    }
    if (job.prepared.transformed.hasTopLevelAwait) {
      cache.set(job, true);
      return true;
    }
    for (const dependency of job.prepared.dependencies) {
      if (dependency.resolved.kind !== 'esm') continue;
      const record = deps.registry.get(moduleKey(dependency.resolved));
      const child = record ? currentJob(record, deps) : undefined;
      if (!child) {
        complete = false;
        continue;
      }
      if (visit(child)) {
        cache.set(job, true);
        return true;
      }
    }
    return false;
  };

  if (visit(root)) return true;
  if (complete) {
    for (const job of seen) cache.set(job, false);
  }
  return false;
}

async function evaluatePreparedAsyncGraph(
  root: EsmJob,
  deps: EsmLoaderDeps,
  graph: AsyncGraph,
): Promise<void> {
  if (root.phase !== 'evaluating') root.importEvaluates = true;
  try {
    await evaluateAsyncJob(root, deps, new Set());
  } catch (error) {
    rollbackAsyncGraph(graph, deps, error);
  }
}

/** This graph's job for the dependency, observed; owned when nobody prepares it yet. */
function joinDependencyJob(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
  graph: AsyncGraph,
): EsmJob {
  const found = getOrCreateDependencyJob(resolved, deps, 'async');
  observeAsyncJob(graph, found.job);
  graph.jobs.set(moduleKey(resolved), found.job);
  const adopted =
    found.created ||
    (found.job.phase === 'preparing' &&
      found.job.mode === 'async' &&
      found.job.asyncOwner === undefined);
  if (adopted) {
    found.job.asyncOwner = graph.token;
    found.job.ownerLinked = graph.linked;
    graph.owned.add(found.job);
  }
  return found.job;
}

/**
 * One `import()` of `root`: gathers its closure, selects the outcome, evaluates. `own`: `root` is
 * new and this graph prepares it; else it observes a job another graph prepares.
 */
async function runAsyncGraph(root: EsmJob, deps: EsmLoaderDeps, own: boolean): Promise<void> {
  let endLink!: () => void;
  const graph: AsyncGraph = {
    token: Symbol(root.resolved.id),
    owned: new Set(own ? [root] : []),
    jobs: new Map([[moduleKey(root.resolved), root]]),
    linked: new Promise<void>((resolve) => {
      endLink = () => {
        for (const job of graph.owned) {
          if (job.ownerLinked === graph.linked) job.ownerLinked = undefined;
        }
        resolve();
      };
    }),
  };
  if (own) {
    root.asyncOwner = graph.token;
    root.ownerLinked = graph.linked;
  }
  observeAsyncJob(graph, root);
  const epoch = deps.registry.esmEpoch;
  let crossedAsyncBoundary = false;
  try {
    if (own) startPreparation(root, deps, graph);
    gatherClosure(root, deps, graph);
    let failure = firstPreparationFailure(root, deps, graph, new Set());
    if (failure instanceof Promise) {
      crossedAsyncBoundary = true;
      failure = await failure;
    }
    if (failure) throw failure.error;
    linkPreparedGraph(root, deps);
    instantiateAsyncGraph(root, deps);
  } catch (error) {
    // A module of it that another graph keeps may stand without its getters.
    deps.registry.linkedExports = new Map();
    rollbackAsyncGraph(graph, deps, error);
    endLink();
    // The import of `root` fails with its own graph's error, even when an observing graph keeps
    // the job (that graph fails on the same closure, never with another error for this root).
    if (root.phase === 'preparing' || root.phase === 'prepared') settleJobFailure(root, error);
    return;
  }
  endLink();
  // An import() of a module another graph prepares: Node's link of that graph is synchronous,
  // so it was linked when this import() came and evaluates first.
  const owner = own ? undefined : root.ownerLinked;
  try {
    if (owner) {
      crossedAsyncBoundary = true;
      await owner;
    }
    // Node 24.16.0: an import instantiates on its fourth turn and evaluates on its fifth, behind
    // the jobs queued since it began.
    if (!crossedAsyncBoundary) for (let turn = 0; turn < 4; turn += 1) await undefined;
    for (const job of graph.jobs.values()) job.instantiated = true;
    if (deps.registry.esmEpoch === epoch) markClosureReady(graph.jobs.values(), deps, false);
    if (!crossedAsyncBoundary) await undefined;
    await evaluatePreparedAsyncGraph(root, deps, graph);
  } finally {
    releaseAsyncGraph(graph);
  }
}

/**
 * Modules by `moduleKey` that a refused `require()` read. Node keeps their `ModuleJobSync`s, instantiated, and a later
 * `import()` of one settles on that module's own status, not its cycle root's
 * (lib/internal/modules/esm/module_job.js `ModuleJobSync.run`, v24.16.0).
 */
const requiredByRegistry = new WeakMap<EsmLoaderDeps['registry'], Map<string, ResolvedModule>>();

function requiredOf({ registry }: EsmLoaderDeps): Map<string, ResolvedModule> {
  let required = requiredByRegistry.get(registry);
  if (!required) {
    required = new Map();
    requiredByRegistry.set(registry, required);
  }
  return required;
}

/** `loader.invalidate(id?)`: a new generation of the module has no refused `require()` behind it. */
const safeReflectApply = Reflect.apply.bind(Reflect);
const weakMapGet = WeakMap.prototype.get;
const mapGet = Map.prototype.get;

/** Asked on every import of a file not read as ESM: guest code may have replaced the methods. */
export function refusedRequire(
  registry: EsmLoaderDeps['registry'],
  key: string,
): ResolvedModule | undefined {
  const required = safeReflectApply(weakMapGet, requiredByRegistry, [registry]);
  return required && safeReflectApply(mapGet, required, [key]);
}

export function forgetRefusedRequires(registry: EsmLoaderDeps['registry'], id?: string): void {
  if (id === undefined) requiredByRegistry.delete(registry);
  else deleteInstances(requiredByRegistry.get(registry) ?? new Map(), id);
}

/**
 * `ModuleJobSync.run` past instantiation: the module's own namespace or error, at once; an
 * evaluation an import() of this module started is awaited.
 */
function ownStatusResult(job: EsmJob): Promise<NamespaceBox> | undefined {
  if (job.phase === 'evaluating' && job.importEvaluates) return job.promise;
  if (job.phase === 'loaded' || job.phase === 'evaluating') {
    return Promise.resolve(boxNamespace(job.record.exports));
  }
  if (job.phase === 'errored') return Promise.reject(job.error);
  return undefined;
}

/** Import-side entry: one promise and one evaluation authority per ESM record. */
export function executeEsm(resolved: ResolvedModule, deps: EsmLoaderDeps): Promise<NamespaceBox> {
  const existing = recordOf(resolved, deps);
  if (existing) {
    const job = currentJob(existing, deps);
    if (job) {
      if (requiredOf(deps).has(moduleKey(resolved))) {
        const own = ownStatusResult(job);
        if (own) return own;
      }
      // Each import() is a graph of its own: another graph's rollback never fails it.
      if (job.phase === 'preparing' || job.phase === 'prepared')
        void runAsyncGraph(job, deps, false);
      return job.promise;
    }
  }
  const record = existing ?? deps.registry.getOrCreate(moduleKey(resolved), 'esm');
  const job = createEsmJob(record, resolved, 'async');
  void runAsyncGraph(job, deps, true);
  return job.promise;
}

/** Node 24 synchronous require(ESM) entry. */
export function requireEsm(resolved: ResolvedModule, deps: EsmLoaderDeps): unknown {
  const existing = recordOf(resolved, deps);
  if (existing) {
    const job = currentJob(existing, deps);
    if (job) {
      // A member of a failed cycle carries the root's error (Node: one [[EvaluationError]]).
      // A member whose cycle is still open (its evaluation DFS on the stack) is a require cycle.
      if (job.phase === 'loaded' && !job.cycleRoot) {
        if (graphHasTopLevelAwait(job, deps)) throw requireAsyncModuleError(resolved.id);
        throw requireCycleError(resolved.id);
      }
      const failed = job.phase === 'loaded' && job.cycleRoot?.phase === 'errored';
      if (job.phase === 'loaded' && !failed) {
        if (graphHasTopLevelAwait(job, deps)) throw requireAsyncModuleError(resolved.id);
        return requireResult(job);
      }
      if (job.phase === 'errored' || failed) {
        if (graphHasTopLevelAwait(job, deps)) throw requireAsyncModuleError(resolved.id);
        throw failed ? job.cycleRoot?.error : job.error;
      }
      const waits = job.mode === 'async' && (job.phase === 'preparing' || job.phase === 'prepared');
      if (waits && !job.instantiated) throw requireRaceError(resolved.id);
      if (graphHasTopLevelAwait(job, deps)) throw requireAsyncModuleError(resolved.id);
      if (waits) {
        // Node `job.runSync()`: the import finds it evaluated.
        evaluateSyncJob(job, deps, new Set());
        return requireResult(job);
      }
      if (isActivelyEvaluating(job) || job.mode === 'sync') throw requireCycleError(resolved.id);
      throw requireRaceError(resolved.id);
    }
    if (existing.kind !== 'esm' && existing.state === 'loading') {
      throw requireCycleError(resolved.id);
    }
  }

  const record = existing ?? deps.registry.getOrCreate(moduleKey(resolved), 'esm');
  const root = createEsmJob(record, requiredOf(deps).get(record.id) ?? resolved, 'sync');
  const graph: SyncGraph = { owned: new Set([root]), visiting: new Set() };
  const epoch = deps.registry.esmEpoch;
  try {
    prepareSyncGraph(root, deps, graph);
    linkPreparedGraph(root, deps);
  } catch (error) {
    rollbackJobs(graph.owned, deps, error);
    throw error;
  }
  if (graphHasTopLevelAwait(root, deps)) {
    const error = requireAsyncModuleError(resolved.id);
    for (const job of graph.owned) requiredOf(deps).set(moduleKey(job.resolved), job.resolved);
    rollbackJobs(graph.owned, deps, error);
    throw error;
  }
  const instantiated = instantiateSyncGraph(root, deps);
  evaluateSyncJob(root, deps, new Set());
  if (deps.registry.esmEpoch === epoch) markClosureReady(instantiated, deps, true);
  return requireResult(root);
}
