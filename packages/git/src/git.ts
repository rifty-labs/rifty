/**
 * `makeGit` — typed facade over isomorphic-git, bound to one VFS-backed repo
 * (`{ fs, dir }`). LOCAL porcelain + the NETWORK verbs (clone/fetch/pull/push)
 * over smart-HTTP via `@riftydev/net`. Non-smart-HTTP transports (ssh/git/…) and
 * the browser cross-origin-without-proxy wall loud-throw {@link NotImplementedError}
 * (see {@link assertSupportedTransport} / {@link assertCorsReachable}) — never a
 * silent stub. Underlying isomorphic-git network errors surface via
 * {@link mapGitNetworkError} (rethrown, never swallowed).
 */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import git, {
  Errors,
  type GitAuth,
  type FsClient,
  type ServerRef,
  type TreeEntry,
  type WalkerEntry,
} from 'isomorphic-git';
import { addPaths } from './add.ts';
import { changeBranch, listBranchEntries } from './branch.ts';
import { getGitCorsProxyUrl } from './cors-proxy.ts';
import {
  AuthenticationFailedError,
  NotCommitError,
  PathspecError,
  assertCorsReachable,
  assertSupportedTransport,
  escapedLogin,
  mapGitNetworkError,
  withoutLogins,
} from './errors.ts';
import {
  type OperationFs,
  absentOnProbe,
  carryExactReadFailures,
  guardSurface,
} from './exact-read-failures.ts';
import { worktreeLinksAsLeaves } from './fs-adapter.ts';
import { pushTarget } from './git-push.ts';
import { stashChanges } from './git-stash.ts';
import { history } from './history.ts';
import { riftyGitHttp } from './http-plugin.ts';
import { changesFor } from './left-behind.ts';
import { lineDiff } from './line-diff.ts';
import { loginWhenAsked } from './login-when-asked.ts';
import { cherryPick, mergeRef } from './merge.ts';
import { firstUnmatched, pathspecMatch } from './pathspec.ts';
import { isRefName } from './ref-name.ts';
import { branchOf, readHead, refsMeant } from './refs.ts';
import { getSetting, removeRemote, setSetting } from './repo-config.ts';
import { type Written, resetIndex, unmergedPaths } from './reset-index.ts';
import { shallowCommits } from './shallow.ts';
import { clearStashes, listStashes } from './stash-log.ts';
import { ignoredPaths, isGitStatusMatrixCode, statusMatrix, statusSkips } from './status.ts';
import { guessRemoteBranch, switchRef } from './switch-ref.ts';
import { gitdirOf } from './switch-tree.ts';
import type {
  BranchEntry,
  BranchInput,
  BranchQuery,
  BranchResult,
  CheckoutInput,
  CheckoutResult,
  CherryPickInput,
  CloneArgs,
  DiffEntry,
  DiffInput,
  FetchArgs,
  GitIdentity,
  LogEntry,
  LogOptions,
  MakeGitOptions,
  MergeInput,
  MergeSummary,
  PullArgs,
  PushArgs,
  RemoteEntry,
  ResetInput,
  ShowObject,
  StashEntry,
  StashOp,
  StatusEntry,
  TagInput,
} from './types.ts';
import {
  type BlobRef,
  planWorktreeChanges,
  statOfWritten,
  writeWorktreeEntry,
} from './worktree-entry.ts';

/** Args for {@link Git.commit} — committer defaults to author; `amend` replaces HEAD. */
export interface CommitArgs {
  message: string;
  author: GitIdentity;
  committer?: GitIdentity;
  parents?: string[];
  /** Replace HEAD instead of adding a child (parent preserved). For `commit --amend`. */
  amend?: boolean;
}

interface WorktreePlan {
  current: string[];
  target: BlobRef[];
}

/** git's binary heuristic: a NUL byte in the first 8000 bytes ⇒ binary. */
function isBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/** The facade surface returned by {@link makeGit}. */
export interface Git {
  init(): Promise<void>;
  /** Name many files in one call: each call reads and writes the whole index. */
  add(filepath: string | readonly string[], opts?: { force?: boolean }): Promise<void>;
  remove(filepath: string): Promise<void>;
  status(): Promise<StatusEntry[]>;
  commit(args: CommitArgs): Promise<string>;
  log(args?: LogOptions): Promise<LogEntry[]>;
  /** Read a local git config value (`getConfig`), undefined if unset. */
  getConfig(path: string): Promise<string | undefined>;
  /** Write a local git config value into `.git/config`. */
  setConfig(path: string, value: string): Promise<void>;
  /**
   * The index takes HEAD's entries for what `pathspecs` name in either: `restore --staged`,
   * `reset <path>`. `noMatch` hears of one that names nothing before a write; a throw stops it.
   */
  unstage(
    pathspecs: string | readonly string[],
    noMatch?: (pathspec: string) => void,
  ): Promise<void>;
  currentBranch(): Promise<string | undefined>;
  listBranches(): Promise<string[]>;
  /** Branches as `git branch` lists them. */
  branches(which: BranchQuery): Promise<BranchEntry[]>;
  /** Make, rename or delete a branch, or set what it follows; HEAD follows a rename. */
  branch(input: BranchInput): Promise<BranchResult>;
  resolveRef(ref: string): Promise<string>;
  /** `asGit`: refuse where git goes by a replacement of what is on the way, not by what is stored. */
  resolveRevision(rev: string, asGit?: boolean): Promise<string>;
  /** As {@link resolveRevision}, a tag's own object left unpeeled. */
  resolveObjectRevision(rev: string): Promise<string>;
  hashBlob(object: Uint8Array | string): Promise<string>;
  /** Paths tracked in the index (or in `ref`'s tree, unused here). */
  listFiles(): Promise<string[]>;
  /** Paths a conflict left unmerged in the index. */
  unmergedPaths(): Promise<string[]>;
  /** True only when `status()` provably skips repo-relative `path`. */
  statusSkips(path: string): Promise<boolean>;
  /** Those of the repo-relative `paths` that a rule covers as they stand on the disk, tracked or not. */
  ignored(paths: readonly string[]): Promise<string[]>;
  /**
   * The start point `checkout <name>` takes from the one remote that has the branch, by
   * `checkout.guess` and `checkout.defaultRemote`; `file` is a repo path that may mean instead.
   */
  guessRemoteBranch(name: string, file?: string): Promise<string | undefined>;
  /** Switch branch / detach HEAD, or restore worktree paths. See {@link CheckoutInput}. */
  checkout(input: CheckoutInput): Promise<CheckoutResult>;
  diff(input?: DiffInput): Promise<DiffEntry[]>;
  reset(input: ResetInput): Promise<void>;
  show(rev: string): Promise<ShowObject>;
  listTags(): Promise<string[]>;
  createTag(input: TagInput): Promise<void>;
  deleteTag(name: string): Promise<void>;
  listRemotes(): Promise<RemoteEntry[]>;
  addRemote(remote: string, url: string): Promise<void>;
  deleteRemote(remote: string): Promise<void>;
  lsRemote(args: { url: string; prefix?: string; forPush?: boolean }): Promise<ServerRef[]>;
  merge(input: MergeInput): Promise<MergeSummary>;
  cherryPick(input: CherryPickInput): Promise<string>;
  stash(op: StashOp, message?: string, refIdx?: number): Promise<string | StashEntry[] | undefined>;
  /** Clone a smart-HTTP remote into `dir`. ssh/git/… → NotImplementedError. */
  clone(args: CloneArgs): Promise<void>;
  /** Fetch from a remote (`url` optional → remote config). */
  fetch(args?: FetchArgs): Promise<void>;
  /** Fetch + merge into the current branch (`url` optional → remote config). */
  pull(args: PullArgs & { author: GitIdentity }): Promise<void>;
  /** Push to a remote (`url`/`remote` optional → config). Answers the refs written on the server. */
  push(args?: PushArgs): Promise<string[]>;
}

export function makeGit(opts: MakeGitOptions): Git {
  // No facade operation settles while hiding a non-absence storage read
  // failure — reads funnel through the exact-read-failure carrier (ADR-0357).
  // Each call builds its method anew: bind once what the caller can change meanwhile.
  const bound: Bound = {
    fs: opts.fs,
    dir: opts.dir,
    http: opts.http ?? riftyGitHttp(),
    corsProxy: opts.corsProxy ?? getGitCorsProxyUrl(),
  };
  return guardSurface(
    (own) => gitOver(opts, bound, own),
    carryExactReadFailures(worktreeLinksAsLeaves(opts.fs, opts.dir)),
  );
}

type Bound = Required<Pick<MakeGitOptions, 'fs' | 'dir' | 'http' | 'corsProxy'>>;

/** The facade over the fs of one operation. */
function gitOver(opts: MakeGitOptions, bound: Bound, carrier: OperationFs): Git {
  // isomorphic-git types fs as a union of callback and promise clients.
  const fs = carrier.fs as unknown as FsClient;
  // Facade-issued workdir mutations honor the same fail-stop gate; only the
  // clone-failure cleanup (removeTree) stays raw — cleanup must not be blocked.
  const gatedFs = carrier.fs.promises;
  // The network transport: http plugin, CORS proxy (D-004), and an onAuth bridge
  // from our narrowed GitAuthProvider to isomorphic-git's callback.
  const { dir, corsProxy } = bound;
  const repo = { fs: carrier.fs, dir };
  const onAuthFailure = (url: string): never => {
    throw new AuthenticationFailedError(url);
  };
  // Asked with the login of the address when the server refused it.
  const onAuth = (url: string, { username, password }: GitAuth) =>
    opts.onAuth?.(url) ?? (username || password ? onAuthFailure(url) : undefined);
  const net = { http: loginWhenAsked(bound.http), corsProxy, onAuth, onAuthFailure };

  const curBranch = (): Promise<string | undefined> =>
    git.currentBranch({ fs, dir }).then((b) => b || undefined);

  /** Worktree absolute path for a repo-relative `path` (single-slash join). */
  const abs = (path: string): string => `${dir}/${path}`.replace(/\/+/g, '/');

  /** Publish one complete, deterministic worktree plan to the host policy. */
  const assertPortableWorktreePaths = async (paths: Iterable<string>) => {
    if (opts.assertPortablePaths === undefined) return;
    const absolute = [...new Set(paths)].sort().map(abs);
    await opts.assertPortablePaths(absolute);
  };

  /** `path` matches any of `specs` (exact or directory-prefix). */
  const specMatches = (path: string, specs: string[]): boolean =>
    specs.some((s) => pathspecMatch(path, s));

  const toLogEntry = ({
    oid,
    commit,
  }: {
    oid: string;
    commit: {
      message: string;
      author: GitIdentity;
      committer: GitIdentity;
      tree: string;
      parent: string[];
    };
  }): LogEntry => ({
    oid,
    message: commit.message,
    author: commit.author,
    committer: commit.committer,
    tree: commit.tree,
    parents: commit.parent,
  });

  const readCommit = async (oid: string): Promise<LogEntry> => {
    const read = await git.readCommit({ fs, dir, oid: await peelTagToCommit(oid) });
    const entry = toLogEntry(read);
    const cut = (await shallowCommits({ fs: carrier.fs, dir })).has(read.oid);
    return cut ? { ...entry, parents: [] } : entry;
  };

  const resolvePlain = async (ref: string): Promise<string> => {
    if (/^[0-9a-f]{40}$/i.test(ref)) return ref.toLowerCase();
    const [named] = await refsMeant({ fs: carrier.fs, dir }, ref);
    if (named) return named.oid;
    // A branch `1234` comes before the commit whose id starts so.
    if (!/^[0-9a-f]{4,39}$/i.test(ref)) throw new Errors.NotFoundError(ref);
    return git.expandOid({ fs, dir, oid: ref.toLowerCase() });
  };

  type Seen = (oid: string) => Promise<unknown>;
  const peelTag = async (oid: string, see?: Seen): Promise<{ oid: string; type: string }> => {
    let current = oid;
    const seen = new Set<string>();
    while (true) {
      if (seen.has(current)) throw new Error(`tag cycle while peeling ${oid}`);
      seen.add(current);
      await see?.(current);
      const obj = await git.readObject({ fs, dir, oid: current, format: 'parsed' });
      if (obj.type !== 'tag') return { oid: current, type: obj.type };
      const tag = obj.object as { object: string };
      current = tag.object;
    }
  };

  const peelTagToCommit = async (oid: string, see?: Seen): Promise<string> => {
    const peeled = await peelTag(oid, see);
    if (peeled.type !== 'commit') {
      throw new NotCommitError(peeled.oid, peeled.type);
    }
    return peeled.oid;
  };

  const resolveRevision = async (rev: string, asGit = false): Promise<string> => {
    if (rev.includes('@{')) {
      throw new NotImplementedError('git.revspec.reflog', `unsupported reflog revspec: ${rev}`);
    }
    if (/\^\{/.test(rev)) {
      throw new NotImplementedError('git.revspec.peel', `unsupported peel revspec: ${rev}`);
    }
    const repo = { fs: carrier.fs, dir, cache: {} };
    const see = asGit ? (at: string) => changesFor(repo, at) : undefined;
    const firstMarker = rev.search(/[~^]/);
    if (firstMarker === -1) return peelTagToCommit(await resolvePlain(rev), see);
    let oid = await peelTagToCommit(await resolvePlain(rev.slice(0, firstMarker)), see);
    const shallow = await shallowCommits(repo);
    const cache = {}; // Else each step reads the index of the pack again.
    const parentsOf = async (at: string) => {
      await see?.(at);
      return shallow.has(at)
        ? []
        : (await git.readCommit({ fs, dir, oid: at, cache })).commit.parent;
    };
    let i = firstMarker;
    while (i < rev.length) {
      const op = rev[i];
      i += 1;
      let digits = '';
      while (i < rev.length && /\d/.test(rev[i] as string)) {
        digits += rev[i] as string;
        i += 1;
      }
      if (digits === '' && i < rev.length && /[{}:A-Za-z_/-]/.test(rev[i] as string)) {
        throw new NotImplementedError('git.revspec.syntax', `unsupported revspec: ${rev}`);
      }
      if (op === '~') {
        const n = digits === '' ? 1 : Number(digits);
        for (let step = 0; step < n; step++) {
          const [parent] = await parentsOf(oid);
          if (parent === undefined) throw new Error(`revision ${rev} has no parent`);
          oid = parent;
        }
      } else if (op === '^') {
        if (digits !== '' && Number(digits) === 0) continue;
        const parentIndex = digits === '' ? 0 : Number(digits) - 1;
        const parent = (await parentsOf(oid))[parentIndex];
        if (parent === undefined)
          throw new Error(`revision ${rev} has no parent ${parentIndex + 1}`);
        oid = parent;
      } else {
        throw new NotImplementedError('git.revspec.syntax', `unsupported revspec: ${rev}`);
      }
    }
    return oid;
  };

  const resolveObjectRevision = async (rev: string): Promise<string> => {
    if (rev.includes('@{')) {
      throw new NotImplementedError('git.revspec.reflog', `unsupported reflog revspec: ${rev}`);
    }
    if (/\^\{/.test(rev)) {
      throw new NotImplementedError('git.revspec.peel', `unsupported peel revspec: ${rev}`);
    }
    return rev.search(/[~^]/) === -1 ? resolvePlain(rev) : resolveRevision(rev);
  };

  const allTreeBlobs = async (ref: string): Promise<BlobRef[]> => {
    const blobs: BlobRef[] = [];
    await git.walk({
      fs,
      dir,
      trees: [git.TREE({ ref })],
      map: async (filepath, [entry]): Promise<void> => {
        if (filepath === '.' || !entry || (await entry.type()) !== 'blob') return;
        blobs.push({ filepath, oid: await entry.oid(), mode: await entry.mode() });
      },
    });
    return blobs;
  };

  const allStageBlobs = async (): Promise<BlobRef[]> => {
    const blobs: BlobRef[] = [];
    await git.walk({
      fs,
      dir,
      trees: [git.STAGE()],
      map: async (filepath, [entry]): Promise<void> => {
        if (filepath === '.' || !entry || (await entry.type()) !== 'blob') return;
        blobs.push({ filepath, oid: await entry.oid(), mode: await entry.mode() });
      },
    });
    return blobs;
  };

  const stageBlob = async (
    filepath: string,
  ): Promise<{ readonly oid: string; readonly content: Uint8Array }> => {
    const match = (await allStageBlobs()).find((blob) => blob.filepath === filepath);
    if (!match) throw new Error(`Could not find :${filepath}.`);
    const { blob } = await git.readBlob({ fs, dir, oid: match.oid });
    return { oid: match.oid, content: blob };
  };

  const treeBlobsOrEmpty = async (ref: string): Promise<BlobRef[]> => {
    try {
      return await allTreeBlobs(await resolveRevision(ref));
    } catch (e) {
      if (
        ref === 'HEAD' &&
        e instanceof Error &&
        /Could not find|NotFound|resolve/.test(e.message)
      ) {
        return [];
      }
      throw e;
    }
  };

  const blobMapDiff = async (
    oldBlobs: BlobRef[],
    newBlobs: BlobRef[],
    pathspecs: string[] = [],
  ): Promise<DiffEntry[]> => {
    const decoder = new TextDecoder();
    const oldMap = new Map(oldBlobs.map((b) => [b.filepath, b.oid]));
    const newMap = new Map(newBlobs.map((b) => [b.filepath, b.oid]));
    const allPaths = [...new Set([...oldMap.keys(), ...newMap.keys()])].sort();
    const entries: DiffEntry[] = [];
    for (const filepath of allPaths) {
      if (pathspecs.length > 0 && !specMatches(filepath, pathspecs)) continue;
      const oldOid = oldMap.get(filepath);
      const newOid = newMap.get(filepath);
      if (oldOid === newOid) continue;
      const [oldBytes, newBytes] = await Promise.all([
        oldOid === undefined
          ? Promise.resolve(undefined)
          : git.readBlob({ fs, dir, oid: oldOid }).then((r) => r.blob),
        newOid === undefined
          ? Promise.resolve(undefined)
          : git.readBlob({ fs, dir, oid: newOid }).then((r) => r.blob),
      ]);
      if (oldBytes === undefined && newBytes !== undefined) {
        entries.push(
          isBinary(newBytes)
            ? { filepath, change: 'add', hunks: [], binary: true }
            : { filepath, change: 'add', hunks: lineDiff('', decoder.decode(newBytes)) },
        );
      } else if (oldBytes !== undefined && newBytes === undefined) {
        entries.push(
          isBinary(oldBytes)
            ? { filepath, change: 'delete', hunks: [], binary: true }
            : { filepath, change: 'delete', hunks: lineDiff(decoder.decode(oldBytes), '') },
        );
      } else if (oldBytes !== undefined && newBytes !== undefined) {
        entries.push(
          isBinary(oldBytes) || isBinary(newBytes)
            ? { filepath, change: 'modify', hunks: [], binary: true }
            : {
                filepath,
                change: 'modify',
                hunks: lineDiff(decoder.decode(oldBytes), decoder.decode(newBytes)),
              },
        );
      }
    }
    return entries;
  };

  const ensureParentDirs = async (filepath: string, blockers?: Set<string>): Promise<void> => {
    const full = abs(filepath);
    const parts = full.split('/').filter((p) => p.length > 0);
    let cur = '';
    for (const part of parts.slice(0, -1)) {
      cur = `${cur}/${part}`;
      if (blockers?.delete(cur)) await gatedFs.unlink(cur);
      await gatedFs.mkdir(cur).catch(() => undefined);
    }
  };

  const diffWalk = async (pathspecs: string[] = [], ref?: string): Promise<DiffEntry[]> => {
    // As in status, abandoned siblings can issue reads after the next command starts.
    const walkFs = carrier.statusFs();
    const entryBytes = async (entry: WalkerEntry): Promise<Uint8Array> => {
      const content = await entry.content();
      if (content !== undefined) return content;
      const { blob } = await git.readBlob({ fs: walkFs, dir, oid: await entry.oid() });
      return blob;
    };

    const decoder = new TextDecoder();
    const trees = [git.STAGE(), git.WORKDIR({ refresh: false })];
    if (ref !== undefined) trees.push(git.TREE({ ref }));
    const entries = await git.walk({
      fs: walkFs,
      dir,
      trees,
      // walk lists children before map. Only the index admits worktree paths.
      iterate: (walk, children) => {
        const paths = [];
        for (const child of children) {
          const [stage, , tree] = child;
          if (stage) paths.push(walk(child));
          else if (tree) {
            const refOnly: WalkerEntry[] = [];
            refOnly[2] = tree;
            paths.push(walk(refOnly));
          }
        }
        return Promise.all(paths);
      },
      map: async (filepath, [stage, workdir, tree]): Promise<DiffEntry | undefined> => {
        if (filepath === '.') return undefined;
        const oldEntry = ref === undefined ? stage : tree;
        const newEntry = stage && (await stage.type()) === 'blob' ? (workdir ?? null) : null;
        const oldBlob = oldEntry && (await oldEntry.type()) === 'blob';
        const newBlob = newEntry && (await newEntry.type()) === 'blob';
        if (pathspecs.length > 0 && !specMatches(filepath, pathspecs)) return undefined;

        if (oldBlob && newBlob && newEntry !== null) {
          const [oldOid, newOid] = await Promise.all([oldEntry.oid(), newEntry.oid()]);
          if (oldOid === newOid) return undefined;
          const [oldBytes, newBytes] = await Promise.all([
            entryBytes(oldEntry),
            entryBytes(newEntry),
          ]);
          if (isBinary(oldBytes) || isBinary(newBytes)) {
            return { filepath, change: 'modify', hunks: [], binary: true };
          }
          return {
            filepath,
            change: 'modify',
            hunks: lineDiff(decoder.decode(oldBytes), decoder.decode(newBytes)),
          };
        }
        if (oldBlob && !newBlob) {
          const oldBytes = await entryBytes(oldEntry);
          if (isBinary(oldBytes)) return { filepath, change: 'delete', hunks: [], binary: true };
          return { filepath, change: 'delete', hunks: lineDiff(decoder.decode(oldBytes), '') };
        }
        if (!oldBlob && newBlob && newEntry !== null) {
          const newBytes = await entryBytes(newEntry);
          if (isBinary(newBytes)) return { filepath, change: 'add', hunks: [], binary: true };
          return { filepath, change: 'add', hunks: lineDiff('', decoder.decode(newBytes)) };
        }
        return undefined;
      },
    });
    return entries as DiffEntry[];
  };

  const planWorkdirTo = async (ref: string): Promise<WorktreePlan> => {
    const [current, target] = await Promise.all([git.listFiles({ fs, dir }), allTreeBlobs(ref)]);
    return { current, target };
  };

  const applyWorkdirPlan = async ({ current, target }: WorktreePlan): Promise<Written> => {
    const written: Written = new Map();
    const targetPaths = new Set(target.map((b) => b.filepath));
    const removed = current.filter((path) => !targetPaths.has(path));
    const { unlink } = await planWorktreeChanges(gatedFs, abs, new Set(), removed);
    for (const path of unlink) await gatedFs.unlink(abs(path));
    for (const { filepath, oid, mode } of target) {
      const { blob } = await git.readBlob({ fs, dir, oid });
      await ensureParentDirs(filepath);
      await writeWorktreeEntry(gatedFs, abs(filepath), mode, blob);
      const stat = await statOfWritten(gatedFs, abs(filepath), blob);
      if (stat) written.set(filepath, stat);
    }
    return written;
  };

  const resetWorkdirTo = async (ref: string, preflight = true): Promise<Written> => {
    const plan = await planWorkdirTo(ref);
    if (preflight) {
      await assertPortableWorktreePaths([
        ...plan.current,
        ...plan.target.map(({ filepath }) => filepath),
      ]);
    }
    return applyWorkdirPlan(plan);
  };

  /** Conservative path-name closure for tree-merging porcelain. */
  const preflightTreeUnion = async (refs: string[]): Promise<void> => {
    if (opts.assertPortablePaths === undefined) return;
    const [current, ...trees] = await Promise.all([
      git.listFiles({ fs, dir }),
      ...refs.map((ref) => allTreeBlobs(ref)),
    ]);
    await assertPortableWorktreePaths([
      ...current,
      ...trees.flatMap((tree) => tree.map(({ filepath }) => filepath)),
    ]);
  };

  /** isomorphic-git's own clone-failure cleanup, past the write gate that refuses it: all it can. */
  const removeTree = async (path: string): Promise<void> => {
    let stat: Awaited<ReturnType<typeof bound.fs.promises.lstat>>;
    try {
      stat = await bound.fs.promises.lstat(path);
    } catch {
      return;
    }
    if (!stat.isDirectory()) {
      await bound.fs.promises.unlink(path);
      return;
    }
    for (const name of await bound.fs.promises.readdir(path)) {
      await removeTree(`${path}/${name}`.replace(/\/+/g, '/')).catch(() => undefined);
    }
    await bound.fs.promises.rmdir(path);
  };

  /** `path` is a file or a directory with one below it. A failed read is an error, never «no». */
  const holdsFile = async (path: string): Promise<boolean> => {
    const stat = await gatedFs.lstat(path).catch(absentOnProbe);
    if (!stat || !stat.isDirectory()) return stat !== false;
    for (const name of await gatedFs.readdir(path))
      if (await holdsFile(`${path}/${name}`)) return true;
    return false;
  };

  const moveHeadTo = async (oid: string): Promise<void> => {
    const { ref } = await readHead(repo);
    await git.writeRef({ fs, dir, ref, value: await peelTagToCommit(oid), force: true });
  };

  const mergeRepo = {
    fs: carrier.fs,
    dir,
    resolveRevision,
    moveHeadTo,
    preflight: preflightTreeUnion,
  };

  const assertAllMatched = (specs: string[], files: string[]): void => {
    if (specs.some((s) => !files.some((p) => pathspecMatch(p, s))))
      throw new PathspecError(firstUnmatched(specs, files));
  };

  async function restore(
    input: Extract<CheckoutInput, { op: 'restore' }>,
  ): Promise<CheckoutResult> {
    const { pathspecs, source } = input;
    const ref = source === undefined ? undefined : await resolveRevision(source);
    const entries = ref === undefined ? await allStageBlobs() : await allTreeBlobs(ref);
    const matched = entries.filter((b) => specMatches(b.filepath, pathspecs));
    const restored = matched.map((b) => b.filepath);
    const target = new Set(restored);
    const remove = input.removeMissing
      ? (await git.listFiles({ fs, dir })).filter(
          (p) => specMatches(p, pathspecs) && !target.has(p),
        )
      : [];
    assertAllMatched(pathspecs, [...restored, ...remove]);

    const plan = input.removeMissing
      ? await planWorktreeChanges(gatedFs, abs, target, remove)
      : undefined;
    const blockers = plan?.blockers ?? new Set<string>();
    await assertPortableWorktreePaths([
      ...restored,
      ...remove,
      ...blockers,
      ...(plan?.directories ?? []),
    ]);
    // Read the replacements before discarding staged descendants or their index entries.
    const blobs = new Map<string, Uint8Array>();
    if (remove.length || blockers.size || plan?.directories.length) {
      for (const { oid } of matched)
        if (!blobs.has(oid)) blobs.set(oid, (await git.readBlob({ fs, dir, oid })).blob);
    }
    if (plan) {
      for (const path of plan.unlink) if (!blockers.has(path)) await gatedFs.unlink(abs(path));
      for (const path of plan.directories) await gatedFs.rmdir(abs(path));
    }
    const blockedPaths = new Set([...blockers].map(abs));
    const written: Written = new Map();
    for (const { filepath, oid, mode } of matched) {
      const blob = blobs.get(oid) ?? (await git.readBlob({ fs, dir, oid })).blob;
      await ensureParentDirs(filepath, blockedPaths);
      await writeWorktreeEntry(gatedFs, abs(filepath), mode, blob);
      if (input.removeMissing) {
        const stat = await statOfWritten(gatedFs, abs(filepath), blob);
        if (stat) written.set(filepath, stat);
      } else if (source !== undefined) await git.add({ fs, dir, filepath, force: true });
    }
    if (input.removeMissing) await resetIndex(repo, ref, { pathspecs, written });
    return { op: 'restore', restored };
  }

  /** The address, given or of the remote, and the remote whose refs are written. */
  const placeOf = async ({ url, remote, ref }: FetchArgs | PushArgs, push = false) => {
    const first = async (...paths: (string | false)[]): Promise<string | undefined> => {
      for (const path of paths) {
        const value: unknown = path && (await git.getConfig({ fs, dir, path }));
        if (value) return String(value);
      }
      return undefined;
    };
    const name = remote || (await first(`branch.${ref || (await curBranch())}.remote`)) || 'origin';
    // The config may name an address or `.` there, and isomorphic-git writes refs by that name.
    if (url) {
      const kept = isRefName(`refs/remotes/${name}`) ? name : 'origin';
      return { url: escapedLogin(url), remote: kept };
    }
    const found = await first(push && `remote.${name}.pushurl`, `remote.${name}.url`);
    return { url: found && escapedLogin(found), remote: name };
  };

  /** Every address a text of the network may name: the call's, the proxy's, the remotes'. */
  const addresses = async (url = ''): Promise<string[]> => {
    const known = [url, corsProxy];
    try {
      for (const remote of await git.listRemotes({ fs, dir })) {
        const path = `remote.${remote.remote}.pushurl`;
        known.push(remote.url, String(await git.getConfig({ fs, dir, path })));
      }
    } catch {
      // No repository, or no reading it: then no remote was named either.
    }
    return known;
  };

  return {
    async init() {
      const dotgit = joinPath(dir, '.git');
      const found = await gatedFs.stat(dotgit).catch(absentOnProbe);
      if (found !== false && found.isFile()) {
        // git leaves the repository the file names as it is. ENOENT without HEAD: it is none.
        const pointer = (await gatedFs.readFile(dotgit, 'utf8')) as string;
        await gatedFs.lstat(`${pointer.slice('gitdir: '.length)}/HEAD`);
        return;
      }
      const fresh = (await gatedFs.lstat(`${dotgit}/config`).catch(absentOnProbe)) === false;
      await git.init({ fs, dir, defaultBranch: 'main' });
      if (fresh) await git.setConfig({ fs, dir, path: 'core.ignorecase', value: 'false' });
    },
    async add(filepath, addOpts = {}) {
      const paths = typeof filepath === 'string' ? [filepath] : filepath;
      await addPaths(carrier.statusFs(), dir, paths, addOpts.force);
    },
    async remove(filepath) {
      await git.remove({ fs, dir, filepath });
    },
    async status() {
      const matrix = await statusMatrix(carrier.statusFs(), dir);
      return matrix.map(([filepath, head, workdir, stage]): StatusEntry => {
        const rawStatusMatrixCode = `${head}${workdir}${stage}`;
        return isGitStatusMatrixCode(rawStatusMatrixCode)
          ? { kind: 'supported', filepath, status: rawStatusMatrixCode }
          : { kind: 'unsupported', filepath, rawStatusMatrixCode };
      });
    },
    async commit({ message, author, committer, parents, amend }) {
      return git.commit({
        fs,
        dir,
        message,
        author,
        committer: committer ?? author,
        ...(parents ? { parent: parents } : {}),
        ...(amend ? { amend } : {}),
      });
    },
    getConfig(path) {
      return getSetting(carrier.fs, dir, path);
    },
    setConfig(path, value) {
      return setSetting(carrier.fs, dir, path, value);
    },
    async unstage(pathspecs, noMatch) {
      const [head] = await refsMeant(repo, 'HEAD');
      await resetIndex(repo, head?.oid, { pathspecs: [pathspecs].flat(), noMatch });
    },
    async log(args = {}) {
      if (args.depth === 0) return [];
      const commitOf = async (rev: string) => peelTagToCommit(await resolveRevision(rev));
      const from = await commitOf(args.ref || 'HEAD');
      const not = args.not === undefined ? undefined : await commitOf(args.not);
      const { depth, filepath: path } = args;
      return (await history({ fs: carrier.fs, dir }, { from, not, depth, path })).map(toLogEntry);
    },
    currentBranch() {
      return curBranch();
    },
    listBranches() {
      return git.listBranches({ fs, dir });
    },
    resolveRef(ref) {
      return git.resolveRef({ fs, dir, ref });
    },
    resolveRevision,
    resolveObjectRevision,
    async hashBlob(object) {
      const blob = typeof object === 'string' ? new TextEncoder().encode(object) : object;
      const { oid } = await git.hashBlob({ object: blob });
      return oid;
    },
    listFiles: () => git.listFiles({ fs, dir }),
    unmergedPaths: () => unmergedPaths(carrier.fs, dir),
    statusSkips: (path) => statusSkips(carrier.fs, dir, path),
    ignored: (paths) => ignoredPaths(carrier.fs, dir, paths),
    branches: (which) => listBranchEntries({ fs: carrier.fs, dir, resolveRevision }, which),
    branch: (input) => changeBranch({ fs: carrier.fs, dir, resolveRevision }, input),
    guessRemoteBranch: (name, file) => guessRemoteBranch({ fs: carrier.fs, dir }, name, file),
    async checkout(input): Promise<CheckoutResult> {
      if (input.op === 'switch') {
        const preflight = preflightTreeUnion;
        return switchRef(
          { fs: carrier.fs, statusFs: carrier.statusFs, dir, resolveRevision, preflight },
          input,
        );
      }
      return restore(input);
    },
    async diff(input = { kind: 'unstaged' }) {
      switch (input.kind) {
        case 'unstaged':
          return diffWalk(input.pathspecs);
        case 'staged':
          return blobMapDiff(
            await treeBlobsOrEmpty(input.ref ?? 'HEAD'),
            await allStageBlobs(),
            input.pathspecs,
          );
        case 'head-workdir':
          return diffWalk(input.pathspecs, 'HEAD');
        case 'ref-workdir':
          return diffWalk(input.pathspecs, await resolveRevision(input.ref));
        case 'refs':
          return blobMapDiff(
            await allTreeBlobs(await resolveRevision(input.oldRef)),
            await allTreeBlobs(await resolveRevision(input.newRef)),
            input.pathspecs,
          );
      }
    },
    async reset(input) {
      // Before a write: a broken branch cannot be moved.
      await readHead(repo);
      const oid = await resolveRevision(input.target);
      const written = input.mode === 'hard' ? await resetWorkdirTo(oid) : undefined;
      if (input.mode !== 'soft') await resetIndex(repo, oid, { written });
      await moveHeadTo(oid);
    },
    async show(rev) {
      const colon = rev.indexOf(':');
      if (colon === 0) {
        const { oid, content } = await stageBlob(rev.slice(1));
        return { type: 'blob', oid, content };
      }
      if (colon > 0) {
        const oid = await resolveRevision(rev.slice(0, colon));
        const filepath = rev.slice(colon + 1);
        const { blob } = await git.readBlob({ fs, dir, oid, filepath });
        const { oid: blobOid } = await git.hashBlob({ object: blob });
        return { type: 'blob', oid: blobOid, content: blob };
      }
      const oid = await resolveObjectRevision(rev);
      const obj = await git.readObject({ fs, dir, oid, format: 'parsed' });
      if (obj.type === 'commit') {
        const commit = await readCommit(oid);
        const parent = commit.parents[0];
        return {
          type: 'commit',
          oid,
          commit,
          diff: await blobMapDiff(
            parent === undefined ? [] : await allTreeBlobs(parent),
            await allTreeBlobs(oid),
          ),
        };
      }
      if (obj.type === 'blob') {
        const { blob } = await git.readBlob({ fs, dir, oid });
        return { type: 'blob', oid, content: blob };
      }
      if (obj.type === 'tree') {
        const { tree } = await git.readTree({ fs, dir, oid });
        return {
          type: 'tree',
          oid,
          entries: tree.map((e: TreeEntry) => ({
            mode: e.mode,
            path: e.path,
            oid: e.oid,
            type: e.type,
          })),
        };
      }
      if (obj.type === 'tag') {
        const tag = obj.object as { object: string; type: string; tag: string; message: string };
        return {
          type: 'tag',
          oid,
          tag: { object: tag.object, type: tag.type, tag: tag.tag, message: tag.message },
        };
      }
      const { blob } = await git.readBlob({ fs, dir, oid });
      return { type: 'blob', oid, content: blob };
    },
    listTags() {
      return git.listTags({ fs, dir });
    },
    async createTag(input) {
      if (input.annotated) {
        if (input.message === undefined) {
          throw new NotImplementedError('git.tag.editor', 'annotated tag message requires editor');
        }
        await git.annotatedTag({
          fs,
          dir,
          ref: input.name,
          message: input.message,
          ...(input.object ? { object: input.object } : {}),
          ...(input.tagger ? { tagger: input.tagger } : {}),
          ...(input.force ? { force: true } : {}),
        });
        return;
      }
      await git.tag({
        fs,
        dir,
        ref: input.name,
        ...(input.object ? { object: input.object } : {}),
        ...(input.force ? { force: true } : {}),
      });
    },
    deleteTag(name) {
      return git.deleteTag({ fs, dir, ref: name });
    },
    listRemotes() {
      return git.listRemotes({ fs, dir });
    },
    addRemote(remote, url) {
      return git.addRemote({ fs, dir, remote, url });
    },
    deleteRemote(remote) {
      return removeRemote(carrier.fs, dir, remote);
    },
    async lsRemote(args) {
      assertSupportedTransport(args.url);
      assertCorsReachable(args.url, corsProxy);
      try {
        return await git.listServerRefs({
          ...net,
          url: escapedLogin(args.url),
          ...(args.prefix ? { prefix: args.prefix } : {}),
          ...(args.forPush ? { forPush: true } : {}),
        });
      } catch (e) {
        mapGitNetworkError(e, await addresses(args.url));
      }
    },
    async merge(input) {
      return mergeRef(mergeRepo, input);
    },
    async cherryPick(input) {
      return cherryPick(mergeRepo, input);
    },
    async stash(op, message, refIdx) {
      if (op !== 'list' && op !== 'clear') {
        return stashChanges(
          carrier.fs,
          dir,
          op,
          message,
          refIdx,
          abs,
          preflightTreeUnion,
          ensureParentDirs,
        );
      }
      const repo = { fs: carrier.fs, dir, gitdir: await gitdirOf(carrier.fs, dir) };
      if (op === 'list') return listStashes(repo);
      await clearStashes(repo);
    },
    async clone(args) {
      assertSupportedTransport(args.url);
      assertCorsReachable(args.url, corsProxy);
      // ADR-0357: a probe storage failure must not arm the cleanup below.
      const gitdir = await bound.fs.promises.lstat(abs('.git')).catch(absentOnProbe);
      // isomorphic-git would fetch, then check out the ref that is there, not the fetched one.
      // A `.git` file or link points at a repository elsewhere.
      if (
        gitdir &&
        (!gitdir.isDirectory() ||
          (await holdsFile(abs('.git/refs'))) ||
          (await holdsFile(abs('.git/packed-refs'))))
      )
        throw new Error(`destination path '${dir}' already exists and is not an empty directory.`);
      try {
        const splitCheckout = opts.assertPortablePaths !== undefined && args.noCheckout !== true;
        await git.clone({
          fs,
          ...net,
          dir,
          url: escapedLogin(args.url),
          ref: args.ref,
          singleBranch: args.singleBranch,
          depth: args.depth,
          noTags: args.noTags,
          noCheckout: splitCheckout ? true : args.noCheckout,
        });
        // As in init: isomorphic-git writes `true`, git finds that names here differ by case.
        if (!gitdir) await git.setConfig({ fs, dir, path: 'core.ignorecase', value: 'false' });
        if (splitCheckout) {
          const checkoutRef =
            (await curBranch()) ?? (await git.resolveRef({ fs, dir, ref: 'HEAD' }));
          await preflightTreeUnion([checkoutRef]);
          await git.checkout({ fs, dir, ref: checkoutRef });
        }
      } catch (e) {
        if (!gitdir) await removeTree(abs('.git')).catch(() => undefined);
        mapGitNetworkError(e, await addresses(args.url));
      }
    },
    async fetch(args = {}) {
      if (args.url !== undefined) {
        assertSupportedTransport(args.url);
        assertCorsReachable(args.url, corsProxy);
      }
      try {
        await git.fetch({
          fs,
          ...net,
          dir,
          ...(await placeOf(args)),
          ref: args.ref,
          remoteRef: args.remoteRef,
          singleBranch: args.singleBranch,
          depth: args.depth,
          tags: args.tags,
          prune: args.prune,
          pruneTags: args.pruneTags,
        });
      } catch (e) {
        mapGitNetworkError(e, await addresses(args.url));
      }
    },
    async pull(args) {
      if (args.url !== undefined) {
        assertSupportedTransport(args.url);
        assertCorsReachable(args.url, corsProxy);
      }
      try {
        const { url, remote, singleBranch, prune, pruneTags, author, cwd } = args;
        const ref = branchOf((await readHead(repo)).ref);
        // Only without both does the current branch say what to merge (`branch.<name>.merge`).
        const remoteRef = args.remoteRef ?? args.ref ?? (url === undefined ? undefined : 'HEAD');
        if (ref === undefined && remoteRef === undefined)
          throw new Error('You are not currently on a branch.');
        const place = await placeOf({ url, remote, ref });
        const from = { ...place, ref, remoteRef, singleBranch, prune, pruneTags };
        const { fetchHead, fetchHeadDescription } = await git.fetch({
          fs,
          ...net,
          dir,
          ...from,
        });
        if (fetchHead === null) throw new Error('git pull fetched no head');
        // The address as git writes it: history is shared, a password in it would be too.
        const described = withoutLogins(String(fetchHeadDescription), await addresses(url))
          .replace(/^branch 'HEAD' of /, '')
          .replace(/\/*$/, '');
        const message = `Merge ${described.replace(/\.git$/, '')}`;
        await mergeRef(mergeRepo, { theirs: fetchHead, author, message, cwd }, 'pull');
      } catch (e) {
        mapGitNetworkError(e, await addresses(args.url));
      }
    },
    async push(args = {}) {
      if (args.url !== undefined) {
        assertSupportedTransport(args.url);
        assertCorsReachable(args.url, corsProxy);
      }
      try {
        const { tags, ...named } = args;
        const alone = tags && args.ref === undefined && args.remoteRef === undefined;
        const each = (tags ?? []).map((ref) => ({ ...named, ref, remoteRef: ref, delete: false }));
        if (alone && each.length === 0) {
          // Nothing to send; git asks the receiver all the same. A deletion reads no ref here.
          const { remote } = await pushTarget({ fs: carrier.fs, dir }, { ...named, delete: true });
          const { url } = await placeOf({ url: args.url, remote }, true);
          if (!url) throw new Error('No configured push destination.');
          assertSupportedTransport(url);
          assertCorsReachable(url, corsProxy);
          await git.listServerRefs({ ...net, url, forPush: true, protocolVersion: 1 });
          return [];
        }
        const sent: string[] = [];
        // Read once: all of it goes to one address.
        let place: Awaited<ReturnType<typeof placeOf>> | undefined;
        for (const one of alone ? each : [named, ...each]) {
          if (sent.includes(one.ref ?? '')) continue;
          const target = await pushTarget({ fs: carrier.fs, dir }, one);
          place ??= await placeOf({ url: args.url, remote: target.remote }, true);
          const { refs } = await git.push({
            fs,
            ...net,
            dir,
            ...target,
            ...place,
            force: args.force,
            delete: one.delete,
          });
          sent.push(...Object.keys(refs));
        }
        return sent;
      } catch (e) {
        mapGitNetworkError(e, await addresses(args.url));
      }
    },
  };
}
