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
/** Installed, its twin is prepared before any program. tsc's 14 MB wait for {@link browserTwinLauncher}. */
export const isBrowserTwinPackage = (name: string) => name !== 'typescript' && triggers.has(name);

/** The package whose twin the program at `path` starts with. */
export const browserTwinLauncher = (fs: FsSync, path: string) =>
  esbuildLauncher(fs, path) ?? typescriptLauncher(fs, path);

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

/** By the package its program belongs to, however that was started; the rule is read then (ADR-0640). */
function preparePrisma(fs: FsSync, dir: string, load: (id: string) => unknown) {
  let pkg: { name?: unknown; version?: unknown } | null = null;
  try {
    pkg = JSON.parse(new TextDecoder().decode(fs.readFileBytesSync(`${dir}/package.json`)));
  } catch {
    // Node tells of an unreadable manifest.
  }
  if (pkg?.name !== 'prisma') return;
  const nameEngines = load('rifty:prisma-engines') as (
    ...of: [FsSync, string, NodeJS.ProcessEnv]
  ) => void;
  nameEngines(fs, String(pkg.version), globalThis.process.env);
}

export const browserTwinHooks = {
  matches: matchesBrowserTwin,
  mainSource(fs: FsSync, id: string, dir: string | null, load: (id: string) => unknown) {
    if (dir && id === `${dir}/build/index.js`) preparePrisma(fs, dir, load);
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
