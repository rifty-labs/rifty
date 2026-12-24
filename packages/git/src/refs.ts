import git from 'isomorphic-git';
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

/** Without the blanks git drops at the end of a ref: a name may end in another one (U+00A0). */
export const withoutEnd = (text: string): string => text.replace(/[ \t\r\n]+$/, '');

const packedText = async ({ fs, dir }: Repo): Promise<string> => {
  const path = `${await gitdirOf(fs, dir)}/packed-refs`;
  return String((await fs.promises.readFile(path, 'utf8').catch(absentOnProbe)) || '');
};
/** Of a line `<oid> <ref>`. */
const packedName = (line: string): string => withoutEnd(line.slice(41));

/**
 * Every ref that leads to an object, by full name. packed-refs is read once: `git.resolveRef` reads
 * the whole of it for each ref.
 */
export async function readRefs(repo: Repo): Promise<Map<string, RefValue>> {
  const gitdir = await gitdirOf(repo.fs, repo.dir);
  const packed = new Map<string, string>();
  for (const line of (await packedText(repo)).split('\n')) {
    if (/^[0-9a-f]/.test(line)) packed.set(packedName(line), line.slice(0, 40));
  }
  const refs = new Map<string, RefValue>();
  const loose = (await git.listRefs({ ...repo, filepath: 'refs' })).map((name) => `refs/${name}`);
  for (const ref of new Set([...loose, ...packed.keys()])) {
    // A lock, a `.DS_Store`, the commit packed-refs notes under a tag (`v1^{}`).
    if (!isRefName(ref)) continue;
    const file = await repo.fs.promises.readFile(`${gitdir}/${ref}`, 'utf8').catch(absentOnProbe);
    const value = withoutEnd(String(file || packed.get(ref) || ''));
    const loose = Boolean(file);
    if (!value.startsWith('ref: ')) {
      if (value) refs.set(ref, { oid: value, loose });
      continue;
    }
    // Nothing for `origin/HEAD` of a branch the remote no longer has.
    const oid = await git.resolveRef({ ...repo, ref }).catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
    });
    if (oid) refs.set(ref, { oid, loose, target: value.slice('ref: '.length) });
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
  let text = await packedText({ fs, dir });
  return async (ref) => {
    let gone = false;
    const kept = text.split(/(?<=\n)/).filter((line) => {
      // `^<oid>`: the commit of the tag above it.
      if (!line.startsWith('^')) gone = packedName(line) === ref;
      return !gone;
    });
    if (kept.join('') !== text) await io.writeFile(`${gitdir}/packed-refs`, kept.join(''));
    text = kept.join('');
    if (refs.get(ref)?.loose) await io.unlink(`${gitdir}/${ref}`);
  };
}
