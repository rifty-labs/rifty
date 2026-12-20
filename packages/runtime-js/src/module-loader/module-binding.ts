import { NotImplementedError } from '@riftydev/io';
import { type FsSync, dirname, joinPath, normalizePath } from '@riftydev/vfs';
import {
  type ModuleInstance,
  type NodeModule,
  createNodeModule,
  isLoaderBuiltin,
  nodeModulePaths,
} from '../builtins/module.ts';
import pathModule from '../builtins/path.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { CJS_CACHE_MISS, tryLoadCachedCjs } from './cjs-cache.ts';
import {
  type CjsExtensions,
  type CjsLoaderDeps,
  type CjsRequire,
  assertCjsExtensionHook,
  assertNotTsCjs,
  compileCjsSource,
  selectCjsExtension,
} from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import type { CjsModule, ModuleRegistry } from './registry.ts';
import type { Resolver } from './resolver.ts';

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
  deps(): CjsLoaderDeps;
  syncBuiltinESMExports(): void;
}

/** This generation's `require('node:module')`: Node's `Module` over the loader's own records. */
export function createLoaderModule(seams: LoaderModuleSeams): NodeModule {
  const nodeModule: NodeModule = createNodeModule({
    cache: seams.cache,
    extensions: seams.extensions,
    createRequire: seams.detachedRequire,
    resolveFilename: (request, parent, options) =>
      resolveModuleFilename(seams, nodeModule, request, parent, options),
    load(filename, parent) {
      if (filename.startsWith('node:') || isLoaderBuiltin(filename)) {
        // The resolver's builtin classification: an unknown `node:` id throws as `require` does.
        const target = seams.resolver.resolvePath(filename, {
          fromFile: fileOf(parent),
          esm: false,
        });
        if (target.kind === 'builtin') return seams.loadBuiltin(target.id);
      }
      const owner = parent as CjsModule | undefined;
      const cached = tryLoadCachedCjs(filename, seams.registry, seams.cache, owner);
      if (cached !== CJS_CACHE_MISS) return cached;
      return seams.deps().loadSync(seams.resolver.readResolved(filename), owner);
    },
    compile: function (this: ModuleInstance, content: string, filename: string, _format?: unknown) {
      return compileCjsSource(this as CjsModule, content, filename, seams.deps());
    },
    loadInto: (module, filename) => loadCjsInto(module as CjsModule, filename, seams.deps()),
    syncBuiltinESMExports: seams.syncBuiltinESMExports,
  });
  return nodeModule;
}

/** Default `Module.prototype.load` dispatch: the registered extension of `filename`. */
function loadCjsInto(moduleObject: CjsModule, filename: string, deps: CjsLoaderDeps): void {
  const { key, hook, usesLoaderDefaultJs } = selectCjsExtension(filename, deps);
  if (usesLoaderDefaultJs) assertNotTsCjs(filename);
  assertCjsExtensionHook(hook, key);
  Reflect.apply(hook, deps.extensions, [moduleObject, filename]);
}

function fileOf(parent: ModuleInstance | null | undefined): string {
  const own = parent?.filename;
  return typeof own === 'string' ? own : joinPath(getProcessCwd(), '[module]');
}

/**
 * Node `_resolveFilename` past builtins, through rifty's resolver from a file: `options.paths`
 * entries in order (not for an absolute request, nor a `#` import of a parent file), else the
 * parent's file. A bare request from a parent whose `paths` search other node_modules
 * directories than its file's own chain is a named gap (Node searches `paths`).
 */
function resolveModuleFilename(
  seams: LoaderModuleSeams,
  nodeModule: NodeModule,
  request: string,
  parent: ModuleInstance | undefined,
  options: unknown,
): string {
  const fromFile = fileOf(parent);
  const bare =
    request[0] !== '.' || (request.length > 1 && request[1] !== '.' && request[1] !== '/');
  if (typeof options === 'object' && options !== null) {
    const paths = (options as { readonly paths?: unknown }).paths;
    if (Array.isArray(paths)) {
      if (request[0] === '/' || (request[0] === '#' && typeof parent?.filename === 'string')) {
        return seams.resolver.resolve(request, { fromFile, esm: false }).id;
      }
      const bases = paths.map((p) => {
        const dir = pathModule.resolve(p as string);
        // Node builds a bare request's chain per base with `_nodeModulePaths` (patched: a gap).
        if (bare) nodeModule.lookupPaths(dir);
        return joinPath(dir, '[module]');
      });
      return firstResolved(seams.resolver, request, bases);
    }
    if (paths !== undefined) throw invalidArgValue('options.paths', paths, 'is invalid');
  }
  if (bare && request[0] !== '/' && request[0] !== '#') {
    if (!sameLookup(seams.vfs, parent?.paths, fromFile)) {
      throw new NotImplementedError(
        'module._resolveFilename.paths',
        `${request}: the parent's paths are not its own node_modules chain; rifty resolves from the module's file`,
      );
    }
  }
  return seams.resolver.resolve(request, { fromFile, esm: false }).id;
}

function firstResolved(resolver: Resolver, request: string, bases: readonly string[]): string {
  let missing: unknown = new ModuleLoadError(
    'MODULE_NOT_FOUND',
    request,
    `Cannot find module '${request}'`,
  );
  for (const fromFile of bases) {
    try {
      return resolver.resolve(request, { fromFile, esm: false }).id;
    } catch (error) {
      // Only "not found from this base" moves on; a selected package's broken target throws.
      const miss = error instanceof ModuleLoadError && error.code === 'MODULE_NOT_FOUND';
      if (!miss || error.importer !== fromFile) throw error;
      missing = error;
    }
  }
  throw missing;
}

/** Whether `paths` names the same existing node_modules directories, in order, as `fromFile`'s chain. */
function sameLookup(vfs: FsSync, paths: unknown, fromFile: string): boolean {
  const existing = (list: readonly unknown[]) =>
    list
      .filter(
        (p): p is string => typeof p === 'string' && vfs.statSyncOrNull(p)?.isDirectory === true,
      )
      .map(normalizePath);
  const given = existing(Array.isArray(paths) ? paths : []);
  const chain = existing(nodeModulePaths(dirname(fromFile)));
  return given.length === chain.length && given.every((p, i) => p === chain[i]);
}
