/**
 * What git does with a ref isomorphic-git's `fetch` would write (`builtin/fetch.c`): judged on the very
 * refs it writes, so no other reading of the server or of a name can differ from them.
 */
import git from 'isomorphic-git';
import { configBoolean } from './config-text.ts';
import { CheckedOutBranchError, isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { getSetting, getSettings } from './repo-config.ts';
import { mapRef, refspecOf } from './switch-ref.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

export interface Verdict {
  readonly is: 'write' | 'drop' | 'reject';
  /** The server's ref a `fetch` line brings into this one; none for a tag brought, the remote's `HEAD`. */
  readonly source?: string | undefined;
}

/** A line `^…` is not one isomorphic-git reads: it is judged here. */
export const withoutNegative = (config: string): string =>
  config.replace(/^[ \t]*fetch[ \t]*=[ \t]*"?\^.*$/gim, '');

/** Throws where the branch HEAD is on would be written. */
export async function fetchRules(
  repo: Repo,
  /** None for an address. */
  remote: string | undefined,
): Promise<(ref: string, value: string) => Promise<Verdict>> {
  const { fs, dir } = repo;
  const lines =
    remote === undefined
      ? []
      : (await getSettings(fs, dir, `remote.${remote}.fetch`)).map((line) => ({
          ...refspecOf(remote, line),
          force: line.startsWith('+'),
        }));
  const current = (await git.currentBranch({ ...repo, fullname: true })) || undefined;
  // Unasked, git takes each update for a fast-forward.
  const looks = await getSetting(fs, dir, 'fetch.showForcedUpdates');
  const asks = looks === undefined || configBoolean(looks) !== false;
  const isLeftOut = (source: string) =>
    lines.some(({ not, branch }) => not && mapRef(branch, source, source) !== undefined);
  return async (ref, value) => {
    const by = lines.filter(({ not, kept }) => !not && kept);
    const from = by.flatMap(({ branch, kept, force }) => {
      const source = mapRef(kept, branch, ref);
      return source === undefined ? [] : [{ source, force }];
    });
    const source = from[0]?.source;
    if (source !== undefined && from.every((at) => isLeftOut(at.source)))
      return { is: 'drop', source };
    if (ref === current) throw new CheckedOutBranchError(ref, dir);
    // A tag here: git's own rule (`would clobber existing tag`), not judged here.
    const unforced = asks && !from.some(({ force }) => force) && !ref.startsWith('refs/tags/');
    if (source === undefined || !unforced || value.startsWith('ref: '))
      return { is: 'write', source };
    const old = await git.resolveRef({ ...repo, ref }).catch((error: unknown) => {
      if (isGitNotFound(error)) return undefined;
      throw error;
    });
    const oid = value.trim();
    if (old === undefined || old === oid) return { is: 'write', source };
    const ahead = await git.isDescendent({ ...repo, oid, ancestor: old, depth: -1 });
    return { is: ahead ? 'write' : 'reject', source };
  };
}

/** A ref as git names it in a fetch's lines. */
const short = (ref: string): string => ref.replace(/^refs\/(heads|tags|remotes)\//, '');

/** git's lines of refs it would not move; `brought` holds every ref a line maps, for the column. */
export function rejectedLines(
  rejected: readonly (readonly [source: string, ref: string])[],
  brought: readonly (readonly [source: string, ref: string])[],
): string[] {
  let width = 10;
  for (const [source, ref] of brought) {
    // Past 80 columns git leaves a pair out of the width.
    if (21 + short(source).length + short(ref).length <= 80)
      width = Math.max(width, short(source).length);
  }
  return rejected.map(
    ([source, ref]) =>
      ` ! ${'[rejected]'.padEnd(17)} ${short(source).padEnd(width)} -> ${short(ref)}  (non-fast-forward)`,
  );
}
