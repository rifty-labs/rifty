/**
 * `git branch`: a branch is made, renamed, deleted or listed. Every refusal comes before the first
 * write.
 */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { BranchExistsError, BranchNameError, BranchRefusal, NotCommitError } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import { commitsOnlyIn, subjectOf } from './left-behind.ts';
import { isRefName } from './ref-name.ts';
import { isAmbiguous, readRefs } from './refs.ts';
import {
  type Repo,
  type SwitchRepo,
  assertFree,
  blockedBy,
  clearDirectory,
  clearRefDirectory,
  configOf,
  fetched,
  follow,
  mapRef,
  orAbsent,
  upstreamFor,
  upstreamLabel,
} from './switch-ref.ts';
import { gitdirOf } from './switch-tree.ts';
import type { BranchEntry, BranchInput, BranchResult } from './types.ts';

type BranchRepo = Repo & Pick<SwitchRepo, 'resolveRevision'>;

const HEADS = 'refs/heads/';
/** Where a commit is held while its branch is moved. */
const HELD = 'refs/rifty/';
const currentOf = async ({ fs, dir }: Repo) => (await git.currentBranch({ fs, dir })) || undefined;
const branchesOf = async (repo: Repo): Promise<string[]> =>
  [...(await readRefs(repo)).keys()]
    .filter((ref) => ref.startsWith(HEADS))
    .map((ref) => ref.slice(HEADS.length));

export function changeBranch(repo: BranchRepo, input: BranchInput): Promise<BranchResult> {
  if (input.op === 'create') return create(repo, input);
  return input.op === 'rename' ? rename(repo, input) : remove(repo, input);
}

async function create(
  repo: BranchRepo,
  { name, start: named, force }: Extract<BranchInput, { op: 'create' }>,
): Promise<BranchResult> {
  const { fs, dir } = repo;
  const current = await currentOf(repo);
  const branches = await branchesOf(repo);
  if (!isRefName(name)) throw new BranchNameError(name);
  if (branches.includes(name) && !force) throw new BranchExistsError(name);
  if (name === current && force) throw inUse(repo, 'force update', name);
  // git starts from the current branch by its name, with what the name brings.
  const start = named ?? current ?? 'HEAD';
  const oid = await repo.resolveRevision(start).catch((cause: unknown) => {
    if (cause instanceof NotImplementedError) throw cause;
    if (cause instanceof NotCommitError) {
      throw new Error(`not a valid branch point: '${start}'`, { cause });
    }
    throw new Error(`not a valid object name: '${start}'`);
  });
  const upstream = await upstreamFor(repo, name, start);
  assertFree(name, branches, force);
  await clearRefDirectory(repo, name);
  await git.writeRef({ fs, dir, ref: `${HEADS}${name}`, value: oid, force: true });
  if (upstream) await follow(repo, name, upstream);
  return upstream ? { upstream: upstreamLabel(upstream) } : {};
}

async function rename(
  repo: BranchRepo,
  { from: named, to, force }: Extract<BranchInput, { op: 'rename' }>,
): Promise<BranchResult> {
  const { fs, dir } = repo;
  const current = await currentOf(repo);
  const from = named ?? current;
  if (from === undefined) throw new Error('cannot rename the current branch while not on any');
  const branches = await branchesOf(repo);
  const oid = branches.includes(from)
    ? await git.resolveRef({ fs, dir, ref: `${HEADS}${from}` })
    : undefined;
  if (!isRefName(to)) throw new BranchNameError(to);
  if (oid === undefined && from !== current) throw new Error(`no branch named '${from}'`);
  if (from === to) return {};
  if (to === current && force) throw inUse(repo, 'force update', to);
  const others = branches.filter((branch) => branch !== from);
  if (others.includes(to) && !force) throw new BranchExistsError(to);
  const blocked = blockedBy(to, others);
  if (blocked) throw new Error('branch rename failed', { cause: new BranchRefusal(blocked) });

  const carry = await carried(repo, from, to);
  const write = async (name: string, under = HEADS) => {
    if (oid) await git.writeRef({ fs, dir, ref: `${under}${name}`, value: oid, force: true });
  };
  const drop = async (name: string, under = HEADS) => {
    if (oid) await git.deleteRef({ fs, dir, ref: `${under}${name}` });
  };
  // `a` and `a/b` cannot both be there. The old one goes first, and a third ref holds the commit
  // meanwhile: it stays if neither can be written.
  const nested = to.startsWith(`${from}/`) || from.startsWith(`${to}/`);
  if (nested) {
    await write(from, HELD);
    await drop(from);
  }
  await clearRefDirectory(repo, to);
  await write(to).catch(async (error: unknown) => {
    if (nested) {
      await clearRefDirectory(repo, from);
      await write(from);
      await drop(from, HELD);
    }
    throw error;
  });
  if (from === current) {
    const value = `${HEADS}${to}`;
    await git.writeRef({ fs, dir, ref: 'HEAD', value, symbolic: true, force: true });
  }
  await drop(from, nested ? HELD : HEADS);
  await carry();
  return {};
}

async function remove(
  repo: BranchRepo,
  { name, remote, force }: Extract<BranchInput, { op: 'delete' }>,
): Promise<BranchResult> {
  const { fs, dir } = repo;
  const ref = `${remote ? 'refs/remotes/' : HEADS}${name}`;
  if (!remote && name === (await currentOf(repo))) throw inUse(repo, 'delete', name);
  const refs = await readRefs(repo);
  const at = refs.get(ref);
  if (!at) {
    const forgot = !remote && refs.has(`refs/remotes/${name}`) ? '.\nDid you forget --remote?' : '';
    const kind = remote ? 'remote-tracking branch' : 'branch';
    throw new BranchRefusal(`${kind} '${name}' not found${forgot}`);
  }
  let warning: string | undefined;
  if (!remote && !force) {
    const head = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(orAbsent);
    const within = async (oid: string) => (await commitsOnlyIn(repo, at.oid, [oid])).length === 0;
    const upstream = await upstreamOf(repo, name);
    const base = upstream && refs.get(upstream);
    const inHead = head !== undefined && (await within(head));
    const merged = base ? await within(base.oid) : inHead;
    if (merged !== inHead) {
      warning = merged
        ? `deleting branch '${name}' that has been merged to\n         '${upstream}', but not yet merged to HEAD`
        : `not deleting branch '${name}' that is not yet merged to\n         '${upstream}', even though it is merged to HEAD`;
    }
    if (!merged) throw new BranchRefusal(`the branch '${name}' is not fully merged`, warning, name);
  }
  // Also by the name of a remote branch, as git does.
  const carry = await carried(repo, name);
  await git.deleteRef({ fs, dir, ref });
  await carry();
  return { deleted: at.target ?? at.oid, warning };
}

/** The local or the remote branches, by name; `verbose` compares each with its upstream. */
export async function listBranchEntries(
  repo: Repo,
  { local, remote, verbose }: { local: boolean; remote: boolean; verbose?: boolean },
): Promise<BranchEntry[]> {
  const { fs, dir } = repo;
  const refs = await readRefs(repo);
  const subject = async (oid: string) => {
    const { commit } = await git.readCommit({ fs, dir, oid });
    return subjectOf(commit.message);
  };
  const entries: BranchEntry[] = [];
  const current = await currentOf(repo);
  if (local && current === undefined) {
    const oid = await git.resolveRef({ fs, dir, ref: 'HEAD' });
    entries.push({ kind: 'detached', name: '(no branch)', oid, current: true });
  }
  for (const [kind, prefix] of [
    ['local', HEADS],
    ['remote', 'refs/remotes/'],
  ] as const) {
    if (!(kind === 'local' ? local : remote)) continue;
    for (const ref of [...refs.keys()].filter((key) => key.startsWith(prefix)).sort(byBytes)) {
      const name = ref.slice(prefix.length);
      const { oid, target } = refs.get(ref) as { oid: string; target?: string };
      entries.push({ kind, name, oid, current: kind === 'local' && name === current, target });
    }
  }
  if (!verbose) return entries;
  const shortOf = (ref: string) => {
    const short = ref.replace(/^refs\/(heads|remotes)\//, '');
    return isAmbiguous(refs, short) ? ref.slice('refs/'.length) : short;
  };
  return Promise.all(
    entries.map(async (entry) => {
      const upstream = entry.kind === 'local' ? await upstreamOf(repo, entry.name) : undefined;
      const base = upstream === undefined ? undefined : refs.get(upstream)?.oid;
      return {
        ...entry,
        subject: await subject(entry.oid),
        upstream:
          upstream === undefined
            ? undefined
            : {
                name: shortOf(upstream),
                gone: !base,
                ahead: base ? (await commitsOnlyIn(repo, entry.oid, [base])).length : 0,
                behind: base ? (await commitsOnlyIn(repo, base, [entry.oid])).length : 0,
              },
      };
    }),
  );
}

const encoder = new TextEncoder();
/** git's order of refs: by their bytes, where JavaScript compares UTF-16 units. */
function byBytes(a: string, b: string): number {
  const [x, y] = [encoder.encode(a), encoder.encode(b)];
  const at = x.findIndex((byte, i) => byte !== y[i]);
  return at < 0 ? x.length - y.length : (x[at] as number) - (y[at] ?? -1);
}

/** The ref a branch follows, by its config and what the remote fetches. */
async function upstreamOf(repo: Repo, name: string): Promise<string | undefined> {
  const remote = await configOf(repo, `branch.${name}.remote`);
  // Of several, which `branch -M` onto a branch with an upstream leaves, git takes the first.
  const [merge] = await git.getConfigAll({ ...repo, path: `branch.${name}.merge` });
  if (!remote || !merge) return undefined;
  if (remote === '.') return merge;
  for (const spec of await fetched(repo)) {
    const ref = spec.remote === remote && spec.kept && mapRef(spec.branch, spec.kept, merge);
    if (ref) return ref;
  }
  return undefined;
}

const inUse = ({ dir }: Repo, action: string, name: string): Error => {
  const text = `cannot ${action} ${action === 'delete' ? '' : 'the '}branch '${name}' used by worktree at '${dir}'`;
  return action === 'delete' ? new BranchRefusal(text) : new Error(text);
};

/**
 * What goes with a renamed or deleted branch: its section of `.git/config` and the reflog git wrote.
 * All is read here; the result writes. The section by its text: isomorphic-git rewrites known keys
 * only, and a branch may have others (`description`, `pushRemote`).
 */
async function carried({ fs, dir }: Repo, name: string, to?: string): Promise<() => Promise<void>> {
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const config = joinPath(gitdir, 'config');
  const text = String((await io.readFile(config, 'utf8').catch(absentOnProbe)) || '');
  let inside = false;
  const lines: string[] = [];
  for (const line of text.split(/(?<=\n)/)) {
    const [header, quoted] = /^\s*\[branch "((?:[^"\\]|\\.)*)"\]/i.exec(line) ?? [];
    if (/^\s*\[/.test(line)) inside = quoted?.replace(/\\(.)/g, '$1') === name;
    if (!inside || (header === undefined && to !== undefined)) lines.push(line);
    else if (to !== undefined) {
      const section = `[branch "${to.replace(/["\\]/g, '\\$&')}"]`;
      lines.push(section + line.slice((header as string).length));
    }
  }
  const logs = joinPath(gitdir, 'logs', HEADS);
  const path = joinPath(logs, name);
  const log = (await io.lstat(path).catch(absentOnProbe)) || undefined;
  const entries = log?.isFile() ? await io.readFile(path) : undefined;
  return async () => {
    if (lines.join('') !== text) await io.writeFile(config, lines.join(''));
    if (entries === undefined) return;
    await io.unlink(path);
    if (to === undefined) return;
    await clearDirectory(fs, joinPath(logs, to));
    await new FileSystem(fs).write(joinPath(logs, to), entries);
  };
}
