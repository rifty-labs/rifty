import { NotImplementedError, nodeBuiltinExports } from '@riftydev/io';
import { type CjsStaticExports, lexCjsStaticExports } from './cjs-static-exports.ts';
import { requireCycleError } from './esm-job-state.ts';
import { cjsNamespaceFor, primeCjsNamespace, syncBuiltinNamespace } from './interop.ts';
import { type NamespaceBox, boxNamespace } from './namespace-box.ts';
import { type ModuleRecord, type ModuleRegistry, createModuleRecord } from './registry.ts';
import { deleteInstances, moduleKey } from './resolved-module-read.ts';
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

interface StaticNameNode {
  readonly names: Set<string>;
  readonly reexports: StaticNameNode[];
  opaque: boolean;
}

export interface CjsInteropAuthority {
  staticImportNames(resolved: ResolvedModule): ReadonlySet<string> | null;
  importBuiltin(id: string): Promise<NamespaceBox>;
  importCjs(resolved: ResolvedModule, execute: () => void): Promise<NamespaceBox>;
  loadSyncForImport(resolved: ResolvedModule, execute: () => void): Record<string, unknown>;
  primeSyncImport(resolved: ResolvedModule): Record<string, unknown>;
  /** Whether an `import()` or a static import has this `moduleKey`'s namespace. */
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
  /** A re-exported module's text under hooks; null for one Node reads no names of. */
  readonly reexport?: (
    specifier: string,
    from: ResolvedModule,
  ) => ResolvedModule | null | undefined;
}): CjsInteropAuthority {
  const { registry, resolver, loadBuiltin } = options;
  const cjsRecord = options.cjsRecord ?? ((id: string) => registry.get(id));
  const importJobs = new Map<string, CjsImportJob>();
  const primedNamespaces = new Map<string, Record<string, unknown>>();
  /**
   * A non-ESM file as one of its URLs with a query or hash sees it (`moduleKey`): Node gives each a
   * namespace of its own over the one CommonJS execution, and JSON a value of its own.
   */
  const urlRecords = new Map<string, ModuleRecord>();
  const builtinIds = new Set<string>();
  const lexCache = new Map<
    string,
    { readonly resolved: ResolvedModule; readonly result: CjsStaticExports }
  >();

  function cachedStaticExports(resolved: ResolvedModule): CjsStaticExports {
    const hit = lexCache.get(resolved.id);
    // As Node: a `.ts` read as written and then stripped (or the reverse) keeps the names it has.
    const other = hit?.resolved.typescript !== resolved.typescript;
    if (hit && (other || hit.resolved.source === resolved.source)) return hit.result;
    const result = lexCjsStaticExports(resolved.source, resolved.id);
    lexCache.set(resolved.id, { resolved, result });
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
      const outer = JSON.parse(resolved.source) as unknown;
      if (outer !== null && typeof outer === 'object') {
        for (const name of Object.keys(outer)) node.names.add(name);
      }
      return node;
    }
    if (resolved.kind === 'text') return node;

    node.names.add('module.exports');
    const lexed = cachedStaticExports(resolved);
    for (const name of lexed.names) node.names.add(name);
    for (const specifier of lexed.reexports) {
      const hooked = options.reexport?.(specifier, resolved);
      if (hooked === null) continue;
      const child = hooked ?? resolver.resolve(specifier, { fromFile: resolved.id, esm: false });
      // Node's lexer reads a `.ts` as written, whatever its format.
      if (child.kind !== 'cjs' && child.kind !== 'esm' && child.kind !== 'typescript') continue;
      node.reexports.push(buildStaticNameNode(child, nodes));
    }
    return node;
  }

  function staticImportNames(resolved: ResolvedModule): ReadonlySet<string> | null {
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

  const recordOfKey = (key: string): ModuleRecord | undefined =>
    urlRecords.get(key) ?? cjsRecord(key);

  const ownsValue = ({ kind, suffix }: ResolvedModule) => kind === 'json' && suffix !== undefined;

  function recordOf(resolved: ResolvedModule): ModuleRecord | undefined {
    return ownsValue(resolved) ? urlRecords.get(moduleKey(resolved)) : cjsRecord(resolved.id);
  }

  function namespaceOf(
    resolved: ResolvedModule,
    record: ModuleRecord,
    primed: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    if (resolved.suffix === undefined) return cjsNamespaceFor(record, primed, knownNames(resolved));
    const key = moduleKey(resolved);
    let own = urlRecords.get(key);
    if (own === undefined) {
      own = createModuleRecord(key, record.kind);
      own.exports = record.exports;
      own.state = 'loaded';
      urlRecords.set(key, own);
    }
    return cjsNamespaceFor(own, primed, knownNames(resolved));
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

  function loadedNamespace(resolved: ResolvedModule, execute: () => void): Record<string, unknown> {
    const earlier = recordOf(resolved);
    if (!ownsValue(resolved)) execute();
    else if (earlier === undefined) {
      const own = createModuleRecord(moduleKey(resolved), 'json');
      own.exports = JSON.parse(resolved.source) as Record<string, unknown>;
      own.state = 'loaded';
      urlRecords.set(own.id, own);
    }
    const record = recordOf(resolved);
    // Its hook compiled ES module text.
    if (record?.kind === 'esm' && record.state === 'loaded') {
      // Node: `import` is loading this very ES module.
      if (record !== earlier) throw requireCycleError(resolved.id);
      return record.exports;
    }
    if (!record || record.state !== 'loaded' || record.kind === 'esm') {
      throw new Error(`CJS import did not produce a loaded record: ${resolved.id}`);
    }
    return namespaceOf(resolved, record, primedNamespaces.get(moduleKey(resolved)));
  }

  function importCjs(resolved: ResolvedModule, execute: () => void): Promise<NamespaceBox> {
    const key = moduleKey(resolved);
    const cachedJob = importJobs.get(key);
    if (cachedJob) return cachedJob.promise;

    const captured = recordOf(resolved);
    const capturedPrimedNamespace = primedNamespaces.get(key);
    let resolveJob!: (box: NamespaceBox) => void;
    let rejectJob!: (error: unknown) => void;
    const promise = new Promise<NamespaceBox>((resolve, reject) => {
      resolveJob = resolve;
      rejectJob = reject;
    });
    importJobs.set(key, { kind: 'module', promise });

    if (captured?.state === 'loading' && captured.kind !== 'esm') {
      // One checkpoint observes that exact synchronous require generation.
      void Promise.resolve().then(() => {
        try {
          if (captured.state === 'loaded') {
            resolveJob(boxNamespace(namespaceOf(resolved, captured, capturedPrimedNamespace)));
            return;
          }
          if (captured.state === 'errored') {
            const currentJob = importJobs.get(key);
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
      rejectJob(error);
    }
    return promise;
  }

  function loadSyncForImport(
    resolved: ResolvedModule,
    execute: () => void,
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
    const record = recordOf(resolved);
    const key = moduleKey(resolved);
    let namespace = primedNamespaces.get(key);
    if (record?.state === 'loaded' && record.kind !== 'esm') {
      return namespaceOf(resolved, record, namespace);
    }
    if (!namespace) {
      namespace = primeCjsNamespace(resolved.kind, knownNames(resolved));
      primedNamespaces.set(key, namespace);
    }
    return namespace;
  }

  return {
    staticImportNames,
    imported: (key) => importJobs.has(key) || recordOfKey(key)?.cjsNamespace !== undefined,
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
        primedNamespaces.clear();
        urlRecords.clear();
        lexCache.clear();
      } else {
        deleteInstances(importJobs, id);
        deleteInstances(primedNamespaces, id);
        deleteInstances(urlRecords, id);
        lexCache.delete(id);
      }
    },
  };
}
