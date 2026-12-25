/** What a fetch tells the server is here already, so that it sends only the rest. */
import git, { type CommitObject, type HttpClient } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { readRefs } from './refs.ts';
import { shallowCommits } from './shallow.ts';

/** Commits told of below the refs: a server that lacks a ref's own commit may have these. */
const BELOW = 256;

/** The commits of `HEAD`, of `other` and of all refs, then the newest ones below them. */
async function commitsHere(fs: GitFs, dir: string, other?: string): Promise<string[]> {
  // One parse of each pack.
  const repo = { fs, dir, cache: {} };
  const shallow = await shallowCommits(repo);
  const seen = new Set<string>();
  const queue: CommitObject[] = [];
  const visit = async (oid: string): Promise<void> => {
    if (seen.has(oid)) return;
    try {
      // Peels a tag.
      const { oid: at, commit } = await git.readCommit({ ...repo, oid });
      if (seen.has(at)) return;
      seen.add(at);
      if (shallow.has(at)) return;
      const older = queue.findIndex((other) => dateOf(other) < dateOf(commit));
      queue.splice(older < 0 ? queue.length : older, 0, commit);
    } catch (error) {
      // Not here, or a ref to a file or a tree: nothing to tell.
      if (!isGitNotFound(error) && !(error instanceof git.Errors.ObjectTypeError)) throw error;
    }
  };
  const head = await git.resolveRef({ ...repo, ref: 'HEAD' }).catch((error: unknown) => {
    if (!isGitNotFound(error)) throw error;
  });
  if (head) await visit(head);
  if (other) await visit(other);
  for (const { oid } of (await readRefs(repo)).values()) await visit(oid);
  const most = seen.size + BELOW;
  for (let at = queue.shift(); at && seen.size < most; at = queue.shift())
    for (const parent of at.parent) await visit(parent);
  return [...seen];
}

const dateOf = ({ committer }: CommitObject): number => committer.timestamp;

const DONE = '0009done\n';

/** isomorphic-git asked for one branch names one ref of its own choice, and never what is below. */
export function tellsWhatIsHere(
  http: HttpClient,
  fs: GitFs,
  dir: string,
  other?: string,
): HttpClient {
  return {
    async request({ body, ...request }) {
      if (body === undefined || !request.url.endsWith('/git-upload-pack'))
        return http.request({ ...request, ...(body && { body }) });
      let text = '';
      const decoder = new TextDecoder();
      for await (const chunk of body) text += decoder.decode(chunk, { stream: true });
      if (!text.endsWith(DONE)) throw new Error('git fetch: a request without its end');
      const lines = (await commitsHere(fs, dir, other)).map((oid) => `0032have ${oid}\n`);
      const whole = `${text.slice(0, -DONE.length)}${lines.join('')}${DONE}`;
      // An array, as isomorphic-git itself gives it, whatever the type says: its plugin counts on it.
      const array: Iterable<Uint8Array> = [new TextEncoder().encode(whole)];
      return http.request({ ...request, body: array as unknown as typeof body });
    },
  };
}
