/** git's reading of words that may be revisions or files. */
import { NotCommitError, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { throwIfStorageFailure } from './_git-errors.ts';
import { GitUsageError } from './_git-options.ts';
import { hasGlobMeta } from './_glob.ts';
import { commandFileSystem, present, resolve } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;

const HINT =
  "Use '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'";
const unknown = (word: string, first: boolean): GitUsageError =>
  new GitUsageError(
    first
      ? `ambiguous argument '${word}': unknown revision or path not in the working tree.\n${HINT}`
      : `${word}: no such path in the working tree.\nUse 'git <command> -- <path>...' to specify paths that do not exist locally.`,
    128,
  );

/** `main`, `^main`, `a..b`, `a...b`. */
async function isRevision(g: Git, word: string): Promise<boolean> {
  const [, left, right] = /^(.*?)\.{2,3}(.*)$/.exec(word) ?? [];
  // Only dots: the directory above.
  if (left === '' && right === '') return false;
  const sides = left === undefined ? [word.replace(/^\^/, '')] : [left || 'HEAD', right || 'HEAD'];
  for (const side of sides) {
    const known = await g.resolveObjectRevision(side).then(
      () => true,
      (error: unknown) => {
        if (error instanceof NotImplementedError) throw error;
        throwIfStorageFailure(error);
        // A tag on a file or a tree.
        return error instanceof NotCommitError;
      },
    );
    if (!known) return false;
  }
  return true;
}

/** The two commits `git diff a..b` compares; of `a...b` the first is where the two parted. `dashed`: it is no file. */
export async function rangeOf(
  g: Git,
  dashed: boolean,
  word = '',
): Promise<[string, string] | undefined> {
  const [, left = '', dots, right = ''] = /^(.*?)(\.{2,3})(.*)$/.exec(word) ?? [];
  if (dots === undefined) return undefined;
  if (!(await isRevision(g, word))) {
    if (dashed) throw new GitUsageError(`bad revision '${word}'`, 128);
    return undefined;
  }
  const [one, two] = [left || 'HEAD', right || 'HEAD'];
  return [dots === '...' ? await g.mergeBase(one, two) : one, two];
}

/** Revisions first, then files; `dashed`: a `--` came after `words`, and they are no files. */
export async function splitRevisions(
  g: Git,
  words: readonly string[],
  dashed: boolean,
  ctx: CommandContext,
): Promise<{ revisions: string[]; files: string[] }> {
  // A pattern counts as a file, whether or not one matches.
  const isFile = (word: string): boolean =>
    word.startsWith(':') || hasGlobMeta(word) || exists(word);
  const exists = (word: string): boolean =>
    word !== '' && present(commandFileSystem(ctx), resolve(ctx.cwd, word));
  const revisions: string[] = [];
  for (const [i, word] of words.entries()) {
    if (await isRevision(g, word)) {
      if (!dashed && exists(word))
        throw new GitUsageError(
          `ambiguous argument '${word}': both revision and filename\n${HINT}`,
          128,
        );
      revisions.push(word);
      continue;
    }
    if (dashed || word.startsWith('^')) throw new GitUsageError(`bad revision '${word}'`, 128);
    const files = words.slice(i);
    // `:/text` finds a commit by its message.
    if (word.startsWith(':/')) throw new NotImplementedError('git.revspec.message', word);
    for (const [n, file] of files.entries()) if (!isFile(file)) throw unknown(file, n === 0);
    return { revisions, files };
  }
  return { revisions, files: [] };
}
