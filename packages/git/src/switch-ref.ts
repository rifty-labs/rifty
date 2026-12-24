/**
 * `git checkout` / `git switch` of a branch or commit: names are checked, then the files move
 * ({@link switchTree}), then the refs. A refusal leaves files, index and refs as they were.
 */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import {
  BranchExistsError,
  BranchNameError,
  FileOrRemoteBranchError,
  RemoteBranchAmbiguityError,
  StartPointError,
  isGitNotFound,
} from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { commitsLeftBehind } from './left-behind.ts';
import { statusMatrix } from './status.ts';
import { gitdirOf, switchTree } from './switch-tree.ts';
import type { CheckoutInput, CheckoutResult } from './types.ts';

type SwitchInput = Extract<CheckoutInput, { op: 'switch' }>;
type SwitchResult = Extract<CheckoutResult, { op: 'switch' }>;

export interface SwitchRepo {
  readonly fs: GitFs;
  /** A fresh view for one status walk. */
  statusFs(): GitFs;
  readonly dir: string;
  resolveRevision(rev: string): Promise<string>;
  /** The host's word on every path of the two commits, before anything is written. */
  preflight(refs: string[]): Promise<void>;
}

const orAbsent = (error: unknown): undefined => {
  if (isGitNotFound(error)) return undefined;
  throw error;
};

/** `git check-ref-format --branch`. */
function isBranchName(name: string): boolean {
  const control = [...name].some((char) => char <= ' ' || char === '\x7f');
  return !control && !/^-|^HEAD$|^@$|(^|[/.])([/.]|$)|@\{|[~^:?*[\\]|\.lock(\/|$)/.test(name);
}

export async function switchRef(repo: SwitchRepo, input: SwitchInput): Promise<SwitchResult> {
  const { fs, dir } = repo;
  const { ref, create, startPoint, force = false, detach = false } = input;
  const current = async () => (await git.currentBranch({ fs, dir })) || undefined;
  const before = await current();
  const from = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(orAbsent);
  const branches = await git.listBranches({ fs, dir });
  const exists = branches.includes(ref);

  let to: string | undefined;
  if (create && startPoint === undefined) to = from;
  else if (create) {
    to = await repo.resolveRevision(startPoint as string).catch((cause: unknown) => {
      if (cause instanceof NotImplementedError) throw cause;
      throw new StartPointError(startPoint as string, ref, { cause });
    });
  } else {
    to = exists
      ? await git.resolveRef({ fs, dir, ref: `refs/heads/${ref}` })
      : await repo.resolveRevision(ref);
  }
  if (create) {
    if (!isBranchName(ref)) throw new BranchNameError(ref);
    if (exists && create !== 'reset') throw new BranchExistsError(ref);
    // git moves the files first and fails after; here nothing has moved.
    const inTheWay = branches.find((b) => b.startsWith(`${ref}/`) || ref.startsWith(`${b}/`));
    if (inTheWay !== undefined) {
      const at = `refs/heads/${ref}`;
      throw new Error(
        `cannot lock ref '${at}': 'refs/heads/${inTheWay}' exists; cannot create '${at}'`,
      );
    }
  }
  const [head] = to === undefined ? [] : await git.log({ fs, dir, ref: to, depth: 1 });
  const upstream =
    create && startPoint !== undefined ? await remoteBranch(repo, ref, startPoint) : null;

  // Before the first write: a history it cannot read refuses the switch.
  let left: SwitchResult['left'];
  if (before === undefined && from !== undefined && to !== undefined && from !== to) {
    const [was] = await git.log({ fs, dir, ref: from, depth: 1 });
    const subject = subjectOf(was?.commit.message);
    left = { oid: from, subject, behind: await commitsLeftBehind({ fs, dir }, from, to) };
  }

  // `-b <name>` alone names the commit HEAD is on: git does not look at the files.
  const inPlace = create === true && startPoint === undefined && !force;
  let kept: SwitchResult['kept'] = [];
  // Also when only refs move: a host may hold every write back until it has seen the paths. Its
  // refusal comes before git's own: moving a file out of the way would not help there.
  await repo.preflight([from, to].filter((oid) => oid !== undefined));
  if (create) await clearRefDirectory(repo, ref);
  if (!inPlace && to !== undefined) {
    const root = `${dir}/`.replace(/\/+$/, '/');
    const cwd = input.cwd?.startsWith(root) ? input.cwd.slice(root.length) : undefined;
    await switchTree({ fs, dir, from, to, force, cwd });
  }

  const symbolic = (create || exists) && !detach;
  if (create && to !== undefined) {
    await git.writeRef({ fs, dir, ref: `refs/heads/${ref}`, value: to, force: true });
  }
  if (symbolic) {
    const value = `refs/heads/${ref}`;
    await git.writeRef({ fs, dir, ref: 'HEAD', value, symbolic: true, force: true });
  } else if (ref !== 'HEAD' || detach) {
    await git.writeRef({ fs, dir, ref: 'HEAD', value: to as string, force: true });
  }
  if (upstream) {
    await git.setConfig({ fs, dir, path: `branch.${ref}.remote`, value: upstream.remote });
    const merge = `refs/heads/${upstream.branch}`;
    await git.setConfig({ fs, dir, path: `branch.${ref}.merge`, value: merge });
  }
  if (!inPlace && !force && to !== undefined) kept = await localChanges(repo);

  const after = await current();
  // The first commit of the unborn branch HEAD names: to git no new branch.
  const born = !exists && to !== undefined && ref === before;
  return {
    op: 'switch',
    target: after,
    oid: to,
    detached: after === undefined,
    created: Boolean(create) && !exists && !born,
    reset: Boolean(create) && (exists || (born && create === 'reset')),
    alreadyOn: after !== undefined && after === before,
    upstream: upstream ? `${upstream.remote}/${upstream.branch}` : undefined,
    kept,
    previousRef: before ?? from,
    left,
    headSubject: subjectOf(head?.commit.message),
  };
}

const subjectOf = (message = ''): string => message.split('\n', 1)[0] as string;

/** git's spellings of a false config value. */
const OFF = /^(false|no|off|0)$/i;

export async function guessRemoteBranch(
  { fs, dir }: { fs: GitFs; dir: string },
  name: string,
  file?: string,
): Promise<string | undefined> {
  if (!isBranchName(name)) return undefined;
  const config = async (path: string) => git.getConfig({ fs, dir, path });
  if (OFF.test(String(await config('checkout.guess')))) return undefined;
  const having: string[] = [];
  for (const { remote } of await git.listRemotes({ fs, dir })) {
    const ref = `refs/remotes/${remote}/${name}`;
    if (await git.resolveRef({ fs, dir, ref }).catch(orAbsent)) having.push(remote);
  }
  const preferred = await config('checkout.defaultRemote');
  const remote = having.length > 1 ? having.find((each) => each === preferred) : having[0];
  if (having.length === 0) return undefined;
  if (remote === undefined) throw new RemoteBranchAmbiguityError(name, having);
  if (file !== undefined && (await fs.promises.lstat(`${dir}/${file}`).catch(absentOnProbe))) {
    throw new FileOrRemoteBranchError(name);
  }
  return `refs/remotes/${remote}/${name}`;
}

/** A deleted branch `x/y` leaves an empty directory where a branch `x` goes. */
async function clearRefDirectory({ fs, dir }: SwitchRepo, name: string): Promise<void> {
  const io = fs.promises;
  const clear = async (path: string): Promise<void> => {
    const stat = await io.lstat(path).catch(absentOnProbe);
    if (!stat || !stat.isDirectory()) return;
    for (const child of await io.readdir(path)) await clear(joinPath(path, child));
    await io.rmdir(path);
  };
  await clear(joinPath(await gitdirOf(fs, dir), 'refs/heads', name));
}

/** The configured remote's branch a start point names: the new branch follows it. */
async function remoteBranch({ fs, dir }: SwitchRepo, name: string, start: string) {
  if (/[~^]|@\{/.test(start)) return null;
  const setup = String(await git.getConfig({ fs, dir, path: 'branch.autoSetupMerge' }));
  if (OFF.test(setup)) return null;
  let full = await git.expandRef({ fs, dir, ref: start }).catch(orAbsent);
  if (full?.startsWith('refs/remotes/') && full.endsWith('/HEAD')) {
    full = await git.resolveRef({ fs, dir, ref: full, depth: 2 });
  }
  for (const { remote } of await git.listRemotes({ fs, dir })) {
    const prefix = `refs/remotes/${remote}/`;
    if (!full?.startsWith(prefix)) continue;
    const branch = full.slice(prefix.length);
    return setup === 'simple' && branch !== name ? null : { remote, branch };
  }
  return null;
}

/** `git diff-index --name-status HEAD`. */
async function localChanges({ statusFs, dir }: SwitchRepo): Promise<SwitchResult['kept']> {
  const kept: SwitchResult['kept'] = [];
  for (const [path, head, workdir, stage] of await statusMatrix(statusFs(), dir)) {
    if (stage === 0 || workdir === 0) {
      if (head) kept.push({ change: 'D', path });
    } else if (head === 0) kept.push({ change: 'A', path });
    else if (workdir !== 1 || stage !== 1) kept.push({ change: 'M', path });
  }
  return kept.sort((a, b) => (a.path < b.path ? -1 : 1));
}
