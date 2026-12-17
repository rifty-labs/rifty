import { NotImplementedError } from '@riftydev/io';
import type { CjsExtensionHook, CjsExtensions } from './cjs.ts';
import type { ResolvedModule } from './resolver.ts';

const jsonParsePrimordial = JSON.parse;

export interface DefaultCjsExtensions {
  readonly extensions: CjsExtensions;
  readonly defaultJsExtension: CjsExtensionHook;
  readonly defaultJsonExtension: CjsExtensionHook;
  withPendingResolved<T>(resolved: ResolvedModule, fn: () => T): T;
}

/**
 * Creates Node's mutable `require.extensions` table (`.js`, `.json`, `.node`)
 * together with a scoped one-slot handoff so an untouched default `.js`/`.json`
 * hook reuses the `ResolvedModule` already read for the current `executeCjs`
 * call instead of reading the file a second time from VFS.
 */
export function createDefaultCjsExtensions(
  readResolvedById: (filename: string) => ResolvedModule,
  requireEsmModule: (resolved: ResolvedModule) => unknown,
): DefaultCjsExtensions {
  const extensions = Object.create(null) as CjsExtensions;
  let pendingResolved: ResolvedModule | undefined;

  const consumePendingResolved = (filename: string): ResolvedModule => {
    if (pendingResolved?.id === filename) {
      const hit = pendingResolved;
      pendingResolved = undefined;
      return hit;
    }
    return readResolvedById(filename);
  };

  const withPendingResolved = <T>(resolved: ResolvedModule, fn: () => T): T => {
    const prev = pendingResolved;
    pendingResolved = resolved;
    try {
      return fn();
    } finally {
      pendingResolved = prev;
    }
  };

  const defaultJsExtension: CjsExtensionHook = (module, filename) => {
    const resolved = consumePendingResolved(filename);
    if (resolved.kind === 'esm') {
      // A replaced `.js` hook may delegate to the captured Node default. The
      // hook's CJS projection stays cached independently while the default
      // translator enters the primary ESM job.
      module.exports = requireEsmModule(resolved) as Record<string, unknown>;
      return;
    }
    module._compile(resolved.source, filename);
  };

  const defaultJsonExtension: CjsExtensionHook = (module, filename) => {
    module.exports = jsonParsePrimordial(consumePendingResolved(filename).source) as Record<
      string,
      unknown
    >;
  };

  extensions['.js'] = defaultJsExtension;
  extensions['.json'] = defaultJsonExtension;
  extensions['.node'] = (_module, filename) => {
    throw new NotImplementedError(
      'module-loader.native-addon',
      `cannot load native addon ${filename} in the browser runtime`,
    );
  };

  return {
    extensions,
    defaultJsExtension,
    defaultJsonExtension,
    withPendingResolved,
  };
}
