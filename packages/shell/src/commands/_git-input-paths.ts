import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { GitUsageError } from './_git-options.ts';
import { readAllStdin } from './_shared.ts';

/** Read once before mutation planning. Replanning after a wait uses the very same paths. */
export async function inputPaths(args: string[], ctx: CommandContext): Promise<string[]> {
  const verb = args[0];
  if (verb !== 'add' && verb !== 'restore') return args;
  const end = args.indexOf('--');
  const options = args.slice(1, end < 0 ? undefined : end);
  const from = '--pathspec-from-file=-';
  const nul = '--pathspec-file-nul';
  if (!options.includes(from)) {
    if (options.includes(nul) && !options.some((o) => o.startsWith('--pathspec-from-file')))
      throw new GitUsageError(
        "the option '--pathspec-file-nul' requires '--pathspec-from-file'",
        128,
      );
    return args;
  }
  if (!options.includes(nul)) throw new NotImplementedError(`git.${verb}.pathspec-from-file.lines`);
  const flags = options.filter((o) => o !== from && o !== nul);
  if ((end >= 0 && end + 1 < args.length) || flags.some((o) => !o.startsWith('-') || o === '-'))
    throw new GitUsageError(
      "'--pathspec-from-file' and pathspec arguments cannot be used together",
      128,
    );
  for (const flag of flags) {
    if (
      verb === 'add'
        ? /^(--(all|force|update)|-[Afu]+)$/.test(flag)
        : flag === '-W' ||
          flag === '--worktree' ||
          flag === '--staged' ||
          flag === '-S' ||
          flag.startsWith('--source=')
    )
      continue;
    throw new NotImplementedError(
      `git.${verb}.pathspec-from-file.${flag.split('=')[0]?.replace(/^-+/, '')}`,
    );
  }
  const bytes = await readAllStdin(ctx);
  let input: string;
  try {
    input = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new NotImplementedError(`git.${verb}.pathspec-from-file.encoding`);
  }
  const paths = input.split('\0');
  if (paths.at(-1) === '') paths.pop();
  if (paths.includes(''))
    throw new GitUsageError(
      'empty string is not a valid pathspec. please use . instead if you meant to match all paths',
      128,
    );
  if (!paths.length && verb === 'restore')
    throw new GitUsageError('you must specify path(s) to restore', 128);
  return [verb, ...flags, '--', ...paths];
}
