/**
 * `git checkout` — branch-switch + file-restore over the {@link makeGit} facade,
 * byte-exact to real git 2.50.1. Split out of `git.ts` (the package's `_`-prefixed
 * helper-module convention) since checkout is the largest sub-feature. Messages go to
 * stderr; carried-over changes and tracking to stdout. Ceiling flags/globs throw loud (exit 128);
 * typed git user-errors map to git's exact stderr (caught here, never reaching the
 * shell's generic handler).
 */
import {
  BranchExistsError,
  BranchNameError,
  BrokenBranchError,
  CallerDirectoryError,
  CheckoutConflictError,
  type CheckoutResult,
  DateFormatError,
  FileOrRemoteBranchError,
  IdentError,
  NoCommitCheckedOutError,
  NotCommitError,
  PathspecError,
  RemoteBranchAmbiguityError,
  StartPointError,
  UnmergedIndexError,
  UnmergedPathsError,
  configBoolean,
  type makeGit,
  pathspecMatch,
  requireSupportedStatusEntries,
} from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { throwIfStorageFailure } from './_git-errors.ts';
import { GitUsageError } from './_git-options.ts';
import { assertNoPattern, assertOnlyNamed } from './_git-pathspec.ts';

/**
 * The facade returned by {@link makeGit}. Its named interface (`Git`) is not on
 * the package's public surface, so we derive it from the factory's return type
 * (public API only — no deep import of package internals).
 */
type Git = ReturnType<typeof makeGit>;
/** From a pathspec as typed to one from the root of the repository; `/` at its end stays. */
export type PathspecMapper = (pathspec: string) => string;

export const identityPathspec: PathspecMapper = (pathspec) => pathspec;

export function makeRepoPathspecMapper(root: string, cwd: string): PathspecMapper {
  const repoRoot = normalizePath(root);
  const repoCwd = normalizePath(cwd);
  return (pathspec: string): string => {
    if (pathspec === '') throw new EmptyPathspecError();
    const absolute =
      pathspec === '.'
        ? repoCwd
        : isAbsolute(pathspec)
          ? normalizePath(pathspec)
          : normalizePath(joinPath(repoCwd, pathspec));
    if (absolute === repoRoot) return '.';
    // `a/`, `a/.` and `.` name a directory, never the file that has its name.
    const end = /(^|\/)\.{0,2}$/.test(pathspec) ? '/' : '';
    if (repoRoot === '/') return absolute.slice(1) + end;
    if (absolute.startsWith(`${repoRoot}/`)) return absolute.slice(repoRoot.length + 1) + end;
    throw new OutsideRepoPathspecError(pathspec, repoRoot);
  };
}

/**
 * Static middle of git's detached-HEAD advisory (verbatim from real git 2.50.1,
 * see packages/git/fixtures/checkout-detached.err). The two `git switch ...`
 * lines are git's own words — reproduced verbatim for fidelity to git's text
 * even though rifty's `switch` builtin is itself unimplemented.
 */
const DETACHED_ADVISORY_BODY = `You are in 'detached HEAD' state. You can look around, make experimental
changes and commit them, and you can discard any commits you make in this
state without impacting any branches by switching back to a branch.

If you want to create a new branch to retain commits you create, you may
do so (now or later) by using -c with the switch command. Example:

  git switch -c <new-branch-name>

Or undo this operation with:

  git switch -

Turn off this advice by setting config variable advice.detachedHead to false`;

/**
 * Detached-HEAD render style. `checkout` prints the full advisory block
 * (`Note: switching to '<arg>'.` + body + HEAD-line); `switch --detach` prints
 * ONLY the `HEAD is now at <oid> <subject>` line (no advisory) — verbatim real
 * git 2.50.1 (see packages/git/fixtures/{checkout,switch}-detached.err).
 */
export type DetachedStyle = 'checkout' | 'switch';

/** A cwd-relative/absolute pathspec normalized outside the governing repo root. */
export class OutsideRepoPathspecError extends Error {
  constructor(
    readonly pathspec: string,
    readonly root: string,
  ) {
    super(`${pathspec}: '${pathspec}' is outside repository at '${root}'`);
    this.name = 'OutsideRepoPathspecError';
  }
}

/** An empty pathspec `''`: git refuses it so it never matches the whole worktree. */
export class EmptyPathspecError extends Error {
  constructor() {
    super(
      'empty string is not a valid pathspec. please use . instead if you meant to match all paths',
    );
    this.name = 'EmptyPathspecError';
  }
}

/** A rev-like token had a valid base ref but did not resolve as a revision. */
export class RevisionArgumentError extends Error {
  constructor(readonly rev: string) {
    super(`ambiguous argument '${rev}': unknown revision or path not in the working tree`);
    this.name = 'RevisionArgumentError';
  }
}

/** git's words round the paths of one refusal (`setup_unpack_trees_porcelain`). */
const REFUSALS: Record<CheckoutConflictError['refusals'][number]['why'], [string, string]> = {
  staged: [
    'Your local changes to the following files would be overwritten by checkout:',
    'Please commit your changes or stash them before you switch branches.',
  ],
  changed: [
    'Your local changes to the following files would be overwritten by checkout:',
    'Please commit your changes or stash them before you switch branches.',
  ],
  directory: ['Updating the following directories would lose untracked files in them:', ''],
  cwd: ['Refusing to remove the current working directory:', ''],
  'untracked-overwritten': [
    'The following untracked working tree files would be overwritten by checkout:',
    'Please move or remove them before you switch branches.',
  ],
  'untracked-removed': [
    'The following untracked working tree files would be removed by checkout:',
    'Please move or remove them before you switch branches.',
  ],
};

export function renderRefusals(
  { refusals }: CheckoutConflictError,
  ctx: CommandContext,
  by: 'checkout' | 'merge' = 'checkout',
): void {
  const say = (text: string): string =>
    by === 'merge' ? text.replace(/checkout:$/, 'merge:').replace('switch branches', by) : text;
  for (const { why, files } of refusals) {
    const [lead, advice] = REFUSALS[why].map(say);
    ctx.stderr.write(`error: ${lead}\n${files.map((f) => `\t${f}\n`).join('')}${advice}\n`);
  }
  ctx.stderr.write('Aborting\n');
}

/**
 * Render a `switch`-result as real git does: carried-over changes and tracking to stdout, every
 * other message to stderr. `arg` is the verbatim ref the user
 * typed, needed for the detached advisory's `Note: switching to '<ARG>'.` line.
 * `detachedStyle` picks the detached text: `checkout` = full advisory,
 * `switch` = HEAD-line only.
 */
export function renderSwitch(
  res: Extract<CheckoutResult, { op: 'switch' }>,
  arg: string,
  ctx: CommandContext,
  detachedStyle: DetachedStyle = 'checkout',
): void {
  for (const { change, path } of res.kept) ctx.stdout.write(`${change}\t${path}\n`);
  if (res.upstream !== undefined) {
    ctx.stdout.write(`branch '${res.target}' set up to track '${res.upstream}'.\n`);
  }
  // `git checkout HEAD` goes nowhere and says so by silence.
  if (arg === 'HEAD' && detachedStyle === 'checkout') return;
  if (res.left) renderLeft(res.left, ctx);
  if (res.detached) {
    const headLine = `HEAD is now at ${res.oid?.slice(0, 7)} ${res.headSubject}\n`;
    if (detachedStyle === 'switch' || res.left || res.previousRef === res.oid) {
      // Asked for with `--detach`, or detached already: no advisory block.
      ctx.stderr.write(headLine);
      return;
    }
    ctx.stderr.write(`Note: switching to '${arg}'.\n\n${DETACHED_ADVISORY_BODY}\n\n${headLine}`);
    return;
  }
  // Facade contract: a non-detached switch always has a `target` (the detached
  // branch returned above). A missing one is a broken invariant — surface it
  // loudly rather than render `Switched to branch ''`.
  if (res.target === undefined) {
    throw new Error('git checkout: non-detached switch result missing target branch');
  }
  const target = res.target;
  if (res.created) {
    ctx.stderr.write(`Switched to a new branch '${target}'\n`);
  } else if (res.reset) {
    const verb = res.alreadyOn ? 'Reset' : 'Switched to and reset';
    ctx.stderr.write(`${verb} branch '${target}'\n`);
  } else if (res.alreadyOn) {
    ctx.stderr.write(`Already on '${target}'\n`);
  } else {
    ctx.stderr.write(`Switched to branch '${target}'\n`);
  }
}

/** HEAD was detached and moved on: commits nothing else names are listed, as many as git lists. */
function renderLeft(
  { oid, subject, behind }: NonNullable<Extract<CheckoutResult, { op: 'switch' }>['left']>,
  ctx: CommandContext,
): void {
  if (behind.length === 0) {
    ctx.stderr.write(`Previous HEAD position was ${oid.slice(0, 7)} ${subject}\n`);
    return;
  }
  const one = behind.length === 1;
  // "1 more" would take the line of the commit itself.
  const listed = behind.length > 5 ? behind.slice(0, 4) : behind;
  const lines = listed.map((commit) => `  ${commit.oid.slice(0, 7)} ${commit.subject}\n`);
  if (behind.length > 5) lines.push(` ... and ${behind.length - 4} more.\n`);
  ctx.stderr.write(
    `Warning: you are leaving ${behind.length} commit${one ? '' : 's'} behind, not connected to
any of your branches:

${lines.join('')}
If you want to keep ${one ? 'it' : 'them'} by creating a new branch, this may be a good time
to do so with:

 git branch <new-branch-name> ${oid.slice(0, 7)}

`,
  );
}

/** git 2.56.1's words; 2.53 names neither the remotes nor the branch. */
const ambiguousRemoteHint = ({ branch, remotes }: RemoteBranchAmbiguityError): string =>
  `hint: Branch name '${branch}' appears in multiple remotes:
${remotes.map((remote) => `hint:   ${remote}\n`).join('')}hint: If you meant to check out a remote tracking branch on <remote>,
hint: you can do so by fully qualifying the name with the --track option:
hint:
hint:     git checkout --track <remote>/${branch}
hint:
hint: If you'd like to always have checkouts of an ambiguous name prefer
hint: one remote, e.g. the 'origin' remote, consider setting
hint: checkout.defaultRemote=origin in your config.
`;

/**
 * Map a typed checkout error to git's exact stderr + exit code. Caught INSIDE
 * {@link doCheckout} so it never reaches the shell's generic handler. Returns
 * the exit code; rethrows anything unrecognized (a real bug, not a git error).
 */
export function renderCheckoutError(e: unknown, ctx: CommandContext): number {
  if (e instanceof CheckoutConflictError) {
    renderRefusals(e, ctx);
    return 1;
  }
  if (e instanceof UnmergedIndexError) {
    for (const file of e.files) ctx.stdout.write(`${file}: needs merge\n`);
    ctx.stderr.write(`error: ${e.message}\n`);
    return 1;
  }
  if (e instanceof UnmergedPathsError) {
    for (const path of e.paths) ctx.stderr.write(`error: path '${path}' is unmerged\n`);
    return 1;
  }
  if (e instanceof RemoteBranchAmbiguityError) {
    ctx.stderr.write(`${ambiguousRemoteHint(e)}fatal: ${e.message}\n`);
    return 128;
  }
  if (e instanceof FileOrRemoteBranchError) {
    const advice = 'Please use -- (and optionally --no-guess) to disambiguate';
    ctx.stderr.write(`fatal: ${e.message}\n${advice}\n`);
    return 128;
  }
  if (e instanceof CallerDirectoryError) {
    ctx.stderr.write(`error: ${e.message}\n`);
    return 128;
  }
  if (e instanceof StartPointError) {
    ctx.stderr.write(`fatal: ${e.message}\n`);
    return 128;
  }
  if (e instanceof BranchNameError) {
    ctx.stderr.write(
      `fatal: ${e.message}\nhint: See 'git help check-ref-format'\nhint: Disable this message with "git config set advice.refSyntax false"\n`,
    );
    return 128;
  }
  if (e instanceof PathspecError) {
    ctx.stderr.write(`error: pathspec '${e.pathspec}' did not match any file(s) known to git\n`);
    return 1;
  }
  if (e instanceof OutsideRepoPathspecError) {
    ctx.stderr.write(
      `fatal: ${e.pathspec}: '${e.pathspec}' is outside repository at '${e.root}'\n`,
    );
    return 128;
  }
  if (e instanceof GitUsageError) {
    const { message, exitCode } = e;
    const lead =
      message.startsWith('error: ') ||
      (exitCode !== 128 && /^(usage|fatal|unknown option): |^no dir/.test(message))
        ? ''
        : exitCode === 128
          ? 'fatal: '
          : 'error: ';
    ctx.stderr.write(`${lead}${message}${message.endsWith('\n') ? '' : '\n'}`);
    return exitCode;
  }
  if (
    e instanceof EmptyPathspecError ||
    e instanceof DateFormatError ||
    e instanceof IdentError ||
    e instanceof BrokenBranchError
  ) {
    ctx.stderr.write(`fatal: ${e.message}\n`);
    return 128;
  }
  if (e instanceof NoCommitCheckedOutError) {
    ctx.stderr.write(
      `error: ${e.message}\nerror: unable to index file '${e.filepath}'\nfatal: updating files failed\n`,
    );
    return 128;
  }
  if (e instanceof RevisionArgumentError) {
    ctx.stderr.write(
      `fatal: ambiguous argument '${e.rev}': unknown revision or path not in the working tree.\n`,
    );
    return 128;
  }
  if (e instanceof BranchExistsError) {
    ctx.stderr.write(`fatal: a branch named '${e.branch}' already exists\n`);
    return 128;
  }
  if (e instanceof NotImplementedError) {
    ctx.stderr.write(`${e.message}\n`);
    return 128;
  }
  throw e; // not a git user-error — a real bug, surface it.
}

export function renderCheckoutOrFatal(e: unknown, ctx: CommandContext): number {
  try {
    return renderCheckoutError(e, ctx);
  } catch (fatal) {
    throwIfStorageFailure(fatal);
    ctx.stderr.write(`fatal: ${fatal instanceof Error ? fatal.message : String(fatal)}\n`);
    return 128;
  }
}

export function renderRevisionAndPathAmbiguity(arg: string, ctx: CommandContext): number {
  ctx.stderr.write(`fatal: ambiguous argument '${arg}': both revision and filename\n`);
  ctx.stderr.write("Use '--' to separate paths from revisions, like this:\n");
  ctx.stderr.write("'git <command> [<revision>...] -- [<file>...]'\n");
  return 128;
}

/**
 * Parsed `git checkout` invocation: a `-b` create, a `--`-delimited restore, or
 * raw positionals to disambiguate (ref vs path). Ceiling flags are rejected
 * during parse (loud {@link NotImplementedError}), never silently ignored.
 */
type CheckoutPlan =
  | { kind: 'create'; name: string; reset: boolean; startPoint?: string; force: boolean }
  | { kind: 'detach'; commit: string; force: boolean }
  | { kind: 'restore-explicit'; pathspecs: string[]; source?: string }
  /** `<ref> --`: a branch or commit, never a path. */
  | { kind: 'ref'; ref: string; force: boolean }
  | { kind: 'positional'; positionals: string[]; force: boolean };

/** Read-only checkout resolution shared by mutation planning and execution. */
export type PreparedCheckoutPlan =
  | {
      readonly kind: 'switch';
      readonly ref: string;
      readonly force: boolean;
      readonly create: boolean | 'reset';
      readonly detach?: true;
      readonly startPoint?: string;
    }
  | { readonly kind: 'restore'; readonly pathspecs: readonly string[]; readonly source?: string }
  | { readonly kind: 'noop' }
  | { readonly kind: 'ambiguity'; readonly arg: string };

/** Reflog marker remains a hard ceiling (no reflog); `~`/`^` are parsed in @riftydev/git. */
export const REVSPEC_MARKER = /[~^]|@\{/;

function revisionSyntaxBase(rev: string): string | undefined {
  const idx = rev.search(/[~^]/);
  if (idx === -1) return undefined;
  const base = rev.slice(0, idx);
  return base.length === 0 ? undefined : base;
}

async function hasResolvableRevisionBase(g: Git, rev: string): Promise<boolean> {
  const base = revisionSyntaxBase(rev);
  if (base === undefined) return false;
  try {
    await g.resolveRevision(base);
    return true;
  } catch (e) {
    if (e instanceof NotImplementedError) return true;
    throwIfStorageFailure(e);
    return false;
  }
}

export async function revisionExists(g: Git, rev: string): Promise<boolean> {
  try {
    await g.resolveRevision(rev);
    return true;
  } catch (e) {
    if (e instanceof NotImplementedError) throw e;
    throwIfStorageFailure(e);
    if (await hasResolvableRevisionBase(g, rev)) throw new RevisionArgumentError(rev);
    return false;
  }
}

/** The same for checkout and switch: a name that leads to a tree or a file refuses. */
export async function commitExists(g: Git, rev: string): Promise<boolean> {
  if (await revisionExists(g, rev)) return true;
  await g.resolveRevision(rev).catch((cause: unknown) => {
    if (!(cause instanceof NotCommitError)) return;
    throw new Error(`Cannot switch branch to a non-commit '${rev}'`, { cause });
  });
  return false;
}

/**
 * Ceiling flags rejected during parse → `NotImplementedError('git.checkout.<slug>')`
 * (loud exit 128, never silently ignored). `-p`/`--patch` share one slug, as do
 * `-m`/`--merge` and `-t`/`--track`; the bare `-` (previous-branch) is its own.
 */
const CEILING_FLAGS = new Map<string, string>([
  ['--orphan', 'orphan'],
  ['-p', 'patch'],
  ['--patch', 'patch'],
  ['-m', 'merge'],
  ['--merge', 'merge'],
  ['--ours', 'ours'],
  ['--theirs', 'theirs'],
  ['-t', 'track'],
  ['--track', 'track'],
  ['-', 'previous'],
]);

/**
 * Parse `args` (args[0]==='checkout'). Throws {@link NotImplementedError} for any
 * ceiling flag/arg so the gap is loud (exit 128). `--` splits tree-ish source
 * (before, ≤1) from pathspecs (after). `-b`/`-B <name> [<start>]` → create.
 */
export function parseCheckout(args: string[]): CheckoutPlan {
  const rest = args.slice(1);
  const dashDash = rest.indexOf('--');
  const flagTokens = dashDash === -1 ? rest : rest.slice(0, dashDash);
  const afterDashDash = dashDash === -1 ? [] : rest.slice(dashDash + 1);

  let force = false;
  let detach = false;
  let reset = false;
  let createName: string | undefined;
  let startPoint: string | undefined;
  const positionals: string[] = [];

  for (let i = 0; i < flagTokens.length; i++) {
    const t = flagTokens[i] as string;
    if (t === '-b' || t === '-B') {
      if (createName !== undefined && reset !== (t === '-B')) {
        throw new Error("options '-b', '-B', and '--orphan' cannot be used together");
      }
      createName = flagTokens[++i];
      reset = t === '-B';
      if (createName === undefined) {
        throw new NotImplementedError(`git.checkout.${t.slice(1)}-missing-name`);
      }
      continue;
    }
    if (t === '-d' || t === '--detach') {
      detach = true;
      continue;
    }
    if (t === '-f' || t === '--force') {
      force = true;
      continue;
    }
    // Ceiling flags + the bare `-` (previous-branch) arg → loud throw.
    const slug = CEILING_FLAGS.get(t);
    if (slug !== undefined) throw new NotImplementedError(`git.checkout.${slug}`);
    if (t.startsWith('-')) throw new NotImplementedError(`git.checkout.${t.replace(/^-+/, '')}`);
    positionals.push(t);
  }

  // Reflog expressions need a reflog rifty does not keep. Parent arithmetic is
  // implemented by @riftydev/git's resolveRevision, so only `@{...}` stays loud.
  const refTokens = createName !== undefined ? positionals.slice(0, 1) : positionals;
  for (const t of refTokens) {
    if (t.includes('@{')) {
      throw new NotImplementedError(
        'git.checkout.revspec',
        'reflog revspecs (@{-1}, HEAD@{1}) are not supported',
      );
    }
  }

  // Neither form takes paths.
  const path = afterDashDash[0] ?? positionals[1];
  if (detach) {
    if (createName !== undefined) {
      throw new Error("'--detach' cannot be used with '-b/-B/--orphan'");
    }
    if (path !== undefined) {
      throw new Error(`git checkout: --detach does not take a path argument '${path}'`);
    }
    return { kind: 'detach', commit: positionals[0] ?? 'HEAD', force };
  }
  if (createName !== undefined) {
    if (afterDashDash.includes('') || positionals[0] === '') throw new EmptyPathspecError();
    if (positionals.length > 1) throw new NotImplementedError('git.checkout.args');
    startPoint = positionals[0];
    if (path !== undefined) {
      if (startPoint === undefined) throw new StartPointError(path, createName);
      throw new Error(`Cannot update paths and switch to branch '${createName}' at the same time.`);
    }
    return { kind: 'create', name: createName, reset, startPoint, force };
  }
  if (positionals.length + afterDashDash.length > 0 && dashDash !== -1) {
    if (positionals.length > 1) throw new NotImplementedError('git.checkout.args');
    for (const p of afterDashDash) {
      assertNoPattern(p, 'checkout');
    }
    if (afterDashDash.length === 0 && positionals[0] !== undefined) {
      return { kind: 'ref', ref: positionals[0], force };
    }
    return {
      kind: 'restore-explicit',
      pathspecs: afterDashDash,
      source: positionals[0],
    };
  }
  return { kind: 'positional', positionals, force };
}

/**
 * Resolve checkout's ref-vs-path meaning without mutating. The returned plan is
 * the single semantic input used after the mutation guard admits the command.
 */
export async function prepareCheckout(
  g: Git,
  args: string[],
  mapPathspec: PathspecMapper = identityPathspec,
): Promise<PreparedCheckoutPlan> {
  const plan = parseCheckout(args);
  const onlyNamed = (paths: readonly string[], source?: string): Promise<void> =>
    assertOnlyNamed(g, 'checkout', paths, mapPathspec, {
      revisions: source === undefined ? [] : [source],
    });
  if (plan.kind === 'create') {
    return {
      kind: 'switch',
      ref: plan.name,
      force: plan.force,
      create: plan.reset ? 'reset' : true,
      ...(plan.startPoint !== undefined ? { startPoint: plan.startPoint } : {}),
    };
  }
  if (plan.kind === 'detach') {
    if (!(await commitExists(g, plan.commit))) {
      throw new Error(`git checkout: --detach does not take a path argument '${plan.commit}'`);
    }
    return { kind: 'switch', ref: plan.commit, force: plan.force, create: false, detach: true };
  }
  if (plan.kind === 'restore-explicit') {
    const { pathspecs, source } = plan;
    await onlyNamed(pathspecs, source);
    return pathspecs.length === 0
      ? { kind: 'noop' }
      : {
          kind: 'restore',
          pathspecs: pathspecs.map(mapPathspec),
          ...(source !== undefined ? { source } : {}),
        };
  }

  const remoteBranch = async (
    name: string,
    file?: string,
  ): Promise<PreparedCheckoutPlan | undefined> => {
    const startPoint = await g.guessRemoteBranch(name, file);
    if (startPoint === undefined) return undefined;
    return { kind: 'switch', ref: name, force: plan.force, create: true, startPoint };
  };
  if (plan.kind === 'ref') {
    const known = await commitExists(g, plan.ref).catch((error: unknown) => {
      if (error instanceof RevisionArgumentError) return false;
      throw error;
    });
    if (known) {
      return { kind: 'switch', ref: plan.ref, force: plan.force, create: false };
    }
    const guessed = await remoteBranch(plan.ref);
    if (guessed) return guessed;
    throw new Error(`invalid reference: ${plan.ref}`);
  }

  const { positionals, force } = plan;
  if (positionals.length === 0) {
    // On an unborn branch there is nothing to check out.
    return force || (await commitExists(g, 'HEAD'))
      ? { kind: 'switch', ref: 'HEAD', force, create: false }
      : { kind: 'noop' };
  }
  if (positionals.length === 1) {
    const arg = positionals[0] as string;
    if (await commitExists(g, arg)) {
      return { kind: 'switch', ref: arg, force, create: false };
    }
    const pathspec = mapPathspec(arg);
    const guessed = /[*?[]/.test(arg) ? undefined : await remoteBranch(arg, pathspec);
    if (guessed) return guessed;
    await onlyNamed([arg]);
    const tracked = await g.listFiles();
    // `s/` may be a submodule; the restore knows, and refuses a file.
    if (tracked.some((path) => pathspecMatch(`${path}/`, pathspec))) {
      return { kind: 'restore', pathspecs: [pathspec] };
    }
    assertNoPattern(arg, 'checkout');
    throw new PathspecError(arg);
  }

  const first = positionals[0] as string;
  for (const typed of positionals.slice(1)) assertNoPattern(typed, 'checkout');
  const restSpecs = positionals.slice(1).map(mapPathspec);
  if (await commitExists(g, first)) {
    const firstPathspec = mapPathspec(first);
    if (
      requireSupportedStatusEntries(await g.status()).some((entry) =>
        pathspecMatch(entry.filepath, firstPathspec),
      )
    ) {
      return { kind: 'ambiguity', arg: first };
    }
    await onlyNamed(positionals.slice(1), first);
    return { kind: 'restore', pathspecs: restSpecs, source: first };
  }
  assertNoPattern(first, 'checkout');
  await onlyNamed(positionals);
  return { kind: 'restore', pathspecs: positionals.map(mapPathspec) };
}

/**
 * `git checkout` — branch-switch + file-restore over the {@link makeGit} facade,
 * byte-exact to real git 2.50.1. Streams: {@link renderSwitch}.
 * Ceiling flags/globs throw loud (exit 128); typed git user-errors map to git's
 * exact stderr (caught here, never reaching the generic handler).
 */
export async function doCheckout(
  g: Git,
  args: string[],
  ctx: CommandContext,
  mapPathspec: PathspecMapper = identityPathspec,
  prepared?: PreparedCheckoutPlan,
): Promise<number> {
  let plan: PreparedCheckoutPlan;
  try {
    plan = prepared ?? (await prepareCheckout(g, args, mapPathspec));
  } catch (e) {
    return renderCheckoutOrFatal(e, ctx);
  }

  try {
    if (plan.kind === 'switch') {
      const res = await g.checkout({
        op: 'switch',
        ref: plan.ref,
        create: plan.create,
        ...(plan.startPoint !== undefined ? { startPoint: plan.startPoint } : {}),
        ...(plan.detach ? { detach: true } : {}),
        force: plan.force,
        cwd: ctx.cwd,
      });
      const advice = configBoolean((await g.getConfig('advice.detachedHead', 'true')) ?? 'true');
      // `--detach` asked for it: no advice.
      const silent = plan.detach || (advice === false && plan.ref !== 'HEAD');
      if (res.op === 'switch') renderSwitch(res, plan.ref, ctx, silent ? 'switch' : 'checkout');
      if (res.op === 'switch' && res.cancelled)
        ctx.stderr.write(`warning: cancelling a ${res.cancelled} in progress\n`);
      return 0;
    }

    if (plan.kind === 'noop') return 0;

    if (plan.kind === 'ambiguity') return renderRevisionAndPathAmbiguity(plan.arg, ctx);

    if (plan.kind === 'restore') {
      await g.checkout({
        op: 'restore',
        pathspecs: [...plan.pathspecs],
        ...(plan.source !== undefined ? { source: plan.source } : {}),
      });
      return 0; // restore is silent
    }
    throw new Error('git checkout: unhandled prepared plan');
  } catch (e) {
    return renderCheckoutOrFatal(e, ctx);
  }
}
