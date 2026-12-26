import git, { type CommitObject } from 'isomorphic-git';
import type { GitFs } from './fs-adapter.ts';

export interface StoredCommit extends CommitObject {
  /** The headers after the committer, a signature among them, each as its lines are stored. */
  readonly more: readonly string[];
}

const KNOWN = ['tree', 'parent', 'author', 'committer', 'message', 'encoding'];

/** isomorphic-git gives a message without its CRs and with one newline at the end, all read as UTF-8. */
export async function readStoredCommit(
  repo: { fs: GitFs; dir: string; cache?: object },
  id: string,
): Promise<{ oid: string; commit: StoredCommit }> {
  const { oid, commit, payload } = await git.readCommit({ ...repo, oid: id });
  const fields = commit as unknown as Record<string, string>;
  const more = Object.keys(fields)
    .filter((key) => !KNOWN.includes(key))
    .map((key) => `${key} ${(fields[key] as string).replaceAll('\n', '\n ')}`);
  const decoder = decoderOf(fields.encoding);
  if (decoder === undefined) {
    if (!isUtf8(fields.encoding)) more.unshift(`encoding ${fields.encoding}`);
    return { oid, commit: { ...commit, message: messageOf(payload), more } };
  }
  const { object } = await git.readObject({ ...repo, oid, format: 'content' });
  const text = decoder.decode(object as Uint8Array);
  const name = (role: 'author' | 'committer') => ({
    ...commit[role],
    name: new RegExp(`^${role} (.*) <`, 'm').exec(text)?.[1] ?? commit[role].name,
  });
  const [author, committer] = [name('author'), name('committer')];
  return { oid, commit: { ...commit, author, committer, message: messageOf(text), more } };
}

const isUtf8 = (encoding = 'utf-8'): boolean => /^utf-?8$/i.test(encoding);

/** git reads a message up to a NUL. */
const messageOf = (text: string): string =>
  text.slice(text.indexOf('\n\n') + 2).split('\0', 1)[0] as string;

/** None for UTF-8, and for a name nobody knows: git prints those bytes as they are. */
function decoderOf(encoding: string | undefined): TextDecoder | undefined {
  if (isUtf8(encoding)) return undefined;
  try {
    return new TextDecoder(encoding);
  } catch {
    return undefined;
  }
}
