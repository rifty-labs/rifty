import { BranchNameError, type makeGit } from '@riftydev/git';
import type { Vfs } from '@riftydev/vfs';
import { isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { initAt } from './_git-gitfile.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';

const INIT: VerbOptions = {
  verb: 'init',
  usage:
    'usage: git init [-q | --quiet] [--bare] [--template=<template-directory>]\n' +
    '                [--separate-git-dir <git-dir>] [--object-format=<format>]\n' +
    '                [--ref-format=<format>]\n' +
    '                [-b <branch-name> | --initial-branch=<branch-name>]\n' +
    '                [--shared[=<permissions>]] [<directory>]\n',
  names: {
    template: '=',
    bare: '',
    shared: '?',
    quiet: 'q',
    'separate-git-dir': '=',
    'initial-branch': 'b=',
    'object-format': '=',
    'ref-format': '=',
  },
};

export interface InitPlan {
  readonly dir: string;
  readonly quiet: boolean;
  readonly branch?: string;
}

export function parseInit(args: readonly string[], cwd: string): InitPlan {
  const { options, operands } = parseOptions(INIT, args.slice(1));
  const [operand = '.'] = operands;
  if (operands.length > 1) throw new GitUsageError(INIT.usage);
  if (operand === '') throw new GitUsageError('cannot mkdir : No such file or directory', 128);
  let quiet = false;
  let branch: string | undefined;
  for (const { name, value } of options) {
    if (name === 'quiet' || name === 'no-quiet') quiet = name === 'quiet';
    else if (name === 'initial-branch') branch = value;
    // rifty puts no template in: an empty one asks for just that.
    else if (name !== 'template' || value !== '') throw lacking(INIT, name);
  }
  const dir = normalizePath(isAbsolute(operand) ? operand : joinPath(cwd, operand));
  return { dir, quiet, ...(branch === undefined ? {} : { branch }) };
}

export async function doInit(
  { dir, quiet, branch }: InitPlan,
  g: ReturnType<typeof makeGit>,
  vfs: Vfs,
  ctx: CommandContext,
): Promise<number> {
  const { fresh, gitdir } = await initAt(vfs, dir, async () => {
    // Read beside `-b` too: a config git cannot read stops it.
    const fallback = await g.getConfig('init.defaultBranch');
    return g.init(branch ?? fallback);
  }).catch((error: unknown) => {
    if (!(error instanceof BranchNameError)) throw error;
    const what =
      branch === undefined
        ? `branch name: init.defaultBranch = ${error.branch}`
        : `initial branch name: '${error.branch}'`;
    throw new GitUsageError(`invalid ${what}`, 128);
  });
  if (!fresh && branch !== undefined)
    ctx.stderr.write(`warning: re-init: ignored --initial-branch=${branch}\n`);
  const did = fresh ? 'Initialized empty' : 'Reinitialized existing';
  if (!quiet) ctx.stdout.write(`${did} Git repository in ${gitdir}/\n`);
  return 0;
}
