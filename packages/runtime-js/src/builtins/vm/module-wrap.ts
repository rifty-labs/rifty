/**
 * What stands behind a `vm.Module`: a job of the loader's own ES module graph (`esm-job-*.ts`), so its
 * linking, live bindings, cycles and top-level `await` are the loader's. A `SyntheticModule` is a job
 * whose exports are slots and whose body is its callback.
 */

import type { TransformResult } from '../../module-loader/esm-ast.ts';
import { evaluateAsyncJob, instantiateAsyncGraph } from '../../module-loader/esm-job-evaluation.ts';
import { linkPreparedGraph } from '../../module-loader/esm-job-linker.ts';
import { createEsmJob } from '../../module-loader/esm-job-state.ts';
import type { EsmJob, EsmLoaderDeps, PreparedEsm } from '../../module-loader/esm-job-types.ts';
import { type ModuleRecord, createModuleRecord } from '../../module-loader/registry.ts';

export interface ModuleRequest {
  readonly specifier: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly phase: 'evaluation';
}

export type ModuleStatus =
  | 'unlinked'
  | 'linking'
  | 'linked'
  | 'evaluating'
  | 'evaluated'
  | 'errored';

/** Records by id, for the graph's lookups; a module is held by the program and by its importers alone. */
const records = new Map<string, WeakRef<ModuleRecord>>();
const gone = new FinalizationRegistry<string>((id) => records.delete(id));
let made = 0;

const instantiated = new WeakSet<EsmJob>();

/** All the graph asks of a loader once its modules are prepared; nothing here resolves or loads. */
const deps = {
  linked: (job: EsmJob) => instantiated.has(job),
  registry: { get: (id: string) => records.get(id)?.deref() },
} as unknown as EsmLoaderDeps;

export class ModuleWrap {
  readonly url: string;
  readonly requests: readonly ModuleRequest[];
  readonly hasTopLevelAwait: boolean;
  readonly #job: EsmJob;
  #linked: readonly ModuleWrap[] | undefined;
  #async: boolean | undefined;
  #evaluation: Promise<undefined> | undefined;

  constructor(
    url: string,
    requests: readonly ModuleRequest[],
    transformed: TransformResult,
    run: Pick<PreparedEsm, 'factory' | 'directFactory'>,
    source: string,
    slots: Readonly<Record<string, undefined>> = {},
  ) {
    this.url = url;
    this.requests = requests;
    this.hasTopLevelAwait = transformed.hasTopLevelAwait;
    const id = `vm:${made++}`;
    const record = createModuleRecord(id, 'esm');
    Object.assign(record.slots, slots);
    records.set(id, new WeakRef(record));
    gone.register(record, id);
    const resolved = { id, url, kind: 'esm', source, packageRoot: null } as const;
    this.#job = createEsmJob(record, resolved, 'async');
    this.#job.prepared = { resolved, source, transformed, dependencies: [], ...run };
    this.#job.phase = 'prepared';
  }

  get status(): ModuleStatus {
    const { phase, cycleRoot } = this.#job;
    if (phase === 'prepared') return instantiated.has(this.#job) ? 'linked' : 'unlinked';
    if (phase === 'errored' || cycleRoot?.phase === 'errored') return 'errored';
    // Its cycle is open: V8 is in the synchronous part of the evaluation.
    return cycleRoot ? 'evaluated' : 'evaluating';
  }

  get error(): unknown {
    return this.#job.phase === 'errored' ? this.#job.error : this.#job.cycleRoot?.error;
  }

  get namespace(): object {
    return this.#job.record.exports;
  }

  get hasAsyncGraph(): boolean {
    this.#async ??= [...this.#graph((module) => module.#async === false)].some(
      (module) => module.#async ?? module.hasTopLevelAwait,
    );
    return this.#async;
  }

  /** `modules` in the order of `requests`. */
  link(modules: readonly ModuleWrap[]): void {
    this.#linked = modules;
    this.#job.prepared = {
      ...(this.#job.prepared as NonNullable<EsmJob['prepared']>),
      dependencies: modules.map((module, i) => ({
        specifier: (this.requests[i] as ModuleRequest).specifier,
        resolved: module.#job.resolved,
      })),
    };
  }

  /** This module and what it imports, in the order V8 meets them, none past one that is `done`. */
  #graph(done: (module: ModuleWrap) => boolean): ReadonlySet<ModuleWrap> {
    const seen = new Set<ModuleWrap>();
    const next: ModuleWrap[] = [this];
    for (let module = next.pop(); module; module = next.pop()) {
      if (seen.has(module) || done(module)) continue;
      seen.add(module);
      for (const child of [...(module.#linked ?? [])].reverse()) next.push(child);
    }
    return seen;
  }

  /** Not instantiated yet. */
  get #open(): ReadonlySet<ModuleWrap> {
    return this.#graph((module) => instantiated.has(module.#job));
  }

  /** What keeps the graph from being linked, in V8's words. */
  notLinked(): string | undefined {
    if (!this.#linked) return 'module is not linked';
    for (const module of this.#open) {
      const [request] = module.requests;
      if (!module.#linked && request)
        return `request for '${request.specifier}' can not be resolved on module '${module.url}' that is not linked`;
    }
    return undefined;
  }

  instantiate(): void {
    try {
      linkPreparedGraph(this.#job, deps);
      instantiateAsyncGraph(this.#job, deps);
    } catch (error) {
      // No code frame on it here, as Node.
      throw error instanceof SyntaxError ? new SyntaxError(error.message) : error;
    }
    for (const module of this.#open) {
      instantiated.add(module.#job);
      Object.seal(module.namespace);
    }
  }

  /** A graph with no top-level `await` has run when this returns. */
  evaluate(): Promise<undefined> {
    this.#evaluation ??= this.#evaluate();
    return this.#evaluation;
  }

  #evaluate(): Promise<undefined> {
    const job = this.#job;
    if (job.phase === 'prepared')
      void evaluateAsyncJob(job, deps, new Set()).catch(() => undefined);
    if (this.status === 'errored') return Promise.reject(this.error);
    const { promise, phase } = job.cycleRoot ?? job;
    return phase === 'loaded' ? Promise.resolve(undefined) : promise.then(() => undefined);
  }

  setExport(name: string, value: unknown): void {
    const { slots } = this.#job.record;
    if (!Object.hasOwn(slots, name))
      throw new ReferenceError(`Export '${name}' is not defined in module`);
    slots[name] = value;
  }
}

/** The wrap of each `vm.Module`. */
export const moduleWraps = new WeakMap<object, ModuleWrap>();
