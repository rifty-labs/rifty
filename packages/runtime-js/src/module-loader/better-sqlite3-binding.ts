import type { ModuleLoadError } from './errors.ts';
import type { ResolveOptions } from './resolver.ts';

type Scope = { readonly pkg: { readonly name?: unknown } } | null;

/** A `require` of the addon `better-sqlite3` has not got: rifty's build of its own C++ (ADR-0743). */
export const withSqliteBinding =
  <T>(
    findScope: (path: string) => Scope,
    resolve: (specifier: string, opts: ResolveOptions) => T,
  ) =>
  (specifier: string, opts: ResolveOptions) => {
    try {
      return resolve(specifier, opts);
    } catch (error) {
      if (
        opts.esm ||
        !specifier.endsWith('/better_sqlite3.node') ||
        (error as ModuleLoadError).code !== 'MODULE_NOT_FOUND' ||
        findScope(specifier)?.pkg.name !== 'better-sqlite3'
      )
        throw error;
      return { kind: 'builtin', id: 'node:rifty:better-sqlite3' } as const;
    }
  };
