import { NotImplementedError } from '@riftydev/io/internal/primitives';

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

/** 2.0 and 2.1 look for a build of their C++ code in their own directory. */
export function refuseOldWatcher(specifier: string, asking: () => Scope): void {
  if (specifier === 'node-gyp-build') refuse(asking(), /^(?!2\.)/);
}

/** rifty's own binding, where no package of the name is installed (ADR-0707). */
export function watcherBinding(specifier: string, asking: () => Scope) {
  if (specifier !== BINDING) return;
  refuse(asking(), /^2\.(?![01]\.)/);
  return { kind: 'builtin', id: 'node:rifty:parcel-watcher' } as const;
}
