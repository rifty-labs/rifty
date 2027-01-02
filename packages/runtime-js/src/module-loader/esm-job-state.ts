import { primordials } from '@riftydev/io';
import { markModuleNamespace } from '@riftydev/io/internal';
import { ModuleLoadError } from './errors.ts';
import {
  type AsyncGraph,
  type EsmJob,
  type EsmLoaderDeps,
  UNINITIALIZED_EXPORT,
} from './esm-job-types.ts';
import { type NamespaceBox, boxNamespace } from './namespace-box.ts';
import type { ModuleRecord, ModuleRegistry } from './registry.ts';
import type { ResolvedModule } from './resolver.ts';

const esmJobs = new WeakMap<ModuleRecord, EsmJob>();
// Every import of a file not read as ESM asks `hasEsmJob`: guest code may have replaced WeakMap's.
const safeReflectApply = Reflect.apply.bind(Reflect);
const weakMapHas = WeakMap.prototype.has;
const weakMapGet = WeakMap.prototype.get;
const activeEsmEvaluations: EsmJob[] = [];
// A guest's `Error`, `instanceof` must not reach an export's read.
const captureStackTrace = primordials.ErrorCaptureStackTrace as (
  error: object,
  below: () => unknown,
) => void;
const isPrototypeOf = primordials.ObjectPrototypeIsPrototypeOf;
const getOwnPropertyDescriptor =
  primordials.ObjectGetOwnPropertyDescriptor as typeof Object.getOwnPropertyDescriptor;
const objectHasOwn = Object.hasOwn;
const ReferenceError = primordials.ReferenceError as ReferenceErrorConstructor;
const ReferenceErrorPrototype = primordials.ReferenceErrorPrototype as object;
/** Getters of slots that read what is no ES module: what a guest's getter throws there is the guest's. */
export const foreignReads = new (primordials.SafeWeakSet as unknown as WeakSetConstructor)<
  () => unknown
>();

export function currentJob(record: ModuleRecord, deps: EsmLoaderDeps): EsmJob | undefined {
  if (deps.registry.get(record.id) !== record) return undefined;
  return safeReflectApply(weakMapGet, esmJobs, [record]) as EsmJob | undefined;
}

/** The module's record is an ES module job's (never trusts the guest-writable `kind`). */
export function hasEsmJob(registry: ModuleRegistry, id: string): boolean {
  return safeReflectApply(weakMapHas, esmJobs, [registry.get(id)]) as boolean;
}

/** The `ResolvedModule` of an active ES module job without calling guest `WeakMap.prototype`. */
export function loadedEsmResolved(
  registry: ModuleRegistry,
  id: string,
): ResolvedModule | undefined {
  const record = registry.get(id);
  return record === undefined
    ? undefined
    : (safeReflectApply(weakMapGet, esmJobs, [record]) as EsmJob | undefined)?.resolved;
}

export function createEsmJob(
  record: ModuleRecord,
  resolved: ResolvedModule,
  mode: 'async' | 'sync',
): EsmJob {
  let resolvePromise!: (box: NamespaceBox) => void;
  let rejectPromise!: (error: unknown) => void;
  let resolvePrepared!: () => void;
  let rejectPrepared!: (error: unknown) => void;
  const promise = new Promise<NamespaceBox>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  void promise.catch(() => undefined);
  const preparedPromise = new Promise<void>((resolve, reject) => {
    resolvePrepared = resolve;
    rejectPrepared = reject;
  });
  void preparedPromise.catch(() => undefined);
  const job: EsmJob = {
    record,
    resolved,
    mode,
    phase: 'preparing',
    promise,
    resolvePromise,
    rejectPromise,
    settled: false,
    preparedPromise,
    resolvePrepared,
    rejectPrepared,
    preparationSettled: false,
    suspended: false,
    generatorStepActive: false,
  };
  esmJobs.set(record, job);
  return job;
}

export function observeAsyncJob(graph: AsyncGraph, job: EsmJob): void {
  const observers = job.asyncObservers ?? new Set<symbol>();
  observers.add(graph.token);
  job.asyncObservers = observers;
}

export function releaseAsyncGraph(graph: AsyncGraph): void {
  for (const job of graph.jobs.values()) {
    job.asyncObservers?.delete(graph.token);
    if (job.asyncObservers?.size === 0) job.asyncObservers = undefined;
  }
}

export function markJobSuspended(job: EsmJob): void {
  job.suspended = true;
}

export function settlePreparationSuccess(job: EsmJob): void {
  if (job.preparationSettled) return;
  job.preparationSettled = true;
  job.resolvePrepared();
}

export function settlePreparationFailure(job: EsmJob, error: unknown): void {
  if (job.preparationSettled) return;
  job.preparationSettled = true;
  job.rejectPrepared(error);
}

export function settleJobSuccess(job: EsmJob): void {
  if (job.settled) return;
  job.settled = true;
  job.resolvePromise(boxNamespace(job.record.exports));
}

export function settleJobFailure(job: EsmJob, error: unknown): void {
  if (job.settled) return;
  job.settled = true;
  job.rejectPromise(error);
}

export function withActiveEvaluation<T>(job: EsmJob, fn: () => T): T {
  activeEsmEvaluations.push(job);
  try {
    return fn();
  } finally {
    activeEsmEvaluations.pop();
  }
}

export function isActivelyEvaluating(job: EsmJob): boolean {
  return job.generatorStepActive || activeEsmEvaluations.includes(job);
}

export function requireAsyncModuleError(id: string): ModuleLoadError {
  return new ModuleLoadError(
    'ERR_REQUIRE_ASYNC_MODULE',
    id,
    `require() cannot be used on an ESM graph with top-level await: ${id}`,
    id,
  );
}

export function requireCycleError(id: string): ModuleLoadError {
  return new ModuleLoadError(
    'ERR_REQUIRE_CYCLE_MODULE',
    id,
    `Cannot require() ES Module ${id} in a cycle.`,
    id,
  );
}

export function requireRaceError(id: string): ModuleLoadError {
  return new ModuleLoadError(
    'ERR_REQUIRE_ESM_RACE_CONDITION',
    id,
    `Cannot require() ES Module ${id} because it is not yet fully loaded.`,
    id,
  );
}

export function rollbackJobs(jobs: Iterable<EsmJob>, deps: EsmLoaderDeps, error: unknown): void {
  for (const job of jobs) {
    settleJobFailure(job, error);
    dropPreparation(job, deps, error);
  }
}

/**
 * Wakes the job's preparation waiters and drops it from the registry (a later import prepares
 * it again). Its `promise` is left to the graph whose root it is: that graph selects the error.
 */
export function dropPreparation(job: EsmJob, deps: EsmLoaderDeps, error: unknown): void {
  settlePreparationFailure(job, error);
  esmJobs.delete(job.record);
  if (deps.registry.get(job.record.id) === job.record) deps.registry.invalidate(job.record.id);
}

export function rollbackAsyncGraph(graph: AsyncGraph, deps: EsmLoaderDeps, error: unknown): void {
  for (const job of graph.jobs.values()) {
    job.asyncObservers?.delete(graph.token);
    const remainingOwner = job.asyncObservers?.values().next().value as symbol | undefined;
    if (job.asyncOwner === graph.token && remainingOwner) job.asyncOwner = remainingOwner;
    if (job.asyncObservers?.size === 0) job.asyncObservers = undefined;
    if (remainingOwner || job.asyncOwner !== graph.token) continue;
    if (job.phase !== 'preparing' && job.phase !== 'prepared') continue;
    settlePreparationFailure(job, error);
    settleJobFailure(job, error);
    esmJobs.delete(job.record);
    if (deps.registry.get(job.record.id) === job.record) deps.registry.invalidate(job.record.id);
  }
}

export function startEvaluation(job: EsmJob): void {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  job.evaluation = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  void job.evaluation.catch(() => undefined);
  job.endEvaluation = (failure) => (failure ? reject(failure.error) : resolve());
}

export function failEvaluation(job: EsmJob, error: unknown): void {
  job.phase = 'errored';
  job.error = error;
  Object.defineProperty(job.record, 'error', {
    value: error,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  job.record.state = 'errored';
  job.endEvaluation?.({ error });
  // AsyncModuleExecutionRejected: waiting importers fail now, in order, not ticks later; each
  // before its own capability rejects.
  for (const parent of job.asyncParents ?? []) {
    if (parent.phase === 'evaluating') failEvaluation(parent, error);
  }
  job.asyncParents = undefined;
  settleIfCycleRoot(job);
}

export function finishEvaluation(job: EsmJob): Record<string, unknown> {
  job.record.state = 'loaded';
  job.phase = 'loaded';
  job.asyncParents = undefined;
  job.endEvaluation?.();
  settleIfCycleRoot(job);
  return job.record.exports;
}

/** A finished job's `promise` settles once its cycle is closed and it is that cycle's root. */
export function settleIfCycleRoot(job: EsmJob): void {
  if (job.cycleRoot !== job) return;
  if (job.phase === 'loaded') settleJobSuccess(job);
  else if (job.phase === 'errored') settleJobFailure(job, job.error);
}

export function requireResult(job: EsmJob): unknown {
  const namespace = job.record.exports;
  if (Object.prototype.hasOwnProperty.call(namespace, 'module.exports')) {
    return namespace['module.exports'];
  }
  if (
    Object.prototype.hasOwnProperty.call(namespace, 'default') &&
    !Object.prototype.hasOwnProperty.call(namespace, '__esModule')
  ) {
    const facade = markModuleNamespace(Object.create(null)) as Record<string, unknown>;
    for (const key of [...Object.keys(namespace), '__esModule'].sort()) {
      if (key === '__esModule') {
        Object.defineProperty(facade, key, { enumerable: true, value: true });
      } else {
        Object.defineProperty(facade, key, {
          enumerable: true,
          get: () => namespace[key],
        });
      }
    }
    Object.defineProperty(facade, Symbol.toStringTag, { value: 'Module' });
    return facade;
  }
  return namespace;
}

/** Mutate the live namespace in place from the record's export slots. */
export function rebuildExports(record: ModuleRecord): void {
  const namespace = markModuleNamespace(record.exports ?? Object.create(null));
  const existing = Object.keys(namespace);
  for (let i = 0; i < existing.length; i++) delete namespace[existing[i] as string];
  const keys = Object.keys(record.slots).sort();
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as string;
    const get = (): unknown => {
      let value: unknown;
      try {
        value = record.slots[key];
      } catch (error) {
        const read = getOwnPropertyDescriptor(record.slots, key)?.get;
        throw read && foreignReads.has(read) ? error : fromReader(error, get);
      }
      if (value === UNINITIALIZED_EXPORT) {
        throw fromReader(new ReferenceError(`Cannot access '${key}' before initialization`), get);
      }
      return value;
    };
    Object.defineProperty(namespace, key, { configurable: true, enumerable: true, get });
  }
  if (!objectHasOwn(namespace, Symbol.toStringTag)) {
    Object.defineProperty(namespace, Symbol.toStringTag, { value: 'Module' });
  }
  record.exports = namespace;
}

/**
 * Node reads an export as a binding, no function: an early read's error starts at the reader, below
 * `get` (a re-export's chain of getters: each cuts again, the guest's last).
 */
function fromReader(error: unknown, get: () => unknown): unknown {
  if (isPrototypeOf(ReferenceErrorPrototype, error)) captureStackTrace(error as object, get);
  return error;
}
