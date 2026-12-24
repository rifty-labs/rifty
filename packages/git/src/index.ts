export { getGitCorsProxyUrl } from './cors-proxy.ts';
export {
  assertCorsReachable,
  assertSupportedTransport,
  BranchExistsError,
  BranchNameError,
  BranchRefusal,
  CallerDirectoryError,
  CheckoutConflictError,
  FileOrRemoteBranchError,
  isGitNotFound,
  mapGitNetworkError,
  LostHistoryError,
  LostTipError,
  MergeRefusedError,
  NotCommitError,
  PathspecError,
  PushRefusal,
  RemoteBranchAmbiguityError,
  StartPointError,
  StashRefusal,
  UnmergedIndexError,
  withoutLogins,
} from './errors.ts';
export type { FileStat } from './changed-files.ts';
export { EMPTY_COMMIT_MESSAGE_ERROR, commitRefusal } from './commit-refusal.ts';
export { type GitFs, type GitStat, vfsToGitFs } from './fs-adapter.ts';
export { makeGit } from './git.ts';
export { pathspecMatch } from './pathspec.ts';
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
  CheckoutResult,
  CherryPickInput,
  CloneArgs,
  DiffChange,
  DiffEntry,
  DiffHunk,
  DiffInput,
  FetchArgs,
  GitAuthProvider,
  GitIdentity,
  GitRef,
  LogEntry,
  LogOptions,
  MakeGitOptions,
  MergeInput,
  MergeSummary,
  PullArgs,
  PushArgs,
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
