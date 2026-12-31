/** Public types for the {@link makeGit} facade. */

/** Author/committer identity — timestamp in seconds, offset in minutes (git canon). */
export interface GitIdentity {
  name: string;
  email: string;
  timestamp: number;
  timezoneOffset: number;
}

/** One classified `status()` path understood by the finite Git oracle. */
export interface SupportedStatusEntry {
  readonly kind: 'supported';
  readonly filepath: string;
  readonly status: import('./status.ts').GitStatusMatrixCode;
}

/** One path whose upstream statusMatrix state is outside the finite Git oracle. */
export interface UnsupportedStatusEntry {
  readonly kind: 'unsupported';
  readonly filepath: string;
  readonly rawStatusMatrixCode: string;
}

/** One ordered `status()` path: classified, or an explicit path-local gap. */
export type StatusEntry = SupportedStatusEntry | UnsupportedStatusEntry;

export interface ChangedName {
  filepath: string;
  status: string;
  oldPath?: string;
}

/** One commit from `log()` (newest-first). */
export interface LogEntry {
  oid: string;
  message: string;
  author: GitIdentity;
  committer: GitIdentity;
  tree: string;
  parents: string[];
  /** Matching names when log selected by change. */
  changes?: ChangedName[];
  /** Those the commit names, where the fetch ended: `parents` is empty there. */
  unfetched?: string[];
  /** Listed for the left of `a...b`. */
  left?: boolean;
  /** Header lines after the committer: a signature, a tag that was merged. */
  more?: readonly string[];
}

/** A path git reads as a name and as a pattern, `app/[slug]/page.tsx`: `log` takes the name. */
export interface BracketPath {
  readonly path: string;
  /** Which of its names, from 0, is the first to have brackets. */
  readonly level: number;
  /** Where another name there fits, `log` refuses: git lists that one too. */
  readonly pattern: RegExp;
}

/** Options for `log()` history traversal. */
export interface LogOptions {
  /** In git's words: `main`, `v1..main`, `side...main`, `^v1`. HEAD when absent. */
  ref?: string | readonly string[];
  depth?: number;
  /** Commits passed over before the first. */
  skip?: number;
  /** Files or directories; '.' is the whole tree. */
  filepath?: string | readonly (string | BracketPath)[];
  firstParent?: boolean;
  /** Merges only, or none. */
  merges?: boolean;
  /** Select commits by their diff after skip, before depth. */
  changes?: {
    follow: boolean;
    renames: number | false;
    renameEmpty: boolean;
    mergeDiff: boolean;
    select: (files: ChangedName[], skipped: number) => ChangedName[];
  };
}

/** A ref, and the commit it leads to if there is one. */
export interface GitRef {
  readonly ref: string;
  readonly oid: string;
  readonly commit?: string;
  /** The repository does not have the object. */
  readonly lost?: true;
}

/**
 * Resolve git credentials for a smart-HTTP `url` (basic auth). Returns
 * `undefined` to decline (anonymous / let the server 401). Mirrors
 * isomorphic-git's `onAuth`, narrowed to the fields rifty drives. With a login in the address of the
 * CORS proxy one from here is refused (`git.cors.logins`): both need `Authorization`.
 */
export type GitAuthProvider = (url: string) => { username: string; password?: string } | undefined;

/**
 * What {@link makeGit} binds to: the VFS-backed fs + the repo working dir, plus
 * the network transport knobs the verbs (clone/fetch/pull/push) use.
 *  - `http`     — isomorphic-git http plugin; defaults to `riftyGitHttp()`.
 *  - `corsProxy`— CORS proxy base URL; empty disables. Omit for `http.corsProxy` then `getGitCorsProxyUrl()` (D-004).
 *  - `onAuth`   — credential provider for smart-HTTP basic auth.
 *  - `assertPortablePaths` — awaited host policy over a complete worktree
 *    mutation plan. It must throw before Git writes the first worktree byte.
 */
export interface MakeGitOptions {
  /** Appended to configuration reads only, never a source for writes. */
  commandConfig?: string;
  fs: import('./fs-adapter.ts').GitFs;
  dir: string;
  http?: import('./http-plugin.ts').GitHttp;
  corsProxy?: string;
  onAuth?: GitAuthProvider;
  assertPortablePaths?: (absolutePaths: readonly string[]) => void | Promise<void>;
}

/** Args for `clone()` — smart-HTTP only (transport guarded). */
export interface CloneArgs {
  url: string;
  /** A ref of the server; a short one is a tag before a branch. */
  ref?: string;
  /** `-b`, in place of `ref`: a branch by its name, else the tag of that name. */
  branch?: string;
  singleBranch?: boolean;
  depth?: number;
  noTags?: boolean;
  noCheckout?: boolean;
  recurseSubmodules?: boolean;
}

/** Args for `fetch()` — `url`/`remote` optional (fall back to the remote's config). */
export interface FetchArgs {
  url?: string;
  remote?: string;
  ref?: string;
  remoteRef?: string;
  singleBranch?: boolean;
  depth?: number;
  /** Add depth to the existing shallow boundary. */
  relative?: boolean;
  tags?: boolean;
  prune?: boolean;
  pruneTags?: boolean;
}

/** Args for `pull()` — `url`/`remote` optional (fall back to the remote's config). */
export interface PullArgs {
  url?: string;
  remote?: string;
  /** The remote's branch to merge into the current one; `remoteRef` goes before it. */
  ref?: string;
  remoteRef?: string;
  singleBranch?: boolean;
  prune?: boolean;
  pruneTags?: boolean;
  /** Else `pull.ff`, then `merge.ff`. */
  fastForward?: FastForward;
  /** Else `branch.<name>.rebase`, then `pull.rebase`. */
  rebase?: Rebase;
  /** The caller's directory: git keeps it when it empties. */
  cwd?: string;
  /** What git warns of on the way, a line each. */
  warn?: (lines: string) => void;
}

/** What `git push` is told; the configuration says the rest. */
export interface PushChoice {
  /** A remote's name, or an address. */
  repository?: string;
  /** `[+][<src>][:<dst>]`, as typed. */
  specs?: readonly string[];
  /** Every tag is sent; alone it is all there is to send. */
  tags?: boolean;
}

/** Where a push goes and what it sends there. */
export interface PushTarget {
  url: string;
  /** The remote `url` is configured for: its tracking refs follow. */
  remote?: string;
  specs: readonly string[];
  tags?: boolean;
  /** The branch is to follow what it is sent to (`push.autoSetupRemote`). */
  setUpstream?: boolean;
}

/** Args for `push()`: a target, of `pushTarget()` or named in full. */
export interface PushArgs extends PushTarget {
  force?: boolean;
  /** Ask the remote, send nothing. */
  dryRun?: boolean;
  /** Run once after discovery, before any write. Call send inside the owner's write guard. */
  withPrePush?: (
    refs: readonly Readonly<PushedRef>[],
    send: () => Promise<PushedRef[]>,
  ) => Promise<PushedRef[]>;
  onMessage?: (line: string) => void;
}

/** What became of one ref. */
export interface PushedRef {
  dst: string;
  /** The ref sent, or the revision as typed; none for a deletion. */
  src?: string;
  oid?: string;
  /** What the remote had. */
  old?: string;
  status:
    | 'up-to-date'
    | 'new'
    | 'fast-forward'
    | 'forced'
    | 'deleted'
    | 'rejected'
    | 'remote rejected';
  reason?: string;
}

/** Discriminated input for {@link Git.checkout}. `restore.source` undefined = from INDEX. */
export type CheckoutInput =
  | {
      op: 'switch';
      ref: string;
      /** `'reset'`: `-B` / `-C`, the branch may exist. */
      create?: boolean | 'reset';
      startPoint?: string;
      force?: boolean;
      /** Leave HEAD on the commit even when `ref` names a branch. */
      detach?: boolean;
      /** `git switch` without a commit: where there is no index it writes no files. */
      refsOnly?: boolean;
      /** Absolute directory of the caller: it stays when the switch empties it. */
      cwd?: string;
    }
  | {
      /** From the index, or from `source`, a commit or `EMPTY_TREE`: the index then takes its entries too. */
      op: 'restore';
      pathspecs: string[];
      source?: string;
      /** The index stays as it is. */
      worktreeOnly?: boolean;
      /** Tracked files that `source` does not have go. */
      removeMissing?: boolean;
      /** Refuse with `InTheWayError`, ignored files too, where git would delete them to make room. */
      keepUntracked?: boolean;
      /** Absolute directory of the caller: it stays when the restore empties it. */
      cwd?: string;
    };

/** Structured result of {@link Git.checkout} — the shell renders byte-exact git text from this. */
export type CheckoutResult =
  | {
      op: 'switch';
      target: string | undefined;
      /** None on an unborn branch. */
      oid: string | undefined;
      detached: boolean;
      created: boolean;
      /** `create: 'reset'` met an existing branch. */
      reset: boolean;
      alreadyOn: boolean;
      /** Remote-tracking branch the new branch now follows, as `origin/x`. */
      upstream: string | undefined;
      /** Local changes carried over, as git lists them. */
      kept: { change: 'A' | 'M' | 'D'; path: string }[];
      previousRef: string | undefined;
      /** A detached HEAD that moved: where it was, and its commits no ref reaches, newest first. */
      left:
        | { oid: string; subject: string; behind: { oid: string; subject: string }[] }
        | undefined;
      headSubject: string;
    }
  | { op: 'restore'; restored: string[] };

/** Per-file change class reported by `diff()` (HEAD tree vs working dir). */
export type DiffChange = 'add' | 'modify' | 'delete';

/** One unified-diff hunk: `@@ -oldStart,oldLines +newStart,newLines @@`. */
export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /**
   * Lines prefixed `' '` (context) | `'-'` (removed) | `'+'` (added). Read as UTF-8: a leading BOM
   * and bytes that are not UTF-8 are lost, and a change of them alone has no hunk.
   */
  lines: string[];
}

/** A hunk of {@link DiffEntry.byteHunks}: each line the bytes of the file, its prefix first. */
export interface DiffByteHunk extends Omit<DiffHunk, 'lines'> {
  lines: Uint8Array[];
}

/** One file's diff: structured data, not byte-exact `git diff` text. */
export interface DiffEntry {
  filepath: string;
  change: DiffChange;
  /** The sole blob of an addition or deletion. */
  file?: { oid: string; noFinalLF: boolean };
  /** A file that became a link, or a link a file: the deletion and the addition git shows for it. */
  split?: readonly [DiffEntry, DiffEntry];
  /** Six digits; none on a side the file is not on. */
  oldMode?: string;
  newMode?: string;
  hunks: DiffHunk[];
  /**
   * The hunks of the bytes, as git prints them, whatever the encoding. Where `hunks` loses bytes,
   * their number and ranges can differ from those here.
   */
  byteHunks: DiffByteHunk[];
  /** Binary content — rendered as git's `Binary files … differ` (no text hunks). */
  binary?: boolean;
  /** Added and deleted lines, a missing newline at the end told apart; none of binary content. */
  lines?: { added: number; deleted: number };
  /** Bytes before and after, of binary content; none where only the mode changed. */
  sizes?: [before: number, after: number];
}

/** `tree`: as git picks from a commit, not from the index. */
export type PathPicker = (path: string, submodule?: boolean, tree?: boolean) => boolean;
export type DiffPaths = string[] | PathPicker;

/** Which trees `diff()` compares. */
export type DiffInput = (
  | { kind: 'unstaged' }
  | { kind: 'staged'; ref?: string }
  | { kind: 'head-workdir' }
  | { kind: 'ref-workdir'; ref: string }
  | { kind: 'refs'; oldRef: string; newRef: string }
) & { pathspecs?: DiffPaths };

/** Reset modes with real git's index/worktree semantics. */
export type ResetMode = 'soft' | 'mixed' | 'hard';

export interface ResetInput {
  target: string;
  mode: ResetMode;
  /** Absolute directory of the caller: `hard` keeps it when it empties. */
  cwd?: string;
}

/** Object data returned by `show()`-style reads. */
export type ShowObject =
  | { type: 'blob'; oid: string; content: Uint8Array }
  | { type: 'commit'; oid: string; commit: LogEntry; diff: DiffEntry[] }
  | {
      type: 'tree';
      oid: string;
      entries: { mode: string; path: string; oid: string; type: string }[];
    }
  | {
      type: 'tag';
      oid: string;
      tag: { object: string; type: string; tag: string; message: string };
    };

export interface TagInput {
  name: string;
  object?: string;
  annotated?: boolean;
  message?: string;
  tagger?: GitIdentity;
  force?: boolean;
}

export interface RemoteEntry {
  remote: string;
  url: string;
}

/** `--ff`, `--no-ff`, `--ff-only`. */
export type FastForward = 'allow' | 'never' | 'only';
/** `--no-rebase`, `--rebase`, `--rebase=merges`, `--rebase=interactive`. */
export type Rebase = boolean | 'merges' | 'interactive';

export interface MergeInput {
  theirs: string;
  author: GitIdentity;
  committer?: GitIdentity;
  message?: string;
  /** Else `merge.ff`. */
  fastForward?: FastForward;
  /** The caller's directory: git keeps it when it empties. */
  cwd?: string;
  /** What git warns of on the way, a line each. */
  warn?: (lines: string) => void;
}

export interface MergeSummary {
  oid?: string;
  alreadyMerged: boolean;
  fastForward: boolean;
  mergeCommit: boolean;
}

export interface CherryPickInput {
  oid: string;
  committer: GitIdentity;
  cwd?: string;
  /** What git warns of on the way, a line each. */
  warn?: (lines: string) => void;
}

export type StashOp = 'push' | 'pop' | 'apply' | 'drop' | 'list' | 'clear' | 'create' | 'store';

export interface StashEntry {
  index: number;
  message: string;
  oid: string;
  /** Who made the entry, and when. */
  by: GitIdentity;
}

export type BranchInput =
  /** `track`: follow the start point, or refuse one that is no branch. */
  | { op: 'create'; name: string; start?: string; force?: boolean; track?: boolean }
  /** `name` is the current branch unless named. */
  | { op: 'follow'; name?: string; upstream: string }
  /** `from` is the current branch unless named. */
  | { op: 'rename'; from?: string; to: string; force?: boolean }
  /** `remote`: remote-tracking branches, by `<remote>/<name>`. */
  | { op: 'delete'; names: readonly string[]; remote?: boolean; force?: boolean };

export interface BranchDeletion {
  name: string;
  /** The commit it was at, or the ref a symbolic one named. */
  deleted?: string;
  /** Why it stays; `unmerged`: force deletes it. */
  refusal?: { message: string; unmerged: boolean };
  warnings: string[];
}

export interface BranchResult {
  /** The branch, where one was made or was set to follow another. */
  name?: string;
  /** What it follows now, as `<remote>/<name>`. */
  upstream?: string;
  /** It was to follow itself: git leaves it as it is. */
  ownUpstream?: boolean;
  /** One for each name, in their order. */
  deletions?: BranchDeletion[];
}

export interface BranchQuery {
  local: boolean;
  remote: boolean;
  /** Compare each with its upstream. */
  verbose?: boolean;
  /** With the ref each follows. */
  follows?: boolean;
  /** Only branches that have one of these commits. */
  contains?: readonly string[];
}

export interface BranchEntry {
  kind: 'detached' | 'local' | 'remote';
  name: string;
  /** `refs/…`, and the shortest name git has for it; both `name` for a detached HEAD. */
  ref: string;
  short: string;
  oid: string;
  current: boolean;
  /** The ref a symbolic one names. */
  target?: string;
  subject?: string;
  /** The ref it follows, also one that is gone. */
  follows?: string;
  upstream?: BranchUpstream;
}

export interface BranchUpstream {
  name: string;
  gone: boolean;
  ahead: number;
  behind: number;
}
