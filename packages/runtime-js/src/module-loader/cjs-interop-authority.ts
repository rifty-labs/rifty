import { NotImplementedError, nodeBuiltinExports } from '@riftydev/io';
import { visibleModule } from './cjs-cache.ts';
import { lexCjsStaticExports } from './cjs-static-exports.ts';
import { requireCycleError } from './esm-job-state.ts';
import { cjsNamespaceFor, isGap, primeCjsNamespace, syncBuiltinNamespace } from './interop.ts';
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
  /** Its names. */
  names?: ReadonlySet<string>;
}

/** A re-exported file. Its `load` hooks run on `read`: a file whose names are known is not loaded. */
export interface Reexport {
  readonly id: string;
  readonly read: () => ResolvedModule;
}

interface NamesAhead {
  readonly written: string;
  readonly names: ReadonlySet<string>;
}

export interface CjsInteropAuthority {
  staticImportNames(resolved: ResolvedModule): ReadonlySet<string>;
  importBuiltin(id: string): Promise<NamespaceBox>;
  importCjs(resolved: ResolvedModule, execute: () => unknown): Promise<NamespaceBox>;
  loadSyncForImport(resolved: ResolvedModule, execute: () => unknown): Record<string, unknown>;
  primeSyncImport(resolved: ResolvedModule): Record<string, unknown>;
  /** Whether an `import()` or a static import has this module's namespace. */
  imported(key: string): boolean;
  /**
   * `require.cache` got this module, about to run `resolved`: names read before are its own.
   * Returns whether there were any.
   */
  published(resolved: ResolvedModule, module: CjsModule): boolean;
  invalidate(id?: string): void;
  /** Node `module.syncBuiltinESMExports()` over this generation's builtin namespaces. */
  syncBuiltinExports(): void;
}

/** Node 24.16.0's builtins requirable only as `node:<name>`. */
const SCHEME_ONLY = new Set(['node:sea', 'node:sqlite', 'node:test', 'node:test/reporters']);

/** Ours has them at all times, `undefined`; Node's `process` under IPC alone. */
const withoutIpc = (id: string, object: Record<string, unknown>, name: string): boolean =>
  id === 'node:process' &&
  (name === 'send' || name === 'disconnect' || name === 'connected' || name === 'channel') &&
  object[name] === undefined;

/** Owns the CJS import job, static surface, and primed namespace as one cache generation. */
export function createCjsInteropAuthority(options: {
  readonly registry: ModuleRegistry;
  /** The CommonJS record `import` reads for an id (default: the registry's). */
  readonly cjsRecord?: (id: string) => ModuleRecord | undefined;
  readonly resolver: Resolver;
  readonly loadBuiltin: (id: string) => Record<string, unknown>;
  /** `require.cache`. */
  readonly cache: Record<string, CjsModule>;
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
  /** Node keeps a CommonJS module's names with the module, whatever its file holds since. */
  const keptNames = new WeakMap<object, ReadonlySet<string>>();
  /** Those of files that have not run: they have no module yet. */
  const namesAhead = new Map<string, NamesAhead>();

  /** The file's names, if read before; `written`: only as those of this text. */
  function knownNames(id: string, written?: string): ReadonlySet<string> | undefined {
    const shown = visibleModule(options.cache, id);
    if (shown) return keptNames.get(shown);
    const ahead = namesAhead.get(id);
    return written === undefined || ahead?.written === written ? ahead?.names : undefined;
  }

  /** Node's `cjsPreparseModuleExports`: the names in a file's text, then those of its re-exports. */
  function namesInFile(resolved: ResolvedModule): ReadonlySet<string> {
    const { id } = resolved;
    // As Node: a `.ts` lexed as written keeps those names once stripped, and the reverse.
    const written = resolved.written ?? resolved.source;
    // Hooks may give `import` and `require` two texts of one module: the one read first names it.
    const known = knownNames(id, resolved.hooked === undefined ? written : undefined);
    if (known) return known;
    const lexed = lexCjsStaticExports(resolved.source);
    const names = new Set(lexed.names);
    // Before the re-exports: one that leads back here gets the names found so far.
    const shown = visibleModule(options.cache, id);
    if (shown) keptNames.set(shown, names);
    else namesAhead.set(id, { written, names });
    try {
      for (const specifier of lexed.reexports) {
        for (const name of namesReexported(specifier, resolved)) names.add(name);
      }
    } catch (error) {
      // As Node, the next import finds the names so far; a gap of rifty's is found again.
      if (isGap(error)) {
        namesAhead.delete(id);
        if (shown) keptNames.delete(shown);
      }
      throw error;
    }
    return names;
  }

  function namesReexported(specifier: string, from: ResolvedModule): Iterable<string> {
    const hooked = options.reexport?.(specifier, from);
    if (hooked === null) return [];
    if (hooked !== undefined) return knownNames(hooked.id) ?? namesInFile(hooked.read());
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
    const known = fileNamespaces.get(moduleKey(resolved))?.names;
    if (known !== undefined) return known;
    const names = new Set<string>();
    if (resolved.kind === 'esm') return names;
    names.add('default');
    if (resolved.kind === 'builtin') {
      // ADR-0623: every name Node exports links, and no other; one the object lacks reads what its
      // property reads (`undefined`), so presence checks on the object see what they saw before.
      const node24 = NODE_NAMES[resolved.id];
      const linked = new Set<string>();
      for (let i = 0; node24 && i < node24.length; i++) linked.add(node24[i] as string);
      // `process`'s names follow how it was started (IPC); a module of the host's own has no row.
      const all = !node24 || resolved.id === 'node:process';
      const object = loadBuiltin(resolved.id);
      for (const name of Object.keys(object))
        if (linked.has(name) || (all && !withoutIpc(resolved.id, object, name))) names.add(name);
      for (const name of linked) names.add(name);
      // Node's has it once `node:crypto` was loaded before; ours at all times.
      if (resolved.id === 'node:constants') names.add('defaultCipherList');
      return names;
    }
    if (resolved.kind === 'json' || resolved.kind === 'text') return names;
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

  /** A URL with a query or hash has a namespace of its own over the file's one run, as in Node. */
  const namespaceOf = (
    record: ModuleRecord,
    file: FileNamespace,
    resolved: ResolvedModule,
    names: ReadonlySet<string>,
  ) => {
    file.names = names;
    // Not there yet where a guest's getter on `require.cache` gave the module.
    keptNames.set(record, names);
    namesAhead.delete(resolved.id);
    return cjsNamespaceFor(
      resolved.suffix === undefined
        ? record
        : Object.create(record, { cjsNamespace: { writable: true } }),
      file.primed,
      names,
    );
  };

  function loadedNamespace(
    resolved: ResolvedModule,
    execute: () => unknown,
  ): Record<string, unknown> {
    // Taken before the run: `invalidate()` during it starts a new one.
    const file = fileNamespace(moduleKey(resolved));
    if (file.loaded) return file.loaded;
    // Before the run, as Node: the body may register a handler or enter a cycle itself.
    const names = staticImportNames(resolved);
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
    file.loaded = namespaceOf(record, file, resolved, names);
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
      let names: ReadonlySet<string>;
      try {
        names = staticImportNames(resolved);
        // As Node's translator, which finds no loaded module.
        if (resolved.kind === 'json') parseJsonModule(resolved.source, resolved.id);
      } catch (error) {
        rejectJob(error);
        return promise;
      }
      // One checkpoint observes that exact synchronous require generation.
      void Promise.resolve().then(() => {
        try {
          if (captured.state === 'loaded') {
            file.loaded = namespaceOf(captured, file, resolved, names);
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
    const file = fileNamespace(moduleKey(resolved));
    if (file.loaded) return file.loaded;
    file.primed ??= primeCjsNamespace(resolved.kind, staticImportNames(resolved));
    return file.primed;
  }

  return {
    staticImportNames,
    imported: (key) => importJobs.has(key) || fileNamespaces.get(key)?.loaded !== undefined,
    published(resolved, module) {
      const { id, hooked, source, written = source } = resolved;
      const ahead = namesAhead.get(id);
      // Another text of the file: Node had the names on a module the program has evicted since.
      const own = ahead !== undefined && (hooked !== undefined || ahead.written === written);
      if (own) keptNames.set(module, ahead.names);
      namesAhead.delete(id);
      return own;
    },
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
        deleteInstances(importJobs, id);
        deleteInstances(fileNamespaces, id);
      }
      // Whole: a file's names hold those of its re-exports. A module that ran keeps its own.
      namesAhead.clear();
    },
  };
}
