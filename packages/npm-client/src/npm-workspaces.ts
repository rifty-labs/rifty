/**
 * The packages a `workspace` setting chooses: npm 11.21.3's own `lib/utils/get-workspaces.js` over its
 * `@npmcli/map-workspaces`, from the bundle the installer has (ADR-0665).
 */
import type { Vfs } from '@riftydev/vfs';
import { loadNpm } from './ideal-tree.ts';

export interface NpmWorkspacesRequest {
  /** The directory whose package.json has `workspaces`. */
  readonly root: string;
  /** Where npm was called: what paths in `named` are relative to. */
  readonly cwd: string;
  /** Names, paths, directories of members, globs; empty: every member. */
  readonly named: readonly string[];
  readonly includeRoot: boolean;
}

/** Name to directory, in npm's order; npm's own error where there are none or it cannot read them. */
export async function npmWorkspaces(
  vfs: Vfs,
  { root, cwd, named, includeRoot }: NpmWorkspacesRequest,
): Promise<ReadonlyMap<string, string>> {
  return loadNpm({ vfs, cwd, canStay: () => true }).getWorkspaces([...named], {
    path: root,
    includeWorkspaceRoot: includeRoot,
    relativeFrom: cwd,
  });
}
