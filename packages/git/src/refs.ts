import git from 'isomorphic-git';
import { GitRefManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { isRefName } from './ref-name.ts';
import { gitdirOf } from './switch-tree.ts';

type Repo = { fs: GitFs; dir: string };

export interface RefValue {
  readonly oid: string;
  /** The ref a symbolic one names (`origin/HEAD`). */
  readonly target?: string;
  readonly loose: boolean;
}

/**
 * Every ref that leads to an object, by full name. packed-refs is read once: `git.resolveRef` reads
 * the whole of it for each ref.
 */
export async function readRefs(repo: Repo): Promise<Map<string, RefValue>> {
  const gitdir = await gitdirOf(repo.fs, repo.dir);
  const packed = await GitRefManager.packedRefs({ fs: new FileSystem(repo.fs), gitdir });
  const refs = new Map<string, RefValue>();
  for (const name of await git.listRefs({ ...repo, filepath: 'refs' })) {
    // A lock, a `.DS_Store`, the commit packed-refs notes under a tag (`v1^{}`).
    if (!isRefName(name)) continue;
    const ref = `refs/${name}`;
    const file = await repo.fs.promises.readFile(`${gitdir}/${ref}`, 'utf8').catch(absentOnProbe);
    const value = String(file || packed.get(ref) || '').trim();
    const loose = Boolean(file);
    if (!value.startsWith('ref: ')) {
      if (value) refs.set(ref, { oid: value, loose });
      continue;
    }
    // Nothing for `origin/HEAD` of a branch the remote no longer has.
    const oid = await git.resolveRef({ ...repo, ref }).catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
    });
    if (oid) refs.set(ref, { oid, loose, target: value.slice('ref: '.length).trim() });
  }
  return refs;
}

/** The refs a short name answers to, git's choice first. */
export function refsNamed(refs: ReadonlyMap<string, RefValue>, name: string): string[] {
  const under = ['', 'refs/', 'refs/tags/', 'refs/heads/', 'refs/remotes/'];
  const full = [...under.map((prefix) => `${prefix}${name}`), `refs/remotes/${name}/HEAD`];
  return full.filter((ref) => refs.has(ref));
}

/**
 * Deletes refs of `refs`; packed-refs is read here, before the first of them goes. Of one both
 * packed and loose the packed value goes first: it is the older one, and where the second write
 * fails, the ref must not fall back to it (`git.deleteRef` does).
 */
export async function refDeleter(
  { fs, dir }: Repo,
  refs: ReadonlyMap<string, RefValue>,
): Promise<(ref: string) => Promise<void>> {
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const packed = `${gitdir}/packed-refs`;
  let text = String((await io.readFile(packed, 'utf8').catch(absentOnProbe)) || '');
  return async (ref) => {
    let gone = false;
    const kept = text.split(/(?<=\n)/).filter((line) => {
      // `^<oid>`: the commit of the tag above it.
      if (!line.startsWith('^')) gone = line.slice(41).trimEnd() === ref;
      return !gone;
    });
    if (kept.join('') !== text) await io.writeFile(packed, kept.join(''));
    text = kept.join('');
    if (refs.get(ref)?.loose) await io.unlink(`${gitdir}/${ref}`);
  };
}
