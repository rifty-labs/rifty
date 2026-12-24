/** Where npm's files are and how a process asks its owner for npm. Every start loads this: the
 * table of who answers which `npm …` (npm-route.ts) is loaded by a process that is npm. */

/** npm's files, in the image. `npm …` is `node <NPM_CLI> …` here on every path to it. */
export const NPM_ROOT = '/usr/local/lib/node_modules/npm';
export const NPM_CLI = `${NPM_ROOT}/bin/npm-cli.js`;
export const NPX_CLI = `${NPM_ROOT}/bin/npx-cli.js`;

export const isNpmEntry = (path: string): boolean => path.startsWith(`${NPM_ROOT}/`);

/** The names a child finds npm by, for the host's command executor. */
export function npmNodePrograms(image: boolean): Readonly<Record<string, string>> {
  return image ? { npm: NPM_CLI, npx: NPX_CLI } : { npm: NPM_CLI };
}

/** Sync RPC to the owner: mount the npm image if it is not. */
export const NPM_MOUNT = 'npm.mount';
/** Sync RPC to the owner: `npm install` and `uninstall` (npm-install-route.ts). */
export const NPM_INSTALL = 'npm.install';
