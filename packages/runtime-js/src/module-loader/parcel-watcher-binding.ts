import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { joinPath } from '@riftydev/vfs/internal';
import type { ModuleLoadError } from './errors.ts';
import type { ResolveOptions } from './resolver.ts';

/** `@parcel/watcher-${process.platform}-${process.arch}`: the package `@parcel/watcher` 2.2.0 on loads. */
const BINDING = '@parcel/watcher-rifty-wasm32';

type Scope = { readonly pkg: { readonly name?: unknown; readonly version?: unknown } } | null;

function refuse(scope: Scope, admitted: RegExp): void {
  const { name, version } = scope?.pkg ?? {};
  if (name !== '@parcel/watcher' || admitted.test(String(version))) return;
  throw new NotImplementedError(
    `@parcel/watcher@${version}`,
    'its native binding; rifty has one for 2.2.0 and later versions 2',
  );
}

const isNotFound = (error: unknown): boolean =>
  (error as ModuleLoadError).code === 'MODULE_NOT_FOUND';

/**
 * A `require` with rifty's own binding where no package of its name is installed (ADR-0730). 2.0 and
 * 2.1 look for a build of their C++ code in their own directory: refused before that.
 */
export function withWatcherBinding<T>(
  findScope: (path: string) => Scope,
  resolve: (specifier: string, opts: ResolveOptions) => T,
) {
  /** A package that is there and broken is Node's error. */
  const isInstalled = (opts: ResolveOptions): boolean => {
    try {
      resolve(`${BINDING}/package.json`, opts);
      return true;
    } catch (error) {
      return !isNotFound(error);
    }
  };
  return (specifier: string, opts: ResolveOptions) => {
    if (opts.esm || (specifier !== BINDING && specifier !== 'node-gyp-build'))
      return resolve(specifier, opts);
    const asking = findScope(joinPath(opts.fromFile, 'package.json'));
    if (specifier !== BINDING) refuse(asking, /^(?!2\.)/);
    try {
      return resolve(specifier, opts);
    } catch (error) {
      if (specifier !== BINDING || !isNotFound(error) || isInstalled(opts)) throw error;
      refuse(asking, /^2\.(?![01]\.)/);
      return { kind: 'builtin', id: 'node:rifty:parcel-watcher' } as const;
    }
  };
}
