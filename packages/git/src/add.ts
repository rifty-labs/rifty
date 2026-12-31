import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { IgnoreRules } from './ignore-rules.ts';
import { withShownConfig } from './isomorphic-config.ts';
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

/** What git refuses before it stages anything: a pathspec, or none where it runs inside a submodule. */
export class AddRefusal extends Error {
  override readonly name = 'AddRefusal';
  constructor(
    readonly pathspec: string | undefined,
    readonly submodule?: string,
  ) {
    super(
      pathspec === undefined
        ? `in unpopulated submodule '${submodule}'`
        : submodule === undefined
          ? `pathspec '${pathspec}' is beyond a symbolic link`
          : `Pathspec '${pathspec}' is in submodule '${submodule}'`,
    );
  }
}

async function indexModes(fs: GitFs, gitdir: string, cache: object): Promise<Map<string, number>> {
  const index = new Map<string, number>();
  await GitIndexManager.acquire(
    { fs: new FileSystem(fs), gitdir, cache, allowUnmerged: true },
    async (stage) => {
      // Of a conflict the mode of ours counts, else of the first side there is.
      for (const entry of stage.entries) index.set(entry.path, (entry.stages[2] ?? entry).mode);
    },
  );
  return index;
}

/**
 * As git, all is asked before a path is staged: is one beyond a link, is `from` (where the command
 * runs) inside a submodule, is a path. `link/` and `link/.` are beyond it too;
 * `submodule/` is the submodule.
 */
export async function assertAddable(
  fs: GitFs,
  dir: string,
  specs: readonly string[],
  from = '.',
  index?: ReadonlyMap<string, number>,
): Promise<void> {
  for (const spec of specs) {
    let parent = dir;
    const parts = normalizePath(spec).split('/');
    for (const part of /\/\.{0,2}$/.test(spec) ? parts : parts.slice(0, -1)) {
      parent = joinPath(parent, part);
      const entry = await fs.promises.lstat(parent).catch(absentOnProbe);
      if (!entry) break;
      if (entry.isSymbolicLink()) throw new AddRefusal(spec);
    }
  }
  const modes = index ?? (await indexModes(fs, await gitdirOf(fs, dir), {}));
  const gitlinks = [...modes].filter(([, mode]) => mode === 0o160000).map(([path]) => path);
  const here = `${normalizePath(from)}/`;
  for (const gitlink of gitlinks)
    if (here.startsWith(`${gitlink}/`)) throw new AddRefusal(undefined, gitlink);
  for (const gitlink of gitlinks) {
    const inside = specs.find((spec) => normalizePath(spec).startsWith(`${gitlink}/`));
    if (inside !== undefined) throw new AddRefusal(inside, gitlink);
  }
}

// isomorphic-git reads the rules otherwise than git: they are asked here, and it is told to add.
export async function addPaths(
  files: GitFs,
  dir: string,
  specs: readonly string[],
  force = false,
): Promise<void> {
  const fs = withShownConfig(files, dir);
  const repo: Repo = { fs, dir, cache: {} };
  const gitdir = await gitdirOf(fs, dir);
  const track = await tracksFileMode(fs, dir);
  const index = await indexModes(fs, gitdir, repo.cache);
  await assertAddable(fs, dir, specs, '.', index);
  const rules = new IgnoreRules({ fs, dir, gitdir });
  const directories = new Set([...index.keys()].flatMap(parentsOf));
  const [gone, there] = [new Set<string>(), new Set<string>()];
  for (const spec of specs) {
    const filepath = spec === '.' ? '.' : normalizePath(spec);
    const parts = filepath.split('/');
    if (filepath.startsWith('/') || parts.includes('..'))
      throw new Error(`invalid git path '${spec}'`);
    if (parts.includes('.git')) continue;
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
  await stage({ ...repo, fs: filesOnly(repo, there, track ? undefined : index) }, there);
}

/** `git.add` takes a directory whole, whatever the rules say: one in the place of a file fails. */
function filesOnly(
  { fs, dir }: Repo,
  paths: Iterable<string>,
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
