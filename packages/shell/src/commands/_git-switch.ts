/**
 * `git switch` — branch-only switching over the {@link makeGit} facade, byte-exact
 * to real git 2.50.1 (see packages/git/fixtures/switch-*). REUSES the checkout
 * engine (`g.checkout({op:'switch'})`) + its typed-error renderer; the ONLY render
 * difference is detached HEAD: `switch --detach` prints the HEAD-line ONLY, no
 * advisory block (unlike `checkout <sha>`). NO pathspec forms — `switch` is
 * branch-only in git. Output streams as checkout's.
 */
import { StartPointError, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { commitExists, renderCheckoutOrFatal, renderSwitch } from './_git-checkout.ts';
import { commandFileSystem, lstatOrNull } from './_shared.ts';

/**
 * The facade returned by {@link makeGit}. Its named interface (`Git`) is not on
 * the package's public surface, so we derive it from the factory's return type.
 */
type Git = ReturnType<typeof makeGit>;

/**
 * Parsed `git switch`: switch to an existing branch, create+switch (`-c`), or
 * detach onto a commit (`--detach`). Ceiling args (the bare `-` previous-branch)
 * throw during parse (loud {@link NotImplementedError}).
 */
type SwitchPlan =
  | { kind: 'branch'; ref: string }
  | { kind: 'create'; name: string; reset: boolean; startPoint?: string }
  | { kind: 'detach'; commit: string | undefined };

/**
 * Parse `args` (args[0]==='switch'). `-c`/`-C <new> [<start>]` → create; `--detach
 * [<commit>]` (or `-d`) → detach; bare `-` (previous branch) → loud-throw (no
 * reflog). A lone positional → switch to that branch (commit-vs-branch is
 * resolved at dispatch, since it needs the repo).
 */
function parseSwitch(args: string[]): SwitchPlan {
  const rest = args.slice(1);
  let createName: string | undefined;
  let reset = false;
  let detach = false;
  const positionals: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const t = rest[i] as string;
    if (t === '-c' || t === '--create' || t === '-C' || t === '--force-create') {
      const force = t === '-C' || t === '--force-create';
      if (createName !== undefined && reset !== force) {
        throw new Error("options '-c', '-C', and '--orphan' cannot be used together");
      }
      createName = rest[++i];
      reset = force;
      if (createName === undefined) {
        throw new NotImplementedError(`git.switch.${reset ? 'C' : 'c'}-missing-name`);
      }
      continue;
    }
    if (t === '-d' || t === '--detach') {
      detach = true;
      continue;
    }
    if (t === '-') {
      // Previous-branch (`@{-1}`) needs the reflog rifty has no analog for → loud.
      throw new NotImplementedError('git.switch.previous', 'no reflog (previous-branch)');
    }
    if (t.startsWith('-')) throw new NotImplementedError(`git.switch.${t.replace(/^-+/, '')}`);
    positionals.push(t);
  }

  if (createName !== undefined) {
    if (detach) throw new Error("'--detach' cannot be used with '-b/-B/--orphan'");
    if (positionals.length > 1) throw new NotImplementedError('git.switch.args');
    return { kind: 'create', name: createName, reset, startPoint: positionals[0] };
  }
  if (detach) {
    if (positionals.length > 1) throw new NotImplementedError('git.switch.args');
    return { kind: 'detach', commit: positionals[0] };
  }
  if (positionals.length > 1) throw new NotImplementedError('git.switch.args');
  const ref = positionals[0];
  if (ref === undefined) throw new NotImplementedError('git.switch.no-target');
  return { kind: 'branch', ref };
}

/**
 * `git switch` — branch-only switch / create / detach over the facade. REUSES the
 * checkout engine; the detached render omits the advisory (switch style). Typed
 * git user-errors map via {@link renderCheckoutError}. A non-`--detach` arg that
 * is a commit (not a branch) is real git's `fatal: a branch is expected, got
 * commit '<arg>'` (exit 128).
 */
export async function doSwitch(
  g: Git,
  args: string[],
  ctx: CommandContext,
  root: string,
): Promise<number> {
  let plan: SwitchPlan;
  try {
    plan = parseSwitch(args);
  } catch (e) {
    return renderCheckoutOrFatal(e, ctx);
  }

  try {
    const checkout: Git['checkout'] = async (input) => {
      const state = await g.pendingOperation('switch');
      const fs = commandFileSystem(ctx);
      const has = (name: string) => lstatOrNull(fs, joinPath(root, '.git', name));
      const stop = (verb: string, action: string) => {
        throw new Error(
          `cannot switch branch while ${action}\nConsider "git ${verb} --quit" or "git worktree add".`,
        );
      };
      if (state) stop(state.kind, state.kind === 'merge' ? 'merging' : 'cherry-picking');
      if (has('REVERT_HEAD')) stop('revert', 'reverting');
      if (has('rebase-apply')?.isDirectory && has('rebase-apply/applying'))
        throw new Error(
          'cannot switch branch in the middle of an am session\nConsider "git am --quit" or "git worktree add".',
        );
      if (has('rebase-merge')?.isDirectory || has('rebase-apply')?.isDirectory)
        stop('rebase', 'rebasing');
      if (has('BISECT_LOG'))
        ctx.stderr.write('warning: you are switching branch while bisecting\n');
      return g.checkout(input);
    };
    if (plan.kind === 'create') {
      const res = await checkout({
        op: 'switch',
        ref: plan.name,
        create: plan.reset ? 'reset' : true,
        ...(plan.startPoint !== undefined ? { startPoint: plan.startPoint } : {}),
        cwd: ctx.cwd,
      });
      if (res.op === 'switch') {
        // Without a start point `switch` lists no local changes; `checkout -B` does.
        const kept = plan.startPoint === undefined ? [] : res.kept;
        renderSwitch({ ...res, kept }, plan.name, ctx, 'switch');
      }
      return 0;
    }

    if (plan.kind === 'detach') {
      const commit = plan.commit ?? 'HEAD';
      if (!(await commitExists(g, commit))) return renderInvalidReference(commit, ctx);
      const res = await checkout({
        op: 'switch',
        ref: commit,
        detach: true,
        cwd: ctx.cwd,
      });
      if (res.op === 'switch') {
        const kept = plan.commit === undefined ? [] : res.kept;
        renderSwitch({ ...res, kept }, commit, ctx, 'switch');
      }
      return 0;
    }

    // `git switch <arg>`: must be a BRANCH. A bare commit (resolvable ref that is
    // NOT a branch) is real git's `fatal: a branch is expected, got commit`; a
    // name that is neither a branch nor any ref is `fatal: invalid reference`.
    const branches = await g.listBranches();
    if (!branches.includes(plan.ref)) {
      const isRef = await commitExists(g, plan.ref);
      if (isRef) {
        ctx.stderr.write(`fatal: a branch is expected, got commit '${plan.ref}'\n`);
        return 128;
      }
      const startPoint = await g.guessRemoteBranch(plan.ref);
      if (startPoint !== undefined) {
        const res = await checkout({
          op: 'switch',
          ref: plan.ref,
          create: true,
          startPoint,
          cwd: ctx.cwd,
        });
        if (res.op === 'switch') renderSwitch(res, plan.ref, ctx, 'switch');
        return 0;
      }
      // Neither a branch nor a ref → git's `fatal: invalid reference: <arg>`
      // (exit 128), never a leaked iso-git plumbing error.
      return renderInvalidReference(plan.ref, ctx);
    }
    const res = await checkout({ op: 'switch', ref: plan.ref, cwd: ctx.cwd });
    if (res.op === 'switch') renderSwitch(res, plan.ref, ctx, 'switch');
    return 0;
  } catch (e) {
    if (e instanceof StartPointError) return renderInvalidReference(e.start, ctx);
    return renderCheckoutOrFatal(e, ctx);
  }
}

function renderInvalidReference(ref: string, ctx: CommandContext): number {
  ctx.stderr.write(`fatal: invalid reference: ${ref}\n`);
  return 128;
}
