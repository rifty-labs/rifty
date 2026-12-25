/** git's reading of words that may be revisions or files. */
import { NotCommitError, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { throwIfStorageFailure } from './_git-errors.ts';
import { GitUsageError } from './_git-options.ts';
import { commandFileSystem, present, resolve } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;

const HINT =
  "Use '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'";
const unknown = (word: string): GitUsageError =>
  new GitUsageError(
    `ambiguous argument '${word}': unknown revision or path not in the working tree.\n${HINT}`,
    128,
  );

/** `main`, `^main`, `a..b`, `a...b`. */
async function isRevision(g: Git, word: string): Promise<boolean> {
  const [, left, right] = /^(.*?)\.{2,3}(.*)$/.exec(word) ?? [];
  // Only dots: the directory above.
  if (left === '' && right === '') return false;
  const sides = left === undefined ? [word.replace(/^\^/, '')] : [left || 'HEAD', right || 'HEAD'];
  for (const side of sides) {
    const known = await g.resolveRevision(side).then(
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

/** Revisions first, then files; `dashed`: a `--` came after `words`, and they are no files. */
export async function splitRevisions(
  g: Git,
  words: readonly string[],
  dashed: boolean,
  ctx: CommandContext,
): Promise<{ revisions: string[]; files: string[] }> {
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
    for (const file of files) if (!exists(file)) throw unknown(file);
    return { revisions, files };
  }
  return { revisions, files: [] };
}
