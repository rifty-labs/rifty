/** What isomorphic-git's `fetch` writes, so that a repository stays whole where it breaks off. */
import git, { type FetchResult, type FsClient } from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import { fetchRules, rejectedLines, withoutNegative } from './fetch-rules.ts';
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
 * Without a `remote`, for an address, no `refs/remotes/` moves. `settle` runs before the refs do.
 * Refs git would not move stay, told in `rejected`.
 */
export async function fetchWhole(
  repo: Repo,
  { remote, ...args }: Omit<Parameters<typeof git.fetch>[0], 'fs' | 'dir'>,
  settle?: () => Promise<void>,
): Promise<FetchResult & { readonly rejected: readonly string[] }> {
  const { fs, dir } = repo;
  const inner = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const path = `${gitdir}/shallow`;
  const before = await shallowText(repo);
  let after: string | undefined;
  // A name no remote has.
  const nowhere = `rifty-${crypto.randomUUID()}`;
  const refs = new Map<string, string | undefined>();
  const packed = `${gitdir}/packed-refs`;
  const isRef = (at: string) => at.startsWith(`${gitdir}/refs/`) || at === packed;
  const own: Pick<GitFs['promises'], 'readFile' | 'writeFile' | 'unlink' | 'rmdir'> = {
    // isomorphic-git writes by a remote's `fetch` setting: here is one whose refs go nowhere.
    async readFile(at, opts) {
      const data = await inner.readFile(at, opts);
      if (typeof data !== 'string' || !at.endsWith('/config')) return data;
      if (remote !== undefined) return withoutNegative(data);
      return `${data}\n[remote "${nowhere}"]\n\tfetch = +refs/heads/*:refs/remotes/${nowhere}/*\n`;
    },
    async writeFile(at, data, opts) {
      if (at.includes(`/refs/remotes/${nowhere}/`)) return;
      if (isRef(at)) {
        refs.set(at, String(data));
        return;
      }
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
      else if (isRef(at)) refs.set(at, undefined);
      else await inner.unlink(at);
    },
    async rmdir(at) {
      // What is in the way of a ref goes when the ref is written.
      if (!at.startsWith(`${gitdir}/refs/`)) await inner.rmdir(at);
    },
  };
  const to = { promises: Object.assign(Object.create(inner), own) } as unknown as FsClient;
  const rule = await fetchRules(repo, remote);
  const result = await git.fetch({ ...args, remote: remote ?? nowhere, fs: to, dir });

  const cache = {};
  const here = async (oid: string) => {
    if (!(await isHere(repo, oid, cache))) throw brokenOff();
  };
  if (result.fetchHead) await here(result.fetchHead);
  const written: [at: string, text: string][] = [];
  const brought: [source: string, ref: string][] = [];
  const rejected: [source: string, ref: string][] = [];
  for (const [at, text] of refs) {
    if (text === undefined || at === packed) continue;
    const is = await inner.readFile(at, 'utf8').catch(() => undefined);
    if (is !== text && !text.startsWith('ref: ')) await here(text.trim());
    const ref = at.slice(gitdir.length + 1);
    const { is: verdict, source } = await rule(ref, text);
    if (source !== undefined && verdict !== 'drop') brought.push([source, ref]);
    if (verdict === 'reject' && source !== undefined) rejected.push([source, ref]);
    if (verdict === 'write' && is !== text) written.push([at, text]);
  }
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

  const left = refs.get(packed);
  if (left !== undefined) await inner.writeFile(packed, left);
  for (const [at, text] of refs) {
    if (text === undefined) await inner.unlink(at).catch(absentOnProbe);
  }
  await settle?.();
  for (const [at, text] of written) {
    await clearDirectory(fs, at);
    await new FileSystem(fs).write(at, text);
  }
  return { ...result, rejected: rejectedLines(rejected, brought) };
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
