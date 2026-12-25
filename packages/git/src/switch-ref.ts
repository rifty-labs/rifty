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
  TagRefusal,
  isGitNotFound,
} from './errors.ts';
import { absentOnProbe, isDiskFailure } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { commitsLeftBehind, subjectOf } from './left-behind.ts';
import { isRef, isRefName } from './ref-name.ts';
import { branchNames, readHead, readRefs, refsMeant } from './refs.ts';
import { setSettings } from './repo-config.ts';
import { statusMatrix } from './status.ts';
import { gitdirOf, insideOf, switchTree } from './switch-tree.ts';
import type { CheckoutInput, CheckoutResult } from './types.ts';

type SwitchInput = Extract<CheckoutInput, { op: 'switch' }>;
type SwitchResult = Extract<CheckoutResult, { op: 'switch' }>;

export interface SwitchRepo {
  readonly fs: GitFs;
  /** A fresh view for one status walk. */
  statusFs(): GitFs;
  readonly dir: string;
  resolveRevision(rev: string, asGit?: boolean): Promise<string>;
  /** The host's word on every path of the two commits, before anything is written. */
  preflight(refs: string[], forced?: string): Promise<void>;
}

export const orAbsent = (error: unknown): undefined => {
  if (isGitNotFound(error)) return undefined;
  throw error;
};

/** isomorphic-git reads and writes refs without the blanks around them: U+00A0 is one, not to git. */
export function assertNewName(name: string): void {
  if (!isRefName(name)) throw new BranchNameError(name);
  if (name !== name.trim()) throw new NotImplementedError('git.branch.name', `'${name}'`);
}

export function assertTagName(name: string): void {
  if (name === '@' || (isRefName(name) && name === name.trim())) return;
  if (isRef(name)) throw new NotImplementedError('git.tag.name', `'${name}'`);
  throw new TagRefusal(`'${name}' is not a valid tag name.`);
}

/** A new branch: its name is one to git and neither taken nor blocked by another branch. */
export function assertFree(name: string, branches: readonly string[], mayExist = false): void {
  assertNewName(name);
  if (branches.includes(name) && !mayExist) throw new BranchExistsError(name);
  const blocked = blockedBy(name, branches);
  if (blocked) throw new Error(`cannot lock ref 'refs/heads/${name}': ${blocked}`);
}

/** `a` and `a/b` cannot both be there: git's words for the one in the way. */
export function blockedBy(
  name: string,
  taken: readonly string[],
  under = 'refs/heads',
): string | undefined {
  const inTheWay = taken.find((b) => b.startsWith(`${name}/`) || name.startsWith(`${b}/`));
  if (inTheWay === undefined) return undefined;
  return `'${under}/${inTheWay}' exists; cannot create '${under}/${name}'`;
}

export async function switchRef(repo: SwitchRepo, input: SwitchInput): Promise<SwitchResult> {
  const { fs, dir } = repo;
  const { ref, create, startPoint, force = false, detach = false } = input;
  const current = async () => (await git.currentBranch({ fs, dir })) || undefined;
  const before = await current();
  const from = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(orAbsent);
  const branches = await branchNames(repo);
  const exists = branches.includes(ref);

  let to: string | undefined;
  if (create && startPoint === undefined) to = from;
  else if (create) {
    to = await repo.resolveRevision(startPoint as string).catch((cause: unknown) => {
      if (cause instanceof NotImplementedError || isDiskFailure(cause)) throw cause;
      throw new StartPointError(startPoint as string, ref, { cause });
    });
  } else {
    to = exists
      ? await git.resolveRef({ fs, dir, ref: `refs/heads/${ref}` })
      : await repo.resolveRevision(ref);
  }
  if (create) {
    // git moves the files first and fails after; here nothing has moved.
    assertFree(ref, branches, create === 'reset');
  }
  const [head] = to === undefined ? [] : await git.log({ fs, dir, ref: to, depth: 1 });
  const upstream =
    create && startPoint !== undefined ? await upstreamFor(repo, ref, startPoint) : null;
  const track = upstream && (await follow(repo, ref, upstream));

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
  const refs = [from, to].filter((oid) => oid !== undefined);
  await repo.preflight(refs, force ? to : undefined);
  if (create) await clearRefDirectory(repo, ref);
  if (!inPlace && to !== undefined) {
    await switchTree({ fs, dir, from, to, force, cwd: insideOf(dir, input.cwd), recurses: true });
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
  await track?.();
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
    upstream: upstream ? upstreamLabel(upstream) : undefined,
    kept,
    previousRef: before ?? from,
    left,
    headSubject: subjectOf(head?.commit.message),
  };
}

export type Repo = Pick<SwitchRepo, 'fs' | 'dir'>;

const configOf = async ({ fs, dir }: Repo, path: string): Promise<string | undefined> => {
  const value: unknown = await git.getConfig({ fs, dir, path });
  return value === undefined ? undefined : String(value);
};

/** `git_config_bool`. */
export function isOn(path: string, value: string): boolean {
  if (/^(true|yes|on)$/i.test(value)) return true;
  if (/^(false|no|off|)$/i.test(value)) return false;
  if (/^[-+]?\d+$/.test(value)) return Number(value) !== 0;
  throw new Error(`bad boolean config value '${value}' for '${path.toLowerCase()}'`);
}

/** Where a refspec `[+]from:to` puts a ref; nothing for a ref it does not name. */
export function mapRef(from: string, to: string, ref: string): string | undefined {
  const [head, tail] = from.split('*') as [string, string?];
  if (tail === undefined) return from === ref ? to : undefined;
  if (ref.length < head.length + tail.length) return undefined;
  if (!ref.startsWith(head) || !ref.endsWith(tail)) return undefined;
  return to.replace('*', () => ref.slice(head.length, ref.length - tail.length));
}

/** What each remote fetches: its branches and the refs they are kept at. */
export async function fetched({ fs, dir }: Repo): Promise<Refspec[]> {
  const specs: Refspec[] = [];
  for (const { remote } of await git.listRemotes({ fs, dir })) {
    for (const line of await git.getConfigAll({ fs, dir, path: `remote.${remote}.fetch` })) {
      specs.push(refspecOf(remote, String(line)));
    }
  }
  return specs;
}

interface Refspec {
  remote: string;
  branch: string;
  kept: string;
  not: boolean;
}

/**
 * A line is read whole or the command stops: a guess from half of a line would pick a branch git
 * does not.
 */
export function refspecOf(remote: string, spec: string): Refspec {
  const not = spec.startsWith('^');
  const [branch = '', kept = '', ...rest] = spec.replace(/^[+^]/, '').split(':');
  const stars = [branch, kept].map((side) => side.split('*').length - 1);
  // `v2./x` is a name to git, though not to isomorphic-git.
  const named = [branch, kept].every(
    (side) => !side || (side !== '@' && isRef(`x/${side.replace('*', 'x')}`)),
  );
  const paired = not ? /^\^(?![0-9a-f]{40}$)[^:]+$/i.test(spec) : stars[0] === stars[1];
  if (rest.length > 0 || !named || !paired || (stars[0] as number) > 1) {
    throw new Error(`invalid refspec '${spec}'`);
  }
  return { remote, branch, kept, not };
}

/** A line `^refs/heads/x` takes a branch out again: rifty does not follow it, and says so. */
function assertNotLeftOut(
  specs: Awaited<ReturnType<typeof fetched>>,
  remote: string,
  name: string,
) {
  const ref = `refs/heads/${name}`;
  if (specs.some((at) => at.not && at.remote === remote && mapRef(at.branch, ref, ref))) {
    throw new NotImplementedError('git.fetch.negative-refspec', `'${name}' of ${remote}`);
  }
}

export async function guessRemoteBranch(
  repo: Repo,
  name: string,
  file?: string,
): Promise<string | undefined> {
  const { fs, dir } = repo;
  if (!isRefName(name)) return undefined;
  if (!isOn('checkout.guess', (await configOf(repo, 'checkout.guess')) ?? 'true')) return undefined;
  const having = new Map<string, string>();
  const specs = await fetched(repo);
  for (const { remote, branch, kept } of specs) {
    const ref = kept && mapRef(branch, kept, `refs/heads/${name}`);
    // Of a remote's lines the first that names the branch counts.
    if (ref && !having.has(remote)) having.set(remote, ref);
  }
  for (const [remote, ref] of having) {
    if (!(await git.resolveRef({ fs, dir, ref }).catch(orAbsent))) having.delete(remote);
  }
  if (having.size === 0) return undefined;
  const preferred = (await configOf(repo, 'checkout.defaultRemote')) ?? '';
  const [remote] = having.size > 1 ? [preferred] : having.keys();
  const only = having.get(remote as string);
  if (only === undefined) throw new RemoteBranchAmbiguityError(name, [...having.keys()]);
  if (file !== undefined && (await fs.promises.lstat(`${dir}/${file}`).catch(absentOnProbe))) {
    throw new FileOrRemoteBranchError(name);
  }
  assertNotLeftOut(specs, remote as string, name);
  return only;
}

/** A write through a link goes to the file it leads to, which may be the user's. */
export async function assertNoLink(fs: GitFs, path: string): Promise<void> {
  const stat = (await fs.promises.lstat(path).catch(absentOnProbe)) || undefined;
  if (stat?.isSymbolicLink()) throw new NotImplementedError('git.refs.link', path);
}

/** A deleted branch `x/y` leaves an empty directory where a branch `x` goes. */
export async function clearRefDirectory(
  { fs, dir }: Repo,
  name: string,
  under = 'refs/heads',
): Promise<void> {
  const path = joinPath(await gitdirOf(fs, dir), under, name);
  await assertNoLink(fs, path);
  await clearDirectory(fs, path);
}

/** Takes out a directory that holds only empty ones. */
export async function clearDirectory(fs: GitFs, path: string): Promise<void> {
  const io = fs.promises;
  const stat = await io.lstat(path).catch(absentOnProbe);
  if (!stat || !stat.isDirectory()) return;
  for (const child of await io.readdir(path)) await clearDirectory(fs, joinPath(path, child));
  await io.rmdir(path);
}

/** The branch a start point names, with the remote it is fetched from: `.` for one that is here. */
async function branchNamed(repo: Repo, ref: string | undefined) {
  if (ref === undefined) return null;
  const full =
    ref === 'HEAD' ? (await readHead(repo)).ref : ((await readRefs(repo)).get(ref)?.target ?? ref);
  const specs = await fetched(repo);
  const from = new Map<string, string>();
  for (const { remote, branch, kept } of specs) {
    const source = kept && mapRef(kept, branch, full);
    if (source && !from.has(remote)) from.set(remote, source);
  }
  if (from.size > 1) throw new Error(`not tracking: ambiguous information for ref '${full}'`);
  const [remote, source] = [...from][0] ?? ['.', full];
  if (!source.startsWith('refs/heads/')) return null;
  const branch = source.slice('refs/heads/'.length);
  assertNotLeftOut(specs, remote, branch);
  return { remote, branch };
}

/** The branch a new one follows by `branch.autoSetupMerge`: a remote's, by `always` a local one too. */
async function upstreamBySetting(repo: Repo, ref: string | undefined, name: string) {
  const setting = 'branch.autoSetupMerge';
  const setup = (await configOf(repo, setting)) ?? 'true';
  // `inherit` copies the upstream of the start point, and a remote branch has none.
  if (setup === 'inherit') return null;
  if (!['always', 'simple'].includes(setup) && !isOn(setting, setup)) return null;
  const named = await branchNamed(repo, ref);
  if (named?.remote === '.' && (setup !== 'always' || named.branch === name)) return null;
  return setup === 'simple' && named?.branch !== name ? null : named;
}

/**
 * isomorphic-git takes the section of a branch `main.remote` and the key `remote` of a branch `main`
 * for one thing, and would read one for the other.
 */
async function assertOwnKeys({ fs, dir }: Repo, name: string): Promise<void> {
  const at = async (path: string): Promise<unknown[]> => git.getConfigAll({ fs, dir, path });
  const section = `branch.${name}`;
  // A section has no value.
  const keys = [...(await at(`${section}.remote`)), ...(await at(`${section}.merge`))];
  if (keys.includes(null) || (await at(section)).some((value) => value !== null)) {
    throw new NotImplementedError('git.config', `upstream of a branch named ${name}`);
  }
}

export const notBranch = (start: string): Error =>
  new Error(`cannot set up tracking information; starting point '${start}' is not a branch`);

/**
 * What `name` is to follow; `asked`: by an option, so a start that is no branch is refused. So is a
 * name the config cannot hold.
 */
export async function upstreamFor(repo: Repo, name: string, start: string, asked = false) {
  const [meant, another] = await refsMeant(repo, start);
  const setting = 'core.warnAmbiguousRefs';
  if (another && isOn(setting, (await configOf(repo, setting)) ?? 'true')) {
    throw new Error(`ambiguous object name: '${start}'`);
  }
  const upstream = asked
    ? await branchNamed(repo, meant?.ref)
    : await upstreamBySetting(repo, meant?.ref, name);
  if (asked && !upstream) throw notBranch(start);
  // isomorphic-git does not find an escaped name again.
  if (upstream && `${name}${upstream.branch}`.includes('"')) {
    throw new NotImplementedError('git.config.quote', `upstream of a branch named ${name}`);
  }
  if (upstream) await assertOwnKeys(repo, name);
  return upstream;
}

export const upstreamLabel = ({ remote, branch }: { remote: string; branch: string }): string =>
  remote === '.' ? branch : `${remote}/${branch}`;

/** Reads the config; the result writes both keys at once. */
export async function follow(
  { fs, dir }: Repo,
  name: string,
  { remote, branch }: { remote: string; branch: string },
): Promise<() => Promise<void>> {
  return setSettings(fs, dir, [
    [`branch.${name}.remote`, remote],
    [`branch.${name}.merge`, `refs/heads/${branch}`],
  ]);
}

/** `git diff-index --name-status HEAD`. */
async function localChanges({ statusFs, dir }: SwitchRepo): Promise<SwitchResult['kept']> {
  const kept: SwitchResult['kept'] = [];
  for (const [path, head, workdir, stage] of await statusMatrix(statusFs(), dir, {
    tracked: true,
  })) {
    if (stage === 0 || workdir === 0) {
      if (head) kept.push({ change: 'D', path });
    } else if (head === 0) kept.push({ change: 'A', path });
    else if (workdir !== 1 || stage !== 1) kept.push({ change: 'M', path });
  }
  return kept.sort((a, b) => (a.path < b.path ? -1 : 1));
}
