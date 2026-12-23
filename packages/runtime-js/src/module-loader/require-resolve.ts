import { NotImplementedError } from '@riftydev/io';
import { dirname, joinPath } from '@riftydev/vfs/internal';
import { isLoaderBuiltin, nodeModulePaths } from '../builtins/module.ts';
import pathModule from '../builtins/path.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { validators } from '../internal/node-validators.ts';
import { ModuleLoadError } from './errors.ts';
import { type Resolver, moduleNotFound } from './resolver.ts';

/** `require.resolve`, as Node's `makeRequireFunction` builds it. */
export interface RequireResolve {
  (request: string, options?: { readonly paths?: readonly string[] }): string;
  paths(request: string): string[] | null;
}

/** `require.resolve` of the module in file `from`. */
export function createRequireResolve(resolver: Resolver, from: string): RequireResolve {
  function resolve(request: string, options?: unknown): string {
    validators.validateString(request, 'request');
    if (isLoaderBuiltin(request)) return request;
    return (
      resolveFromOptions(resolver, request, from, options) ?? resolvedId(resolver, request, from)
    );
  }
  function paths(request: string): string[] | null {
    validators.validateString(request, 'request');
    if (isLoaderBuiltin(request)) return null;
    const dir = dirname(from);
    return isRelativeLookup(request) ? [dir] : nodeModulePaths(dir);
  }
  resolve.paths = paths;
  return resolve;
}

/** Node `_resolveLookupPaths`: `.`, `..`, `./…`, `..…` search a directory, the rest `node_modules`. */
export function isRelativeLookup(request: string): boolean {
  return request[0] === '.' && (request.length === 1 || /^\.[./]/.test(request));
}

/** `_resolveFilename`'s `options.paths`: the first of them that finds `request`; `undefined` when they do not apply. */
export function resolveFromOptions(
  resolver: Resolver,
  request: string,
  from: string,
  options: unknown,
): string | undefined {
  if (typeof options !== 'object' || options === null) return undefined;
  const { paths, conditions } = options as {
    readonly paths?: unknown;
    readonly conditions?: unknown;
  };
  if (conditions !== undefined) {
    throw new NotImplementedError(
      'module._resolveFilename.options',
      'options.conditions is not read: rifty resolves with its own conditions',
    );
  }
  if (paths === undefined) return undefined;
  if (!Array.isArray(paths)) throw invalidArgValue('options.paths', paths, 'is invalid');
  if (request[0] === '/' || request[0] === '#') return undefined;
  // Node takes only `./…` and `../…` from the paths; `.` and `..` from the cwd.
  const bases = request === '.' || request === '..' ? paths.map(() => '.') : paths;
  for (const base of bases) {
    try {
      return resolvedId(resolver, request, joinPath(pathModule.resolve(base), '[module]'));
    } catch (error) {
      // A package that exists but does not export the request ends the search, as Node's.
      if (!isMiss(error)) throw error;
    }
  }
  throw moduleNotFound(request, from, false);
}

/** No file found where the search looked: not a package that refuses the request. */
export function isMiss(error: unknown): boolean {
  return error instanceof ModuleLoadError && error.requireStack !== undefined;
}

/** The resolved filename; a file already loaded under it is not read again (Node's cache wins). */
export function resolvedId(resolver: Resolver, request: string, fromFile: string): string {
  const target = resolver.resolvePath(request, { fromFile, esm: false });
  if (target.kind === 'builtin') return target.id;
  return target.canonical ? target.path : resolver.readResolved(target.path).id;
}
