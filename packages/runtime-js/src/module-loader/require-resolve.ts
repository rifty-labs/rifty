import { primordials } from '@riftydev/io';
import {
  type ModuleInstance,
  type ModuleTables,
  type NodeModule,
  isLoaderBuiltin,
  nodeModulePaths,
} from '../builtins/module.ts';
import { validators } from '../internal/node-validators.ts';
import type { LoaderHooks } from './hooked-loading-file.ts';
import type { CjsModule } from './registry.ts';
import type { Resolver } from './resolver.ts';

const { SafeMap } = primordials;

/** `require.resolve`, as Node's `makeRequireFunction` builds it. */
export interface RequireResolve {
  (request: string, options?: unknown): string;
  paths(request: string): string[] | null;
}

/** What `require.resolve` needs past the loader's short way. */
export interface RequireResolveSeams {
  readonly resolver: Resolver;
  readonly Module: ModuleTables;
  readonly asked: ReturnType<typeof createAsked>;
  readonly hooks: LoaderHooks;
}

/**
 * Whether a request of `parent`, in the text named `from`, takes Node's way (`hooked-loading.ts`) and
 * not the loader's short one: hooks, a replaced member of `Module`, a `module.paths` of the
 * program's, a request such a member answered before.
 */
export function createAsked(nodeModule: NodeModule, hooks: LoaderHooks) {
  const searched = new SafeMap<string, readonly string[]>();
  function hasOwnPaths({ path, paths }: CjsModule, request: string): boolean {
    // Node's rule of `_resolveLookupPaths`: `.prisma/client` is a package.
    const second = request[0] === '.' ? (request[1] ?? '/') : request[0];
    if (second === '/' || (second === '.' && request[0] === '.')) return false;
    let known = searched.get(path);
    if (known === undefined) {
      known = nodeModulePaths(path);
      searched.set(path, known);
    }
    if (paths?.length !== known.length) return true;
    for (let i = 0; i < known.length; i++) if (paths[i] !== known[i]) return true;
    return false;
  }
  return (parent: CjsModule, from: string, request: string): boolean =>
    hooks.active ||
    nodeModule.asked(parent as unknown as ModuleInstance) ||
    parent.filename !== from ||
    from[0] !== '/' ||
    hasOwnPaths(parent, request) ||
    hooks.remembers(parent as unknown as ModuleInstance, request);
}

/** `require.resolve` of `parent`, the module of file `from`. */
export function createRequireResolve(
  seams: RequireResolveSeams,
  from: string,
  parent: CjsModule,
): RequireResolve {
  // Named by a key: esbuild renames a function that shares its name with one of the bundle's.
  const { resolve, paths } = {
    // biome-ignore lint/complexity/useArrowFunction: Node's is a function, with a `prototype`.
    resolve: function (request: string, options?: unknown): string {
      validators.validateString(request, 'request');
      if (options != null || seams.asked(parent, from, request))
        return seams.hooks.loading.requireResolve(request, parent, options);
      if (isLoaderBuiltin(request)) return request;
      const { resolver } = seams;
      const target = resolver.resolvePath(request, {
        fromFile: from,
        esm: false,
        byModule: true,
        requiredBy: parent,
      });
      // An embedder's own module is loaded by its bare name only.
      if (target.kind === 'builtin')
        return isLoaderBuiltin(target.id) ? target.id : target.id.slice(5);
      // A file already loaded under it is not read again (Node's cache wins).
      return target.canonical ? target.path : resolver.readResolved(target.path).id;
    },
    // biome-ignore lint/complexity/useArrowFunction: Node's is a function, with a `prototype`.
    paths: function (request: string): string[] | null {
      validators.validateString(request, 'request');
      return seams.Module._resolveLookupPaths(request, parent);
    },
  };
  const made = resolve as RequireResolve;
  made.paths = paths;
  return made;
}
