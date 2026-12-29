import type { Lockfile, LockfileEntry } from './linker.ts';

export interface PinnedEntryLookup {
  readonly installPath: string;
  readonly entry: LockfileEntry;
}

/** The entry Node finds for `name` from the package at `from` ('' is the project): its own
 * `node_modules`, then every one above. */
export function pinnedEntryForParent(
  lockfile: Pick<Lockfile, 'packages'>,
  name: string,
  from: string,
): PinnedEntryLookup | undefined {
  for (let scope = from; ; ) {
    const installPath = scope === '' ? `node_modules/${name}` : `${scope}/node_modules/${name}`;
    const entry = lockfile.packages[installPath];
    if (entry) return { installPath, entry };
    if (scope === '') return undefined;
    scope = scope.slice(0, Math.max(0, scope.lastIndexOf('/node_modules/')));
  }
}

/** Bare package name of a v3 lockfile install path (last `node_modules/` segment); '' of a
 * directory a link leads to. */
export function lockfilePathBareName(path: string): string {
  if (!/(^|\/)node_modules\//.test(path)) return '';
  return path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
}

/** It came inside the tarball of a package around it. npm marks what the project bundles the same. */
export function isInTarball({ packages }: Pick<Lockfile, 'packages'>, path: string): boolean {
  if (!packages[path]?.inBundle) return false;
  for (let end = path.lastIndexOf('/node_modules/'); end > 0; ) {
    const around = path.slice(0, end);
    if (packages[around]?.bundleDependencies) return true;
    end = around.lastIndexOf('/node_modules/');
  }
  return false;
}

/** Not a directory of the user's, nor beside the project, nor in the store of another installer. */
export const isOwnPlace = (location: string): boolean =>
  /(^|\/)node_modules\//.test(location) && !/^\.\.\/|(^|\/)node_modules\/\./.test(location);

/** Whether a package of the project's can be at a path: below its `node_modules`, or that of a
 * directory a link leads to. */
export function placesBelow(linked: Iterable<string>): (path: string) => boolean {
  const modules = ['node_modules/', ...[...linked].map((dir) => `${dir}/node_modules/`)];
  return (path) => isOwnPlace(path) && modules.some((dir) => path.startsWith(dir));
}
