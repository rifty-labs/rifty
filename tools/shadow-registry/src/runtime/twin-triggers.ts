import type { FsSync } from '@riftydev/vfs';
import { ROLLUP_NATIVE_SHIM } from '../rollup-shim.ts';
import { esbuildEntry, esbuildInstallMain, esbuildLauncher } from '../twins/esbuild-install.ts';
import {
  assertPnpmMemory,
  hasNativePnpm,
  pinnedPnpm,
  pnpmInstallMain,
  pnpmSource,
} from '../twins/pnpm.ts';
import { hasNativeTsc, typescriptLauncher } from '../twins/typescript.ts';

// Only the trigger paths ship in Node Workers. The owner supplies rules on first use.
// A type-only manifest may defer the name check to the parent package scope.
const triggers = /* @__PURE__ */ new Map([
  ['esbuild', ['lib/main.js', 'bin/esbuild']],
  ['rollup', ['dist/native.js']],
  ['lightningcss', ['node/index.js', 'node/index.mjs']],
  ['typescript', ['lib/tsc.js']],
  ['pnpm', ['bin/pnpm.mjs']],
]);

/** Installed, its twin is prepared before any program. tsc's 14 MB wait for {@link browserTwinLauncher}; pnpm's needs isolation. */
export const isBrowserTwinPackage = (name: string) =>
  name !== 'typescript' && name !== 'pnpm' && triggers.has(name);

/** The package whose twin the program at `path` starts with. */
export const browserTwinLauncher = (fs: FsSync, path: string) =>
  esbuildLauncher(fs, path) ?? typescriptLauncher(fs, path);

export function matchesBrowserTwin(path: string, name?: string) {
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
    if (!id.endsWith('/install.js')) return;
    return (
      pnpmInstallMain(fs, id, dir) ??
      (globalThis.process.env.ESBUILD_BINARY_PATH === undefined
        ? esbuildInstallMain(fs, id, dir)
        : undefined)
    );
  },
  accepts(name: string, version: string, path: string, bytes: Uint8Array, fs: FsSync, dir: string) {
    if (name === 'typescript') return hasNativeTsc(version);
    if (name === 'pnpm') {
      if (!hasNativePnpm(version)) return false;
      assertPnpmMemory(version);
    }
    if (name !== 'esbuild') return true;
    return (
      globalThis.process.env.ESBUILD_BINARY_PATH === undefined &&
      esbuildEntry(path, bytes, version, fs, dir)
    );
  },
  sourceFor: pnpmSource,
  versionOf: (name: string, version: string, fs: FsSync) =>
    name === 'pnpm' ? pinnedPnpm(fs, version, globalThis.process) : version,
};
