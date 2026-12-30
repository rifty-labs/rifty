import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { IgnoreRules } from './ignore-rules.ts';
import { withShownConfig } from './isomorphic-config.ts';
import { LineEnds } from './line-ends.ts';
import { gitdirOf, tracksFileMode } from './repo-config.ts';
import { statusMatrix } from './status.ts';
import { parentsOf, worktreeMode } from './worktree-entry.ts';

/** Files read together, then written to the index at once: each batch is in memory whole. */
const BATCH = { files: 100, bytes: 1024 * 1024 };

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
  readonly cache: object;
}

// isomorphic-git reads the rules otherwise than git: they are asked here, and it is told to add.
/** `files`: the files and `.git/config` as they are. */
export async function addPaths(
  files: GitFs,
  dir: string,
  specs: readonly string[],
  force = false,
): Promise<void> {
  const fs = withShownConfig(files, dir, undefined, true);
  const repo: Repo = { fs, dir, cache: {} };
  const gitdir = await gitdirOf(fs, dir);
  const track = await tracksFileMode(fs, dir);
  const index = new Map<string, number>();
  const oids = new Map<string, string>();
  await GitIndexManager.acquire(
    { fs: new FileSystem(fs), gitdir, cache: repo.cache, allowUnmerged: true },
    async (stage) => {
      // Of a conflict the mode of ours counts, else of the first side there is.
      for (const entry of stage.entries) {
        const ours = entry.stages[2] ?? entry;
        index.set(entry.path, ours.mode);
        oids.set(entry.path, ours.oid);
      }
    },
  );
  const ends = await LineEnds.open(files, dir, gitdir, { oids });
  const rules = new IgnoreRules({ fs, dir, gitdir });
  const directories = new Set([...index.keys()].flatMap(parentsOf));
  const [gone, there] = [new Set<string>(), new Set<string>()];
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
    // The index may have a directory that is gone.
    if (directories.has(filepath) || (entry !== false && entry.isDirectory())) {
      const rows = await statusMatrix(fs, dir, { path: filepath, ignored: force });
      for (const [path, , workdir, staged] of rows) {
        if (workdir) there.add(path);
        else if (staged) gone.add(path);
      }
    } else if (!entry) {
      if (index.has(filepath)) gone.add(filepath);
      // Neither there nor tracked: `git.add` names it in its error.
      else await git.add({ ...repo, filepath, force: true });
    } else {
      if (!index.has(filepath) && !force && (await rules.cover(filepath, false))) continue;
      there.add(filepath);
    }
  }
  // A file goes where the index has another one in the place of its directory. Those leave first:
  // isomorphic-git's removal takes everything under the path with it.
  for (const path of [...there].flatMap(parentsOf)) if (index.has(path)) gone.add(path);
  for (const path of gone) await git.remove({ ...repo, filepath: path });
  await stage({ ...repo, fs: filesOnly(repo, there, ends, track ? undefined : index) }, there);
}

/**
 * `git.add` takes a directory whole, whatever the rules say: one in the place of a file fails.
 * It is given each file's bytes as git puts them in a blob.
 */
function filesOnly(
  { fs, dir }: Repo,
  paths: Iterable<string>,
  ends: LineEnds,
  index?: ReadonlyMap<string, number>,
): GitFs {
  const inner = fs.promises;
  const files = new Map([...paths].map((path) => [normalizePath(joinPath(dir, path)), path]));
  return {
    promises: {
      ...inner,
      async lstat(path) {
        const stat = await inner.lstat(path);
        if (!index || !stat.isFile()) return stat;
        const file = files.get(normalizePath(path));
        return file === undefined
          ? stat
          : { ...stat, mode: worktreeMode(stat.mode, index.get(file), false) };
      },
      async readFile(path, options) {
        const file = files.get(normalizePath(path));
        const text = typeof options === 'string' || options?.encoding !== undefined;
        if (file === undefined || text) return inner.readFile(path, options);
        return ends.toGit(file, (await inner.readFile(path)) as Uint8Array);
      },
      async readdir(path) {
        if (!files.has(normalizePath(path))) return inner.readdir(path);
        throw Object.assign(new Error(`'${path}' became a directory`), { code: 'EISDIR' });
      },
    },
  };
}

async function stage(repo: Repo, paths: Iterable<string>): Promise<void> {
  let [batch, bytes]: [string[], number] = [[], 0];
  const write = async (): Promise<void> => {
    if (batch.length === 0) return;
    await git.add({ ...repo, filepath: batch, force: true }).catch((error: unknown) => {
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
