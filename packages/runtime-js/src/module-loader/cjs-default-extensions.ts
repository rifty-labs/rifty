import { NotImplementedError } from '@riftydev/io';
import type { CjsExtensionHook, CjsExtensions } from './cjs.ts';
import type { ResolvedModule } from './resolver.ts';

const jsonParsePrimordial = JSON.parse;

export interface DefaultCjsExtensions {
  readonly extensions: CjsExtensions;
  readonly defaultJsExtension: CjsExtensionHook;
  readonly defaultJsonExtension: CjsExtensionHook;
  /** Imperative push/pop (not a wrapper callback) so CJS `require` adds zero JS stack frames. */
  stagePendingResolved(resolved: ResolvedModule): ResolvedModule | undefined;
  restorePendingResolved(previous: ResolvedModule | undefined): void;
}

/**
 * Creates Node's mutable `require.extensions` table (`.js`, `.json`, `.node`)
 * together with an imperative one-slot handoff so an untouched default
 * `.js`/`.json` hook reuses the `ResolvedModule` already read for the current
 * `executeCjs` call without re-reading VFS or adding a call frame.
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

  const stagePendingResolved = (resolved: ResolvedModule): ResolvedModule | undefined => {
    const prev = pendingResolved;
    pendingResolved = resolved;
    return prev;
  };

  const restorePendingResolved = (previous: ResolvedModule | undefined): void => {
    pendingResolved = previous;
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
    stagePendingResolved,
    restorePendingResolved,
  };
}
