import type { FsSync } from '@riftydev/vfs';
import { ROLLUP_NATIVE_SHIM } from '../rollup-shim.ts';
import { esbuildEntry, esbuildInstallMain, esbuildLauncher } from '../twins/esbuild-install.ts';
import { hasNativeTsc, typescriptLauncher } from '../twins/typescript.ts';

// Only the trigger paths ship in Node Workers. The owner supplies rules on first use.
// A type-only manifest may defer the name check to the parent package scope.
const triggers = /* @__PURE__ */ new Map([
  ['esbuild', ['lib/main.js', 'bin/esbuild']],
  ['rollup', ['dist/native.js']],
  ['lightningcss', ['node/index.js', 'node/index.mjs']],
  ['typescript', ['lib/tsc.js']],
]);
// Their threads start inside the wasm, which waits for ever where `Worker` is refused.
const threaded = /* @__PURE__ */ new Map([
  ['@rolldown/binding-wasm32-wasi', ['rolldown-binding.wasi.cjs']],
  ['@img/sharp-wasm32', ['index.cjs', 'lib/sharp-wasm32.node.js']],
]);
/** Loaded without cross-origin isolation, it never ends. */
export const needsThreads = (name: string, subpath: string) =>
  threaded.get(name)?.includes(subpath) === true;
const usersOfThreaded: Readonly<Record<string, string>> = {
  '@rolldown/binding-wasm32-wasi': 'rolldown',
  '@img/sharp-wasm32': 'sharp',
};
/** The package that runs on it, as people know it. */
export const runsOnThreads = (name: string): string | undefined => usersOfThreaded[name];
export const threadsRefused = (what: string) =>
  `${what} shares memory with its threads, and the page is not cross-origin isolated`;

/** Its native part is replaced as it loads. */
export const hasBrowserTwin = (name: string) => triggers.has(name);
/** Installed, its twin is prepared before any program. tsc's 14 MB wait for {@link browserTwinLauncher}. */
export const isBrowserTwinPackage = (name: string) => name !== 'typescript' && triggers.has(name);

/** The package whose twin the program at `path` starts with. */
export const browserTwinLauncher = (fs: FsSync, path: string) =>
  esbuildLauncher(fs, path) ?? typescriptLauncher(fs, path);

const matcher = (of: ReadonlyMap<string, readonly string[]>) => (path: string, name?: string) => {
  for (const [key, paths] of of)
    if ((name === undefined || key === name) && paths.some((p) => path.endsWith(`/${p}`)))
      return true;
  return false;
};
export const matchesBrowserTwin = /* @__PURE__ */ matcher(triggers);
export const matchesThreaded = /* @__PURE__ */ matcher(threaded);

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
    if (name === 'typescript') return hasNativeTsc(version);
    if (name !== 'esbuild') return true;
    return (
      globalThis.process.env.ESBUILD_BINARY_PATH === undefined &&
      esbuildEntry(path, bytes, version, fs, dir)
    );
  },
};
