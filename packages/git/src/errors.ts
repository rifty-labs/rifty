/**
 * Transport + CORS boundary guards for the git network verbs, plus error
 * mapping. These make the browser ceiling LOUD: smart-HTTP (`http:`/`https:`) is
 * the only transport we can drive (no raw TCP → no ssh/git protocol), and a
 * cross-origin smart-HTTP target with no CORS proxy is unreachable from a
 * browser page. Gaps throw a real {@link NotImplementedError} — never a stub.
 */
import { NotImplementedError, browserGlobals, throughCorsProxy } from '@riftydev/io';
import type { PushedRef } from './types.ts';

/**
 * Typed git USER errors (normal git failures, NOT NotImplementedError ceilings).
 * The shell maps each to git's exact stderr + exit code — they carry the
 * structured data (files/branch/pathspec/arg) the renderer needs.
 */

/** Why a switch keeps the files as they are, in the order git reports the reasons. */
export const CHECKOUT_REFUSALS = [
  /** The index holds something neither commit has. */
  'staged',
  /** The file on disk is not what the index says. */
  'changed',
  /** A directory that becomes a file holds untracked files. */
  'directory',
  /** The caller's own directory becomes a file. */
  'cwd',
  'untracked-overwritten',
  'untracked-removed',
] as const;
export type CheckoutRefusal = (typeof CHECKOUT_REFUSALS)[number];

/** A switch would lose uncommitted local changes or untracked files. Nothing was written. */
export class CheckoutConflictError extends Error {
  readonly refusals: readonly { readonly why: CheckoutRefusal; readonly files: string[] }[];
  constructor(refused: ReadonlyMap<CheckoutRefusal, Iterable<string>>) {
    super('checkout would overwrite local changes');
    this.name = 'CheckoutConflictError';
    this.refusals = CHECKOUT_REFUSALS.flatMap((why) => {
      const files = [...(refused.get(why) ?? [])].sort();
      return files.length > 0 ? [{ why, files }] : [];
    });
  }
}

/** `merge` or `cherry-pick` would lose uncommitted work. Nothing was written, no ref moved. */
export class MergeRefusedError extends Error {
  constructor(
    readonly verb: 'merge' | 'cherry-pick',
    readonly fastForward: boolean,
    /** Every staged path, where git wants an index equal to HEAD. */
    readonly staged: readonly string[],
    /** Else the files in the way. */
    override readonly cause?: CheckoutConflictError,
  ) {
    super(`${verb} would overwrite local changes`);
    this.name = 'MergeRefusedError';
  }
}

/** git ends the command here on its own, whatever the files are. No branch moved, no file changed. */
export class MergeStoppedError extends Error {
  constructor(
    readonly reason: 'diverged' | 'no-fast-forward' | 'unclean' | 'empty' | 'refused',
    message: string,
  ) {
    super(message);
    this.name = 'MergeStoppedError';
  }
}

/** A commit by path met a directory where the file was: git takes one only as a repository. */
export class NoCommitCheckedOutError extends Error {
  constructor(readonly filepath: string) {
    super(`'${filepath}' does not have a commit checked out`);
    this.name = 'NoCommitCheckedOutError';
  }
}

/** The branch HEAD is on has a file that gives no commit. */
export class BrokenBranchError extends Error {
  constructor(ref: string) {
    super(`cannot lock ref 'HEAD': unable to resolve reference '${ref}': reference broken`);
    this.name = 'BrokenBranchError';
  }
}

/** `-f` would put a file where the caller stands, or drop one the index has there. */
export class CallerDirectoryError extends Error {
  constructor(path: string) {
    super(`Refusing to remove '${path}' since it is the current working directory.`);
    this.name = 'CallerDirectoryError';
  }
}

/** The index holds an unfinished merge. */
export class UnmergedIndexError extends Error {
  constructor(readonly files: readonly string[]) {
    super('you need to resolve your current index first');
    this.name = 'UnmergedIndexError';
  }
}

/** Files to restore from the index that has them only as conflict stages. */
export class UnmergedPathsError extends Error {
  constructor(readonly paths: readonly string[]) {
    super(`path '${paths[0]}' is unmerged`);
    this.name = 'UnmergedPathsError';
  }
}

/** Untracked content a restore with `keepUntracked` would delete to make room for `path`. */
export class InTheWayError extends Error {
  constructor(
    readonly path: string,
    readonly obstruction: string,
  ) {
    super(`restoring '${path}' would delete untracked '${obstruction}'`);
    this.name = 'InTheWayError';
  }
}

/** `checkout -b <branch> <start>` where `<start>` names no commit. */
export class StartPointError extends Error {
  constructor(
    readonly start: string,
    readonly branch: string,
    options?: ErrorOptions,
  ) {
    super(`'${start}' is not a commit and a branch '${branch}' cannot be created from it`, options);
    this.name = 'StartPointError';
  }
}

/** `checkout <name>` where several remotes have the branch. */
export class RemoteBranchAmbiguityError extends Error {
  constructor(
    readonly branch: string,
    readonly remotes: readonly string[],
  ) {
    super(`'${branch}' matched multiple (${remotes.length}) remote tracking branches`);
    this.name = 'RemoteBranchAmbiguityError';
  }
}

/** `checkout <name>` where a remote has the branch and the disk a file of that name. */
export class FileOrRemoteBranchError extends Error {
  constructor(name: string) {
    super(`'${name}' could be both a local file and a tracking branch.`);
    this.name = 'FileOrRemoteBranchError';
  }
}

/** Why a branch cannot take its new name: the cause of `branch rename failed`. */
export class BranchRefusal extends Error {
  override readonly name = 'BranchRefusal';
}

/** A revision that names a tree or a file. */
export class NotCommitError extends Error {
  constructor(oid: string, type: string) {
    super(`object ${oid} is a ${type}, not a commit`);
    this.name = 'NotCommitError';
  }
}

/** A name of a commit the repository does not have: a ref to it, or a parent's. */
export class LostTipError extends Error {
  constructor(readonly tip: string) {
    super(`bad object ${tip}`);
    this.name = 'LostTipError';
  }
}

/** The history leads to a commit the repository does not have. */
export class LostHistoryError<Entry> extends Error {
  constructor(
    readonly lost: string,
    /** Its child, which is not listed either. */
    readonly child: string,
    /** What needed it: the comparison of a path, the reading of a range, the next step. */
    readonly why: 'path' | 'range' | 'walk',
    /** What was found before it; none in a range, where all is read first. */
    readonly listed: readonly Entry[],
  ) {
    super(`Could not read ${lost}`);
    this.name = 'LostHistoryError';
  }
}

/** `-u` or `--track` with a name nothing answers to. */
export class MissingUpstreamError extends Error {
  constructor(upstream: string) {
    super(`the requested upstream branch '${upstream}' does not exist`);
    this.name = 'MissingUpstreamError';
  }
}

/** A push that broke off after the server had answered for some refs. */
export class PushStopped extends Error {
  constructor(
    readonly refs: PushedRef[],
    override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'PushStopped';
  }
}

/** A push git does not begin: where to, or what, is not clear. */
export class PushRefusal extends Error {
  constructor(
    message: string,
    /** git ends before it asks the remote. */
    readonly fatal = true,
  ) {
    super(message);
    this.name = 'PushRefusal';
  }
}

/** A name git takes for no branch. */
export class BranchNameError extends Error {
  constructor(readonly branch: string) {
    super(`'${branch}' is not a valid branch name`);
    this.name = 'BranchNameError';
  }
}

/** `git tag`: what git says instead of making the tag. */
export class TagRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TagRefusal';
  }
}

/** `checkout -b <branch>` where `<branch>` already exists. */
export class BranchExistsError extends Error {
  readonly branch: string;
  constructor(branch: string) {
    super(`a branch named '${branch}' already exists`);
    this.name = 'BranchExistsError';
    this.branch = branch;
  }
}

/** Git stash diagnostic and command status. */
export class StashRefusal extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
    readonly kept = false,
  ) {
    super(message);
  }
}

/** A fetch would put a branch of the server where HEAD is. */
export class CheckedOutBranchError extends Error {
  override readonly name = 'CheckedOutBranchError';
  constructor(ref: string, dir: string) {
    super(`refusing to fetch into branch '${ref}' checked out at '${dir}'`);
  }
}

/** `git config <key> <value>` where the key has several values. */
export class SeveralValuesError extends Error {
  override readonly name = 'SeveralValuesError';
  constructor(
    readonly key: string,
    /** The key in git's case. */
    readonly keyName: string,
  ) {
    super('cannot overwrite multiple values with a single value');
  }
}

/** `git remote add` or `remove` finds the remote there, or not there, or cannot take it out. */
export class RemoteError extends Error {
  override readonly name = 'RemoteError';
  constructor(
    message: string,
    readonly exitCode: 1 | 2 | 3,
  ) {
    super(message);
  }
}

/** A restore pathspec matched no known file. */
export class PathspecError extends Error {
  readonly pathspec: string;
  constructor(pathspec: string) {
    super(`pathspec '${pathspec}' did not match any file(s) known to git`);
    this.name = 'PathspecError';
    this.pathspec = pathspec;
  }
}

/**
 * isomorphic-git absence signal (`NotFoundError`, `code: 'NotFoundError'`).
 * Trustworthy under ADR-0357: a storage read failure surfaces as the exact
 * `VfsError` instead, so NotFound really means "proven absent".
 */
export function isGitNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'NotFoundError'
  );
}

/**
 * Reject any non-smart-HTTP transport. `http:`/`https:` pass; `ssh:`/`git:`/etc.
 * throw `git.transport.<scheme>` since they need raw TCP/SSH we don't have in a
 * browser. scp-like syntax (`git@host:path` or `host:path` with no scheme) is
 * git shorthand for ssh → treated as `git.transport.ssh`.
 */
export function assertSupportedTransport(url: string): void {
  const scheme = transportScheme(escapedLogin(url));
  if (scheme === 'http' || scheme === 'https') return;
  if (scheme === 'ssh') {
    throw new NotImplementedError('git.transport.ssh', 'browser ceiling: no raw TCP/SSH');
  }
  if (scheme === 'git') {
    throw new NotImplementedError('git.transport.git', 'native git:// protocol needs raw TCP');
  }
  throw new NotImplementedError(
    `git.transport.${scheme}`,
    'only smart-HTTP (http:/https:) is supported in the browser',
  );
}

/**
 * Classify a clone/fetch URL's transport. Real URL schemes resolve via
 * `new URL`; git's scp-like shorthand (`[user@]host:path`, NO `scheme://`, e.g.
 * `git@github.com:x/y.git`) maps to ssh — that's git's own convention.
 */
function transportScheme(url: string): string {
  if (!hasUrlScheme(url) && isScpLike(url)) return 'ssh';
  // No `scheme://` and not scp-like, or unparseable → no known transport. `URL` reads `http:/host` too.
  if (!hasUrlScheme(url) || !URL.canParse(url)) return 'unknown';
  // Not `protocol`, in small letters: to git `HTTP://` is another transport, and one it lacks.
  return url.trim().replace(/:.*/s, '');
}

/** True when `url` carries a real `scheme://` (vs scp-like shorthand). */
function hasUrlScheme(url: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(url);
}

/**
 * git scp-like shorthand: `[user@]host:path`, a `:` separating an authority from
 * a (non-`/`-leading) path, appearing before any `/`. Excludes a bare `:port`
 * (`host:1234`) — the char after `:` must be a non-digit path char.
 */
function isScpLike(url: string): boolean {
  return /^([^@/]+@)?[A-Za-z0-9._-]+:(?![/0-9])/.test(url);
}

const hasLogin = (address: string): boolean => {
  const url = URL.parse(address);
  return !!(url?.username || url?.password);
};

/** `given`: the repository has a login, by default the one of its address. */
export function assertOneLogin(
  url: string,
  corsProxy: string,
  given = hasLogin(escapedLogin(url)),
): void {
  if (given && hasLogin(corsProxy)) {
    throw new NotImplementedError(
      'git.cors.logins',
      'proxy and repository logins share Authorization — remove the login from one address',
    );
  }
}

/** A pack that ends in the middle; the first line is git's. */
export const brokenOff = (cause?: unknown): Error =>
  new Error(
    'fetch-pack: unexpected disconnect while reading sideband packet\nhint: a proxy may limit the size of an answer; `--depth 1` asks for less',
    { cause },
  );

/** isomorphic-git's word for it: the answer ended inside a packet. */
export function cutPack(error: unknown): never {
  const { code, message } = error as { code?: unknown; message?: unknown };
  throw code === 'ParseError' && /pkt-line data/.test(String(message)) ? brokenOff(error) : error;
}

/** Named remotes may allow the page. Refuse explicit cross-origin URLs before the request. */
export function assertCorsReachable(url: string, corsProxy: string): void {
  assertOneLogin(url, corsProxy);
  const loc = (browserGlobals() as { location?: { origin?: string } }).location;
  if (!loc?.origin) return; // Node — inert, real requests proceed.
  let target: URL;
  try {
    target = new URL(escapedLogin(url));
  } catch {
    return; // unparseable — let the transport guard / isomorphic-git surface it.
  }
  if (target.origin !== loc.origin && !corsProxy && !throughCorsProxy(target)) {
    throw new NotImplementedError(
      'git.cors',
      "cross-origin git smart-HTTP needs a trusted proxy — the host's `corsProxy` option, or export RIFTY_GIT_CORS_PROXY in the terminal or set it in the command environment. The proxy sees the repository login when requested.",
    );
  }
}

/** `git pull` that names no branch, where the current one follows none of that remote, or a `gone` one. */
export class PullTargetError extends Error {
  constructor(
    branch: string,
    remote: string | undefined,
    remotes: { remote: string }[],
    gone?: string,
  ) {
    const [only, more] = remotes;
    super(
      gone !== undefined
        ? `Your configuration specifies to merge with the ref '${gone}'
from the remote, but no such ref was fetched.
`
        : remote === undefined
          ? `There is no tracking information for the current branch.
Please specify which branch you want to merge with.
See git-pull(1) for details.

    git pull <remote> <branch>

If you wish to set tracking information for this branch you can do so with:

    git branch --set-upstream-to=${more ? '<remote>' : (only?.remote ?? '<remote>')}/<branch> ${branch}

`
          : `You asked to pull from the remote '${remote}', but did not specify
a branch. Because this is not the default configured remote
for your current branch, you must specify a branch on the command line.
`,
    );
    this.name = 'PullTargetError';
  }
}

/**
 * `url` for isomorphic-git, which like a browser takes a bare `\` in the login for `/`, and would ask
 * the host named before it for a path that holds the rest. A `%` that escapes nothing goes too: with
 * one the login is sent encoded. A `?` or `#` ends the host to git as well: it finds none, or the one
 * before it.
 */
export function escapedLogin(url: string): string {
  if (/^\s*https?:\/{2,}[^/?#]*[?#][^/]*@/i.test(url)) {
    throw new Error('a `?` or a `#` in the login of an address must be written `%3F` or `%23`');
  }
  return withEscapes(url);
}

function withEscapes(url: string): string {
  const login = /^\s*https?:\/{2,}([^/?#]*[\\%][^/?#]*)@/i.exec(url)?.[1];
  return login
    ? url.replace(login, () => login.replace(/\\|%(?![\da-f]{2})/gi, encodeURIComponent))
    : url;
}

/** The server asked for a login and refused the one it got. The address holds none. */
export class AuthenticationFailedError extends Error {
  constructor(address: string) {
    super(`Authentication failed for '${address.replace(/\/?$/, '/')}'`);
    this.name = 'AuthenticationFailedError';
  }
}

/** `text` naming these addresses as git shows them: without the name and the password. */
export function withoutLogins(text: string, addresses: readonly string[]): string {
  // The same address as isomorphic-git gets it, and as `fetch` may write it.
  const written = addresses
    .flatMap((address) => [address, withEscapes(address)])
    .flatMap((address) => [address, URL.parse(address)?.href ?? address]);
  const logins = written.flatMap((address) => /:\/\/[^/]*@/.exec(address)?.[0] ?? []);
  // The longest first: one may begin another.
  logins.sort((a, b) => b.length - a.length);
  return logins.reduce((shown, login) => shown.replaceAll(login, '://'), text);
}

/**
 * {@link withoutLogins} for an error in place, and for all it holds: it stays the same object. A frozen
 * one keeps its texts. Never throws: a property that does is left alone.
 */
function dropLogins(err: unknown, addresses: readonly string[]): void {
  const seen = new Set<unknown>();
  const clean = (holder: unknown): void => {
    if (typeof holder !== 'object' || holder === null || seen.has(holder)) return;
    seen.add(holder);
    const isError = holder instanceof Error;
    if (!isError && !Array.isArray(holder) && Object.getPrototypeOf(holder) !== Object.prototype)
      return;
    // A `DOMException` has its texts in the prototype.
    const own = Object.getOwnPropertyNames(holder);
    for (const key of isError ? new Set([...own, 'message', 'stack']) : own) {
      try {
        const value: unknown = Reflect.get(holder, key);
        const shown = typeof value === 'string' ? withoutLogins(value, addresses) : value;
        if (shown !== value) Reflect.defineProperty(holder, key, { value: shown });
        clean(value);
      } catch {}
    }
  };
  clean(err);
}

/**
 * Map an isomorphic-git network error to a directed message, then RETHROW —
 * never swallow. Known case: pushing from a shallow clone (unsupported) gets an
 * enriched message; everything else rethrows the original instance, so the
 * underlying cause (status code, connection error) is preserved, but for the
 * logins of `addresses`.
 */
export function mapGitNetworkError(err: unknown, addresses: readonly string[] = []): never {
  dropLogins(err, addresses);
  if (isShallowPushError(err)) {
    throw new Error(
      'git push from a shallow clone is not supported — re-clone without `depth` (a full clone) before pushing',
      { cause: err },
    );
  }
  throw err;
}

/**
 * Detect isomorphic-git's shallow-push failure by message. The git protocol
 * surfaces this as a server-side "shallow update not allowed" wrapped in a
 * GitPushError/PushRejectedError; the message is the stable signal across both.
 */
function isShallowPushError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  // Its message holds the address, which may say it too.
  if (err instanceof AuthenticationFailedError) return false;
  const { message } = err as { message?: unknown };
  return typeof message === 'string' && /shallow(?! line)/i.test(message);
}
