import git from 'isomorphic-git';
import { GitRefManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { isRefName } from './ref-name.ts';
import { gitdirOf } from './switch-tree.ts';

export interface RefValue {
  readonly oid: string;
  /** The ref a symbolic one names (`origin/HEAD`). */
  readonly target?: string;
}

/**
 * Every ref that leads to an object, by full name. packed-refs is read once: `git.resolveRef` reads
 * the whole of it for each ref.
 */
export async function readRefs(repo: { fs: GitFs; dir: string }): Promise<Map<string, RefValue>> {
  const gitdir = await gitdirOf(repo.fs, repo.dir);
  const packed = await GitRefManager.packedRefs({ fs: new FileSystem(repo.fs), gitdir });
  const refs = new Map<string, RefValue>();
  for (const name of await git.listRefs({ ...repo, filepath: 'refs' })) {
    // A lock, a `.DS_Store`, the commit packed-refs notes under a tag (`v1^{}`).
    if (!isRefName(name)) continue;
    const ref = `refs/${name}`;
    const file = await repo.fs.promises.readFile(`${gitdir}/${ref}`, 'utf8').catch(absentOnProbe);
    const value = String(file || packed.get(ref) || '').trim();
    if (!value.startsWith('ref: ')) {
      if (value) refs.set(ref, { oid: value });
      continue;
    }
    // Nothing for `origin/HEAD` of a branch the remote no longer has.
    const oid = await git.resolveRef({ ...repo, ref }).catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
    });
    if (oid) refs.set(ref, { oid, target: value.slice('ref: '.length).trim() });
  }
  return refs;
}

/** A short name that more than one ref answers to. */
export function isAmbiguous(refs: ReadonlyMap<string, RefValue>, name: string): boolean {
  const prefixes = ['', 'refs/', 'refs/tags/', 'refs/heads/', 'refs/remotes/'];
  return prefixes.filter((prefix) => refs.has(`${prefix}${name}`)).length > 1;
}
