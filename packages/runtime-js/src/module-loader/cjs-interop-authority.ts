import { NotImplementedError, nodeBuiltinExports } from '@riftydev/io';
import { lexCjsStaticExports } from './cjs-static-exports.ts';
import { requireCycleError } from './esm-job-state.ts';
import { cjsNamespaceFor, isGap, primeCjsNamespace, syncBuiltinNamespace } from './interop.ts';
import { type NamespaceBox, boxNamespace } from './namespace-box.ts';
import { type ModuleRecord, type ModuleRegistry, createModuleRecord } from './registry.ts';
import type { ResolvedModule, ResolvedPath, Resolver } from './resolver.ts';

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
}

/** A re-exported file. Its `load` hooks run on `read`: a file whose names are known is not loaded. */
export interface Reexport {
  readonly id: string;
  readonly read: () => ResolvedModule;
}

interface FileNames {
  readonly written: string;
  readonly names: ReadonlySet<string>;
  /** The deleted record these names came after. */
  readonly deleted: ModuleRecord | undefined;
}

export interface CjsInteropAuthority {
  staticImportNames(resolved: ResolvedModule): ReadonlySet<string>;
  importJob(id: string): Promise<NamespaceBox> | undefined;
  importBuiltin(id: string): Promise<NamespaceBox>;
  importCjs(resolved: ResolvedModule, execute: () => unknown): Promise<NamespaceBox>;
  loadSyncForImport(resolved: ResolvedModule, execute: () => unknown): Record<string, unknown>;
  primeSyncImport(resolved: ResolvedModule): Record<string, unknown>;
  /** Whether an `import()` or a static import has this module's namespace. */
  imported(id: string): boolean;
  /** Whether the file's namespace, once made, is of the CommonJS record it has now. */
  current(id: string): boolean;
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
  readonly cache: object;
  /** Whether `require` hands the file to the `.js` handler: the re-exports Node reads names of. */
  readonly runsAsJs: (path: string) => boolean;
  /** A re-export under hooks; null for one Node reads no names of. */
  readonly reexport?: (specifier: string, from: ResolvedModule) => Reexport | null | undefined;
}): CjsInteropAuthority {
  const { registry, resolver, loadBuiltin } = options;
  const cjsRecord = options.cjsRecord ?? ((id: string) => registry.get(id));
  const importJobs = new Map<string, CjsImportJob>();
  const fileNamespaces = new Map<string, FileNamespace>();
  const builtinIds = new Set<string>();
  const fileNames = new Map<string, FileNames>();

  /** The record of a file the program took out of `require.cache`. */
  function deletedRecord(id: string): ModuleRecord | undefined {
    // The descriptor: Node asks a guest's getter once, to load the module.
    return Object.getOwnPropertyDescriptor(options.cache, id) ? undefined : cjsRecord(id);
  }

  /** Node keeps a file's names with its module: until the program deletes that from `require.cache`. */
  function knownNames(id: string): FileNames | undefined {
    const known = fileNames.get(id);
    const deleted = deletedRecord(id);
    return deleted === undefined || deleted === known?.deleted ? known : undefined;
  }

  /** Node's `cjsPreparseModuleExports`: the names in a file's text, then those of its re-exports. */
  function namesInFile(resolved: ResolvedModule): ReadonlySet<string> {
    const { id } = resolved;
    const known = knownNames(id);
    // As Node: a `.ts` lexed as written keeps those names once stripped, and the reverse.
    const written = resolved.written ?? resolved.source;
    // A file that has not run has no record to miss, so a changed text is a new module; hooks may
    // give `import` and `require` two texts of one module.
    if (known && (known.written === written || resolved.hooked !== undefined || cjsRecord(id)))
      return known.names;
    const lexed = lexCjsStaticExports(resolved.source);
    const names = new Set(lexed.names);
    // Before the re-exports: one that leads back here gets the names found so far.
    fileNames.set(id, { written, names, deleted: deletedRecord(id) });
    try {
      for (const specifier of lexed.reexports) {
        for (const name of namesReexported(specifier, resolved)) names.add(name);
      }
    } catch (error) {
      // As Node, the next import finds the names so far; a gap of rifty's is found again.
      if (isGap(error)) fileNames.delete(id);
      throw error;
    }
    return names;
  }

  function namesReexported(specifier: string, from: ResolvedModule): Iterable<string> {
    const hooked = options.reexport?.(specifier, from);
    if (hooked === null) return [];
    if (hooked !== undefined) return knownNames(hooked.id)?.names ?? namesInFile(hooked.read());
    let target: ResolvedPath;
    try {
      target = resolver.resolvePath(specifier, { fromFile: from.id, esm: false });
    } catch {
      return []; // Node skips one it cannot resolve; a failed read is the import's error.
    }
    if (target.kind === 'builtin') return [];
    const child = resolver.readResolved(target.path);
    return options.runsAsJs(child.id) ? namesInFile(child) : [];
  }

  function staticImportNames(resolved: ResolvedModule): ReadonlySet<string> {
    const names = new Set<string>();
    if (resolved.kind === 'esm') return names;
    names.add('default');
    if (resolved.kind === 'builtin') {
      for (const name of Object.keys(loadBuiltin(resolved.id))) names.add(name);
      // ADR-0623: every name Node exports links; one the object lacks reads what its property
      // reads (`undefined`), so presence checks on the object see what they saw before.
      const node24 = NODE_NAMES[resolved.id];
      for (let i = 0; node24 && i < node24.length; i++) names.add(node24[i] as string);
      return names;
    }
    if (resolved.kind === 'json') {
      const outer = JSON.parse(resolved.source) as unknown;
      if (outer !== null && typeof outer === 'object') {
        for (const name of Object.keys(outer)) names.add(name);
      }
      return names;
    }
    if (resolved.kind === 'text') return names;
    names.add('module.exports');
    for (const name of namesInFile(resolved)) names.add(name);
    return names;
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
      boxNamespace(
        cjsNamespaceFor(builtinRecord(id, outer), undefined, staticImportNames(resolved)),
      ),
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

  function loadedNamespace(
    resolved: ResolvedModule,
    execute: () => unknown,
  ): Record<string, unknown> {
    // Taken before the run: `invalidate()` during it starts a new one.
    const file = fileNamespace(resolved.id);
    if (file.loaded) return file.loaded;
    // Before the run, as Node: the body may register a handler or enter a cycle itself.
    const names = resolved.kind === 'json' ? undefined : staticImportNames(resolved);
    const earlier = cjsRecord(resolved.id);
    const exports = execute() as Record<string, unknown>;
    let record = cjsRecord(resolved.id);
    // Its hook compiled ES module text.
    if (record?.kind === 'esm' && record.state === 'loaded') {
      // Node: `import` is loading this very ES module.
      if (record !== earlier) throw requireCycleError(resolved.id);
      file.loaded = record.exports;
      return file.loaded;
    }
    if (!record || !Object.is(record.exports, exports)) {
      // The registry does not hold what `require.cache` answered: a later run of the file, one
      // that threw, or an entry the guest assigned.
      record = createModuleRecord(resolved.id, resolved.kind);
      record.exports = exports;
      record.state = 'loaded';
    }
    if (record.state !== 'loaded' || record.kind === 'esm') {
      throw new Error(`CJS import did not produce a loaded record: ${resolved.id}`);
    }
    file.loaded = cjsNamespaceFor(record, file.primed, names ?? staticImportNames(resolved));
    return file.loaded;
  }

  function importCjs(resolved: ResolvedModule, execute: () => unknown): Promise<NamespaceBox> {
    const cachedJob = importJobs.get(resolved.id);
    if (cachedJob) return cachedJob.promise;

    const captured = cjsRecord(resolved.id);
    const file = fileNamespace(resolved.id);
    let resolveJob!: (box: NamespaceBox) => void;
    let rejectJob!: (error: unknown) => void;
    const promise = new Promise<NamespaceBox>((resolve, reject) => {
      resolveJob = resolve;
      rejectJob = reject;
    });
    importJobs.set(resolved.id, { kind: 'module', promise });

    if (captured?.state === 'loading' && captured.kind !== 'esm') {
      let names: ReadonlySet<string>;
      try {
        names = staticImportNames(resolved);
      } catch (error) {
        rejectJob(error);
        return promise;
      }
      // One checkpoint observes that exact synchronous require generation.
      void Promise.resolve().then(() => {
        try {
          if (captured.state === 'loaded') {
            file.loaded = cjsNamespaceFor(captured, file.primed, names);
            resolveJob(boxNamespace(file.loaded));
            return;
          }
          if (captured.state === 'errored') {
            const currentJob = importJobs.get(resolved.id);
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
    execute: () => unknown,
  ): Record<string, unknown> {
    if (resolved.kind === 'builtin') {
      const outer = loadBuiltin(resolved.id);
      return cjsNamespaceFor(
        builtinRecord(resolved.id, outer),
        undefined,
        staticImportNames(resolved),
      );
    }
    if (resolved.kind === 'esm') {
      throw new Error(`ESM static edge bypassed the ESM job graph: ${resolved.id}`);
    }
    return loadedNamespace(resolved, execute);
  }

  function primeSyncImport(resolved: ResolvedModule): Record<string, unknown> {
    if (resolved.kind === 'builtin') {
      const outer = loadBuiltin(resolved.id);
      return cjsNamespaceFor(
        builtinRecord(resolved.id, outer),
        undefined,
        staticImportNames(resolved),
      );
    }
    if (resolved.kind === 'esm') {
      throw new Error(`ESM static edge requested a non-ESM namespace: ${resolved.id}`);
    }
    const file = fileNamespace(resolved.id);
    if (file.loaded) return file.loaded;
    file.primed ??= primeCjsNamespace(resolved.kind, staticImportNames(resolved));
    return file.primed;
  }

  return {
    staticImportNames,
    imported: (id) => importJobs.has(id) || fileNamespaces.get(id)?.loaded !== undefined,
    current(id) {
      const loaded = fileNamespaces.get(id)?.loaded;
      return loaded === undefined || cjsRecord(id)?.cjsNamespace === loaded;
    },
    importJob: (id) => importJobs.get(id)?.promise,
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
      } else {
        importJobs.delete(id);
        fileNamespaces.delete(id);
      }
      // Whole: a file's names hold those of its re-exports.
      fileNames.clear();
    },
  };
}
