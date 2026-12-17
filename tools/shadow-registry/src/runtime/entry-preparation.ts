import type { FsSync } from '@riftydev/vfs';
import type { ShadowRuntimeTier } from '../internal/recipe-selection.ts';
import { ROLLUP_NATIVE_SHIM } from '../rollup-shim.ts';
import { esbuildEntry, esbuildInstallMain } from '../twins/esbuild-install.ts';
import { clearRuntimeEsbuild, publishRuntimeEsbuildFailure } from './realm.ts';
import {
  ESBUILD_RUNTIME_ADAPTER_ID,
  type PackageRuntimeBinding,
  activatePackageRuntimeAdapters,
  assertPackageRuntimeBindings,
} from './runtime-adapters.ts';
import { planViteNodeEntryEdge as planNodeEntryIntegration } from './vite-node-entry-edge.ts';

/** Privileged generic entry preparation over strict ready bindings and adapter ids. */
export async function preparePackageEntryRuntime(
  options:
    | {
        readonly kind?: 'program';
        readonly runtimeTier?: ShadowRuntimeTier;
        readonly bin: boolean;
        readonly root: string;
        readonly args: readonly string[];
        readonly entryPath: string;
        readonly runtimeBindings: readonly PackageRuntimeBinding[];
        readonly fs: FsSync;
        readonly getCwd?: () => string;
        readonly refs?: { ref(): void; unref(): void };
      }
    | {
        readonly kind: 'eval';
        readonly runtimeTier?: ShadowRuntimeTier;
        readonly root: string;
        readonly runtimeBindings: readonly PackageRuntimeBinding[];
        readonly fs: FsSync;
        readonly getCwd?: () => string;
        readonly refs?: { ref(): void; unref(): void };
      },
): Promise<void> {
  const integration =
    options.kind === 'eval'
      ? {
          activateRuntimeAdapters: true,
          complete: async () => {},
        }
      : planNodeEntryIntegration(options);
  if (integration.activateRuntimeAdapters) {
    // Bootstrap binding shape is an invariant; only activation failures defer to a consumer.
    assertPackageRuntimeBindings({
      bindings: options.runtimeBindings,
      cwd: options.root,
      runtimeTier: options.runtimeTier,
    });
    if (
      !options.runtimeBindings.some((binding) => binding.adapterId === ESBUILD_RUNTIME_ADAPTER_ID)
    ) {
      clearRuntimeEsbuild();
    }
    try {
      await activatePackageRuntimeAdapters({
        runtimeTier: options.runtimeTier,
        bindings: options.runtimeBindings,
        fs: options.fs,
        cwd: options.root,
        ...(options.getCwd === undefined ? {} : { getCwd: options.getCwd }),
        ...(options.refs === undefined ? {} : { refs: options.refs }),
      });
    } catch (error) {
      publishRuntimeEsbuildFailure(error);
    }
  }
  await integration.complete();
}

// Only the trigger paths ship in Node Workers. The owner supplies rules on first use.
// A type-only manifest may defer the name check to the parent package scope.
const triggers = new Map([
  ['esbuild', ['lib/main.js', 'bin/esbuild']],
  ['rollup', ['dist/native.js']],
  ['lightningcss', ['node/index.js', 'node/index.mjs']],
]);
export const isBrowserTwinPackage = (name: string) => triggers.has(name);

export function matchesBrowserTwin(path: string, name: string | undefined) {
  for (const [key, paths] of triggers)
    if ((name === undefined || key === name) && paths.some((p) => path.endsWith(`/${p}`)))
      return true;
  return false;
}

export function needsBrowserTwin(name: string, subpath: string, bytes: Uint8Array) {
  return (
    triggers.get(name)?.includes(subpath) &&
    !(name === 'rollup' && new TextDecoder().decode(bytes) === ROLLUP_NATIVE_SHIM)
  );
}

export const browserTwinHooks = {
  matches: matchesBrowserTwin,
  mainSource(fs: FsSync, id: string, dir: string | null) {
    if (id.endsWith('/install.js') && globalThis.process.env.ESBUILD_BINARY_PATH === undefined)
      return esbuildInstallMain(fs, id, dir);
  },
  accepts(name: string, version: string, path: string, bytes: Uint8Array, fs: FsSync, dir: string) {
    if (name !== 'esbuild') return true;
    return (
      globalThis.process.env.ESBUILD_BINARY_PATH === undefined &&
      esbuildEntry(path, bytes, version, fs, dir)
    );
  },
};
