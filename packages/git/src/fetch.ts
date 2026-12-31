/** `git fetch`, and what `git pull` merges. */
import type { AuthCallback, AuthFailureCallback, HttpClient } from 'isomorphic-git';
import { FetchRejectedError, assertOneLogin, escapedLogin, withoutLogins } from './errors.ts';
import { readFetchHead, writeFetchHead } from './fetch-head.ts';
import { isMissingThere, planFetch } from './fetch-plan.ts';
import { dropTagsBut, fetchWhole } from './fetch-store.ts';
import type { GitFs } from './fs-adapter.ts';
import { tellsWhatIsHere } from './haves.ts';
import { assertFetchable, listRemotes } from './repo-config.ts';
import { orAbsent } from './switch-ref.ts';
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

export async function fetchFrom(
  repo: Repo,
  args: FetchArgs & { readonly pull?: boolean },
  { http, corsProxy, onAuth, onAuthFailure, serverRefs, addresses }: Transport,
): Promise<Fetched> {
  const remotes = await listRemotes(repo.fs, repo.dir);
  assertFetchable(remotes.map(({ remote }) => remote));
  const planned = await planFetch(repo, args);
  const { main, also, otherwise, tags, dropTags, ...plan } = planned;
  // What was brought last may be held by no ref.
  const [last] = (await readFetchHead(repo).catch(orAbsent)) ?? [];
  const from = args.url ?? (remotes.find(({ remote }) => remote === main.remote)?.url || undefined);
  const url = from === undefined ? undefined : escapedLogin(from);
  if (url) assertOneLogin(url, corsProxy);
  const net = {
    http: tellsWhatIsHere(http, repo.fs, repo.dir, last?.oid),
    ...{ corsProxy, onAuth, onAuthFailure, url, depth: args.depth, relative: args.relative },
    pull: args.pull,
  };
  // A fetch that fails leaves nothing of the one before.
  await writeFetchHead(repo, '');
  const there =
    dropTags && url !== undefined ? await serverRefs({ url, prefix: 'refs/tags/' }) : undefined;
  // Once the fetch is sure to succeed.
  const settle =
    there && (() => dropTagsBut(repo, new Map(there.map(({ ref, oid }) => [ref, oid]))));
  const before = also ? (await fetchWhole(repo, { ...net, ...also })).rejected : [];
  let gone: string | undefined;
  const { fetchHead, fetchHeadDescription, leftOut, rejected } = await fetchWhole(
    repo,
    { ...net, tags, ...main },
    settle,
  ).catch((error: unknown) => {
    if (!otherwise || !isMissingThere(error, main.remoteRef)) throw error;
    gone = main.remoteRef;
    return fetchWhole(repo, { ...net, tags, ...otherwise }, settle);
  });
  if (leftOut && plan.forMerge) gone ??= main.remoteRef;
  const forMerge = plan.forMerge && gone === undefined;
  // The address as git writes it: history is shared, a password in it would be too.
  const description = withoutLogins(String(fetchHeadDescription), await addresses(args.url))
    .replace(/^branch 'HEAD' of /, '')
    .replace(/\/*$/, '')
    .replace(/\.git$/, '');
  const mark = forMerge ? '' : 'not-for-merge';
  if (fetchHead !== null) await writeFetchHead(repo, `${fetchHead}\t${mark}\t${description}\n`);
  if (before.length + rejected.length > 0) throw new FetchRejectedError([...before, ...rejected]);
  return { fetchHead, description, forMerge, gone };
}

/** The fetch of `git pull`, before the merge. */
export const pullFrom = (repo: Repo, args: FetchArgs, transport: Transport): Promise<Fetched> =>
  fetchFrom(repo, { ...args, pull: true }, transport);
