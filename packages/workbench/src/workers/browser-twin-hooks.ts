import type { TwinSubstitutionOptions } from '@riftydev/runtime-js/loader';
import {
  esbuildInstallMain,
  esbuildLauncher,
  matchesBrowserTwin,
} from '@riftydev/shadow-registry/runtime';

export const browserTwinHooks = {
  matches: matchesBrowserTwin,
  mainSource(fs, id, dir) {
    if (id.endsWith('/install.js') && globalThis.process.env.ESBUILD_BINARY_PATH === undefined)
      return esbuildInstallMain(fs, id, dir);
  },
  accepts(name, version, path, bytes) {
    if (name !== 'esbuild') return true;
    return (
      globalThis.process.env.ESBUILD_BINARY_PATH === undefined &&
      (path !== 'bin/esbuild' || esbuildLauncher(bytes, version))
    );
  },
} satisfies Partial<TwinSubstitutionOptions>;
