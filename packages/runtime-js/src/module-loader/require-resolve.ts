import { dirname } from '@riftydev/vfs/internal';
import { isLoaderBuiltin, nodeModulePaths } from '../builtins/module.ts';
import pathModule from '../builtins/path.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { ERR_INVALID_ARG_TYPE, validators } from '../internal/node-validators.ts';
import type { CjsModule } from './registry.ts';
import { type Conditions, withConditions } from './resolver-profile.ts';
import { type Resolver, isRelativeSpecifier } from './resolver.ts';

const ArrayIsArray = Array.isArray;

/** `require.resolve`, as Node's `makeRequireFunction` builds it. */
export interface RequireResolve {
  (request: string, options?: unknown): string;
  paths(request: string): string[] | null;
}

/** `require.resolve` while `module.registerHooks()` hooks are registered. */
export interface RequireResolveHooks {
  readonly active: boolean;
  resolveFilename(
    request: string,
    parent: CjsModule | undefined,
    from: string,
    options: unknown,
  ): string;
}

/** `require.resolve` of the module in file `from`. */
export function createRequireResolve(
  resolver: Resolver,
  from: string,
  parent: CjsModule | undefined,
  hooked: RequireResolveHooks,
): RequireResolve {
  function resolve(request: string, options?: unknown): string {
    validators.validateString(request, 'request');
    if (hooked.active) return hooked.resolveFilename(request, parent, from, options);
    if (isLoaderBuiltin(request)) return request;
    const conditions = conditionsOf(options);
    if (conditions) return withConditions(conditions, () => resolve(request, pathsOf(options)));
    return resolvedId(resolver, request, from, lookupOf(request, options));
  }
  function paths(request: string): string[] | null {
    validators.validateString(request, 'request');
    if (isLoaderBuiltin(request)) return null;
    if (isLookedUpBesideParent(request)) return [dirname(from)];
    // Node appends its global directories; rifty searches none (backlog cjs-node-path).
    const own: unknown = parent?.paths;
    return ArrayIsArray(own) && own.length > 0 ? [...own] : null;
  }
  resolve.paths = paths;
  return resolve;
}

/** The resolved filename; a file already loaded under it is not read again (Node's cache wins). */
export function resolvedId(
  resolver: Resolver,
  request: string,
  fromFile: string,
  lookup?: Iterable<string>,
): string {
  const target = resolver.resolvePath(request, { fromFile, esm: false, lookup });
  // An embedder's own module is loaded by its bare name only.
  if (target.kind === 'builtin') return isLoaderBuiltin(target.id) ? target.id : target.id.slice(5);
  return target.canonical ? target.path : resolver.readResolved(target.path).id;
}

/** Node `Module._resolveLookupPaths`: `.`, `..`, `./…`, `..…` are looked up beside the parent. */
export function isLookedUpBesideParent(request: string): boolean {
  return request[0] === '.' && (request.length === 1 || request[1] === '.' || request[1] === '/');
}

interface ResolveFilenameOptions {
  readonly paths?: unknown;
  readonly conditions?: unknown;
}

/** `options.conditions`, a `Set` in place of Node's own list; read as Node reads it, `default` aside. */
export function conditionsOf(options: unknown): Conditions | undefined {
  const given = (options as ResolveFilenameOptions | null | undefined)?.conditions;
  if (!given) return undefined;
  const conditions = given as { has(name: string): unknown };
  return {
    includes(name) {
      if (name === 'default') return true;
      if (typeof conditions.has !== 'function')
        throw new TypeError('conditions.has is not a function');
      return Boolean(conditions.has(name));
    },
  };
}

export const pathsOf = (options: unknown) => ({ paths: (options as ResolveFilenameOptions).paths });

/**
 * The `options` of `require.resolve` / `Module._resolveFilename`: the directories to search
 * instead of the parent's (`ResolveOptions.lookup`), or undefined for the parent's own.
 * `options.paths` is read as often as Node reads it.
 */
export function lookupOf(request: string, options: unknown): Iterable<string> | undefined {
  const given = options as ResolveFilenameOptions | null;
  if (typeof given !== 'object' || given === null) return undefined;
  if (!ArrayIsArray(given.paths)) {
    const { paths } = given;
    if (paths === undefined) return undefined;
    throw invalidArgValue('options.paths', paths, 'is invalid');
  }
  if (isRelativeSpecifier(request)) return baseDirectories(given.paths);
  const lookup: string[] = [];
  for (let i = 0; i < (given.paths as unknown[]).length; i++) {
    const chain = nodeModulePaths((given.paths as string[])[i] as string);
    // Node looks `..x` up in the cwd here: its stand-in parent has no filename.
    const dirs = isLookedUpBesideParent(request) ? [pathModule.resolve('.')] : chain;
    for (const dir of dirs) if (!lookup.includes(dir)) lookup.push(dir);
  }
  return lookup;
}

/** Taken from the cwd and checked as they are searched: Node never reaches an entry behind the first hit. */
export function* baseDirectories(paths: readonly unknown[]): Iterable<string> {
  for (let i = 0; i < paths.length; i++) {
    const dir = paths[i];
    if (typeof dir !== 'string') throw new ERR_INVALID_ARG_TYPE('paths', 'array of strings', paths);
    yield pathModule.resolve(dir);
  }
}
