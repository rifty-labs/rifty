import {
  type GitIdentity,
  type LogEntry,
  isGitNotFound,
  requireSupportedStatusEntries,
} from '@riftydev/git';
import type { FsSync } from '@riftydev/vfs';
import { projectGit, projectHome } from './project-git.ts';

const INITIAL_COMMIT_MESSAGE = 'Initial commit';
const GENERATED_BASELINE_FILE = 'package-lock.json';

function initialCommitAuthor(): GitIdentity {
  return {
    name: 'rifty',
    email: 'rifty@localhost',
    timestamp: Math.floor(Date.now() / 1000),
    timezoneOffset: 0,
  };
}

/**
 * HEAD's commit OID, or null when HEAD names none (missing or broken ref). Trustworthy under
 * ADR-0357: the facade surfaces a storage read failure as the exact `VfsError`,
 * so git absence is proven, never inferred from a swallowed failure.
 */
async function headCommitOid(g: ReturnType<typeof projectGit>): Promise<string | null> {
  try {
    return await g.resolveRef('HEAD');
  } catch (error) {
    if (isGitNotFound(error)) return null;
    throw error;
  }
}

function isInsideNodeModules(filepath: string): boolean {
  return filepath.split('/').slice(0, -1).includes('node_modules');
}

async function resetInterruptedStarterIndex(fs: FsSync, root: string): Promise<void> {
  // No HEAD means this index is baseline scratch, possibly torn by an earlier open.
  fs.rmSync(`${root}/.git/index`, { force: true });
}

async function stageInitialTree(g: ReturnType<typeof projectGit>): Promise<boolean> {
  const changed = requireSupportedStatusEntries(
    (await g.status()).filter((entry) => !isInsideNodeModules(entry.filepath)),
  );
  for (const entry of changed) {
    if (entry.status === '111') continue;
    if (entry.status === '101' || entry.status === '100') await g.remove(entry.filepath);
    else await g.add(entry.filepath);
  }
  return changed.some((entry) => entry.status !== '111');
}

function isRiftyInitialIdentity(identity: GitIdentity): boolean {
  return (
    identity.name === 'rifty' &&
    identity.email === 'rifty@localhost' &&
    identity.timezoneOffset === 0
  );
}

async function matchingRiftyInitialCommit(
  g: ReturnType<typeof projectGit>,
  expectedOid: string,
): Promise<LogEntry | null> {
  const log = await g.log({ depth: 2 });
  const commit = log[0];
  if (
    log.length !== 1 ||
    commit === undefined ||
    commit.oid !== expectedOid ||
    commit.parents.length !== 0 ||
    commit.message.trim() !== INITIAL_COMMIT_MESSAGE ||
    !isRiftyInitialIdentity(commit.author) ||
    !isRiftyInitialIdentity(commit.committer)
  ) {
    return null;
  }
  return commit;
}

function isPackageManifest(filepath: string): boolean {
  return filepath.split('/').at(-1) === 'package.json' && !isInsideNodeModules(filepath);
}

async function generatedBaselineBlobOid(
  g: ReturnType<typeof projectGit>,
  treeOid: string,
): Promise<string | null> {
  const shown = await g.show(treeOid);
  if (shown.type !== 'tree') throw new Error('Starter baseline tree OID did not resolve to a tree');
  const entry = shown.entries.find(({ path }) => path === GENERATED_BASELINE_FILE);
  if (entry === undefined) return null;
  if (entry.type !== 'blob') throw new Error('Starter baseline package-lock.json is not a blob');
  return entry.oid;
}

function isStarterCommit(commit: LogEntry): boolean {
  return (
    commit.parents.length === 0 &&
    commit.message.trim() === INITIAL_COMMIT_MESSAGE &&
    isRiftyInitialIdentity(commit.author) &&
    isRiftyInitialIdentity(commit.committer)
  );
}

/** A commit the starter did not write, or a pack (it writes loose objects only). Read on the unborn path alone. */
async function hasUserCommits(
  fs: FsSync,
  root: string,
  g: ReturnType<typeof projectGit>,
): Promise<boolean> {
  const objects = `${root}/.git/objects`;
  if (!fs.existsSync(objects)) return false;
  if (fs.existsSync(`${objects}/pack`)) {
    if (fs.readdirSync(`${objects}/pack`).some(({ name }) => name.endsWith('.pack'))) return true;
  }
  for (const fan of fs.readdirSync(objects)) {
    if (!fan.isDirectory || !/^[0-9a-f]{2}$/.test(fan.name)) continue;
    for (const { name } of fs.readdirSync(`${objects}/${fan.name}`)) {
      if (!/^[0-9a-f]{38}$/.test(name)) continue;
      const shown = await g.show(fan.name + name);
      if (shown.type === 'commit' && !isStarterCommit(shown.commit)) return true;
    }
  }
  return false;
}

/**
 * HEAD names no commit: only the states a starter leaves are its to commit — no HEAD yet, or HEAD on
 * a branch that never got a ref, beside no commit of the user's. A broken HEAD, a branch ref that is
 * there but unreadable, or a missing one beside the user's commits stays as it is (git 2.53 commits
 * nothing by itself; on a broken ref: `your current branch appears to be broken`).
 */
async function unbornAsStarterLeavesIt(
  fs: FsSync,
  root: string,
  g: ReturnType<typeof projectGit>,
): Promise<boolean> {
  const head = `${root}/.git/HEAD`;
  if (fs.existsSync(head)) {
    if (!fs.statSync(head).isFile) return false;
    const branch = /^ref: (refs\/heads\/\S+)\n?$/.exec(
      new TextDecoder().decode(fs.readFileBytesSync(head)),
    )?.[1];
    if (branch === undefined || fs.existsSync(`${root}/.git/${branch}`)) return false;
  }
  return !(await hasUserCommits(fs, root, g));
}

/**
 * Make a freshly-seeded Starter look like a normal project checkout: one real
 * root commit on `main`; ignored files and dependency trees stay outside it.
 */
export async function ensureStarterInitialCommit(fs: FsSync, root: string): Promise<string | null> {
  // The sync adapter: git sees links (120000) and the x bit (100755), ADR-0596.
  // The terminal makes it at its first use; git stops at `gitdir:~/` where its parent is not there.
  fs.mkdirSync(projectHome(root), { recursive: true });
  const g = projectGit(fs, root);
  const hasHead = fs.existsSync(`${root}/.git/HEAD`);
  if (hasHead && (await headCommitOid(g)) !== null) return null;
  if (!(await unbornAsStarterLeavesIt(fs, root, g))) return null;
  if (!hasHead) await g.init();
  await resetInterruptedStarterIndex(fs, root);

  const hasChanges = await stageInitialTree(g);
  if (!hasChanges) return null;

  const author = initialCommitAuthor();
  return g.commit({ message: INITIAL_COMMIT_MESSAGE, author, committer: author });
}

/**
 * Fold the exact lock generated by the first bare install into the untouched
 * Starter root. Any user branch, staged state, or workspace-manifest drift
 * leaves the lock visible.
 */
export async function amendStarterGeneratedBaseline(
  fs: FsSync,
  root: string,
  expectedInitialOid: string,
  lockfile: Uint8Array,
): Promise<boolean> {
  const g = projectGit(fs, root);
  if ((await g.currentBranch()) !== 'main') return false;
  if ((await headCommitOid(g)) !== expectedInitialOid) return false;

  const initial = await matchingRiftyInitialCommit(g, expectedInitialOid);
  if (initial === null) return false;

  const expectedLockOid = await g.hashBlob(lockfile);
  const lockPath = `${root}/${GENERATED_BASELINE_FILE}`;
  if (
    !fs.existsSync(lockPath) ||
    (await g.hashBlob(fs.readFileBytesSync(lockPath))) !== expectedLockOid ||
    (await generatedBaselineBlobOid(g, initial.tree)) !== null
  ) {
    return false;
  }

  const status = requireSupportedStatusEntries(await g.status());
  if (
    status.some((entry) => entry.status[0] !== entry.status[2]) ||
    status.some((entry) => isPackageManifest(entry.filepath) && entry.status !== '111')
  ) {
    return false;
  }

  await g.add(GENERATED_BASELINE_FILE);
  const finalOid = await g.commit({
    message: INITIAL_COMMIT_MESSAGE,
    author: initial.author,
    committer: initial.committer,
    amend: true,
  });
  const final = await matchingRiftyInitialCommit(g, finalOid);
  const finalLockOid = final === null ? null : await generatedBaselineBlobOid(g, final.tree);
  const delta = await g.diff({ kind: 'refs', oldRef: initial.oid, newRef: finalOid });
  if (
    final?.oid !== finalOid ||
    finalLockOid !== expectedLockOid ||
    delta.length !== 1 ||
    delta[0]?.filepath !== GENERATED_BASELINE_FILE ||
    delta[0].change !== 'add'
  ) {
    throw new Error('Starter generated baseline amend violated its exact Git contract');
  }
  return true;
}

/**
 * Bind first-install finalization to its exact Starter root: consume the
 * recorded initial OID once, amend, then settle durability. Declines skip the
 * flush; a rejected flush propagates loud after the in-memory amend landed.
 */
export function createStarterBaselineFinalizer(
  fs: FsSync,
  starterInitialOids: Map<string, string>,
  settleDurability: () => Promise<void>,
): (root: string, lockfile: Uint8Array) => Promise<boolean> {
  return async (root, lockfile) => {
    const expectedInitialOid = starterInitialOids.get(root);
    starterInitialOids.delete(root);
    if (expectedInitialOid === undefined) return false;
    if (!(await amendStarterGeneratedBaseline(fs, root, expectedInitialOid, lockfile))) {
      return false;
    }
    await settleDurability();
    return true;
  };
}
