export { abbrevOf } from './short-ids.ts';
export {
  configBoolean,
  configNumber,
  integer as configInteger,
  headerText,
  keyName,
  settingText,
} from './config-text.ts';
export { configOutput } from './repo-config.ts';
export { getGitCorsProxyUrl } from './cors-proxy.ts';
export {
  assertCorsReachable,
  assertSupportedTransport,
  AuthenticationFailedError,
  BranchExistsError,
  BranchNameError,
  BranchRefusal,
  TagRefusal,
  CallerDirectoryError,
  CheckoutConflictError,
  FileOrRemoteBranchError,
  isGitNotFound,
  mapGitNetworkError,
  LostHistoryError,
  LostTipError,
  MergeRefusedError,
  MergeStoppedError,
  MissingUpstreamError,
  NotCommitError,
  PathspecError,
  PullTargetError,
  PushRefusal,
  PushStopped,
  RemoteBranchAmbiguityError,
  CheckedOutBranchError,
  RemoteError,
  SeveralValuesError,
  StartPointError,
  StashRefusal,
  InTheWayError,
  BrokenBranchError,
  NoCommitCheckedOutError,
  UnmergedIndexError,
  UnmergedPathsError,
  withoutLogins,
} from './errors.ts';
export type { FileStat } from './changed-files.ts';
export { FETCH_WRITES } from './fetch.ts';
export { DateFormatError, type GitDate, parseDate } from './date.ts';
export { IdentError, cleanIdent } from './ident.ts';
export type {
  CommitWords,
  NextCommit,
  NextCommitInput,
  TakenFile,
} from './commit-tree.ts';
export { IndexPublicationError, madeBut } from './commit-tree.ts';
export { EMPTY_COMMIT_MESSAGE_ERROR, commitRefusal } from './commit-refusal.ts';
export { type GitFs, type GitStat, vfsToGitFs } from './fs-adapter.ts';
export { makeGit } from './git.ts';
export type { ShortId } from './short-ids.ts';
export { attributePattern } from './ignore-rules.ts';
export { pathspecMatch, readPathPattern } from './pathspec.ts';
export {
  isGitStatusMatrixCode,
  isGitPorcelainXY,
  porcelainStatusLines,
  requireSupportedStatusEntries,
} from './status.ts';
export type { GitPorcelainXY, GitStatusMatrixCode } from './status.ts';
export {
  type GitHttp,
  type GitHttpRequest,
  type GitHttpResponse,
  riftyGitHttp,
} from './http-plugin.ts';
export type {
  CheckoutInput,
  BranchDeletion,
  BranchEntry,
  BranchInput,
  BranchResult,
  BranchUpstream,
  CheckoutResult,
  ChangedName,
  CherryPickInput,
  CloneArgs,
  DiffChange,
  DiffEntry,
  DiffHunk,
  DiffInput,
  DiffPaths,
  PathPicker,
  FetchArgs,
  GitAuthProvider,
  GitIdentity,
  GitRef,
  LogEntry,
  BracketPath,
  LogOptions,
  MakeGitOptions,
  FastForward,
  MergeInput,
  MergeSummary,
  PullArgs,
  Rebase,
  PushArgs,
  PushChoice,
  PushTarget,
  PushedRef,
  RemoteEntry,
  ResetInput,
  ResetMode,
  ShowObject,
  StashEntry,
  StashOp,
  StatusEntry,
  SupportedStatusEntry,
  TagInput,
  UnsupportedStatusEntry,
} from './types.ts';
export { EMPTY_TREE } from './merge.ts';
export { type ListInput, type ListedFile, directoriesOf } from './ls-files.ts';
export { patchBytes, patchText } from './patch-text.ts';
export type { DiffPair, DiffSide } from './diff-entry.ts';
export { patchHunks } from './line-diff.ts';
export { isBinary } from './line-count.ts';
