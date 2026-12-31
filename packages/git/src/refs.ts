import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { isRef } from './ref-name.ts';
import { gitdirOf } from './repo-config.ts';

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
const packedRefs = async (repo: Repo): Promise<Map<string, string>> =>
  new Map(
    (await packedText(repo))
      .split('\n')
      .filter((line) => /^[0-9a-f]/.test(line))
      .map((line) => [packedName(line), line.slice(0, 40)]),
  );

/**
 * The files under `.git/refs`. `git.listRefs` says there are none where it fails to look at one, and
 * a branch it does not see is written over.
 */
export async function looseRefs(fs: GitFs, gitdir: string, under = 'refs'): Promise<string[]> {
  const io = fs.promises;
  const found: string[] = [];
  const names = await io.readdir(`${gitdir}/${under}`).catch((error: { code?: unknown }) => {
    // Not `ENOTDIR`: a link to a directory, whose refs cannot be listed.
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const name of names) {
    const ref = `${under}/${name}`;
    // Nothing for a link that leads nowhere.
    const stat = await io.stat(`${gitdir}/${ref}`).catch(absentOnProbe);
    if (stat) found.push(...(stat.isDirectory() ? await looseRefs(fs, gitdir, ref) : [ref]));
  }
  return found;
}

/** The names of all branches; `git.listBranches` misses them as `git.listRefs` does. */
export async function branchNames(repo: Repo): Promise<string[]> {
  const loose = await looseRefs(repo.fs, await gitdirOf(repo.fs, repo.dir), 'refs/heads');
  const names = new Set([...loose, ...(await packedRefs(repo)).keys()]);
  return [...names]
    .filter((ref) => ref.startsWith('refs/heads/') && isRef(ref))
    .map((ref) => ref.slice('refs/heads/'.length));
}

/** git follows no longer row of symbolic refs. */
export const MOST_READ = 5;

interface Followed {
  /** The last ref of the row: the one a write goes to. */
  readonly ref: string;
  /** The commit or tag there; none for a broken or an absent one. */
  readonly oid?: string;
  readonly absent?: true;
}

/** Where a ref leads. `git.resolveRef` takes the target of a symbolic ref for a short name. */
async function follow(
  fs: GitFs,
  gitdir: string,
  packed: ReadonlyMap<string, string>,
  from: string,
): Promise<Followed> {
  let ref = from;
  for (let read = 0; read < MOST_READ; read++) {
    const file = await fs.promises.readFile(`${gitdir}/${ref}`, 'utf8').catch(absentOnProbe);
    const value = file === false ? packed.get(ref) : withoutEnd(String(file));
    if (value === undefined) return { ref, absent: true };
    // Not `\s` and `.`: a name may have U+2028 in it.
    const [, target] = /^ref:[ \t\r\n]*([^\r\n]*)$/.exec(value) ?? [];
    if (target === undefined)
      return { ref, oid: /^[0-9a-f]{40}(?=\s|$)/i.exec(value)?.[0].toLowerCase() };
    ref = target;
  }
  return { ref };
}

/** Where git looks for a short name, in its order: what stands before the name and after it. */
export const RULES = [
  ['', ''],
  ['refs/', ''],
  ['refs/tags/', ''],
  ['refs/heads/', ''],
  ['refs/remotes/', ''],
  ['refs/remotes/', '/HEAD'],
] as const;

/** The refs a short name may mean, git's choice first. */
const meant = (name: string): string[] =>
  RULES.map(([before, after]) => `${before}${name}${after}`);

/**
 * The ref `HEAD` leads to (`HEAD` itself when detached) and its commit, none on an unborn branch.
 * What moves `HEAD` asks here: `git.currentBranch` gives a name without its last blank, another branch's.
 */
export async function readHead(repo: Repo): Promise<{ ref: string; oid?: string }> {
  const { fs, dir } = repo;
  const head = await follow(fs, await gitdirOf(fs, dir), await packedRefs(repo), 'HEAD');
  if (head.oid || head.absent) return head;
  throw new Error('your current branch appears to be broken');
}

/** The short name of a branch; nothing for another ref. */
export const branchOf = (ref: string): string | undefined =>
  ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;

/** The refs of a name that are not broken. git takes the first; `HEAD` of `.git` is one too. */
export async function refsMeant(repo: Repo, name: string): Promise<{ ref: string; oid: string }[]> {
  if (!isRef(`refs/${name}`)) return [];
  const gitdir = await gitdirOf(repo.fs, repo.dir);
  const packed = await packedRefs(repo);
  const found: { ref: string; oid: string }[] = [];
  for (const ref of meant(name)) {
    const { oid } = await follow(repo.fs, gitdir, packed, ref);
    if (oid !== undefined) found.push({ ref, oid });
  }
  return found;
}

/**
 * Every ref that leads to an object, by full name. packed-refs is read once: `git.resolveRef` reads
 * the whole of it for each ref.
 */
export async function readRefs(repo: Repo): Promise<Map<string, RefValue>> {
  const gitdir = await gitdirOf(repo.fs, repo.dir);
  const packed = await packedRefs(repo);
  const refs = new Map<string, RefValue>();
  for (const ref of new Set([...(await looseRefs(repo.fs, gitdir)), ...packed.keys()])) {
    // A lock, a `.DS_Store`, the commit packed-refs notes under a tag (`v1^{}`).
    if (!isRef(ref)) continue;
    const file = await repo.fs.promises.readFile(`${gitdir}/${ref}`, 'utf8').catch(absentOnProbe);
    const value = withoutEnd(String(file || packed.get(ref) || ''));
    const loose = Boolean(file);
    if (!value.startsWith('ref: ')) {
      if (value) refs.set(ref, { oid: value, loose });
      continue;
    }
    // Nothing for `origin/HEAD` of a branch the remote no longer has.
    const { oid } = await follow(repo.fs, gitdir, packed, ref);
    if (oid) refs.set(ref, { oid, loose, target: value.slice('ref: '.length) });
  }
  return refs;
}

/** The refs a short name answers to, git's choice first. */
export const refsNamed = (refs: Pick<ReadonlySet<string>, 'has'>, name: string): string[] =>
  meant(name).filter((ref) => refs.has(ref));

/** git's `%(refname:short)`: the shortest name that no other ref answers to. */
export function shortName(refs: ReadonlyMap<string, RefValue>, ref: string): string {
  for (const [before, after] of [...RULES].reverse()) {
    if (!ref.startsWith(before) || !ref.endsWith(after)) continue;
    const short = ref.slice(before.length, ref.length - after.length);
    if (short && short !== 'HEAD' && refsNamed(refs, short).every((other) => other === ref))
      return short;
  }
  return ref;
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
