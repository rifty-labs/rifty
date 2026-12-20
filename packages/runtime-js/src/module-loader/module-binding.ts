import { NotImplementedError } from '@riftydev/io';
import { type FsSync, dirname, joinPath } from '@riftydev/vfs';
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
  return createNodeModule({
    cache: seams.cache,
    extensions: seams.extensions,
    createRequire: seams.detachedRequire,
    resolveFilename: (request, parent, options) =>
      resolveModuleFilename(seams, request, parent, options),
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
      // A patched `_resolveFilename` may answer a relative path: Node reads it from the cwd.
      const file = pathModule.resolve(filename);
      const cached = tryLoadCachedCjs(file, seams.registry, seams.cache, owner);
      if (cached !== CJS_CACHE_MISS) return cached;
      return seams.deps().loadSync(seams.resolver.readResolved(file), owner);
    },
    compile: function (this: ModuleInstance, content: string, filename: string, format?: unknown) {
      if (format !== undefined && format !== 'commonjs') {
        throw new NotImplementedError(
          'module.prototype._compile.format',
          'rifty compiles CommonJS only here',
        );
      }
      return compileCjsSource(this as CjsModule, content, filename, seams.deps());
    },
    syncBuiltinESMExports: seams.syncBuiltinESMExports,
  });
}

function fileOf(parent: ModuleInstance | null | undefined): string {
  return ownFile(parent) ?? joinPath(getProcessCwd(), '[module]');
}

/** The parent's `filename` as Node reads it: absent when empty, taken from the cwd when relative. */
function ownFile(parent: ModuleInstance | null | undefined): string | undefined {
  const own = parent?.filename;
  return typeof own === 'string' && own !== '' ? pathModule.resolve(own) : undefined;
}

/**
 * Node `_resolveFilename` past builtins, through rifty's resolver from one file. A relative
 * request resolves from the parent's file (Node: its directory when the parent has an `id` and
 * a `filename`, else the cwd), an absolute one as is, a `#` import from the parent's file. A
 * bare request needs a parent whose `paths` search the same existing directories as its file's
 * own node_modules chain (the loader's records, promzard): any other list is a named gap, as is
 * `options.paths`.
 */
function resolveModuleFilename(
  { resolver, vfs }: LoaderModuleSeams,
  request: string,
  parent: ModuleInstance | undefined,
  options: unknown,
): string {
  if ((options as { readonly paths?: unknown } | null | undefined)?.paths !== undefined) {
    throw new NotImplementedError(
      'module._resolveFilename.options',
      'options.paths is not searched: rifty resolves from the parent module only',
    );
  }
  const file = ownFile(parent);
  // The resolver searches from a directory `fromFile`; Node from a filename's parent directory.
  const anchor =
    file !== undefined && vfs.statSyncOrNull(file)?.isDirectory === true
      ? joinPath(dirname(file), '[module]')
      : file;
  // Node `_resolveLookupPaths`: `.`, `..`, `./…`, `..…` are relative (`..x` is bare to the resolver).
  const relative = request[0] === '.' && (request.length === 1 || /^\.[./]/.test(request));
  if (relative || request[0] === '/' || request.startsWith('node:')) {
    const from =
      anchor !== undefined && parent?.id ? anchor : joinPath(getProcessCwd(), '[module]');
    const spelled = relative && !/^\.\.?(\/|$)/.test(request) ? `./${request}` : request;
    return resolvedId(resolver, spelled, from);
  }
  if (anchor === undefined || (request[0] !== '#' && !sameLookup(vfs, parent?.paths, anchor))) {
    throw new NotImplementedError(
      'module._resolveFilename',
      `${request}: rifty resolves a bare request only from a parent with a filename whose paths are its own node_modules chain`,
    );
  }
  return resolvedId(resolver, request, anchor);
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
