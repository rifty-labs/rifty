import { NotImplementedError, nodeBuiltinExports } from '@riftydev/io';
import { visibleModule } from './cjs-cache.ts';
import { type CjsStaticExports, lexCjsStaticExports } from './cjs-static-exports.ts';
import { requireCycleError } from './esm-job-state.ts';
import { cjsNamespaceFor, primeCjsNamespace, syncBuiltinNamespace } from './interop.ts';
import { parseJsonModule } from './json-module.ts';
import { type NamespaceBox, boxNamespace } from './namespace-box.ts';
import {
  type CjsModule,
  type ModuleRecord,
  type ModuleRegistry,
  createModuleRecord,
} from './registry.ts';
import { deleteInstances, moduleKey } from './resolved-module-read.ts';
import { isBrokenEsModule } from './resolver-profile.ts';
import type { ResolvedModule, Resolver } from './resolver.ts';

// Built at load, before any guest runs: the import path reads it with no replaceable intrinsic.
const NODE_NAMES: Record<string, readonly string[] | undefined> = Object.create(null);
for (const [name, names] of Object.entries(nodeBuiltinExports)) {
  NODE_NAMES[`node:${name}`] = names.split(' ');
}

type CjsImportJob =
  | { readonly kind: 'module'; readonly promise: Promise<NamespaceBox> }
  | {
      readonly kind: 'builtin';
      readonly outer: Record<string, unknown>;
      readonly promise: Promise<NamespaceBox>;
    };

/** One file's ES view, as in Node's ESM loader: it outlives the file's `require.cache` record. */
interface FileNamespace {
  /** Made for an ES module that linked before the file ran. */
  primed?: Record<string, unknown>;
  /** An import finished: later ones do not run the file. */
  loaded?: Record<string, unknown>;
  /** Its names; null where rifty cannot tell them. */
  names?: ReadonlySet<string> | null;
}

interface StaticNameNode {
  readonly names: Set<string>;
  readonly reexports: StaticNameNode[];
  opaque: boolean;
}

export interface CjsInteropAuthority {
  staticImportNames(resolved: ResolvedModule): ReadonlySet<string> | null;
  importBuiltin(id: string): Promise<NamespaceBox>;
  importCjs(resolved: ResolvedModule, execute: () => unknown): Promise<NamespaceBox>;
  loadSyncForImport(resolved: ResolvedModule, execute: () => unknown): Record<string, unknown>;
  primeSyncImport(resolved: ResolvedModule): Record<string, unknown>;
  /** Whether an `import()` or a static import has this module's namespace. */
  imported(key: string): boolean;
  invalidate(id?: string): void;
  /** Node `module.syncBuiltinESMExports()` over this generation's builtin namespaces. */
  syncBuiltinExports(): void;
}

/** Node 24.16.0's builtins requirable only as `node:<name>`. */
const SCHEME_ONLY = new Set(['node:sea', 'node:sqlite', 'node:test', 'node:test/reporters']);

/** Owns the CJS import job, static surface, and primed namespace as one cache generation. */
export function createCjsInteropAuthority(options: {
  readonly registry: ModuleRegistry;
  /** The CommonJS record `import` reads for an id (default: the registry's). */
  readonly cjsRecord?: (id: string) => ModuleRecord | undefined;
  readonly resolver: Resolver;
  readonly loadBuiltin: (id: string) => Record<string, unknown>;
  /** `require.cache`. */
  readonly cache: Record<string, CjsModule>;
  /** A re-exported module's text under hooks; null for one Node reads no names of. */
  readonly reexport?: (
    specifier: string,
    from: ResolvedModule,
  ) => ResolvedModule | null | undefined;
}): CjsInteropAuthority {
  const { registry, resolver, loadBuiltin } = options;
  const cjsRecord = options.cjsRecord ?? ((id: string) => registry.get(id));
  const importJobs = new Map<string, CjsImportJob>();
  const fileNamespaces = new Map<string, FileNamespace>();
  const builtinIds = new Set<string>();
  const lexCache = new Map<
    string,
    { readonly written: string; readonly result: CjsStaticExports }
  >();

  /** Node keeps a CommonJS module's names with the module, whatever its file holds since. */
  const keptNames = new WeakMap<object, ReadonlySet<string>>();

  function cachedStaticExports(resolved: ResolvedModule): CjsStaticExports {
    const hit = lexCache.get(resolved.id);
    // As Node: a `.ts` lexed as written keeps those names once stripped, and the reverse.
    const written = resolved.written ?? resolved.source;
    if (hit?.written === written) return hit.result;
    const result = lexCjsStaticExports(resolved.source, resolved.id);
    lexCache.set(resolved.id, { written, result });
    return result;
  }

  function buildStaticNameNode(
    resolved: ResolvedModule,
    nodes: Map<string, StaticNameNode>,
  ): StaticNameNode {
    const key = `${resolved.kind}\0${resolved.id}`;
    const cached = nodes.get(key);
    if (cached) return cached;
    const node: StaticNameNode = { names: new Set(), reexports: [], opaque: false };
    nodes.set(key, node);

    if (resolved.kind === 'esm') {
      node.opaque = true;
      return node;
    }
    node.names.add('default');
    if (resolved.kind === 'builtin') {
      for (const name of Object.keys(loadBuiltin(resolved.id))) node.names.add(name);
      // ADR-0623: every name Node exports links; one the object lacks reads what its property
      // reads (`undefined`), so presence checks on the object see what they saw before.
      const node24 = NODE_NAMES[resolved.id];
      for (let i = 0; node24 && i < node24.length; i++) node.names.add(node24[i] as string);
      return node;
    }
    if (resolved.kind === 'json') {
      const outer = parseJsonModule(resolved.source, resolved.id);
      if (outer !== null && typeof outer === 'object') {
        for (const name of Object.keys(outer)) node.names.add(name);
      }
      return node;
    }
    if (resolved.kind === 'text') return node;

    node.names.add('module.exports');
    const shown = visibleModule(options.cache, resolved.id);
    const kept = shown && keptNames.get(shown);
    const lexed = kept ? { names: kept, reexports: [] } : cachedStaticExports(resolved);
    for (const name of lexed.names) node.names.add(name);
    for (const specifier of lexed.reexports) {
      const hooked = options.reexport?.(specifier, resolved);
      if (hooked === null) continue;
      let child = hooked;
      try {
        child ??= resolver.resolve(specifier, { fromFile: resolved.id, esm: false });
      } catch (error) {
        // Node skips a re-export it cannot resolve; a gap of rifty's own is named.
        if (error instanceof NotImplementedError) throw error;
        continue;
      }
      // Node's lexer reads a `.ts` as written, whatever its format.
      if (child.kind !== 'cjs' && child.kind !== 'esm' && child.kind !== 'typescript') continue;
      node.reexports.push(buildStaticNameNode(child, nodes));
    }
    return node;
  }

  function staticImportNames(resolved: ResolvedModule): ReadonlySet<string> | null {
    const known = fileNamespaces.get(moduleKey(resolved))?.names;
    if (known !== undefined) return known;
    const nodes = new Map<string, StaticNameNode>();
    const root = buildStaticNameNode(resolved, nodes);
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of nodes.values()) {
        for (const child of node.reexports) {
          if (child.opaque && !node.opaque) {
            node.opaque = true;
            changed = true;
          }
          for (const name of child.names) {
            if (name === 'default' || node.names.has(name)) continue;
            node.names.add(name);
            changed = true;
          }
        }
      }
    }
    return root.opaque ? null : root.names;
  }

  function knownNames(resolved: ResolvedModule): ReadonlySet<string> {
    return staticImportNames(resolved) ?? new Set();
  }

  function builtinRecord(id: string, outer: Record<string, unknown>): ModuleRecord {
    const cached = registry.get(id);
    if (cached?.kind === 'builtin' && cached.state === 'loaded' && cached.exports === outer) {
      return cached;
    }
    if (cached) registry.invalidate(id);
    const record = registry.getOrCreate(id, 'builtin');
    builtinIds.add(id);
    record.exports = outer;
    record.state = 'loaded';
    return record;
  }

  function importBuiltin(id: string): Promise<NamespaceBox> {
    const outer = loadBuiltin(id);
    const cached = importJobs.get(id);
    if (cached?.kind === 'builtin' && cached.outer === outer) return cached.promise;
    const resolved: ResolvedModule = { id, kind: 'builtin', source: '', packageRoot: null };
    const promise = Promise.resolve(
      boxNamespace(cjsNamespaceFor(builtinRecord(id, outer), undefined, knownNames(resolved))),
    );
    importJobs.set(id, { kind: 'builtin', outer, promise });
    return promise;
  }

  function fileNamespace(id: string): FileNamespace {
    let file = fileNamespaces.get(id);
    if (!file) {
      file = {};
      fileNamespaces.set(id, file);
    }
    return file;
  }

  /** A URL with a query or hash has a namespace of its own over the file's one run, as in Node. */
  const namespaceOf = (record: ModuleRecord, file: FileNamespace, resolved: ResolvedModule) => {
    const names = staticImportNames(resolved);
    file.names = names;
    if (names) keptNames.set(record, names);
    return cjsNamespaceFor(
      resolved.suffix === undefined
        ? record
        : Object.create(record, { cjsNamespace: { writable: true } }),
      file.primed,
      names ?? undefined,
    );
  };

  function loadedNamespace(
    resolved: ResolvedModule,
    execute: () => unknown,
  ): Record<string, unknown> {
    // Taken before the run: `invalidate()` during it starts a new one.
    const file = fileNamespace(moduleKey(resolved));
    if (file.loaded) return file.loaded;
    const earlier = cjsRecord(resolved.id);
    const exports = execute() as Record<string, unknown>;
    let record = cjsRecord(resolved.id);
    const isEsm = record?.kind === 'esm' && record.state === 'loaded';
    // Its hook compiled ES module text. Node: `import` is loading this very ES module.
    if (isEsm && record !== earlier) throw requireCycleError(resolved.id);
    if (!record || isEsm || !Object.is(record.exports, exports)) {
      // The registry does not hold what `require.cache` answered: a later run of the file, one
      // that threw, or an entry the guest assigned.
      record = createModuleRecord(resolved.id, resolved.kind);
      record.exports = exports;
      record.state = 'loaded';
    }
    if (record.state !== 'loaded' || record.kind === 'esm') {
      throw new Error(`CJS import did not produce a loaded record: ${resolved.id}`);
    }
    file.loaded = namespaceOf(record, file, resolved);
    return file.loaded;
  }

  function importCjs(resolved: ResolvedModule, execute: () => unknown): Promise<NamespaceBox> {
    const cachedJob = importJobs.get(moduleKey(resolved));
    if (cachedJob) return cachedJob.promise;

    const captured = cjsRecord(resolved.id);
    const file = fileNamespace(moduleKey(resolved));
    let resolveJob!: (box: NamespaceBox) => void;
    let rejectJob!: (error: unknown) => void;
    const promise = new Promise<NamespaceBox>((resolve, reject) => {
      resolveJob = resolve;
      rejectJob = reject;
    });
    importJobs.set(moduleKey(resolved), { kind: 'module', promise });

    if (captured?.state === 'loading' && captured.kind !== 'esm') {
      // One checkpoint observes that exact synchronous require generation.
      void Promise.resolve().then(() => {
        try {
          if (captured.state === 'loaded') {
            file.loaded = namespaceOf(captured, file, resolved);
            resolveJob(boxNamespace(file.loaded));
            return;
          }
          if (captured.state === 'errored') {
            const currentJob = importJobs.get(moduleKey(resolved));
            if (currentJob?.promise !== promise) {
              rejectJob(
                captured.error ??
                  new Error(`Invalidated CJS generation failed without an error: ${resolved.id}`),
              );
              return;
            }
            // TODO(backlog: runtime-js/require-cache-module-record-surface)
            rejectJob(new NotImplementedError('module-loader.cjs-import-job-failed-require'));
            return;
          }
          rejectJob(new Error(`CJS record remained loading after evaluation: ${resolved.id}`));
        } catch (error) {
          rejectJob(error);
        }
      });
      return promise;
    }

    try {
      resolveJob(boxNamespace(loadedNamespace(resolved, execute)));
    } catch (error) {
      // A text that does not parse leaves nothing at its URL, as in Node.
      if (resolved.kind === 'json' || isBrokenEsModule(resolved.source))
        importJobs.delete(moduleKey(resolved));
      rejectJob(error);
    }
    return promise;
  }

  function loadSyncForImport(
    resolved: ResolvedModule,
    execute: () => unknown,
  ): Record<string, unknown> {
    if (resolved.kind === 'builtin') {
      const outer = loadBuiltin(resolved.id);
      return cjsNamespaceFor(builtinRecord(resolved.id, outer), undefined, knownNames(resolved));
    }
    if (resolved.kind === 'esm') {
      throw new Error(`ESM static edge bypassed the ESM job graph: ${resolved.id}`);
    }
    return loadedNamespace(resolved, execute);
  }

  function primeSyncImport(resolved: ResolvedModule): Record<string, unknown> {
    if (resolved.kind === 'builtin') {
      const outer = loadBuiltin(resolved.id);
      return cjsNamespaceFor(builtinRecord(resolved.id, outer), undefined, knownNames(resolved));
    }
    if (resolved.kind === 'esm') {
      throw new Error(`ESM static edge requested a non-ESM namespace: ${resolved.id}`);
    }
    const file = fileNamespace(moduleKey(resolved));
    if (file.loaded) return file.loaded;
    file.primed ??= primeCjsNamespace(resolved.kind, knownNames(resolved));
    return file.primed;
  }

  return {
    staticImportNames,
    imported: (key) => importJobs.has(key) || fileNamespaces.get(key)?.loaded !== undefined,
    importBuiltin,
    importCjs,
    loadSyncForImport,
    primeSyncImport,
    syncBuiltinExports() {
      for (const id of builtinIds) {
        // Node: only builtins requirable without `node:` (never an embedder's own module).
        if (SCHEME_ONLY.has(id) || id.slice(5).includes(':')) continue;
        const namespace = registry.get(id)?.cjsNamespace;
        if (namespace !== undefined) syncBuiltinNamespace(namespace);
      }
    },
    invalidate(id) {
      if (id === undefined) {
        importJobs.clear();
        fileNamespaces.clear();
        lexCache.clear();
      } else {
        deleteInstances(importJobs, id);
        deleteInstances(fileNamespaces, id);
        lexCache.delete(id);
      }
    },
  };
}
