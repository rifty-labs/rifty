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
interface Request {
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
export type ExportTable = ReadonlyMap<string, ExportBinding | typeof AMBIGUOUS_EXPORT>;

type Table = Map<string, ExportBinding | typeof AMBIGUOUS_EXPORT>;

/** Of every module a link has met: a later link finds the names as the first one left them, as in V8. */
const tables = new WeakMap<EsmJob, Table>();
/** Whose table is final. */
const finished = new WeakSet<EsmJob>();

/** The export names of the modules one link reaches. */
export class LinkedExportGraph {
  readonly #deps: EsmLoaderDeps;
  readonly #indexes = new Map<EsmJob, JobIndex>();

  constructor(deps: EsmLoaderDeps) {
    this.#deps = deps;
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
    if (dependency.job) {
      return imported === WHOLE_NAMESPACE
        ? { key: `namespace:${dependency.job.record.id}`, job: dependency.job, name: imported }
        : this.#resolve(dependency.job, imported, asked);
    }
    const { resolved } = dependency;
    if (resolved.kind === 'esm') return null;
    const binding = (key: string): ExportBinding => ({ key, job, name: imported, specifier });
    if (imported === WHOLE_NAMESPACE) return binding(`namespace:${moduleKey(resolved)}`);
    if (imported !== 'default' && !this.#deps.staticImportNames(resolved).has(imported))
      return null;
    return binding(`non-esm:${moduleKey(resolved)}:${imported}`);
  }

  /** Spec ResolveExport: what `import { name }` gets. */
  #resolve(job: EsmJob, name: string, asked: Map<EsmJob, Set<string>>): ExportResolution {
    const index = this.#index(job);
    const settled = tables.get(job)?.get(name) ?? index.settled.get(name);
    if (settled && settled !== AMBIGUOUS_EXPORT) return settled;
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

  /**
   * The names of `job`'s namespace. V8 (`Module::FetchStarExports`) copies them from table to table and
   * not a disputed one, so a namespace may have a name `import { name }` is refused.
   */
  tableOf(job: EsmJob): ExportTable {
    this.#fill(job, new Set());
    finished.add(job);
    return tables.get(job) as ExportTable;
  }

  /** Whether the table is final: in a circle only the one asked for is, the next walk adds to the others. */
  #fill(job: EsmJob, walked: Set<EsmJob>): boolean {
    if (finished.has(job)) return true;
    if (walked.has(job)) return false;
    walked.add(job);
    let table = tables.get(job);
    if (!table) {
      table = new Map();
      tables.set(job, table);
      for (const name of this.#index(job).exports.keys()) {
        const found = this.#resolve(job, name, new Map());
        if (found !== null) table.set(name, found);
      }
    }
    let final = true;
    const added: Table = new Map();
    for (const specifier of job.prepared?.transformed.linkedExports.starSpecifiers ?? []) {
      const target = this.dependency(job, specifier)?.job;
      if (target && !this.#fill(target, walked)) final = false;
      for (const [name, found] of target
        ? (tables.get(target) ?? [])
        : this.#foreign(job, specifier)) {
        if (name === 'default' || found === null || found === AMBIGUOUS_EXPORT) continue;
        if ((table.get(name) ?? AMBIGUOUS_EXPORT) !== AMBIGUOUS_EXPORT) continue;
        const other = added.get(name);
        if (other === undefined) added.set(name, found);
        else if (other !== AMBIGUOUS_EXPORT && other.key !== found.key)
          added.set(name, AMBIGUOUS_EXPORT);
      }
    }
    for (const [name, found] of added) table.set(name, found);
    if (final) finished.add(job);
    return final;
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
      dependencies.set(specifier, {
        specifier,
        resolved,
        job: record && currentJob(record, this.#deps),
      });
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
