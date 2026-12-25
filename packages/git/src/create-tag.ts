import { NotImplementedError } from '@riftydev/io';
import git, { type FsClient } from 'isomorphic-git';
import { TagRefusal, isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { assertTagName, blockedBy, clearRefDirectory } from './switch-ref.ts';
import type { TagInput } from './types.ts';

interface TagRepo {
  readonly fs: FsClient;
  readonly gitdirFs: GitFs;
  readonly dir: string;
  resolveObjectRevision(rev: string): Promise<string>;
}

/** Refused with git's words before the first write. */
export async function createTag(
  { fs, gitdirFs, dir, resolveObjectRevision }: TagRepo,
  input: TagInput,
): Promise<{ nested: boolean }> {
  const { name, object: rev = 'HEAD' } = input;
  const object = await resolveObjectRevision(rev).catch((error: unknown) => {
    if (error instanceof NotImplementedError) throw error;
    throw new TagRefusal(`Failed to resolve '${rev}' as a valid ref.`);
  });
  assertTagName(name);
  const ref = `refs/tags/${name}`;
  const tags = await git.listTags({ fs, dir });
  if (!input.force && tags.includes(name)) throw new TagRefusal(`tag '${name}' already exists`);
  const found = await git
    .readObject({ fs, dir, oid: object, format: 'content' })
    .catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
      throw new TagRefusal(
        input.annotated
          ? 'bad object type.'
          : `cannot update ref '${ref}': trying to write ref '${ref}' with nonexistent object ${object}`,
      );
    });
  const blocked = blockedBy(name, tags, 'refs/tags');
  if (blocked !== undefined) throw new TagRefusal(blocked);
  await clearRefDirectory({ fs: gitdirFs, dir }, name, 'refs/tags');
  if (input.annotated) {
    if (input.message === undefined) {
      throw new NotImplementedError('git.tag.editor', 'annotated tag message requires editor');
    }
    await git.annotatedTag({
      fs,
      dir,
      ref,
      message: input.message,
      object,
      ...(input.tagger ? { tagger: input.tagger } : {}),
      ...(input.force ? { force: true } : {}),
    });
    return { nested: found.type === 'tag' };
  }
  await git.tag({
    fs,
    dir,
    ref,
    object,
    ...(input.force ? { force: true } : {}),
  });
  return { nested: false };
}
