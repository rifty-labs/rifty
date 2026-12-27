/** `git fetch`, and what `git pull` merges. */
import { NotImplementedError } from '@riftydev/io';
import git, { type AuthCallback, type AuthFailureCallback, type HttpClient } from 'isomorphic-git';
import { CheckedOutBranchError, assertOneLogin, escapedLogin, withoutLogins } from './errors.ts';
import { readFetchHead, writeFetchHead } from './fetch-head.ts';
import { type FetchPlan, isMissingThere, planFetch } from './fetch-plan.ts';
import { dropTagsBut, fetchWhole } from './fetch-store.ts';
import type { GitFs } from './fs-adapter.ts';
import { tellsWhatIsHere } from './haves.ts';
import { assertFetchable, getSetting, getSettings, listRemotes } from './repo-config.ts';
import { mapRef, orAbsent, refspecOf } from './switch-ref.ts';
import type { FetchArgs } from './types.ts';

interface Transport {
  readonly http: HttpClient;
  readonly corsProxy: string;
  readonly onAuth: AuthCallback;
  readonly onAuthFailure: AuthFailureCallback;
  serverRefs(args: { url: string; prefix: string }): Promise<{ ref: string; oid: string }[]>;
  /** Every address a text may name. */
  addresses(url: string | undefined): Promise<string[]>;
}

export interface Fetched {
  readonly fetchHead: string | null;
  /** What git calls the head fetched, in `FETCH_HEAD` and in the merge of it. */
  readonly description: string;
  readonly forMerge: boolean;
  /** The branch followed, where the server has it no more. */
  readonly gone: string | undefined;
}

/**
 * All that a fetch writes, below `.git`: a host lets `pull` write it before the names of the files
 * are judged. A remote's `fetch` setting can put a ref anywhere under `refs`.
 */
export const FETCH_WRITES = ['objects', 'refs', 'packed-refs', 'shallow', 'FETCH_HEAD'] as const;

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

/** The branch HEAD is on, where this fetch would put one of the server's. */
async function fetchedInto(
  repo: Repo,
  { main, also, otherwise }: FetchPlan,
  /** Whether the server has a ref. */
  has: (ref: string) => Promise<boolean>,
): Promise<string | undefined> {
  const current = (await git.currentBranch({ ...repo, fullname: true })) || undefined;
  if (!current || main.remote === undefined) return undefined;
  const asked = [main, also, otherwise].flatMap((request) => request ?? []);
  for (const line of await getSettings(repo.fs, repo.dir, `remote.${main.remote}.fetch`)) {
    // Another line cannot name a branch here.
    if (!line.includes(':refs/heads/')) continue;
    const { branch, kept } = refspecOf(main.remote, line);
    const source = mapRef(kept, branch, current);
    const isAsked = asked.some(
      ({ singleBranch, remoteRef }) =>
        !singleBranch ||
        remoteRef === 'HEAD' ||
        [remoteRef, `refs/heads/${remoteRef}`].includes(source ?? ''),
    );
    if (source !== undefined && isAsked && (await has(source))) return current;
  }
  return undefined;
}

export async function fetchFrom(
  repo: Repo,
  args: FetchArgs & { readonly pull?: boolean },
  { http, corsProxy, onAuth, onAuthFailure, serverRefs, addresses }: Transport,
): Promise<Fetched> {
  assertFetchable((await listRemotes(repo.fs, repo.dir)).map(({ remote }) => remote));
  const planned = await planFetch(repo, args);
  const { main, also, otherwise, tags, dropTags, ...plan } = planned;
  // What was brought last may be held by no ref.
  const [last] = (await readFetchHead(repo).catch(orAbsent)) ?? [];
  const from = args.url ?? (await getSetting(repo.fs, repo.dir, `remote.${main.remote}.url`));
  const url = from === undefined ? undefined : escapedLogin(from);
  if (url && args.url === undefined) assertOneLogin(url, corsProxy);
  const net = {
    http: tellsWhatIsHere(http, repo.fs, repo.dir, last?.oid),
    ...{ corsProxy, onAuth, onAuthFailure, url, depth: args.depth },
  };
  // A fetch that fails leaves nothing of the one before.
  await writeFetchHead(repo, '');
  const into =
    url !== undefined &&
    (await fetchedInto(repo, planned, async (prefix) =>
      (await serverRefs({ url, prefix })).some(({ ref }) => ref === prefix),
    ));
  // git moves the files after the branch. TODO(backlog: shell/git-fetch-other-forms)
  if (into && args.pull) throw new NotImplementedError('git.pull.into-current-branch', into);
  if (into) throw new CheckedOutBranchError(into, repo.dir);
  const there =
    dropTags && url !== undefined ? await serverRefs({ url, prefix: 'refs/tags/' }) : undefined;
  // Once the fetch is sure to succeed.
  const settle =
    there && (() => dropTagsBut(repo, new Map(there.map(({ ref, oid }) => [ref, oid]))));
  if (also) await fetchWhole(repo, { ...net, ...also });
  let gone: string | undefined;
  const { fetchHead, fetchHeadDescription } = await fetchWhole(
    repo,
    { ...net, tags, ...main },
    settle,
  ).catch((error: unknown) => {
    if (!otherwise || !isMissingThere(error, main.remoteRef)) throw error;
    gone = main.remoteRef;
    return fetchWhole(repo, { ...net, tags, ...otherwise }, settle);
  });
  const forMerge = plan.forMerge && gone === undefined;
  // The address as git writes it: history is shared, a password in it would be too.
  const description = withoutLogins(String(fetchHeadDescription), await addresses(args.url))
    .replace(/^branch 'HEAD' of /, '')
    .replace(/\/*$/, '')
    .replace(/\.git$/, '');
  const mark = forMerge ? '' : 'not-for-merge';
  if (fetchHead !== null) await writeFetchHead(repo, `${fetchHead}\t${mark}\t${description}\n`);
  return { fetchHead, description, forMerge, gone };
}

/** The fetch of `git pull`, before the merge. */
export const pullFrom = (repo: Repo, args: FetchArgs, transport: Transport): Promise<Fetched> =>
  fetchFrom(repo, { ...args, pull: true }, transport);
