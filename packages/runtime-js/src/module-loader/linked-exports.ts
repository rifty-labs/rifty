import { WHOLE_NAMESPACE } from './esm-declaration-plan.ts';
import { currentJob } from './esm-job-state.ts';
import {
  AMBIGUOUS_EXPORT,
  type EsmJob,
  type EsmLoaderDeps,
  type PreparedDependency,
} from './esm-job-types.ts';
import { moduleKey } from './resolved-module-read.ts';

/** A name as one module asks another for it. */
export interface Request {
  readonly specifier: string;
  readonly imported: string;
}

/** What an export is in the end (spec ResolvedBinding), wherever it was asked. */
export interface ExportBinding {
  /** Equal for two bindings that are one. */
  readonly key: string;
  readonly job: EsmJob;
  /** The export of `job`, or of what `job` imports by `specifier`; {@link WHOLE_NAMESPACE}: all of it. */
  readonly name: string;
  readonly specifier?: string;
}

export type ExportResolution = ExportBinding | typeof AMBIGUOUS_EXPORT | null;

interface Dependency extends PreparedDependency {
  readonly job: EsmJob | undefined;
}

interface JobIndex {
  readonly dependencies: ReadonlyMap<string, Dependency>;
  /** Explicit exports; `local`: a binding of the module's own. */
  readonly exports: ReadonlyMap<string, Request | { readonly local: string }>;
  /** Names already settled. */
  readonly settled: Map<string, ExportBinding>;
}

/** A module's exports by name, as V8 fills them; {@link AMBIGUOUS_EXPORT}: two `export *` disagree. */
type Names = Map<string, ExportBinding | typeof AMBIGUOUS_EXPORT>;

/** By module: a later link finds the names as the first one left them, as in V8. `final`: all of them. */
export type LinkedExports = Map<EsmJob, { readonly names: Names; final: boolean }>;

/** The export names of the modules one link reaches. */
export class LinkedExportGraph {
  readonly #deps: EsmLoaderDeps;
  readonly #tables: LinkedExports;
  readonly #indexes = new Map<EsmJob, JobIndex>();

  constructor(deps: EsmLoaderDeps) {
    this.#deps = deps;
    this.#tables = deps.registry.linkedExports;
  }

  /** By an earlier link, with all it leads to: the getters stand. */
  isLinked(job: EsmJob): boolean {
    return this.#tables.get(job)?.final === true;
  }

  dependency(job: EsmJob, specifier: string): Dependency | undefined {
    return this.#index(job).dependencies.get(specifier);
  }

  /** What `job` gets for a name it asks of another module. */
  resolveRequest(
    job: EsmJob,
    { specifier, imported }: Request,
    asked = new Map<EsmJob, Set<string>>(),
  ): ExportResolution {
    const dependency = this.dependency(job, specifier);
    if (!dependency) return null;
    // V8 holds it in a variable of `job`: the same namespace by way of two modules is two bindings.
    const whole = `namespace:${job.record.id}:${specifier}`;
    if (dependency.job) {
      return imported === WHOLE_NAMESPACE
        ? { key: whole, job: dependency.job, name: imported }
        : this.#resolve(dependency.job, imported, asked);
    }
    const { resolved } = dependency;
    if (resolved.kind === 'esm') return null;
    const binding = (key: string): ExportBinding => ({ key, job, name: imported, specifier });
    if (imported === WHOLE_NAMESPACE) return binding(whole);
    if (imported !== 'default' && !this.#deps.staticImportNames(resolved).has(imported))
      return null;
    return binding(`non-esm:${moduleKey(resolved)}:${imported}`);
  }

  /** Where V8 throws for a missing name: past every module that only hands it on by name. */
  originOf(from: EsmJob, first: Request): [EsmJob, Request] {
    const seen = new Set<Request>();
    let job = from;
    let asked = first;
    while (!seen.has(asked)) {
      seen.add(asked);
      const child = this.dependency(job, asked.specifier)?.job;
      const next = child && this.#index(child).exports.get(asked.imported);
      if (!next || !('specifier' in next)) return [job, asked];
      job = child;
      asked = next;
    }
    return [from, first];
  }

  /** Spec ResolveExport: what `import { name }` gets. */
  #resolve(job: EsmJob, name: string, asked: Map<EsmJob, Set<string>>): ExportResolution {
    const named = this.#tables.get(job)?.names.get(name);
    // A star's name is in V8's table once a namespace is made; a link alone leaves it to the stars.
    if (
      named &&
      named !== AMBIGUOUS_EXPORT &&
      (job.namespaceMade || this.#index(job).exports.has(name))
    )
      return named;
    const index = this.#index(job);
    const settled = index.settled.get(name);
    if (settled) return settled;
    const names = asked.get(job) ?? new Set();
    if (names.has(name)) return null;
    asked.set(job, names.add(name));

    const own = index.exports.get(name);
    let found: ExportResolution = null;
    if (own) {
      found =
        'specifier' in own
          ? this.resolveRequest(job, own, asked)
          : { key: `local:${job.record.id}:${own.local}`, job, name };
    } else if (name !== 'default') {
      for (const specifier of job.prepared?.transformed.linkedExports.starSpecifiers ?? []) {
        const each = this.resolveRequest(job, { specifier, imported: name }, asked);
        if (each === AMBIGUOUS_EXPORT) return each;
        if (each === null) continue;
        if (found !== null && found.key !== each.key) return AMBIGUOUS_EXPORT;
        found = each;
      }
    }
    if (found !== null && found !== AMBIGUOUS_EXPORT) index.settled.set(name, found);
    return found;
  }

  /** V8 `GetModuleNamespace`: its `FetchStarExports` fills the tables of all `export *` reach. */
  madeNamespace(job: EsmJob): void {
    if (job.namespaceMade) return;
    job.namespaceMade = true;
    for (const specifier of job.prepared?.transformed.linkedExports.starSpecifiers ?? []) {
      const star = this.dependency(job, specifier)?.job;
      if (star) this.madeNamespace(star);
    }
  }

  /**
   * The names of `job`'s namespace. V8 (`Module::FetchStarExports`) copies them from table to table and
   * not a disputed one, so a namespace may have a name `import { name }` is refused.
   */
  tableOf(job: EsmJob): Names {
    const table = this.#fill(job, new Set());
    table.final = true;
    return table.names;
  }

  /** In a circle only the table asked for ends `final`: the next walk adds to the others. */
  #fill(job: EsmJob, walked: Set<EsmJob>): { readonly names: Names; final: boolean } {
    let table = this.#tables.get(job);
    if (table?.final || (table && walked.has(job))) return table;
    walked.add(job);
    if (!table) {
      table = { names: new Map(), final: false };
      this.#tables.set(job, table);
      for (const name of this.#index(job).exports.keys()) {
        const found = this.#resolve(job, name, new Map());
        if (found !== null) table.names.set(name, found);
      }
    }
    let final = true;
    const { names } = table;
    const added: Names = new Map();
    for (const specifier of job.prepared?.transformed.linkedExports.starSpecifiers ?? []) {
      const target = this.dependency(job, specifier)?.job;
      const star = target && this.#fill(target, walked);
      if (star?.final === false) final = false;
      for (const [name, found] of star ? star.names : this.#foreign(job, specifier)) {
        if (name === 'default' || found === null || found === AMBIGUOUS_EXPORT) continue;
        if ((names.get(name) ?? AMBIGUOUS_EXPORT) !== AMBIGUOUS_EXPORT) continue;
        const other = added.get(name);
        if (other === undefined) added.set(name, found);
        else if (other !== AMBIGUOUS_EXPORT && other.key !== found.key)
          added.set(name, AMBIGUOUS_EXPORT);
      }
    }
    for (const [name, found] of added) names.set(name, found);
    table.final = final;
    return table;
  }

  /** The names of what is no ES module. */
  *#foreign(job: EsmJob, specifier: string): Iterable<[string, ExportResolution]> {
    const resolved = this.dependency(job, specifier)?.resolved;
    if (!resolved || resolved.kind === 'esm') return;
    for (const name of this.#deps.staticImportNames(resolved))
      yield [name, this.resolveRequest(job, { specifier, imported: name })];
  }

  #index(job: EsmJob): JobIndex {
    const known = this.#indexes.get(job);
    if (known) return known;
    const dependencies = new Map<string, Dependency>();
    for (const { specifier, resolved } of job.prepared?.dependencies ?? []) {
      if (dependencies.has(specifier)) continue;
      const record =
        resolved.kind === 'esm' ? this.#deps.registry.get(moduleKey(resolved)) : undefined;
      const job = record && currentJob(record, this.#deps);
      // Reset, and `require()` of a loaded importer does not load it: the next link asks again.
      if (!job && resolved.kind === 'esm') this.#deps.registry.linkedExports = new Map();
      dependencies.set(specifier, { specifier, resolved, job });
    }
    const exports = new Map<string, Request | { readonly local: string }>();
    const linked = job.prepared?.transformed.linkedExports;
    if (linked) {
      const imports = new Map(linked.importBindings.map((each) => [each.local, each]));
      for (const { exported, local } of linked.localExports)
        exports.set(exported, imports.get(local) ?? { local });
      for (const each of linked.namedReexports) exports.set(each.exported, each);
      for (const { exported, specifier } of linked.namespaceReexports)
        exports.set(exported, { specifier, imported: WHOLE_NAMESPACE });
    }
    const index: JobIndex = { dependencies, exports, settled: new Map() };
    this.#indexes.set(job, index);
    return index;
  }
}
