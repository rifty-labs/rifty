import {
  CorruptMergeHead,
  EMPTY_COMMIT_MESSAGE_ERROR,
  type FileStat,
  type GitIdentity,
  IndexPublicationError,
  type SupportedStatusEntry,
  UnmergedIndexError,
  abbrevOf,
  cleanIdent,
  commitRefusal,
  isGitStatusMatrixCode,
  madeBut,
  type makeGit,
  pathspecMatch,
  requireSupportedStatusEntries,
} from '@riftydev/git';
import type { Vfs } from '@riftydev/vfs';
import { VfsError, isAbsolute, joinPath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { type PathspecMapper, renderCheckoutError } from './_git-checkout.ts';
import { type CommitIndex, commitIndex } from './_git-commit-index.ts';
import { type CommitSteps, commitTurns, watchHead } from './_git-commit-turn.ts';
import { storageFailureOr } from './_git-errors.ts';
import { commitHooks, warnSkippedHooks } from './_git-hooks.ts';
import { authorFrom, committerFrom, formatDate } from './_git-identity.ts';
import { isEmptyMessage, tidy } from './_git-message.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';
import { assertOnlyNamed, isPattern } from './_git-pathspec.ts';
import { quotePath, quotesHigh } from './_git-quote.ts';
import { changedLine } from './_git-stat.ts';
import { commandFileSystem, lstatOrNull, readAllStdin, strerror } from './_shared.ts';
import type { EnvPrograms } from './env.ts';

type Git = ReturnType<typeof makeGit>;

const COMMIT: VerbOptions = {
  verb: 'commit',
  usage:
    'usage: git commit [-a | --interactive | --patch] [-s] [-v] [-u[<mode>]] [--amend]\n' +
    '                  [--dry-run] [(-c | -C | --squash) <commit> | --fixup [(amend|reword):]<commit>]\n' +
    '                  [-F <file> | -m <msg>] [--reset-author] [--allow-empty]\n' +
    '                  [--allow-empty-message] [--no-verify] [-e] [--author=<author>]\n' +
    '                  [--date=<date>] [--cleanup=<mode>] [--[no-]status]\n' +
    '                  [-i | -o] [--pathspec-from-file=<file> [--pathspec-file-nul]]\n' +
    '                  [(--trailer <token>[(=|:)<value>])...] [-S[<keyid>]]\n' +
    '                  [--] [<pathspec>...]\n',
  names: {
    quiet: 'q',
    verbose: 'v',
    file: 'F=',
    author: '=',
    date: '=',
    message: 'm=',
    'reedit-message': 'c=',
    'reuse-message': 'C=',
    fixup: '=',
    squash: '=',
    'reset-author': '',
    trailer: '=',
    signoff: 's',
    template: 't=',
    edit: 'e',
    cleanup: '=',
    status: '',
    'gpg-sign': 'S?',
    all: 'a',
    include: 'i',
    interactive: '',
    patch: 'p',
    unified: 'U=',
    'inter-hunk-context': '=',
    only: 'o',
    'no-verify': 'n',
    verify: '',
    'dry-run': '',
    short: '',
    branch: '',
    'ahead-behind': '',
    porcelain: '',
    long: '',
    null: 'z',
    amend: '',
    'no-post-rewrite': '',
    'post-rewrite': '',
    'allow-empty': '',
    'allow-empty-message': '',
    'untracked-files': 'u?',
    'pathspec-from-file': '=',
    'pathspec-file-nul': '',
  },
};

const SWITCHES = [
  'quiet',
  'all',
  'include',
  'only',
  'edit',
  'amend',
  'allow-empty',
  'verify',
] as const;
type Switch = (typeof SWITCHES)[number];
const isSwitch = (name: string): name is Switch => (SWITCHES as readonly string[]).includes(name);

export interface CommitPlan {
  readonly on: Readonly<Partial<Record<Switch, boolean>>>;
  readonly messages: readonly string[];
  readonly continuing?: boolean;
  readonly file?: string;
  readonly author?: string;
  readonly operands: readonly string[];
}

export function parseCommit(args: readonly string[]): CommitPlan {
  const { options, operands } = parseOptions(COMMIT, args.slice(1));
  const on: Partial<Record<Switch, boolean>> = {};
  let messages: string[] = [];
  const values: { file?: string; author?: string } = {};
  for (const { name, value } of options) {
    const bare = name.replace(/^no-/, '');
    if (isSwitch(bare)) on[bare] = bare === name;
    else if (name === 'message') messages.push(value ?? '');
    else if (name === 'no-message') messages = [];
    else if (name === 'file' || name === 'author') values[name] = value ?? '';
    // Nothing is signed here.
    else if (name !== 'no-gpg-sign') throw lacking(COMMIT, name);
  }
  if (on.edit) throw lacking(COMMIT, 'edit');
  const clash = (a: string, b: string): Error =>
    new GitUsageError(`options '${a}' and '${b}' cannot be used together`, 128);
  if (on.include && on.only) throw clash('-i/--include', '-o/--only');
  if (on.include && on.all) throw clash('-i/--include', '-a/--all');
  if (on.only && on.all) throw clash('-o/--only', '-a/--all');
  if (operands.length > 0 && on.all)
    throw new GitUsageError(`paths '${operands[0]} ...' with -a does not make sense`, 128);
  if (operands.length === 0 && (on.include || (on.only && !on.amend && !on['allow-empty'])))
    throw new GitUsageError('No paths with --include/--only does not make sense.', 128);
  if (values.file !== undefined && messages.length > 0) throw clash('-m', '-F');
  return { on, messages, operands, ...values };
}

/** git keeps other encodings and says so. */
function utf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(bytes);
  } catch {
    throw lacking(COMMIT, 'encoding');
  }
}

async function messageFrom(plan: CommitPlan, ctx: CommandContext): Promise<string | undefined> {
  const { file, messages } = plan;
  if (file === undefined) return messages.length > 0 ? tidy(messages.join('\n\n')) : undefined;
  if (file === '-') return tidy(utf8(await readAllStdin(ctx)));
  const path = isAbsolute(file) ? file : joinPath(ctx.cwd, file);
  let bytes: Uint8Array;
  try {
    bytes = commandFileSystem(ctx).readFileBytesSync(path);
  } catch (error) {
    if (!(error instanceof VfsError)) throw error;
    throw new GitUsageError(`could not read log file '${file}': ${strerror(error)}`, 128);
  }
  return tidy(utf8(bytes));
}

/** What the commit takes from the worktree, and the status git would then show. */
function selection(
  entries: readonly SupportedStatusEntry[],
  { on, operands }: CommitPlan,
  specs: readonly string[],
) {
  // Under `-i` a path is one of the index, else HEAD's count too.
  const known = ({ status }: SupportedStatusEntry): boolean =>
    status[2] !== '0' || (!on.include && !on.all && status[0] === '1');
  // `a/` is no file `a`.
  const isDirectory = (i: number): boolean => /\/\.?$/.test(operands[i] ?? '');
  const matches = ({ filepath }: SupportedStatusEntry, spec: string, i: number): boolean =>
    pathspecMatch(filepath, spec) && !(filepath === spec && isDirectory(i));
  const missing = operands.filter(
    (_, i) => !entries.some((entry) => known(entry) && matches(entry, specs[i] ?? '', i)),
  );
  const named = (entry: SupportedStatusEntry): boolean =>
    known(entry) && (on.all || specs.some((spec, i) => matches(entry, spec, i)));
  const only = !on.include && !on.all && (on.only || specs.length > 0);
  const after = entries.flatMap((entry): SupportedStatusEntry[] => {
    const [head = '0', worktree = '0', stage = '0'] = entry.status;
    const code = `${head}${worktree}${named(entry) ? worktree : only ? head : stage}`;
    return isGitStatusMatrixCode(code) ? [{ ...entry, status: code }] : [];
  });
  const taken = entries.filter(named).map((entry) => {
    const by = specs.filter((spec, i) => matches(entry, spec, i) && !isDirectory(i));
    return { ...entry, by: by.reduce((a, b) => (b.length > a.length ? b : a), '') };
  });
  return { missing, taken, only, after };
}

function statLines(stats: readonly FileStat[], name: (path: string) => string): string[] {
  if (stats.length === 0) return [];
  const modes = stats.flatMap(({ filepath, oldMode, newMode }) => {
    if (oldMode === newMode) return [];
    if (oldMode === undefined) return [`create mode ${newMode} ${name(filepath)}`];
    if (newMode === undefined) return [`delete mode ${oldMode} ${name(filepath)}`];
    return [`mode change ${oldMode} => ${newMode} ${name(filepath)}`];
  });
  return [changedLine(stats), ...modes.map((line) => ` ${line}\n`)];
}

const who = ({ name, email }: GitIdentity): string => `${name} <${email}>`;

async function summary(g: Git, oid: string, amend: boolean, high: boolean): Promise<string> {
  const [commit] = await g.log({ ref: oid, depth: 1 });
  if (commit === undefined) throw new Error(`git commit: ${oid} is not there`);
  const { message, author, committer, parents } = commit;
  const branch = (await g.currentBranch()) ?? 'detached HEAD';
  const root = parents.length === 0 && !amend ? ' (root-commit)' : '';
  const subject = message.split('\n\n', 1)[0]?.trimEnd().replaceAll('\n', ' ');
  return [
    `[${branch}${root} ${(await g.shortIds())(oid)}] ${subject}\n`,
    ...(who(author) === who(committer) ? [] : [` Author: ${who(author)}\n`]),
    ...(amend ? [` Date: ${formatDate(author)}\n`] : []),
    ...(parents.length > 1
      ? []
      : statLines(await g.changedFiles(parents[0], oid), (path) => quotePath(path, high))),
  ].join('');
}

const UNMERGED =
  'error: Committing is not possible because you have unmerged files.\n' +
  "hint: Fix them up in the work tree, and then use 'git add/rm <file>'\n" +
  'hint: as appropriate to mark resolution and make a commit.\n' +
  'fatal: Exiting because of an unresolved conflict.\n';
const NOTHING_LEFT =
  'You asked to amend the most recent commit, but doing so would make\n' +
  'it empty. You can repeat your command with --allow-empty, or you can\n' +
  'remove the commit entirely with "git reset HEAD^".\n';

async function* commit(
  g: Git,
  plan: CommitPlan,
  ctx: CommandContext,
  root: string,
  mapPathspec: PathspecMapper,
  index: CommitIndex,
  programs?: EnvPrograms,
): CommitSteps {
  await index.admit();
  const { on, operands } = plan;
  const amend = on.amend ?? false;
  const pending = await g.pendingOperation('commit');
  if (plan.continuing && pending?.kind !== 'merge')
    throw new GitUsageError('There is no merge in progress (MERGE_HEAD missing).', 128);
  if (pending && amend)
    throw new GitUsageError(`You are in the middle of a ${pending.kind} -- cannot amend.`, 128);
  if (pending && operands.length && !on.include)
    throw new GitUsageError(`cannot do a partial commit during a ${pending.kind}.`, 128);
  const prior = amend ? (await g.log({ depth: 1 }).catch(storageFailureOr([])))[0] : undefined;
  if (amend && prior === undefined) throw new GitUsageError('You have nothing to amend.', 128);
  const specs = operands.map((operand) => {
    if (isPattern(operand)) throw lacking(COMMIT, 'pathspec');
    return mapPathspec(operand);
  });
  await assertOnlyNamed(g, 'commit', operands, mapPathspec, { disk: true });
  const [, name = '', email] = /^([^<]*)<([^>]*)>/.exec(plan.author ?? '') ?? [];
  const named =
    email === undefined ? undefined : { name: name.replace(/^[ \t]+|[ \t]+$/g, ''), email };
  // Else git looks through the history for one like it.
  if (plan.author !== undefined && named === undefined) throw lacking(COMMIT, 'author');
  const author = prior
    ? { ...prior.author, ...(named ? cleanIdent(named) : {}) }
    : await authorFrom(g, ctx.env, named);
  const committer = await committerFrom(g, ctx.env);

  const read = async () => selection(requireSupportedStatusEntries(await g.status()), plan, specs);
  const chosen = on.all || on.only || specs.length > 0 ? await read() : undefined;
  if (chosen && chosen.missing.length > 0) {
    for (const spec of chosen.missing)
      ctx.stderr.write(`error: pathspec '${spec}' did not match any file(s) known to git\n`);
    return on.include ? 128 : 1;
  }
  const high = await quotesHigh(g);
  const cleanup = await g.getConfig('commit.cleanup');
  // Without an editor `scissors` does as much as the default.
  if (cleanup !== undefined && !['default', 'whitespace', 'scissors'].includes(cleanup))
    throw lacking(COMMIT, 'cleanup');
  const merging = pending?.kind === 'merge' && !plan.messages.length && plan.file === undefined;
  const editMerge = merging && on.edit !== false;
  let comment = '#';
  if (editMerge) {
    if (cleanup && cleanup !== 'default') throw lacking(COMMIT, 'cleanup');
    if (ctx.env.GIT_EDITOR && !['true', ':'].includes(ctx.env.GIT_EDITOR))
      throw lacking(COMMIT, 'editor');
    const char = await g.getConfig('core.commentChar', '');
    const prefix = await g.getConfig('core.commentString', '');
    comment = prefix ?? char ?? '#';
    if (!comment || comment === 'auto' || (char !== undefined && char !== comment))
      throw lacking(COMMIT, 'commentChar');
  }
  // Before anything is written: the summary shortens the new name by it.
  abbrevOf(await g.getConfig('core.abbrev'));
  const encoding = await g.getConfig('i18n.commitEncoding');
  if (encoding !== undefined && !/^utf-?8$/i.test(encoding)) throw lacking(COMMIT, 'encoding');
  const { hook, has } = await commitHooks(g, root, ctx, author, programs);
  const headStands = await watchHead(g);
  const verify = on.verify !== false;
  const pre = verify && hook('pre-commit');
  let next = await g.nextCommit({
    forHook: !!chosen && (!!pre || has('prepare-commit-msg') || (verify && has('commit-msg'))),
    take: (chosen?.taken ?? []).map(({ by, filepath, status: [, worktree, stage] }) => ({
      filepath,
      by,
      there: worktree !== '0',
      changed: worktree !== stage,
    })),
    only: chosen?.only ?? false,
    amend,
  });
  await index.start(next);
  let empty = next.empty;
  let priorStatus = chosen ?? (pre && empty ? await read() : undefined);
  if (pre) {
    if (!(yield () => pre(index.file))) return 1;
    index.check();
    if (!(await headStands(on['allow-empty'] || amend ? undefined : next.tree))) {
      empty = true;
      priorStatus = undefined; // of the HEAD before the hook's commit
    }
  }

  const given = await messageFrom(plan, ctx);
  const kept = prior ? tidy(prior.message) : on.edit === false ? '' : undefined;
  const fs = commandFileSystem(ctx);
  let message = given ?? kept;
  if (merging) {
    const file = joinPath(root, '.git/MERGE_MSG');
    const stat = lstatOrNull(fs, file);
    if (stat?.isSymbolicLink) throw lacking(COMMIT, 'message-symlink');
    message = stat ? tidy(utf8(fs.readFileBytesSync(file))) : '';
  }
  if (empty && !on['allow-empty']) {
    if (amend) ctx.stderr.write(NOTHING_LEFT);
    const { after } = priorStatus ?? (await read());
    const left = { status: async () => after, resolveRef: g.resolveRef };
    const why = (await commitRefusal(left)) ?? 'nothing to commit, working tree clean';
    ctx.stdout.write(`${amend ? 'No changes' : why}\n`);
    return 1;
  }
  if (message === undefined) {
    ctx.stderr.write('git: commit requires -m <message>\n');
    return 1;
  }
  // The emptiness check saw the original index. Only pre-commit can change the tree.
  if (pre) {
    const staged = await index.staged(g, amend);
    next = { ...next, tree: staged.tree };
  }
  const msg = '.git/COMMIT_EDITMSG';
  const path = joinPath(root, msg);
  const prepare = hook(
    'prepare-commit-msg',
    msg,
    ...(given !== undefined ? ['message'] : merging ? ['merge'] : amend ? ['commit', 'HEAD'] : []),
  );
  if (!lstatOrNull(fs, path)?.isSymbolicLink)
    fs.writeFileSync(path, new TextEncoder().encode(message ? `${message}\n` : ''));
  else if (!chosen || prepare || (verify && has('commit-msg')))
    throw lacking(COMMIT, 'message-symlink');
  if (prepare) {
    if (!(yield () => prepare(index.file))) return 1;
    index.check();
    await headStands();
  }
  const check = verify && hook('commit-msg', msg);
  if (check) {
    if (!(yield () => check(index.file))) return 1;
    index.check();
    await headStands();
  }
  if (prepare || check) message = tidy(utf8(fs.readFileBytesSync(path)));
  if (editMerge)
    message = tidy(
      message
        .split('\n')
        .filter((line) => !line.startsWith(comment))
        .join('\n'),
    );
  if (isEmptyMessage(message)) {
    ctx.stderr.write(`${EMPTY_COMMIT_MESSAGE_ERROR}\n`);
    return 1;
  }
  if (message.includes('\0')) {
    ctx.stderr.write('error: a NUL byte in commit log message not allowed.\n');
    throw new GitUsageError('failed to write commit object', 128);
  }
  ctx.signal?.throwIfAborted();
  const oid = await g.makeCommit(index.result(next, chosen?.only ?? false), {
    message,
    author,
    committer,
  });
  return async () => {
    try {
      await hook('post-commit')?.();
      await warnSkippedHooks(amend ? 'amend' : 'commit', g, root, ctx);
      if (!on.quiet) ctx.stdout.write(await summary(g, oid, amend, high));
      return 0;
    } catch (error) {
      throw madeBut(oid, error);
    }
  };
}

export async function doCommit(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
  root: string,
  mapPathspec: PathspecMapper,
  vfs: Vfs,
  programs?: EnvPrograms,
): Promise<number> {
  const index = commitIndex(ctx, root);
  try {
    const plan =
      args[0] === 'merge' ? { ...parseCommit(['commit']), continuing: true } : parseCommit(args);
    const steps = commit(g, plan, ctx, root, mapPathspec, index, programs);
    return await commitTurns(steps, ctx, root, vfs, index);
  } catch (error) {
    if (error instanceof IndexPublicationError || error instanceof CorruptMergeHead)
      return renderCheckoutError(new GitUsageError(error.message, 128), ctx);
    if (!(error instanceof UnmergedIndexError)) return renderCheckoutError(error, ctx);
    ctx.stdout.write(error.files.map((path) => `U\t${path}\n`).join(''));
    ctx.stderr.write(UNMERGED);
    return 128;
  } finally {
    await index.close(false);
  }
}
