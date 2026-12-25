/**
 * `git branch`: a branch is made, renamed, deleted or listed. Every refusal comes before the first
 * write.
 */
import { NotImplementedError } from '@riftydev/io';
import { VfsError, joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { linkEntries, sectionOf } from './config-text.ts';
import {
  BranchExistsError,
  BranchRefusal,
  MissingUpstreamError,
  NotCommitError,
} from './errors.ts';
import { absentOnProbe, isDiskFailure } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import {
  type History,
  aheadBehind,
  commitOf,
  commitUnder,
  subjectOf,
  tipsWith,
} from './left-behind.ts';
import { type RefValue, readRefs, refDeleter, shortName, withoutEnd } from './refs.ts';
import { configFile } from './repo-config.ts';
import {
  type Repo,
  type SwitchRepo,
  assertFree,
  assertNewName,
  assertNoLink,
  blockedBy,
  clearDirectory,
  clearRefDirectory,
  follow,
  isOn,
  mapRef,
  notBranch,
  orAbsent,
  refspecOf,
  upstreamFor,
  upstreamLabel,
} from './switch-ref.ts';
import { gitdirOf } from './switch-tree.ts';
import type {
  BranchDeletion,
  BranchEntry,
  BranchInput,
  BranchQuery,
  BranchResult,
  BranchUpstream,
} from './types.ts';

type BranchRepo = Repo & Pick<SwitchRepo, 'resolveRevision'>;

const HEADS = 'refs/heads/';
/** The branch the HEAD of a worktree names. */
async function branchAt(fs: GitFs, gitdir: string): Promise<string | undefined> {
  const head = await fs.promises.readFile(joinPath(gitdir, 'HEAD'), 'utf8').catch(absentOnProbe);
  return /^ref: refs\/heads\/([^\n]+)$/.exec(withoutEnd(String(head || '')))?.[1];
}
const currentOf = async ({ fs, dir }: Repo) => branchAt(fs, await gitdirOf(fs, dir));
const branchesIn = (refs: ReadonlyMap<string, RefValue>): string[] =>
  [...refs.keys()].filter((ref) => ref.startsWith(HEADS)).map((ref) => ref.slice(HEADS.length));

export async function changeBranch(repo: BranchRepo, input: BranchInput): Promise<BranchResult> {
  // A remote may be in the other file.
  const asked = input.op === 'follow' || (input.op === 'create' && input.track);
  assertRead(await configText(repo), asked);
  if (input.op === 'create') return create(repo, input);
  if (input.op === 'follow') return setUpstream(repo, input);
  return input.op === 'rename' ? rename(repo, input) : remove(repo, input);
}

/** The HEAD of each worktree that is on a branch, this one's last. */
async function headsOf({ fs, dir }: Repo) {
  const io = fs.promises;
  const own = await gitdirOf(fs, dir);
  const linked = joinPath(own, 'worktrees');
  const heads: { gitdir: string; dir: string; branch: string }[] = [];
  const read = async (gitdir: string, at: string) => {
    const branch = await branchAt(fs, gitdir);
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
  { name, start: named, force, track: asked }: Extract<BranchInput, { op: 'create' }>,
): Promise<BranchResult> {
  const { fs, dir } = repo;
  const branches = branchesIn(await readRefs(repo));
  assertNewName(name);
  if (branches.includes(name)) await assertReplaceable(repo, name, force);
  // git starts from the current branch by its name, with what the name brings.
  const start = named ?? (await currentOf(repo)) ?? 'HEAD';
  const oid = await startPoint(repo, start, asked);
  // A lost parent: the last one of `x~2` is named, not read.
  if (!(await git.readCommit({ fs, dir, oid }).catch(orAbsent))) {
    throw new Error(`not a valid branch point: '${start}'`);
  }
  const upstream = await upstreamFor(repo, name, start, asked);
  assertFree(name, branches, force);
  const own = upstream?.remote === '.' && upstream.branch === name;
  const track = upstream && !own && (await follow(repo, name, upstream));
  await clearRefDirectory(repo, name);
  await git.writeRef({ fs, dir, ref: `${HEADS}${name}`, value: oid, force: true });
  if (track) await track().catch(after(`branch '${name}' is made, but its upstream is not set`));
  return { name, ownUpstream: own, upstream: upstream ? upstreamLabel(upstream) : undefined };
}

/** The commit a branch starts from; `asked`: it is to be followed too. */
async function startPoint(repo: BranchRepo, start: string, asked = false): Promise<string> {
  return repo.resolveRevision(start).catch((cause: unknown) => {
    if (cause instanceof NotImplementedError || isDiskFailure(cause)) throw cause;
    if (cause instanceof NotCommitError) {
      if (asked) throw notBranch(start);
      throw new Error(`not a valid branch point: '${start}'`, { cause });
    }
    throw asked
      ? new MissingUpstreamError(start)
      : new Error(`not a valid object name: '${start}'`);
  });
}

async function setUpstream(
  repo: BranchRepo,
  { name: named = 'HEAD', upstream: start }: Extract<BranchInput, { op: 'follow' }>,
): Promise<BranchResult> {
  const current = await currentOf(repo);
  const name = named === 'HEAD' ? current : named;
  if (name === undefined) {
    throw new Error(
      `could not set upstream of HEAD to ${start} when it does not point to any branch`,
    );
  }
  if (!(await readRefs(repo)).has(`${HEADS}${name}`)) {
    throw new Error(
      name === current ? `no commit on branch '${name}' yet` : `branch '${name}' does not exist`,
    );
  }
  await startPoint(repo, start, true);
  const upstream = await upstreamFor(repo, name, start, true);
  if (!upstream) return { name };
  if (upstream.remote === '.' && upstream.branch === name) return { name, ownUpstream: true };
  await (await follow(repo, name, upstream))();
  return { name, upstream: upstreamLabel(upstream) };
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
  assertNewName(to);
  if (from === to) return {};
  const replaced = refs.get(`${HEADS}${to}`)?.oid;
  if (replaced) await assertReplaceable(repo, to, force);
  const others = branchesIn(refs).filter((branch) => branch !== from);
  const blocked = blockedBy(to, others);
  if (blocked) throw new Error('branch rename failed', { cause: new BranchRefusal(blocked) });

  // `a` and `a/b` cannot both be there: the old one would go before the new one is written.
  if (oid && (to.startsWith(`${from}/`) || from.startsWith(`${to}/`))) {
    let tmp = from.replaceAll('/', '-');
    do tmp += '-tmp';
    while (others.includes(tmp) || blockedBy(tmp, others));
    const way = `git branch -m ${from} ${tmp}, then git branch -m ${tmp} ${to}`;
    throw new NotImplementedError('git.branch.nested-rename', way);
  }

  // All that is read is read by here. The new name is written before the old one goes, so where a
  // write fails the commit has one of them, or both; nothing is put back.
  const heads = (await headsOf(repo)).filter(({ branch }) => branch === from);
  const drop = await refDeleter(repo, refs);
  const carry = await carried(repo, { text: await configText(repo) }, `${HEADS}${from}`, to);
  if (oid) {
    await clearRefDirectory(repo, to);
    await git.writeRef({ fs, dir, ref: `${HEADS}${to}`, value: oid, force: true });
  }
  const was = replaced && replaced !== oid ? ` ('${to}' was at ${replaced})` : '';
  const written = `'${to}' is written${was}, but '${from}' is still there`;
  for (const { gitdir } of heads) {
    const value = `${HEADS}${to}`;
    await git
      .writeRef({ fs, gitdir, ref: 'HEAD', value, symbolic: true, force: true })
      .catch(after(oid ? `${written} and HEAD is not updated` : 'HEAD is not updated'));
  }
  if (oid) await drop(`${HEADS}${from}`).catch(after(written));
  for (const { what, write } of carry) {
    await write().catch(after(`branch is renamed${was}, but update of ${what} failed`));
  }
  return {};
}

/** A failure past the first write says what is done by then. */
const after = (done: string) => (error: unknown) => {
  const why = `${done}: ${error instanceof Error ? error.message : error}`;
  if (error instanceof VfsError) throw new VfsError(error.code, error.path, why, { cause: error });
  throw new Error(why, { cause: error });
};

/** All are judged by the refs as they stand, then each that may go is deleted on its own. */
async function remove(
  repo: BranchRepo,
  { names, remote, force }: Extract<BranchInput, { op: 'delete' }>,
): Promise<BranchResult> {
  const { fs, dir } = repo;
  const refs = await readRefs(repo);
  const refOf = (name: string) => `${remote ? 'refs/remotes/' : HEADS}${name}`;
  const heads = remote ? [] : await headsOf(repo);
  const current = await currentOf(repo);
  const head =
    current === undefined
      ? await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(orAbsent)
      : refs.get(`${HEADS}${current}`)?.oid;
  const cache = {};

  const judge = async (name: string): Promise<BranchDeletion> => {
    const refuse = (message: string, warnings: string[] = [], unmerged = false) => ({
      name,
      refusal: { message, unmerged },
      warnings,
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
    if (remote || force) return { name, deleted, warnings: [] };
    const within = async (oid: string) =>
      (await aheadBehind({ fs, dir, refs, cache }, at.oid, oid)).ahead === 0;
    const upstream = await upstreamOf(repo, name);
    const base = await tipOf({ fs, dir, refs, cache }, upstream);
    const inHead = head !== undefined && (await within(head));
    const merged = base ? await within(base) : inHead;
    const warnings: string[] = [];
    if (merged !== inHead) {
      warnings.push(
        merged
          ? `deleting branch '${name}' that has been merged to\n         '${upstream}', but not yet merged to HEAD`
          : `not deleting branch '${name}' that is not yet merged to\n         '${upstream}', even though it is merged to HEAD`,
      );
    }
    if (!merged) return refuse(`the branch '${name}' is not fully merged`, warnings, true);
    return { name, deleted, warnings };
  };
  const deletions: BranchDeletion[] = [];
  for (const name of names) deletions.push(await judge(name));

  // All is read before the first of them goes.
  const drop = await refDeleter(repo, refs);
  const config = { text: await configText(repo) };
  const going: { deletion: BranchDeletion; carry: Awaited<ReturnType<typeof carried>> }[] = [];
  for (const deletion of deletions) {
    if (deletion.refusal) continue;
    going.push({ deletion, carry: await carried(repo, config, refOf(deletion.name)) });
  }
  // Another git is at work on one of them: none goes, as in git.
  for (const path of ['packed-refs', ...going.map(({ deletion }) => refOf(deletion.name))]) {
    const lock = joinPath(await gitdirOf(fs, dir), `${path}.lock`);
    if (going.length === 0 || !(await fs.promises.lstat(lock).catch(absentOnProbe))) continue;
    for (const { deletion } of going.splice(0)) {
      const message = `could not delete '${deletion.name}': '${lock}' is there`;
      deletion.refusal = { message, unmerged: false };
    }
  }
  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
  for (const { deletion, carry } of going) {
    const { name, warnings } = deletion;
    try {
      await drop(refOf(name));
    } catch (error) {
      const message = `could not delete '${name}': ${messageOf(error)}`;
      deletion.refusal = { message, unmerged: false };
      continue;
    }
    for (const { what, write } of carry) {
      await write().catch((error: unknown) => {
        warnings.push(`update of ${what} failed: ${messageOf(error)}`);
      });
    }
  }
  return { deletions };
}

/** The commit an upstream is at; a tag can be one too. */
async function tipOf(repo: History, ref = ''): Promise<string | undefined> {
  const oid = repo.refs.get(ref)?.oid;
  return oid && commitUnder(repo, oid);
}

/** The local or the remote branches, by name. */
export async function listBranchEntries(
  repo: BranchRepo,
  { local, remote, verbose, follows, contains }: BranchQuery,
): Promise<BranchEntry[]> {
  const { fs, dir } = repo;
  const refs = await readRefs(repo);
  const cached: History = { fs, dir, refs, cache: {} };
  const wanted: string[] = [];
  for (const rev of contains ?? []) wanted.push(await repo.resolveRevision(rev, true));
  let entries: BranchEntry[] = [];
  const current = await currentOf(repo);
  if (local && current === undefined) {
    const oid = await git.resolveRef({ fs, dir, ref: 'HEAD' });
    const name = '(no branch)';
    entries.push({ kind: 'detached', name, ref: name, short: name, oid, current: true });
  }
  for (const [kind, prefix] of [
    ['local', HEADS],
    ['remote', 'refs/remotes/'],
  ] as const) {
    if (!(kind === 'local' ? local : remote)) continue;
    for (const ref of [...refs.keys()].filter((key) => key.startsWith(prefix)).sort(byBytes)) {
      const name = ref.slice(prefix.length);
      const { oid, target } = refs.get(ref) as { oid: string; target?: string };
      const isCurrent = kind === 'local' && name === current;
      const short = shortName(refs, ref);
      entries.push({ kind, name, ref, short, oid, current: isCurrent, target });
    }
  }
  if (contains) {
    // A remote branch may hold a tag.
    const commits = new Map<BranchEntry, string | undefined>();
    for (const entry of entries) commits.set(entry, await commitUnder(cached, entry.oid));
    const tips = [...commits.values()].filter((oid) => oid !== undefined);
    const having: ReadonlySet<string>[] = [];
    for (const oid of wanted) having.push(await tipsWith(cached, oid, tips));
    entries = entries.filter((entry) =>
      having.some((those) => those.has(commits.get(entry) ?? '')),
    );
  }
  if (follows) {
    for (const entry of entries) {
      if (entry.kind === 'local') entry.follows = await upstreamOf(repo, entry.name);
    }
  }
  if (!verbose) return entries;
  // One after another: a commit is read once for all of them.
  for (const [i, entry] of entries.entries()) {
    const ref = entry.kind === 'local' ? await upstreamOf(repo, entry.name) : undefined;
    entries[i] = {
      ...entry,
      subject: subjectOf((await commitOf(cached, entry.oid)).message),
      upstream: ref === undefined ? undefined : await standingOf(cached, entry.oid, ref),
    };
  }
  return entries;
}

/** What a branch follows and how far the two are apart; an unborn branch has its upstream gone. */
export async function branchUpstream(
  repo: Repo,
  name: string,
): Promise<BranchUpstream | undefined> {
  // An `[include]` does not stop `git status`. TODO(backlog: shell/git-status-other-forms)
  const upstream = await upstreamOf(repo, name, false);
  if (upstream === undefined) return undefined;
  const refs = await readRefs(repo);
  return standingOf({ ...repo, refs, cache: {} }, refs.get(`${HEADS}${name}`)?.oid, upstream);
}

/** How far a branch at `oid` is from the ref it follows. */
async function standingOf(
  repo: History,
  oid: string | undefined,
  upstream: string,
): Promise<BranchUpstream> {
  const name = shortName(repo.refs, upstream);
  const base = await tipOf(repo, upstream);
  if (!oid || !base) return { name, gone: true, ahead: 0, behind: 0 };
  // At one commit there is nothing to compare: git does not look at its parents.
  if (oid === base) return { name, gone: false, ahead: 0, behind: 0 };
  const { ahead, behind } = await aheadBehind(repo, oid, base);
  return { name, gone: false, ahead, behind };
}

const encoder = new TextEncoder();
/** git's order of refs: by their bytes, where JavaScript compares UTF-16 units. */
function byBytes(a: string, b: string): number {
  const [x, y] = [encoder.encode(a), encoder.encode(b)];
  const at = x.findIndex((byte, i) => byte !== y[i]);
  return at < 0 ? x.length - y.length : (x[at] as number) - (y[at] ?? -1);
}

const configText = async ({ fs, dir }: Repo): Promise<string> => (await configFile(fs, dir)).text;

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
      ? /^\[(branch|remote)( "[^"\\]*")?\]$/.test(line)
      : /^([#;].*|[a-z][a-z\d-]*( *=[^\t]*)?)?$/i.test(line) && !line.endsWith('\\');
    if ((ours && !usual) || (included && /^\[include/i.test(line))) {
      throw new NotImplementedError('git.config', `line ${i + 1} of .git/config`);
    }
  }
}

/** `.git/config`, and after it `config.worktree` where `extensions.worktreeConfig` is on. */
async function linksOf(repo: Repo): Promise<ReturnType<typeof linkEntries>> {
  const entries = linkEntries(await configText(repo));
  const asked = entries.filter(
    (entry) => sectionOf(entry) === 'extensions' && entry.name === 'worktreeconfig',
  );
  const on = asked.at(-1);
  if (!on || !isOn('extensions.worktreeConfig', on.value ?? 'true')) return entries;
  const path = joinPath(await gitdirOf(repo.fs, repo.dir), 'config.worktree');
  const more = await repo.fs.promises.readFile(path, 'utf8').catch(absentOnProbe);
  return [...entries, ...linkEntries(String(more || ''), '.git/config.worktree')];
}

/**
 * The ref a branch follows, by its config and what the remote fetches. `included`: a config that
 * takes in another file, which rifty does not read, is refused.
 */
async function upstreamOf(repo: Repo, name: string, included = true): Promise<string | undefined> {
  const entries = (await linksOf(repo)).map((entry) => ({
    ...entry,
    section: sectionOf(entry),
    value: entry.value ?? '',
  }));
  if (included && entries.some(({ section }) => /^include(if)?($|\.)/.test(section))) {
    throw new NotImplementedError('git.config', '[include] in .git/config');
  }
  const own = (key: string) =>
    entries.filter((entry) => entry.section === `branch.${name}` && entry.name === key);
  const remote = own('remote').at(-1)?.value;
  // Of several, which `branch -M` onto a branch with an upstream leaves, git takes the first.
  const merge = own('merge')[0]?.value;
  if (!remote || !merge) return undefined;
  if (remote === '.') return merge;
  const specs = entries
    .filter((entry) => entry.section.startsWith('remote.') && entry.name === 'fetch')
    .map(({ section, value }) => refspecOf(section.slice('remote.'.length), value));
  for (const spec of specs) {
    const ref = spec.remote === remote && spec.kept && mapRef(spec.branch, spec.kept, merge);
    if (ref) return ref;
  }
  return undefined;
}

/**
 * What goes with a renamed or deleted branch: the reflog git wrote and its section of `.git/config`,
 * also by the name of a remote branch, as in git. All is read here; `write` writes.
 */
async function carried({ fs, dir }: Repo, config: { text: string }, ref: string, to?: string) {
  const io = fs.promises;
  const gitdir = await gitdirOf(fs, dir);
  const name = ref.replace(/^refs\/(heads|remotes)\//, '');
  const path = joinPath(gitdir, 'logs', ref);
  const log = (await io.lstat(path).catch(absentOnProbe)) || undefined;
  const entries = log?.isFile() ? await io.readFile(path) : undefined;
  const next = to === undefined ? undefined : joinPath(gitdir, 'logs', HEADS, to);
  if (next) await assertNoLink(fs, path);
  if (next) await assertNoLink(fs, next);
  const moveLog = async () => {
    if (entries === undefined) return;
    if (next !== undefined) {
      await clearDirectory(fs, next);
      await new FileSystem(fs).write(next, entries);
    }
    await io.unlink(path);
  };
  const moveSection = async () => {
    const text = withSection(config.text, name, to);
    if (text !== config.text) await io.writeFile(joinPath(gitdir, 'config'), text);
    config.text = text;
  };
  return [
    { what: 'reflog', write: moveLog },
    { what: 'config-file', write: moveSection },
  ];
}

/**
 * The config with the section of a branch renamed or taken out. By its text: isomorphic-git
 * rewrites known keys only, and a branch may have others (`description`, `pushRemote`).
 */
function withSection(text: string, name: string, to?: string): string {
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
  return lines.join('');
}
