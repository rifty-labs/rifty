/** What isomorphic-git's `fetch` writes, so that a repository stays whole where it breaks off. */
import git, { type FetchResult, type FsClient } from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import { type Asked, type FetchMap, judgeMoves, mapFetched } from './fetch-rules.ts';
import type { GitFs } from './fs-adapter.ts';
import { readRefs, refDeleter } from './refs.ts';
import { gitdirOf } from './repo-config.ts';
import { shallowText } from './shallow.ts';
import { clearDirectory, clearRefDirectory } from './switch-ref.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

/**
 * isomorphic-git writes the refs, deletes the pruned ones and takes commits off `shallow` before the
 * pack is here. Lost on the way, a ref would name nothing, and the parents of such a commit would
 * never come: git reads it as one with its whole history. So refs wait until what they name is here;
 * `shallow` has the old and the new lines while the pack is written, and the new ones after that.
 *
 * isomorphic-git tells here what the server has; which refs move for it is `fetch-rules.ts`'s. Refs git
 * would not move stay, told in `rejected`. `settle` runs before the refs do.
 */
export async function fetchWhole(
  repo: Repo,
  {
    remote,
    named,
    prune,
    pull,
    ...args
  }: Omit<Parameters<typeof git.fetch>[0], 'fs' | 'dir'> & Asked,
  settle?: () => Promise<void>,
): Promise<FetchResult & Pick<FetchMap, 'leftOut'> & { readonly rejected: readonly string[] }> {
  const { fs, dir } = repo;
  const inner = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const path = `${gitdir}/shallow`;
  const before = await shallowText(repo);
  let after: string | undefined;
  // A name no remote has.
  const nowhere = `rifty-${crypto.randomUUID()}`;
  const told = `refs/remotes/${nowhere}/`;
  /** The server's refs. */
  const there = new Map<string, string>();
  /** Tags that are new here. */
  const tags = new Map<string, string>();
  const map = () => mapFetched(repo, { ...args, remote, named, prune, pull }, there);
  let mapped: FetchMap | undefined;
  const own: Pick<GitFs['promises'], 'readFile' | 'writeFile' | 'unlink' | 'rmdir'> = {
    // isomorphic-git writes by a remote's `fetch` setting: this one brings all it is told.
    async readFile(at, opts) {
      const data = await inner.readFile(at, opts);
      if (typeof data !== 'string' || !at.endsWith('/config')) return data;
      return `${data}\n[remote "${nowhere}"]\n\tfetch = +refs/*:${told}refs/*\n\tfetch = ^refs/*^{}\n`;
    },
    async writeFile(at, data, opts) {
      const ref = at.startsWith(`${gitdir}/refs/`) && at.slice(gitdir.length + 1);
      if (ref) {
        const text = String(data).trim();
        if (ref.startsWith(told)) there.set(ref.slice(told.length), text.replace(told, ''));
        else tags.set(ref, text);
        return;
      }
      if (at === path) {
        after = String(data);
        return;
      }
      // isomorphic-git writes what came, also half a pack: with it no object could be read again.
      if (at.endsWith('.pack') && !(await isWholePack(data as Uint8Array))) throw brokenOff();
      if (at.endsWith('.pack')) mapped = await map();
      if (at.endsWith('.pack') && after !== undefined) {
        const lines = new Set(linesOf(`${before}\n${after}`));
        if (lines.size > 0) await inner.writeFile(path, `${[...lines].join('\n')}\n`);
      }
      await inner.writeFile(at, data, opts);
    },
    async unlink(at) {
      if (at === path) after = '';
      else await inner.unlink(at);
    },
    async rmdir(at) {
      // What is in the way of a ref goes when the ref is written.
      if (!at.startsWith(`${gitdir}/refs/`)) await inner.rmdir(at);
    },
  };
  const to = { promises: Object.assign(Object.create(inner), own) } as unknown as FsClient;
  const result = await git.fetch({ ...args, remote: nowhere, fs: to, dir });
  const { moves, leftOut, stale, head } = mapped ?? (await map());

  const cache = {};
  const here = async (oid: string) => {
    if (!(await isHere(repo, oid, cache))) throw brokenOff();
  };
  if (result.fetchHead) await here(result.fetchHead);
  for (const oid of tags.values()) await here(oid);
  for (const { oid, old } of moves.values()) if (oid !== old) await here(oid);
  const { written, rejected } = await judgeMoves(repo, moves);
  if (after !== undefined) {
    const left = linesOf(after);
    for (const oid of linesOf(before)) {
      if (left.includes(oid)) continue;
      for (const parent of (await git.readCommit({ ...repo, cache, oid })).commit.parent)
        await here(parent);
    }
    if (after !== '') await inner.writeFile(path, after);
    else await inner.unlink(path).catch(absentOnProbe);
  }

  if (stale.length > 0) {
    const drop = await refDeleter(repo, await readRefs(repo));
    for (const ref of stale) await drop(ref);
  }
  await settle?.();
  for (const [ref, text] of new Map([...tags, ...written, ...(head ? [head] : [])])) {
    const at = `${gitdir}/${ref}`;
    await clearDirectory(fs, at);
    await new FileSystem(fs).write(at, `${text}\n`);
  }
  return { ...result, leftOut, rejected };
}

const isHere = (repo: Repo, oid: string, cache = {}): Promise<boolean> =>
  git.readObject({ ...repo, cache, oid, format: 'deflated' }).then(
    () => true,
    (error: unknown) => {
      if (!isGitNotFound(error)) throw error;
      return false;
    },
  );

const brokenOff = () =>
  new Error('fetch-pack: unexpected disconnect while reading sideband packet');

/** A pack ends with the SHA-1 of all before. */
async function isWholePack(pack: Uint8Array): Promise<boolean> {
  const body = new Uint8Array(pack.subarray(0, -20));
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-1', body));
  return pack.length > 20 && sum.every((byte, at) => byte === pack[pack.length - 20 + at]);
}

const linesOf = (text: string): string[] => text.split('\n').filter(Boolean);

/**
 * Deletes the tags the server has not, and makes those a directory of such was in the way of:
 * isomorphic-git takes `x` for one that is here where `x/y` is.
 */
export async function dropTagsBut(repo: Repo, there: ReadonlyMap<string, string>): Promise<void> {
  const refs = await readRefs(repo);
  const drop = await refDeleter(repo, refs);
  for (const ref of refs.keys()) {
    if (ref.startsWith('refs/tags/') && !there.has(ref)) await drop(ref);
  }
  for (const [ref, value] of there) {
    if (refs.has(ref) || !(await isHere(repo, value))) continue;
    await clearRefDirectory(repo, ref.slice('refs/tags/'.length), 'refs/tags');
    await git.writeRef({ ...repo, ref, value, force: true });
  }
}
