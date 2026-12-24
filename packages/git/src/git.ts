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
import git, {
  type FsClient,
  type HttpClient,
  type ServerRef,
  type TreeEntry,
  type WalkerEntry,
} from 'isomorphic-git';
import { addPath } from './add.ts';
import { changeBranch, listBranchEntries } from './branch.ts';
import { urlSetting } from './config-text.ts';
import { getGitCorsProxyUrl } from './cors-proxy.ts';
import { createTag } from './create-tag.ts';
import {
  NotCommitError,
  PathspecError,
  PullTargetError,
  assertCorsReachable,
  assertSupportedTransport,
  isGitNotFound,
  mapGitNetworkError,
  withoutLogins,
} from './errors.ts';
import { absentOnProbe, carryExactReadFailures, guardSurface } from './exact-read-failures.ts';
import { readFetchHead, writeFetchHead } from './fetch-head.ts';
import { worktreeLinksAsLeaves } from './fs-adapter.ts';
import { pushTarget } from './git-push.ts';
import { stashChanges } from './git-stash.ts';
import { riftyGitHttp } from './http-plugin.ts';
import { shallowOf } from './left-behind.ts';
import { lineDiff } from './line-diff.ts';
import { cherryPick, firstPull, mergeRef } from './merge.ts';
import { moveEntry, unmergedFiles } from './move-entry.ts';
import { followOneBranch, followsRemote, narrow, onlyBranch } from './one-branch.ts';
import { firstUnmatched, pathspecMatch } from './pathspec.ts';
import { pushRefs } from './push-refs.ts';
import { getSetting, removeRemote, setSetting } from './repo-config.ts';
import { isGitStatusMatrixCode, statusMatrix, statusSkips } from './status.ts';
import { follow, guessRemoteBranch, orAbsent, switchRef } from './switch-ref.ts';
import type {
  BranchEntry,
  BranchInput,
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
  PushChoice,
  PushTarget,
  PushedRef,
  RemoteEntry,
  ResetInput,
  ShowObject,
  StashEntry,
  StashOp,
  StatusEntry,
  TagInput,
} from './types.ts';
import { type BlobRef, planWorktreeChanges, writeWorktreeEntry } from './worktree-entry.ts';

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
  add(filepath: string, opts?: { force?: boolean }): Promise<void>;
  remove(filepath: string): Promise<void>;
  status(): Promise<StatusEntry[]>;
  commit(args: CommitArgs): Promise<string>;
  log(args?: LogOptions): Promise<LogEntry[]>;
  /** Read a local git config value (`getConfig`), undefined if unset. */
  getConfig(path: string): Promise<string | undefined>;
  /** Write a local git config value into `.git/config`. */
  setConfig(path: string, value: string): Promise<void>;
  /** The branch follows `branch` of `remote`: a name, or an address. */
  setUpstream(name: string, upstream: { remote: string; branch: string }): Promise<void>;
  /** Unstage one file (index stage 2→0), HEAD untouched. For `restore --staged`/`reset <file>`. */
  unstage(filepath: string): Promise<void>;
  currentBranch(): Promise<string | undefined>;
  listBranches(): Promise<string[]>;
  /** Branches as `git branch` lists them; `verbose` compares each with its upstream. */
  branches(which: { local: boolean; remote: boolean; verbose?: boolean }): Promise<BranchEntry[]>;
  /** Make, rename or delete a branch; HEAD follows a rename. */
  branch(input: BranchInput): Promise<BranchResult>;
  resolveRef(ref: string): Promise<string>;
  resolveRevision(rev: string): Promise<string>;
  hashBlob(object: Uint8Array | string): Promise<string>;
  /** Paths tracked in the index (or in `ref`'s tree, unused here). */
  listFiles(): Promise<string[]>;
  /** `git mv`'s part in the index: the staged entry under its new name, whatever the file holds. */
  move(from: string, to: string): Promise<void>;
  /** Paths whose merge conflict the index still holds. */
  unmergedFiles(): Promise<string[]>;
  /** True only when `status()` provably skips repo-relative `path`. */
  statusSkips(path: string): Promise<boolean>;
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
  /** `nested`: an annotated tag of a tag. */
  createTag(input: TagInput): Promise<{ readonly nested: boolean }>;
  deleteTag(name: string): Promise<void>;
  listRemotes(): Promise<RemoteEntry[]>;
  addRemote(remote: string, url: string): Promise<void>;
  deleteRemote(remote: string): Promise<void>;
  lsRemote(args: { url: string; prefix?: string; forPush?: boolean }): Promise<ServerRef[]>;
  merge(input: MergeInput): Promise<MergeSummary>;
  cherryPick(input: CherryPickInput): Promise<string>;
  stash(op: StashOp, message?: string, refIdx?: number): Promise<string | StashEntry[] | undefined>;
  /** Clone a smart-HTTP remote into `dir`. ssh/git/… → NotImplementedError. */
  clone(args: CloneArgs): Promise<{ empty: boolean }>;
  /** Fetch from a remote (`url` optional → remote config). */
  fetch(args?: FetchArgs): Promise<void>;
  /** Fetch + merge into the current branch (`url` optional → remote config). */
  pull(args: PullArgs & { author: GitIdentity }): Promise<void>;
  /** Where `git push` goes and what it sends there. */
  pushTarget(choice: PushChoice): Promise<PushTarget>;
  /** Sends what the refspecs name; what became of each ref. */
  push(args: PushArgs): Promise<PushedRef[]>;
}

export function makeGit(opts: MakeGitOptions): Git {
  // No facade operation settles while hiding a non-absence storage read
  // failure — reads funnel through the exact-read-failure carrier (ADR-0357).
  const carrier = carryExactReadFailures(worktreeLinksAsLeaves(opts.fs, opts.dir));
  // isomorphic-git types fs as a union of callback and promise clients.
  const fs = carrier.fs as unknown as FsClient;
  // Facade-issued workdir mutations honor the same fail-stop gate; only the
  // clone-failure cleanup (removeTree) stays raw — cleanup must not be blocked.
  const gatedFs = carrier.fs.promises;
  const dir = opts.dir;
  // Resolve the network transport once: http plugin, CORS proxy (D-004), and an
  // onAuth bridge from our narrowed GitAuthProvider to isomorphic-git's callback.
  // The plugin's `request.signal` is typed `AbortSignal` (narrower + more correct
  // than isomorphic-git's `signal?: object`); param-contravariance rejects the
  // narrowing, so cast once here at the boundary (same pattern as `fs` above).
  const http = (opts.http ?? riftyGitHttp()) as unknown as HttpClient;
  const corsProxy = opts.corsProxy ?? getGitCorsProxyUrl();
  const onAuth = opts.onAuth
    ? (url: string): { username: string; password?: string } | undefined => opts.onAuth?.(url)
    : undefined;

  /** The branch a remote's clone was made of alone; an address has none. */
  const followed = async ({ url, remote }: { url?: string; remote?: string }) =>
    url === undefined ? onlyBranch({ fs: carrier.fs, dir }, remote) : undefined;

  const curBranch = (): Promise<string | undefined> =>
    git.currentBranch({ fs, dir }).then((b) => b || undefined);

  /** `description`: what git calls the head fetched, in `FETCH_HEAD` and in the merge of it. */
  const fetchFrom = async (
    from: Omit<Parameters<typeof git.fetch>[0], 'fs' | 'http' | 'dir' | 'corsProxy' | 'onAuth'>,
    forMerge: boolean,
  ): Promise<{ fetchHead: string | null; description: string }> => {
    const repo = { fs: carrier.fs, dir };
    // isomorphic-git prunes, and writes tags, by what it was told to bring: then all of it.
    const alone = from.remoteRef !== undefined && !(from.tags || from.prune || from.pruneTags);
    // A fetch that fails leaves nothing of the one before.
    await writeFetchHead(repo, '');
    const { fetchHead, fetchHeadDescription } = await git.fetch({
      ...from,
      singleBranch: from.singleBranch || alone,
      // Else it asks for the remote's branch of this one's name, which may not be there.
      remoteRef: from.remoteRef ?? (forMerge ? undefined : 'HEAD'),
      fs,
      http,
      dir,
      corsProxy,
      onAuth,
    });
    // The address as git writes it: history is shared, a password in it would be too.
    const description = withoutLogins(String(fetchHeadDescription), await addresses(from.url))
      .replace(/^branch 'HEAD' of /, '')
      .replace(/\/*$/, '')
      .replace(/\.git$/, '');
    const mark = forMerge ? '' : 'not-for-merge';
    if (fetchHead !== null) await writeFetchHead(repo, `${fetchHead}\t${mark}\t${description}\n`);
    return { fetchHead, description };
  };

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

  const readCommit = async (oid: string): Promise<LogEntry> =>
    toLogEntry(await git.readCommit({ fs, dir, oid: await peelTagToCommit(oid) }));

  const resolvePlain = async (ref: string): Promise<string> => {
    if (/^[0-9a-f]{40}$/i.test(ref)) return ref.toLowerCase();
    if (ref === 'FETCH_HEAD') {
      const fetched = await readFetchHead({ fs: carrier.fs, dir });
      if (fetched === undefined) throw new git.Errors.NotFoundError(ref);
      return fetched.oid;
    }
    return git.resolveRef({ fs, dir, ref }).catch((error: unknown) => {
      // A branch `1234` comes before the commit whose id starts so.
      if (!isGitNotFound(error) || !/^[0-9a-f]{4,39}$/i.test(ref)) throw error;
      return git.expandOid({ fs, dir, oid: ref.toLowerCase() });
    });
  };

  const peelTag = async (oid: string): Promise<{ oid: string; type: string }> => {
    let current = oid;
    const seen = new Set<string>();
    while (true) {
      if (seen.has(current)) throw new Error(`tag cycle while peeling ${oid}`);
      seen.add(current);
      const obj = await git.readObject({ fs, dir, oid: current, format: 'parsed' });
      if (obj.type !== 'tag') return { oid: current, type: obj.type };
      const tag = obj.object as { object: string };
      current = tag.object;
    }
  };

  const peelTagToCommit = async (oid: string): Promise<string> => {
    const peeled = await peelTag(oid);
    if (peeled.type !== 'commit') {
      throw new NotCommitError(peeled.oid, peeled.type);
    }
    return peeled.oid;
  };

  const resolveRevision = async (rev: string): Promise<string> => {
    if (rev.includes('@{')) {
      throw new NotImplementedError('git.revspec.reflog', `unsupported reflog revspec: ${rev}`);
    }
    if (/\^\{/.test(rev)) {
      throw new NotImplementedError('git.revspec.peel', `unsupported peel revspec: ${rev}`);
    }
    const firstMarker = rev.search(/[~^]/);
    if (firstMarker === -1) return peelTagToCommit(await resolvePlain(rev));
    let oid = await peelTagToCommit(await resolvePlain(rev.slice(0, firstMarker)));
    const shallow = await shallowOf({ fs: carrier.fs, dir });
    const parentsOf = async (at: string) =>
      shallow.includes(at) ? [] : (await readCommit(at)).parents;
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

  const resetIndexTo = async (ref: string): Promise<void> => {
    const { current, target } = await planWorkdirTo(ref);
    const targetPaths = new Set(target.map((b) => b.filepath));
    for (const filepath of current) {
      if (!targetPaths.has(filepath))
        await git.remove({ fs, dir, filepath }).catch(() => undefined);
    }
    for (const { filepath } of target) {
      await git.resetIndex({ fs, dir, filepath, ref });
    }
  };

  const planWorkdirTo = async (ref: string): Promise<WorktreePlan> => {
    const [current, target] = await Promise.all([git.listFiles({ fs, dir }), allTreeBlobs(ref)]);
    return { current, target };
  };

  const applyWorkdirPlan = async ({ current, target }: WorktreePlan): Promise<void> => {
    const targetPaths = new Set(target.map((b) => b.filepath));
    const removed = current.filter((path) => !targetPaths.has(path));
    const { unlink } = await planWorktreeChanges(gatedFs, abs, new Set(), removed);
    for (const path of unlink) await gatedFs.unlink(abs(path));
    for (const { filepath, oid, mode } of target) {
      const { blob } = await git.readBlob({ fs, dir, oid });
      await ensureParentDirs(filepath);
      await writeWorktreeEntry(gatedFs, abs(filepath), mode, blob);
    }
  };

  const resetWorkdirTo = async (ref: string, preflight = true): Promise<void> => {
    const plan = await planWorkdirTo(ref);
    if (preflight) {
      await assertPortableWorktreePaths([
        ...plan.current,
        ...plan.target.map(({ filepath }) => filepath),
      ]);
    }
    await applyWorkdirPlan(plan);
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

  /** Match isomorphic-git's clone-failure cleanup after a two-phase checkout. */
  const removeTree = async (path: string): Promise<void> => {
    let stat: Awaited<ReturnType<typeof opts.fs.promises.lstat>>;
    try {
      stat = await opts.fs.promises.lstat(path);
    } catch {
      return;
    }
    if (!stat.isDirectory()) {
      await opts.fs.promises.unlink(path);
      return;
    }
    for (const name of await opts.fs.promises.readdir(path)) {
      await removeTree(`${path}/${name}`.replace(/\/+/g, '/'));
    }
    await opts.fs.promises.rmdir(path);
  };

  const moveHeadTo = async (oid: string): Promise<void> => {
    const branch = await curBranch();
    await git.writeRef({
      fs,
      dir,
      ref: branch ? `refs/heads/${branch}` : 'HEAD',
      value: await peelTagToCommit(oid),
      force: true,
    });
  };

  const assertAllMatched = (specs: string[], files: string[]): void => {
    if (specs.some((s) => !files.some((p) => pathspecMatch(p, s))))
      throw new PathspecError(firstUnmatched(specs, files));
  };

  async function restore(
    input: Extract<CheckoutInput, { op: 'restore' }>,
  ): Promise<CheckoutResult> {
    const { pathspecs, source } = input;
    const entries =
      source === undefined
        ? await allStageBlobs()
        : await allTreeBlobs(await resolveRevision(source));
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
      for (const filepath of remove) await git.remove({ fs, dir, filepath });
    }
    const blockedPaths = new Set([...blockers].map(abs));
    for (const { filepath, oid, mode } of matched) {
      const blob = blobs.get(oid) ?? (await git.readBlob({ fs, dir, oid })).blob;
      await ensureParentDirs(filepath, blockedPaths);
      await writeWorktreeEntry(gatedFs, abs(filepath), mode, blob);
      if (input.removeMissing) await git.resetIndex({ fs, dir, filepath });
      else if (source !== undefined) await git.add({ fs, dir, filepath, force: true });
    }
    return { op: 'restore', restored };
  }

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

  const serverRefs: Git['lsRemote'] = async (args) => {
    try {
      return await git.listServerRefs({
        http,
        url: args.url,
        corsProxy,
        onAuth,
        ...(args.prefix ? { prefix: args.prefix } : {}),
        // receive-pack has no v2: git then answers without the header v1 begins with.
        ...(args.forPush ? { forPush: true, protocolVersion: 1 } : {}),
      });
    } catch (e) {
      mapGitNetworkError(e, await addresses(args.url));
    }
  };
  const api: Git = {
    async init() {
      // ENOTDIR can mean a gitdir: pointer to an existing config.
      const fresh = await gatedFs.lstat(abs('.git/config')).then(
        () => false,
        (error: unknown) => {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true;
          return absentOnProbe(error);
        },
      );
      await git.init({ fs, dir, defaultBranch: 'main' });
      if (fresh) await git.setConfig({ fs, dir, path: 'core.ignorecase', value: 'false' });
    },
    async add(filepath, addOpts = {}) {
      await addPath(carrier.statusFs(), dir, filepath, addOpts.force);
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
    async setUpstream(name, upstream) {
      await (await follow({ fs: carrier.fs, dir }, name, upstream))();
    },
    async unstage(filepath) {
      await git.resetIndex({ fs, dir, filepath });
    },
    async log(args = {}) {
      if (args.depth === 0) return [];
      const ref = args.ref ? await resolveRevision(args.ref) : undefined;
      const entries = await git.log({
        fs,
        dir,
        ...(ref ? { ref } : {}),
        ...(args.depth !== undefined ? { depth: args.depth } : {}),
        ...(args.filepath !== undefined ? { filepath: args.filepath } : {}),
      });
      return entries.map(toLogEntry);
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
    async hashBlob(object) {
      const blob = typeof object === 'string' ? new TextEncoder().encode(object) : object;
      const { oid } = await git.hashBlob({ object: blob });
      return oid;
    },
    listFiles: () => git.listFiles({ fs, dir }),
    unmergedFiles: () => unmergedFiles({ fs: carrier.fs, dir }),
    move: (from, to) => moveEntry({ fs: carrier.fs, dir }, from, to),
    statusSkips: (path) => statusSkips(carrier.fs, dir, path),
    branches: (which) => listBranchEntries({ fs: carrier.fs, dir }, which),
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
      const oid = await resolveRevision(input.target);
      if (input.mode === 'hard') await resetWorkdirTo(oid);
      if (input.mode !== 'soft') await resetIndexTo(oid);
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
    createTag: (input) =>
      createTag({ fs, gitdirFs: carrier.fs, dir, resolveObjectRevision }, input),
    deleteTag(name) {
      return git.deleteTag({ fs, dir, ref: `refs/tags/${name}` });
    },
    listRemotes() {
      return git.listRemotes({ fs, dir });
    },
    addRemote(remote, url) {
      return git.addRemote({ fs, dir, remote, url: urlSetting(url) });
    },
    deleteRemote(remote) {
      return removeRemote(carrier.fs, dir, remote);
    },
    async lsRemote(args) {
      assertSupportedTransport(args.url);
      assertCorsReachable(args.url, corsProxy);
      return serverRefs(args);
    },
    async merge(input) {
      const byFetch = input.theirs === 'FETCH_HEAD';
      const fetched = byFetch ? await readFetchHead({ fs: carrier.fs, dir }) : undefined;
      const summary = { alreadyMerged: byFetch, fastForward: false, mergeCommit: false };
      if (byFetch && !fetched?.forMerge) return summary;
      const theirs = fetched ? await resolveRevision(fetched.oid) : input.theirs;
      if (
        byFetch &&
        (await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(orAbsent)) === undefined
      ) {
        await preflightTreeUnion([theirs]);
        await firstPull({ fs: carrier.fs, dir, moveHeadTo }, theirs, input.cwd);
        return { ...summary, alreadyMerged: false, oid: theirs };
      }
      if (opts.assertPortablePaths !== undefined) {
        await preflightTreeUnion(['HEAD', await resolveRevision(theirs)]);
      }
      return mergeRef(
        { fs: carrier.fs, dir, moveHeadTo },
        { ...input, theirs, message: input.message ?? (fetched && `Merge ${fetched.description}`) },
      );
    },
    async cherryPick(input) {
      if (opts.assertPortablePaths !== undefined) {
        const oid = await resolveRevision(input.oid);
        const commit = await readCommit(oid);
        await preflightTreeUnion(['HEAD', oid, ...commit.parents]);
      }
      return cherryPick({ fs: carrier.fs, dir, moveHeadTo }, input);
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
      const result: unknown = await git.stash({ fs, dir, op });
      if (op === 'list') {
        const lines =
          typeof result === 'string'
            ? result.split('\n').filter((line) => line.length > 0)
            : Array.isArray(result)
              ? result.filter((line): line is string => typeof line === 'string')
              : [];
        return lines.map((line, fallbackIndex) => {
          const match = /^stash@\{(\d+)\}:\s*(.*)$/.exec(line);
          return {
            index: match?.[1] === undefined ? fallbackIndex : Number(match[1]),
            message: match?.[2] ?? line,
          };
        });
      }
      return typeof result === 'string' ? result : undefined;
    },
    async clone(args) {
      assertSupportedTransport(args.url);
      assertCorsReachable(args.url, corsProxy);
      // ADR-0357: a probe storage failure must not arm the cleanup below.
      const gitdirExisted = await opts.fs.promises
        .lstat(abs('.git'))
        .then(() => true, absentOnProbe);
      try {
        // The files come last: what may still fail, fails before them.
        const splitCheckout =
          (opts.assertPortablePaths !== undefined || args.singleBranch === true) &&
          args.noCheckout !== true;
        // The name an empty repository leaves unsaid; `git.clone` keeps the repository it finds.
        await git.init({ fs, dir, defaultBranch: 'main' });
        await git.clone({
          fs,
          http,
          dir,
          url: urlSetting(args.url),
          corsProxy,
          ref: args.ref,
          singleBranch: args.singleBranch,
          depth: args.depth,
          noTags: args.noTags,
          noCheckout: splitCheckout ? true : args.noCheckout,
          onAuth,
        });
        // As in init: isomorphic-git writes `true`, git finds that names here differ by case.
        if (!gitdirExisted)
          await git.setConfig({ fs, dir, path: 'core.ignorecase', value: 'false' });
        const head = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch((error: unknown) => {
          if (!isGitNotFound(error)) throw error;
        });
        if (
          head === undefined &&
          (await git.listBranches({ fs, dir, remote: 'origin' })).length === 0
        ) {
          const upstream = { remote: 'origin', branch: 'main' };
          await (await follow({ fs: carrier.fs, dir }, 'main', upstream))();
          if (args.singleBranch) await narrow({ fs: carrier.fs, dir }, 'main');
          return { empty: true };
        }
        if (args.singleBranch)
          await followOneBranch(
            { fs: carrier.fs, dir },
            { http, url: args.url, corsProxy, onAuth },
            args,
          );
        if (splitCheckout) {
          const checkoutRef =
            (await curBranch()) ?? (await git.resolveRef({ fs, dir, ref: 'HEAD' }));
          await preflightTreeUnion([checkoutRef]);
          await git.checkout({ fs, dir, ref: checkoutRef });
        }
        return { empty: false };
      } catch (e) {
        if (!gitdirExisted) await removeTree(abs('.git')).catch(() => undefined);
        mapGitNetworkError(e, await addresses(args.url));
      }
    },
    async fetch(args = {}) {
      if (args.url !== undefined) {
        assertSupportedTransport(args.url);
        assertCorsReachable(args.url, corsProxy);
      }
      try {
        const only = args.tags ? undefined : await followed(args);
        const own = args.ref === undefined && args.remoteRef === undefined ? only : undefined;
        // Named by nothing, isomorphic-git takes what the local branch `ref` follows.
        const named = args.remoteRef ?? args.ref ?? (args.url === undefined ? undefined : 'HEAD');
        const forMerge =
          named !== undefined ||
          own !== undefined ||
          (await followsRemote({ fs: carrier.fs, dir }, args.remote));
        const from = {
          url: args.url,
          remote: args.remote,
          // What this branch has here already, wherever HEAD is.
          ref: own?.tracking,
          remoteRef: own === undefined ? named : `refs/heads/${own.branch}`,
          singleBranch: args.singleBranch ?? only !== undefined,
          depth: args.depth,
          tags: args.tags,
          prune: args.prune,
          pruneTags: args.pruneTags,
        };
        await fetchFrom(from, forMerge);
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
        const { url, remote, prune, pruneTags, author, cwd } = args;
        const ref = await curBranch();
        if (ref === undefined) throw new Error('git pull requires a current branch');
        // Only without both does the current branch say what to merge (`branch.<name>.merge`).
        const remoteRef = args.remoteRef ?? args.ref ?? (url === undefined ? undefined : 'HEAD');
        const only = await followed(args);
        const singleBranch = args.singleBranch ?? only !== undefined;
        const from = { url, remote, ref, remoteRef, singleBranch, prune, pruneTags };
        const forMerge =
          remoteRef !== undefined ||
          only !== undefined ||
          (await followsRemote({ fs: carrier.fs, dir }, remote));
        const { fetchHead, description } = await fetchFrom(from, forMerge);
        if (!forMerge) {
          const remotes = await git.listRemotes({ fs, dir });
          throw new PullTargetError(
            ref,
            remote,
            remotes.length === 1 ? remotes[0]?.remote : undefined,
          );
        }
        if (fetchHead === null) throw new Error('git pull fetched no head');
        const unborn = !(await git.currentBranch({ fs, dir, test: true }));
        await preflightTreeUnion(unborn ? [fetchHead] : ['HEAD', fetchHead]);
        const message = `Merge ${description}`;
        const repo = { fs: carrier.fs, dir, moveHeadTo };
        if (unborn) await firstPull(repo, fetchHead, cwd);
        else {
          // A tag's object is no commit to merge.
          const theirs = await resolveRevision(fetchHead);
          await mergeRef(repo, { theirs, author, message, cwd }, 'pull');
        }
      } catch (e) {
        mapGitNetworkError(e, await addresses(args.url));
      }
    },
    pushTarget: (choice) => pushTarget({ fs: carrier.fs, dir }, choice),
    push: (args) =>
      pushRefs({ fs: carrier.fs, dir }, args, {
        // A remote's own server is asked as `fetch` and `pull` ask it: it may allow the page.
        lsRemote: async (from) => {
          assertSupportedTransport(from.url);
          return args.remote ? serverRefs(from) : api.lsRemote(from);
        },
        send: (one) => git.push({ fs, http, dir, corsProxy, onAuth, ...one }),
        resolveObject: async (rev) => {
          const oid = await resolveObjectRevision(rev);
          await git.readObject({ fs, dir, oid, format: 'deflated' });
          return oid;
        },
      }),
  };
  return guardSurface(api, carrier.guard);
}
