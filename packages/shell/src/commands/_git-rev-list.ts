/** `git rev-list`: the commits of `A`, `^A` and `A..B`, with `-n`, `--grep` and `--count`. Any other option is refused by name. */
import { NotCommitError, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { renderCheckoutOrFatal } from './_git-checkout.ts';
import { throwIfStorageFailure } from './_git-errors.ts';
import { integer } from './_git-log.ts';
import { GitUsageError } from './_git-options.ts';
import { splitRevisions } from './_git-revision.ts';
import { PatternError, type RegexNode, parsePattern } from './_posix-regex.ts';
import { lineMatcher } from './_regex-match.ts';

type Git = ReturnType<typeof makeGit>;

const USAGE = `usage: git rev-list [<options>] <commit>... [--] [<path>...]

  limiting output:
    --max-count=<n>
    --max-age=<epoch>
    --min-age=<epoch>
    --sparse
    --no-merges
    --min-parents=<n>
    --no-min-parents
    --max-parents=<n>
    --no-max-parents
    --remove-empty
    --all
    --branches
    --tags
    --remotes
    --stdin
    --exclude-hidden=[fetch|receive|uploadpack]
    --quiet
  ordering output:
    --topo-order
    --date-order
    --reverse
  formatting output:
    --parents
    --children
    --objects | --objects-edge
    --disk-usage[=human]
    --unpacked
    --header | --pretty
    --[no-]object-names
    --abbrev=<n> | --no-abbrev
    --abbrev-commit
    --left-right
    --count
    -z
  special purpose:
    --bisect
    --bisect-vars
    --bisect-all
`;

interface Plan {
  words: string[];
  greps: string[];
  /** Below zero: all. */
  most: number;
  count: boolean;
  dashed: boolean;
  files: string[];
}

function parse(args: readonly string[]): Plan {
  const plan: Plan = { words: [], greps: [], most: -1, count: false, dashed: false, files: [] };
  const rest = [...args];
  let ended = false;
  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (arg === '--') {
      plan.dashed = true;
      plan.files = rest;
      break;
    }
    if (ended || !arg.startsWith('-') || arg === '-') {
      plan.words.push(arg);
      continue;
    }
    const [, name = '', attached] = /^--([^=]*)(?:=(.*))?$/s.exec(arg) ?? [];
    const value = (): string => {
      const given = attached ?? rest.shift();
      if (given === undefined) throw new GitUsageError(`Option '--${name}' requires a value`, 128);
      return given;
    };
    if (arg === '--end-of-options') ended = true;
    else if (arg === '--count') plan.count = true;
    else if (name === 'max-count') plan.most = integer(value());
    else if (name === 'grep') plan.greps.push(value());
    else if (/^-\d+$/.test(arg)) plan.most = integer(arg.slice(1));
    else if (arg.startsWith('-n')) {
      const given = arg.slice(2) || rest.shift();
      if (given === undefined) throw new GitUsageError('error: -n requires an argument', 128);
      plan.most = integer(given);
    } else
      throw new NotImplementedError(`git.rev-list.${arg.replace(/^-+/, '').replace(/=.*/s, '')}`);
  }
  return plan;
}

/** A `--grep`: basic, as `rev-list` reads no `grep.*` setting. */
function patternOf(source: string): RegexNode {
  try {
    return parsePattern(source, false, false).node;
  } catch (error) {
    if (!(error instanceof PatternError)) throw error;
    throw new NotImplementedError('git.rev-list.grep.invalid', source);
  }
}

/** A full id of no object; a tree or a blob, which rifty does not list. */
async function checkSides(g: Git, word: string): Promise<void> {
  const sides = word.replace(/^\^/, '').split('..');
  for (const side of sides) {
    const known = await g.resolveObjectRevision(side || 'HEAD').then(
      () => true,
      (error: unknown) => {
        if (error instanceof NotImplementedError) throw error;
        throwIfStorageFailure(error);
        return error instanceof NotCommitError;
      },
    );
    if (!known && /^[0-9a-f]{40}$/i.test(side))
      throw new GitUsageError(
        sides.length > 1 ? `Invalid revision range ${word}` : `bad object ${side}`,
        128,
      );
    if (!known) continue;
    // Any other failure the walk names as git does.
    await g.resolveRevision(side || 'HEAD').catch((error: unknown) => {
      throwIfStorageFailure(error);
      if (error instanceof NotCommitError)
        throw new NotImplementedError('git.rev-list.non-commit', word);
    });
  }
}

export async function doRevList(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
): Promise<number> {
  try {
    const plan = parse(args.slice(1));
    if (plan.words.length === 0) throw new GitUsageError(USAGE);
    for (const word of plan.words) {
      if (word.includes('...'))
        throw new NotImplementedError('git.rev-list.symmetric-difference', word);
      await checkSides(g, word);
    }
    const { revisions, files } = await splitRevisions(g, plan.words, plan.dashed, ctx);
    if (files.length > 0 || plan.files.length > 0)
      throw new NotImplementedError('git.rev-list.path');
    const filtered = plan.greps.length > 0;
    const all = await g.log({
      ref: revisions,
      ...(plan.most < 0 || filtered ? {} : { depth: plan.most }),
    });
    let listed = all;
    if (filtered) {
      const matcher = lineMatcher(plan.greps.map(patternOf));
      // git greps the commit from the blank line under its headers on.
      const matches = (message: string): boolean =>
        ['', ...message.replace(/\n$/, '').split('\n')].some((line) => matcher.test(line));
      listed = all.filter((entry) => matches(entry.message));
      if (plan.most >= 0) listed = listed.slice(0, plan.most);
    }
    ctx.stdout.write(
      plan.count ? `${listed.length}\n` : listed.map(({ oid }) => `${oid}\n`).join(''),
    );
    return 0;
  } catch (error) {
    return renderCheckoutOrFatal(error, ctx);
  }
}
