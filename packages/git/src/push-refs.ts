/** `git push`: what each refspec names here and there, and what became of every ref. */
import { NotImplementedError } from '@riftydev/io';
import git from 'isomorphic-git';
import { PushRefusal, PushStopped, isGitNotFound, withoutLogins } from './errors.ts';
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
  /** An object that is there; a tag stays a tag. */
  resolveObject(rev: string): Promise<string>;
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
  const tracking = `refs/remotes/${src}`;
  if (found.length === 0) {
    const oid = await git.resolveRef({ ...repo, ref: tracking }).catch(missing);
    if (oid !== undefined) found.push({ ref: tracking, oid });
  }
  const [local, second] = found;
  if (second !== undefined)
    throw new PushRefusal(`src refspec ${src} matches more than one`, false);
  const oid = local?.oid ?? (await transport.resolveObject(src).catch(missing));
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
    // Of a tag, its commit: the server says whether a branch takes the tag.
    const commit = async (id: string) => (await git.readCommit({ ...repo, oid: id })).oid;
    const [ours, ancestor] = [await commit(oid), await commit(old)];
    const ahead =
      ours === ancestor || (await git.isDescendent({ ...repo, oid: ours, ancestor, depth: -1 }));
    return ahead ? undefined : 'non-fast-forward';
  };
  const reason = await why();
  if (reason === undefined) return { status: 'fast-forward' };
  return force ? { status: 'forced' } : { status: 'rejected', reason };
}

/** The refs of a push in git's order: those the remote has, by name, then the new ones. */
export async function pushRefs(
  repo: Repo,
  input: PushArgs,
  transport: Transport,
): Promise<PushedRef[]> {
  const { url, specs, tags, force = false, dryRun = false } = input;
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
  const order = [...there.keys()].sort().filter((ref) => updates.has(ref));
  const judged: PushedRef[] = [];
  for (const dst of new Set([...order, ...updates.keys()])) {
    const update = updates.get(dst) as Update;
    const old = there.get(dst);
    judged.push({
      dst,
      ...(await verdict(repo, update, old)),
      ...(update.src === undefined ? {} : { src: update.src, oid: update.oid as string }),
      ...(old === undefined ? {} : { old }),
    });
  }
  const transmit = async (ranHook: boolean) => {
    // HTTP resolves moving names again after pre-push, but the report and tracking
    // refs use the original ids. Check all names before the first send.
    const changed = new Map<string, string>();
    if (ranHook) {
      for (const ref of judged) {
        if (!ref.src || ref.status === 'rejected' || ref.status === 'up-to-date') continue;
        const prior = updates.get(ref.dst)!;
        const now = await updateOf(repo, `${ref.src}:${ref.dst}`, there, {
          force: prior.force,
          transport,
        });
        if (now.oid === ref.oid) continue;
        const again = await verdict(repo, now, ref.old);
        if (again.status === 'rejected' || again.status === 'up-to-date') Object.assign(ref, again);
        else changed.set(ref.dst, now.oid!);
      }
    }
    const refs: PushedRef[] = [];
    for (const ref of judged) {
      try {
        refs.push(
          dryRun || ref.status === 'rejected'
            ? ref
            : await send(repo, input, ref, transport, changed.get(ref.dst)),
        );
      } catch (error) {
        throw refs.length === 0 ? error : new PushStopped(refs, error);
      }
    }
    return refs;
  };
  return input.withPrePush ? input.withPrePush(judged, transmit) : transmit(false);
}

/** isomorphic-git writes `refs/remotes/<remote>/…` whatever was pushed and wherever to. */
async function send(
  repo: Repo,
  { url, remote, onMessage }: PushArgs,
  ref: PushedRef,
  transport: Transport,
  changed?: string,
): Promise<PushedRef> {
  const { dst, src, oid, old, status } = ref;
  const branch = dst.startsWith('refs/heads/') ? dst.slice('refs/heads/'.length) : undefined;
  const written = `refs/remotes/${remote ?? 'origin'}/${branch ?? dst}`;
  const tracks = remote !== undefined && branch !== undefined;
  if (branch !== undefined && src !== undefined)
    await clearRefDirectory(repo, branch, `refs/remotes/${remote ?? 'origin'}`).catch((error) => {
      // A branch is in it: the server says whether both can be.
      if ((error as { code?: unknown }).code !== 'ENOTEMPTY') throw error;
    });
  if (status === 'up-to-date') {
    if (tracks) await git.writeRef({ ...repo, ref: written, value: oid as string, force: true });
    return ref;
  }
  const before = tracks
    ? undefined
    : await git.resolveRef({ ...repo, ref: written }).catch(missing);
  try {
    await transport.send({
      url,
      remote: remote ?? 'origin',
      // What was judged: the branch may have moved since.
      ref: changed ?? oid ?? 'HEAD',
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
    return { ...ref, status: 'remote rejected', reason: withoutLogins(reason, [url]) };
  }
  if (changed && tracks) await git.writeRef({ ...repo, ref: written, value: oid!, force: true });
  else if (before !== undefined)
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
