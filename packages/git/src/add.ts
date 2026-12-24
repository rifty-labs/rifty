import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { pathspecMatch } from './pathspec.ts';

/** Files read together, then written to the index at once: each batch is in memory whole. */
const BATCH = { files: 100, bytes: 1024 * 1024 };

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
  readonly cache: object;
}

// isomorphic-git checks ignore rules before index membership. Force only leaves.
export async function addPaths(
  fs: GitFs,
  dir: string,
  specs: readonly string[],
  force = false,
): Promise<void> {
  const repo: Repo = { fs, dir, cache: {} };
  const index = new Set(await git.listFiles(repo));
  const gone = new Set<string>();
  /** Each file, and whether it is added whatever the rules say. */
  const there = new Map<string, boolean>();
  for (const spec of specs) {
    const filepath = spec === '.' ? '.' : normalizePath(spec);
    const parts = filepath.split('/');
    if (filepath.startsWith('/') || parts.includes('..'))
      throw new Error(`invalid git path '${spec}'`);
    if (parts.includes('.git')) continue;
    let parent = dir;
    for (const part of parts.slice(0, -1)) {
      parent = joinPath(parent, part);
      const entry = await fs.promises.lstat(parent).catch(absentOnProbe);
      if (!entry) break;
      if (entry.isSymbolicLink()) throw new Error(`pathspec '${spec}' is beyond a symbolic link`);
    }
    const entry = await fs.promises.lstat(joinPath(dir, filepath)).catch(absentOnProbe);
    if (!entry || !entry.isDirectory()) {
      const tracked = index.has(filepath);
      if (entry) there.set(filepath, force || tracked);
      else if (tracked) gone.add(filepath);
      // Neither there nor tracked: `git.add` names it in its error.
      else await git.add({ ...repo, filepath, force });
      continue;
    }
    const entries = await git.statusMatrix({
      ...repo,
      filepaths: [filepath],
      refresh: false,
      ignored: force,
      filter: (path) => pathspecMatch(path, filepath) && !path.split('/').includes('.git'),
    });
    for (const [path, , workdir, stage] of entries) {
      if (workdir) there.set(path, force || stage !== 0);
      else if (stage) gone.add(path);
    }
  }
  // First: isomorphic-git's removal takes everything under the path with it.
  for (const path of gone) await git.remove({ ...repo, filepath: path });
  for (const forced of [true, false]) {
    const paths = [...there].flatMap(([path, always]) => (always === forced ? [path] : []));
    await stage(repo, paths, forced);
  }
}

async function stage(repo: Repo, paths: readonly string[], force: boolean): Promise<void> {
  let [batch, bytes]: [string[], number] = [[], 0];
  const write = async (): Promise<void> => {
    if (batch.length === 0) return;
    await git.add({ ...repo, filepath: batch, force }).catch((error: unknown) => {
      // git names the first file it cannot add and stops.
      throw error instanceof git.Errors.MultipleGitError ? error.errors[0] : error;
    });
    [batch, bytes] = [[], 0];
  };
  for (const path of paths) {
    const entry = await repo.fs.promises.lstat(joinPath(repo.dir, path)).catch(absentOnProbe);
    const size = entry ? entry.size : 0;
    if (batch.length === BATCH.files || bytes + size > BATCH.bytes) await write();
    batch.push(path);
    bytes += size;
  }
  await write();
}
