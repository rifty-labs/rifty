/** Where npm's files are and how a process asks its owner for npm. Every start loads this: the
 * table of who answers which `npm …` (npm-route.ts) is loaded by a process that is npm. */

import type { ShellChildCommandOptions } from '@riftydev/shell/child-commands';
import type { NpmImageMode } from './npm-image-mode.ts';

/** npm's files, in the image. `npm …` is `node <NPM_CLI> …` here on every path to it. */
export const NPM_ROOT = '/usr/local/lib/node_modules/npm';
export const NPM_VERSION = '11.21.3';
export const NPM_CLI = `${NPM_ROOT}/bin/npm-cli.js`;
export const NPX_CLI = `${NPM_ROOT}/bin/npx-cli.js`;

export const isNpmEntry = (path: string): boolean => path.startsWith(`${NPM_ROOT}/`);

interface NpmHost {
  readonly npmImageUrl?: string | undefined;
  readonly npmImageMode?: NpmImageMode | undefined;
}

/** How a child finds npm, for the host's command executor. `replace`: as files of the image. */
export function npmCommands(
  host: () => NpmHost,
): Required<Pick<ShellChildCommandOptions, 'externalNpx' | 'nodePrograms'>> {
  const original = () => !!host().npmImageUrl && host().npmImageMode !== 'fallback';
  return {
    externalNpx: original,
    nodePrograms: (): Readonly<Record<string, string>> => {
      if (original()) return {};
      return host().npmImageUrl ? { npm: NPM_CLI, npx: NPX_CLI } : { npm: NPM_CLI };
    },
  };
}

/** Sync RPC to the owner: mount the npm image if it is not. */
export const NPM_MOUNT = 'npm.mount';
/** Sync RPC to the owner: the mounted npm image's analysis table (ADR-0684); empty: none yet. */
export const NPM_ANALYSIS = 'npm.analysis';
/** Sync RPC to the owner: `npm install` and `uninstall` (npm-install-route.ts). */
export const NPM_INSTALL = 'npm.install';
