/** What isomorphic-git's `fetch` writes, so that a repository stays whole where it breaks off. */
import git, { type FetchResult, type FsClient } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { shallowOf } from './left-behind.ts';
import { readRefs, refDeleter } from './refs.ts';
import { clearRefDirectory } from './switch-ref.ts';
import { gitdirOf } from './switch-tree.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

/** In place of a remote's name for an address: git moves no `refs/remotes/` for one. */
export const ADDRESS = 'rifty-address';

/**
 * isomorphic-git takes a commit off `shallow` before its parents are here. Lost on the way, they
 * would never come: git reads the commit as one with its whole history. So `shallow` stays until the
 * pack is here, has the old and the new lines while it is written, and the new ones after that.
 */
export async function fetchWhole(
  repo: Repo,
  args: Omit<Parameters<typeof git.fetch>[0], 'fs' | 'dir'>,
): Promise<FetchResult> {
  const { fs, dir } = repo;
  const inner = fs.promises;
  const path = `${await gitdirOf(fs, dir)}/shallow`;
  const before = await shallowOf(repo);
  let after: string | undefined;
  const own: Pick<GitFs['promises'], 'readFile' | 'writeFile' | 'unlink'> = {
    // isomorphic-git writes by a remote's `fetch` setting: here is one whose refs go nowhere.
    async readFile(at, opts) {
      const data = await inner.readFile(at, opts);
      if (args.remote !== ADDRESS || typeof data !== 'string' || !at.endsWith('/config'))
        return data;
      return `${data}\n[remote "${ADDRESS}"]\n\tfetch = +refs/heads/*:refs/remotes/${ADDRESS}/*\n`;
    },
    async writeFile(at, data, opts) {
      if (args.remote === ADDRESS && at.includes(`/refs/remotes/${ADDRESS}/`)) return;
      if (at === path) {
        after = String(data);
        return;
      }
      // isomorphic-git writes what came, also half a pack: with it no object could be read again.
      if (at.endsWith('.pack') && !(await isWholePack(data as Uint8Array))) throw brokenOff();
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
  };
  const to = { promises: Object.assign(Object.create(inner), own) } as unknown as FsClient;
  const result = await git.fetch({ ...args, fs: to, dir });

  const cache = {};
  const here = (oid: string) =>
    git.readObject({ ...repo, cache, oid, format: 'deflated' }).catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
      throw brokenOff();
    });
  if (result.fetchHead) await here(result.fetchHead);
  if (after === undefined) return result;
  const left = linesOf(after);
  for (const oid of linesOf(before)) {
    if (left.includes(oid)) continue;
    for (const parent of (await git.readCommit({ ...repo, cache, oid })).commit.parent)
      await here(parent);
  }
  if (after !== '') await inner.writeFile(path, after);
  else if (before !== '') await inner.unlink(path).catch(absentOnProbe);
  return result;
}

const brokenOff = () =>
  new Error('fetch-pack: unexpected disconnect while reading sideband packet');

/** A pack ends with the SHA-1 of all before. */
async function isWholePack(pack: Uint8Array): Promise<boolean> {
  const body = new Uint8Array(pack.subarray(0, -20));
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-1', body));
  return pack.length > 20 && sum.every((byte, at) => byte === pack[pack.length - 20 + at]);
}

const linesOf = (text: string): string[] => text.split('\n').filter(Boolean);

/** Deletes the tags that are not among `there`, full names, and what is in the way of those. */
export async function dropTagsBut(repo: Repo, there: ReadonlySet<string>): Promise<void> {
  const refs = await readRefs(repo);
  const drop = await refDeleter(repo, refs);
  for (const ref of refs.keys()) {
    if (ref.startsWith('refs/tags/') && !there.has(ref)) await drop(ref);
  }
  for (const ref of there) {
    if (!refs.has(ref)) await clearRefDirectory(repo, ref.slice('refs/tags/'.length), 'refs/tags');
  }
}
