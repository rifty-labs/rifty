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
import { type RefValue, deleteRefs, readRefs, refsNamed } from './refs.ts';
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
import type { BranchDeletion, BranchEntry, BranchInput, BranchResult } from './types.ts';

type BranchRepo = Repo & Pick<SwitchRepo, 'resolveRevision'>;

const HEADS = 'refs/heads/';
/** Where a commit is held while a rename could leave it without a name. */
const HELD = 'refs/rifty/';
const currentOf = async ({ fs, dir }: Repo) => (await git.currentBranch({ fs, dir })) || undefined;
const branchesIn = (refs: ReadonlyMap<string, RefValue>): string[] =>
  [...refs.keys()].filter((ref) => ref.startsWith(HEADS)).map((ref) => ref.slice(HEADS.length));

export async function changeBranch(repo: BranchRepo, input: BranchInput): Promise<BranchResult> {
  assertRead(await configText(repo));
  if (input.op === 'create') return create(repo, input);
  return input.op === 'rename' ? rename(repo, input) : remove(repo, input);
}

/** The HEAD of each worktree that is on a branch, this one's last. */
async function headsOf({ fs, dir }: Repo) {
  const io = fs.promises;
  const own = await gitdirOf(fs, dir);
  const linked = joinPath(own, 'worktrees');
  const heads: { gitdir: string; dir: string; branch: string }[] = [];
  const read = async (gitdir: string, at: string) => {
    const head = String(
      (await io.readFile(joinPath(gitdir, 'HEAD'), 'utf8').catch(absentOnProbe)) || '',
    );
    const branch = /^ref: refs\/heads\/(.*\S)/.exec(head)?.[1];
    if (branch !== undefined) heads.push({ gitdir, dir: at, branch });
  };
  for (const name of (await io.readdir(linked).catch(absentOnProbe)) || []) {
    const gitdir = joinPath(linked, name);
    const file = await io.readFile(joinPath(gitdir, 'gitdir'), 'utf8').catch(absentOnProbe);
    await read(
      gitdir,
      String(file || '')
        .trim()
        .replace(/\/\.git$/, ''),
    );
  }
  await read(own, dir);
  return heads;
}

/** A branch that is there is replaced only by force, and not under a worktree that is on it. */
async function assertReplaceable(repo: Repo, name: string, force = false): Promise<void> {
  if (!force) throw new BranchExistsError(name);
  const used = (await headsOf(repo)).find(({ branch }) => branch === name);
  if (used) {
    throw new Error(`cannot force update the branch '${name}' used by worktree at '${used.dir}'`);
  }
}

async function create(
  repo: BranchRepo,
  { name, start: named, force }: Extract<BranchInput, { op: 'create' }>,
): Promise<BranchResult> {
  const { fs, dir } = repo;
  const branches = branchesIn(await readRefs(repo));
  if (!isRefName(name)) throw new BranchNameError(name);
  if (branches.includes(name)) await assertReplaceable(repo, name, force);
  // git starts from the current branch by its name, with what the name brings.
  const start = named ?? (await currentOf(repo)) ?? 'HEAD';
  const oid = await repo.resolveRevision(start).catch((cause: unknown) => {
    if (cause instanceof NotImplementedError) throw cause;
    if (cause instanceof NotCommitError) {
      throw new Error(`not a valid branch point: '${start}'`, { cause });
    }
    throw new Error(`not a valid object name: '${start}'`);
  });
  // A shallow clone names parents it does not have.
  if (!(await git.readCommit({ fs, dir, oid }).catch(orAbsent))) {
    throw new Error(`not a valid object name: '${start}'`);
  }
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
  const refs = await readRefs(repo);
  const oid = refs.get(`${HEADS}${from}`)?.oid;
  if (oid === undefined && from !== current) throw new Error(`no branch named '${from}'`);
  if (!isRefName(to)) throw new BranchNameError(to);
  if (from === to) return {};
  const replaced = refs.get(`${HEADS}${to}`)?.oid;
  if (replaced) await assertReplaceable(repo, to, force);
  const others = branchesIn(refs).filter((branch) => branch !== from);
  const blocked = blockedBy(to, others);
  if (blocked) throw new Error('branch rename failed', { cause: new BranchRefusal(blocked) });

  const heads = (await headsOf(repo)).filter(({ branch }) => branch === from);
  const carry = await carried(repo, from, to);
  const write = async (ref: string, value: string) => {
    if (ref.startsWith(HEADS)) await clearRefDirectory(repo, ref.slice(HEADS.length));
    await git.writeRef({ fs, dir, ref, value, force: true });
  };
  const lead = async (branch: string) => {
    const value = `${HEADS}${branch}`;
    for (const { gitdir } of heads) {
      await git.writeRef({ fs, gitdir, ref: 'HEAD', value, symbolic: true, force: true });
    }
  };
  if (oid === undefined) {
    await lead(to);
    await carry();
    return {};
  }
  // `a` and `a/b` cannot both be there, so the old one goes first; a replaced one goes at once. A
  // third ref names the commit until all is written, and stays if it cannot be put back.
  const nested = to.startsWith(`${from}/`) || from.startsWith(`${to}/`);
  const [name, lost] = nested ? [from, oid] : [to, replaced];
  const held = `${HELD}${name}/${lost}`;
  const holds = lost !== undefined && !refs.has(held);
  if (holds) await write(held, lost);
  try {
    if (nested) await deleteRefs(repo, [`${HEADS}${from}`]);
    await write(`${HEADS}${to}`, oid);
    await lead(to);
  } catch (error) {
    const back = async () => {
      if (lost === undefined || nested) await deleteRefs(repo, [`${HEADS}${to}`]);
      if (lost !== undefined) await write(`${HEADS}${name}`, lost);
      await lead(from);
      if (holds) await deleteRefs(repo, [held]);
    };
    await back().catch(() => {});
    throw error;
  }
  await deleteRefs(repo, [...(nested ? [] : [`${HEADS}${from}`]), ...(holds ? [held] : [])]);
  await carry();
  return {};
}

/** All are judged by the refs as they stand, then those that may go are deleted. */
async function remove(
  repo: BranchRepo,
  { names, remote, force }: Extract<BranchInput, { op: 'delete' }>,
): Promise<BranchResult> {
  const { fs, dir } = repo;
  const refs = await readRefs(repo);
  const refOf = (name: string) => `${remote ? 'refs/remotes/' : HEADS}${name}`;
  const heads = remote ? [] : await headsOf(repo);
  const head = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(orAbsent);
  const cache = {};

  const judge = async (name: string): Promise<BranchDeletion> => {
    const refuse = (message: string, warning?: string, unmerged = false) => ({
      name,
      refusal: { message, unmerged },
      warning,
    });
    const used = heads.find(({ branch }) => branch === name);
    if (used) return refuse(`cannot delete branch '${name}' used by worktree at '${used.dir}'`);
    const at = refs.get(refOf(name));
    if (!at) {
      const forgot =
        !remote && refs.has(`refs/remotes/${name}`) ? '.\nDid you forget --remote?' : '';
      const kind = remote ? 'remote-tracking branch' : 'branch';
      return refuse(`${kind} '${name}' not found${forgot}`);
    }
    const deleted = at.target ?? at.oid;
    if (remote || force) return { name, deleted };
    const within = async (oid: string) =>
      (await commitsOnlyIn({ fs, dir, cache }, at.oid, [oid])).length === 0;
    const upstream = await upstreamOf(repo, name);
    const base = upstream && refs.get(upstream);
    const inHead = head !== undefined && (await within(head));
    const merged = base ? await within(base.oid) : inHead;
    let warning: string | undefined;
    if (merged !== inHead) {
      warning = merged
        ? `deleting branch '${name}' that has been merged to\n         '${upstream}', but not yet merged to HEAD`
        : `not deleting branch '${name}' that is not yet merged to\n         '${upstream}', even though it is merged to HEAD`;
    }
    if (!merged) return refuse(`the branch '${name}' is not fully merged`, warning, true);
    return { name, deleted, warning };
  };
  const deletions: BranchDeletion[] = [];
  for (const name of names) deletions.push(await judge(name));

  const gone = deletions.filter(({ refusal }) => !refusal).map(({ name }) => name);
  await deleteRefs(repo, gone.map(refOf));
  // Also by the name of a remote branch, as git does.
  for (const name of gone) await (await carried(repo, name))();
  return { deletions };
}

/** The local or the remote branches, by name; `verbose` compares each with its upstream. */
export async function listBranchEntries(
  repo: Repo,
  { local, remote, verbose }: { local: boolean; remote: boolean; verbose?: boolean },
): Promise<BranchEntry[]> {
  const { fs, dir } = repo;
  const cached = { fs, dir, cache: {} };
  const refs = await readRefs(repo);
  const subject = async (oid: string) => {
    const { commit } = await git.readCommit({ ...cached, oid });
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
    return refsNamed(refs, short).length > 1 ? ref.slice('refs/'.length) : short;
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
                ahead: base ? (await commitsOnlyIn(cached, entry.oid, [base])).length : 0,
                behind: base ? (await commitsOnlyIn(cached, base, [entry.oid])).length : 0,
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

const configText = async ({ fs, dir }: Repo): Promise<string> => {
  const path = joinPath(await gitdirOf(fs, dir), 'config');
  return String((await fs.promises.readFile(path, 'utf8').catch(absentOnProbe)) || '');
};

/**
 * isomorphic-git reads the usual form of a config, and passes over other lines git takes: one on
 * branches or remotes stops the command before it writes. `included`: so does another file's part.
 */
function assertRead(config: string, included = false): void {
  let ours = false;
  for (const [i, raw] of config.split('\n').entries()) {
    const line = raw.trim();
    if (line.startsWith('[')) ours = /^\[(branch|remote)\b/i.test(line);
    const usual = line.startsWith('[')
      ? /^\[\w+(?: "[^"\\]*")?\]$/.test(line)
      : /^([#;].*|[a-z][a-z\d-]*( *=(?! *\t).*)?)?$/i.test(line) && !line.endsWith('\\');
    if ((ours && !usual) || (included && /^\[include/i.test(line))) {
      throw new NotImplementedError('git.config', `line ${i + 1} of .git/config`);
    }
  }
}

/** The ref a branch follows, by its config and what the remote fetches. */
async function upstreamOf(repo: Repo, name: string): Promise<string | undefined> {
  assertRead(await configText(repo), true);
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

/**
 * What goes with a renamed or deleted branch: its section of `.git/config` and the reflog git wrote.
 * All is read here; the result writes. The section by its text: isomorphic-git rewrites known keys
 * only, and a branch may have others (`description`, `pushRemote`).
 */
async function carried({ fs, dir }: Repo, name: string, to?: string): Promise<() => Promise<void>> {
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const config = joinPath(gitdir, 'config');
  const text = await configText({ fs, dir });
  let inside = false;
  const lines: string[] = [];
  for (const line of text.split(/(?<=\n)/)) {
    const [header, quoted] = /^\s*\[branch "((?:[^"\\]|\\.)*)"\]/.exec(line) ?? [];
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
