import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { dirname, joinPath } from '@riftydev/vfs/internal';
import {
  type ModuleInstance,
  type NodeModule,
  createNodeModule,
  isLoaderBuiltin,
  nodeModulePaths,
} from '../builtins/module.ts';
import pathModule from '../builtins/path.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { CJS_CACHE_MISS, tryLoadCachedCjs } from './cjs-cache.ts';
import {
  type CjsExtensions,
  type CjsLoaderDeps,
  type CjsRequire,
  compileCjsSource,
} from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import type { EsmLoaderDeps } from './esm-job-types.ts';
import { requireEsm } from './esm-job.ts';
import type { CjsModule, ModuleRegistry } from './registry.ts';
import type { ResolvedModule } from './resolved-module-read.ts';
import { type Resolver, moduleNotFound } from './resolver.ts';

/** One loader generation's tables and entry points, as `node:module`'s defaults need them. */
export interface LoaderModuleSeams {
  readonly vfs: FsSync;
  readonly resolver: Resolver;
  readonly registry: ModuleRegistry;
  readonly cache: Record<string, CjsModule>;
  readonly extensions: CjsExtensions;
  detachedRequire(from: string): CjsRequire;
  loadBuiltin(id: string): Record<string, unknown>;
  /** The loader's deps, read at call time (they are built after the Module function). */
  deps(): CjsLoaderDeps & EsmLoaderDeps;
  /** Node `_load(file, null, true)`: `file` becomes the process's main module. */
  loadMain(file: string): unknown;
  /** Whether Node would compile `text`, given without a format, as an ES module. */
  isEsmText(text: string): boolean;
  syncBuiltinESMExports(): void;
}

/** This generation's `require('node:module')`: Node's `Module` over the loader's own records. */
export function createLoaderModule(seams: LoaderModuleSeams): NodeModule {
  const nodeModule = createNodeModule({
    cache: seams.cache,
    extensions: seams.extensions,
    createRequire: seams.detachedRequire,
    resolveFilename: (request, parent, options) =>
      resolveModuleFilename(seams, request, parent, options),
    load(filename, parent, isMain) {
      if (filename.startsWith('node:') || isLoaderBuiltin(filename)) {
        // Node's `_load` reads `_cache` before a scheme-less builtin.
        if (!filename.startsWith('node:') && seams.cache[filename] !== undefined) {
          throw new NotImplementedError(
            'module._cache',
            `${filename}: a Module._cache entry under a builtin name is not read`,
          );
        }
        // The resolver's builtin classification: an unknown `node:` id throws as `require` does.
        const target = seams.resolver.resolvePath(filename, {
          fromFile: fileOf(parent),
          esm: false,
        });
        if (target.kind === 'builtin') return seams.loadBuiltin(target.id);
      }
      const owner = parent as CjsModule | undefined;
      // A patched `_resolveFilename` may answer a relative path: Node reads it from the cwd.
      const file = pathModule.resolve(filename);
      const cached = tryLoadCachedCjs(file, seams.registry, seams.cache, owner);
      if (cached !== CJS_CACHE_MISS) return cached;
      if (isMain) return seams.loadMain(file);
      return seams.deps().loadSync(seams.resolver.readResolved(file), owner);
    },
    compile: function (this: ModuleInstance, content: string, filename: string, format?: unknown) {
      if (!(this instanceof nodeModule.Module)) {
        throw new NotImplementedError('module.prototype._compile', 'the receiver is not a Module');
      }
      if (format !== undefined && format !== 'commonjs' && format !== 'module') {
        throw new NotImplementedError(
          'module.prototype._compile.format',
          'rifty compiles commonjs and module text here',
        );
      }
      if (format === 'module' || (format === undefined && seams.isEsmText(content))) {
        const esm: ResolvedModule = {
          id: pathModule.resolve(filename),
          kind: 'esm',
          source: content.replace(/^\uFEFF?(?:#!.*)?/, ''),
          packageRoot: null,
        };
        // A hook compiling the file `require` is loading: `Module._cache` keeps the CommonJS
        // record, the ES module takes the name in the registry (Node: two caches).
        if (seams.registry.get(esm.id) === (this as object)) seams.registry.invalidate(esm.id);
        this.exports = requireEsm(esm, { ...seams.deps() });
        return undefined;
      }
      return compileCjsSource(this as CjsModule, content, filename, seams.deps());
    },
    syncBuiltinESMExports: seams.syncBuiltinESMExports,
  });
  return nodeModule;
}

function fileOf(parent: ModuleInstance | null | undefined): string {
  return ownFile(parent?.filename) ?? joinPath(getProcessCwd(), '[module]');
}

/** A parent's `filename` as Node reads it: absent when empty, taken from the cwd when relative. */
function ownFile(own: unknown): string | undefined {
  return typeof own === 'string' && own !== '' ? pathModule.resolve(own) : undefined;
}

/**
 * Node `_resolveFilename` past builtins, through rifty's resolver from one file. A relative
 * request resolves from the parent's file (Node: its directory when the parent has an `id` and
 * a `filename`, else the cwd), an absolute one as is, a `#` import from the parent's file. A
 * bare request needs a parent whose `paths` search the same existing directories as its file's (the
 * cwd's without a filename) own node_modules chain (the loader's records, promzard): any other list is a named gap,
 * as is `options.paths`.
 */
function resolveModuleFilename(
  { resolver, vfs }: LoaderModuleSeams,
  request: string,
  parent: ModuleInstance | undefined,
  options: unknown,
): string {
  const given = options as { readonly paths?: unknown; readonly conditions?: unknown } | null;
  if (given?.paths !== undefined || given?.conditions !== undefined) {
    throw new NotImplementedError(
      'module._resolveFilename.options',
      'options.paths and options.conditions are not read: rifty resolves from the parent module with its own conditions',
    );
  }
  const own = dataFilename(parent);
  if (own === GETTER || (own != null && typeof own !== 'string')) {
    throw new NotImplementedError(
      'module._resolveFilename',
      `${request}: the parent's filename is not a string, or is behind a getter`,
    );
  }
  const file = ownFile(own);
  // The resolver searches from a directory `fromFile`; Node from a filename's parent directory.
  const anchor =
    file !== undefined && vfs.statSyncOrNull(file)?.isDirectory === true
      ? joinPath(dirname(file), '[module]')
      : file;
  const resolve = (spelled: string, from: string): string => {
    try {
      return resolvedId(resolver, spelled, from);
    } catch (error) {
      // No file found, not a package that refuses the request.
      const miss = error instanceof ModuleLoadError && error.requireStack !== undefined;
      if (file === undefined && parent?.id && miss) throw moduleNotFound(request, parent.id, false);
      throw error;
    }
  };
  // Node `_resolveLookupPaths`: `.`, `..`, `./…`, `..…` are relative (`..x` is bare to the resolver).
  const relative = request[0] === '.' && (request.length === 1 || /^\.[./]/.test(request));
  if (relative || request[0] === '/' || request.startsWith('node:')) {
    const from =
      anchor !== undefined && parent?.id ? anchor : joinPath(getProcessCwd(), '[module]');
    const spelled = relative && !/^\.\.?(\/|$)/.test(request) ? `./${request}` : request;
    return resolve(spelled, from);
  }
  // Node's `internal/preload` parent: no filename, the cwd's chain.
  const searched = anchor ?? joinPath(getProcessCwd(), '[module]');
  if (request[0] === '#' ? anchor === undefined : !sameLookup(vfs, parent?.paths, searched)) {
    throw new NotImplementedError(
      'module._resolveFilename',
      `${request}: rifty resolves a bare request only from a parent whose paths are the node_modules chain of its filename (the cwd without one)`,
    );
  }
  return resolve(request, searched);
}

const GETTER = Symbol('getter');

/** A parent's `filename` data property, read once; {@link GETTER} for an accessor (Node reads it a path-dependent number of times). */
function dataFilename(parent: unknown): unknown {
  if (parent == null) return undefined;
  for (let o: object | null = Object(parent); o !== null; o = Reflect.getPrototypeOf(o)) {
    const own = Reflect.getOwnPropertyDescriptor(o, 'filename');
    if (own) return Object.hasOwn(own, 'value') ? own.value : GETTER;
  }
  return undefined;
}

/** The resolved filename; a file already loaded under it is not read again (Node's cache wins). */
function resolvedId(resolver: Resolver, request: string, fromFile: string): string {
  const target = resolver.resolvePath(request, { fromFile, esm: false });
  if (target.kind === 'builtin') return target.id;
  return target.canonical ? target.path : resolver.readResolved(target.path).id;
}

/** Whether `paths` names the same existing directories, in order, as `file`'s own chain (Node searches only those). */
function sameLookup(vfs: FsSync, paths: unknown, file: string): boolean {
  const existing = (list: readonly unknown[]) =>
    list
      .filter((p): p is string => typeof p === 'string')
      .map((p) => pathModule.resolve(p))
      .filter((p) => vfs.statSyncOrNull(p)?.isDirectory === true);
  const given = existing(Array.isArray(paths) ? paths : []);
  const chain = existing(nodeModulePaths(dirname(file)));
  return given.length === chain.length && given.every((p, i) => p === chain[i]);
}
