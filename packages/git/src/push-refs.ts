/** `git push`: what each refspec names here and there, and what became of every ref. */
import { NotImplementedError } from '@riftydev/io';
import git from 'isomorphic-git';
import { PushRefusal, PushStopped, isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { isRefName } from './ref-name.ts';
import { clearRefDirectory } from './switch-ref.ts';
import type { PushArgs, PushedRef } from './types.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

interface Transport {
  lsRemote(args: { url: string; forPush: true }): Promise<{ ref: string; oid: string }[]>;
  /** One ref; rejects if it did not arrive. */
  send(args: {
    url: string;
    remote: string;
    ref: string;
    remoteRef: string;
    force: true;
    delete?: true;
    onPrePush(refs: { remoteRef: { oid: string } }): boolean;
    onMessage?: (line: string) => void;
  }): Promise<unknown>;
  resolveRevision(rev: string): Promise<string>;
}

interface Update {
  /** The ref sent, or the revision as typed; none for a deletion. */
  readonly src?: string;
  readonly dst: string;
  readonly oid?: string;
  readonly force: boolean;
}

/** git's rules for a short name, without the remote-tracking refs. */
export const places = (name: string): string[] =>
  name === 'HEAD' || name.startsWith('refs/')
    ? [name]
    : [`refs/${name}`, `refs/tags/${name}`, `refs/heads/${name}`];

const missing = (error: unknown): undefined => {
  if (isGitNotFound(error)) return undefined;
  throw error;
};

const unqualified = (src: string, dst: string): string =>
  `The destination you provided is not a full refname (i.e.,
starting with "refs/"). We tried to guess what you meant by:

- Looking for a ref that matches '${dst}' on the remote side.
- Checking if the <src> being pushed ('${src}')
  is a ref in "refs/{heads,tags}/". If so we add a corresponding
  refs/{heads,tags}/ prefix on the remote side.

Neither worked, so we gave up. You must fully qualify the ref.
hint: The <src> part of the refspec is a commit object.
hint: Did you mean to create a new branch by pushing to
hint: '${src}:refs/heads/${dst}'?`;

async function updateOf(
  repo: Repo,
  spec: string,
  there: ReadonlyMap<string, string>,
  { force, transport }: { force: boolean; transport: Transport },
): Promise<Update> {
  const plain = spec.replace(/^\+/, '');
  const colon = plain.lastIndexOf(':');
  const [typed, to] =
    colon < 0 ? [plain, undefined] : [plain.slice(0, colon), plain.slice(colon + 1)];
  const src = typed === '@' ? 'HEAD' : typed;
  if (plain.includes('*') || plain.startsWith('^'))
    throw new NotImplementedError('git.push.wildcard-refspec');
  if (plain === ':') throw new NotImplementedError('git.push.refspec');
  if (plain === '' || (to !== undefined && to !== 'HEAD' && !isRefName(to)))
    throw new PushRefusal(`invalid refspec '${spec}'`);

  const remote = (name: string): string | undefined => {
    const [found, other] = places(name).filter((ref) => there.has(ref));
    if (other !== undefined)
      throw new PushRefusal(`dst refspec ${name} matches more than one`, false);
    return found;
  };
  if (src === '') {
    const dst = remote(to as string) ?? (to?.startsWith('refs/') ? to : undefined);
    if (dst === undefined)
      throw new PushRefusal(`unable to delete '${to}': remote ref does not exist`, false);
    return { dst, force: true };
  }

  const found: { ref: string; oid: string }[] = [];
  for (const ref of places(src)) {
    const oid = await git.resolveRef({ ...repo, ref }).catch(missing);
    if (oid !== undefined) found.push({ ref, oid });
  }
  const [local, second] = found;
  if (second !== undefined)
    throw new PushRefusal(`src refspec ${src} matches more than one`, false);
  const oid = local?.oid ?? (await transport.resolveRevision(src).catch(missing));
  if (oid === undefined) throw new PushRefusal(`src refspec ${src} does not match any`, false);
  if (local === undefined && to === undefined) throw new PushRefusal(`invalid refspec '${spec}'`);
  // HEAD goes by the branch it is on.
  const named =
    local?.ref === 'HEAD'
      ? ((await git.currentBranch({ ...repo, fullname: true })) ?? undefined)
      : local?.ref;
  const dst = to ?? named ?? src;
  const kind = /^refs\/(heads|tags)\//.exec(named ?? '')?.[0];
  const full = dst.startsWith('refs/')
    ? dst
    : (remote(dst) ?? (kind === undefined ? undefined : kind + dst));
  if (full === undefined) throw new PushRefusal(unqualified(src, dst), false);
  return { src: local?.ref ?? src, oid, dst: full, force: force || spec.startsWith('+') };
}

/** What git decides before it sends. */
async function verdict(
  repo: Repo,
  { dst, oid, force }: Update,
  old: string | undefined,
): Promise<Pick<PushedRef, 'status' | 'reason'>> {
  if (oid === undefined) return { status: 'deleted' };
  if (old === undefined) return { status: 'new' };
  if (old === oid) return { status: 'up-to-date' };
  const why = async (): Promise<string | undefined> => {
    if (dst.startsWith('refs/tags/')) return 'already exists';
    const here = await git.readObject({ ...repo, oid: old, format: 'deflated' }).catch(missing);
    if (here === undefined) return 'fetch first';
    const ahead = await git.isDescendent({ ...repo, oid, ancestor: old, depth: -1 });
    return ahead ? undefined : 'non-fast-forward';
  };
  const reason = await why();
  if (reason === undefined) return { status: 'fast-forward' };
  return force ? { status: 'forced' } : { status: 'rejected', reason };
}

/** `--follow-tags`: the annotated tags the remote lacks, of the commits that are sent. */
async function tagsOf(
  repo: Repo,
  updates: readonly Update[],
  there: ReadonlyMap<string, string>,
): Promise<Update[]> {
  const found: Update[] = [];
  for (const tag of await git.listTags(repo)) {
    const dst = `refs/tags/${tag}`;
    const oid = await git.resolveRef({ ...repo, ref: dst });
    const { type } = await git.readObject({ ...repo, oid, format: 'content' });
    if (there.has(dst) || type !== 'tag') continue;
    const at = await commitOf(repo, oid);
    if (at === undefined) continue;
    for (const { oid: sent } of updates) {
      const tip = sent && (await commitOf(repo, sent));
      if (!tip) continue;
      if (tip !== at && !(await git.isDescendent({ ...repo, oid: tip, ancestor: at, depth: -1 })))
        continue;
      found.push({ src: dst, dst, oid, force: false });
      break;
    }
  }
  return found;
}

/** The commit an object is or a tag leads to; none for a tree or a file. */
async function commitOf(repo: Repo, oid: string): Promise<string | undefined> {
  const { type, object } = await git.readObject({ ...repo, oid, format: 'parsed' });
  if (type === 'tag') return commitOf(repo, (object as { object: string }).object);
  return type === 'commit' ? oid : undefined;
}

/** The refs of a push in git's order: those the remote has, by name, then the new ones. */
export async function pushRefs(
  repo: Repo,
  input: PushArgs,
  transport: Transport,
): Promise<PushedRef[]> {
  const { url, specs, tags, followTags, force = false, dryRun = false } = input;
  const there = new Map(
    (await transport.lsRemote({ url, forPush: true })).map(({ ref, oid }) => [ref, oid]),
  );
  const updates = new Map<string, Update>();
  for (const spec of specs) {
    const update = await updateOf(repo, spec, there, { force, transport });
    const { dst } = update;
    if (updates.has(dst))
      throw new PushRefusal(`dst ref ${dst} receives from more than one src`, false);
    updates.set(dst, update);
  }
  // What is named beside them stays as named.
  for (const tag of tags ? await git.listTags(repo) : []) {
    const dst = `refs/tags/${tag}`;
    if (!updates.has(dst)) updates.set(dst, await updateOf(repo, dst, there, { force, transport }));
  }
  if (followTags)
    for (const ref of await tagsOf(repo, [...updates.values()], there))
      if (!updates.has(ref.dst)) updates.set(ref.dst, ref);
  const order = [...there.keys()].sort().filter((ref) => updates.has(ref));
  const refs: PushedRef[] = [];
  for (const dst of new Set([...order, ...updates.keys()])) {
    const update = updates.get(dst) as Update;
    const old = there.get(dst);
    const ref = {
      dst,
      ...(await verdict(repo, update, old)),
      ...(update.src === undefined ? {} : { src: update.src, oid: update.oid as string }),
      ...(old === undefined ? {} : { old }),
    };
    try {
      refs.push(
        dryRun || ref.status === 'rejected' ? ref : await send(repo, input, ref, transport),
      );
    } catch (error) {
      throw refs.length === 0 ? error : new PushStopped(refs, error);
    }
  }
  return refs;
}

/** isomorphic-git writes `refs/remotes/<remote>/…` whatever was pushed and wherever to. */
async function send(
  repo: Repo,
  { url, remote, onMessage }: PushArgs,
  ref: PushedRef,
  transport: Transport,
): Promise<PushedRef> {
  const { dst, src, oid, old, status } = ref;
  const branch = dst.startsWith('refs/heads/') ? dst.slice('refs/heads/'.length) : undefined;
  const written = `refs/remotes/${remote ?? 'origin'}/${branch ?? dst}`;
  const tracks = remote !== undefined && branch !== undefined;
  if (status === 'up-to-date') {
    if (tracks) await git.writeRef({ ...repo, ref: written, value: oid as string, force: true });
    return ref;
  }
  const before = tracks
    ? undefined
    : await git.resolveRef({ ...repo, ref: written }).catch(missing);
  if (branch !== undefined && src !== undefined)
    await clearRefDirectory(repo, branch, `refs/remotes/${remote ?? 'origin'}`);
  try {
    await transport.send({
      url,
      remote: remote ?? 'origin',
      ref: src === undefined ? 'HEAD' : src.startsWith('refs/') ? src : (oid as string),
      remoteRef: dst,
      force: true,
      // It reads the refs again: what came in between is not to be written over.
      onPrePush: ({ remoteRef }) => remoteRef.oid === (old ?? '0'.repeat(40)),
      ...(onMessage ? { onMessage } : {}),
      ...(src === undefined ? { delete: true } : {}),
    });
  } catch (error) {
    if (error instanceof git.Errors.UserCanceledError)
      return { ...ref, status: 'rejected', reason: 'fetch first' };
    const reason = refusalOf(error, dst);
    if (reason === undefined) throw error;
    return { ...ref, status: 'remote rejected', reason };
  }
  if (before !== undefined)
    await git.writeRef({ ...repo, ref: written, value: before, force: true });
  // Of a deleted branch it leaves the packed one.
  else if (!tracks || src === undefined) await git.deleteRef({ ...repo, ref: written });
  return ref;
}

function refusalOf(error: unknown, dst: string): string | undefined {
  if (!(error instanceof git.Errors.GitPushError)) return undefined;
  const { refs } = error.data.result as { refs: Record<string, { ok: boolean; error: string }> };
  const said = refs[dst];
  return said?.ok === false ? said.error : undefined;
}
