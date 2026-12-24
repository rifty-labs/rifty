import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { pathspecMatch } from './pathspec.ts';
import { scanFs } from './status.ts';

// isomorphic-git checks ignore rules before index membership. Force only leaves.
export async function addPath(fs: GitFs, dir: string, spec: string, force = false): Promise<void> {
  const filepath = spec === '.' ? '.' : normalizePath(spec);
  const args = { fs, dir, cache: {} };
  const parts = filepath.split('/');
  if (filepath.startsWith('/') || parts.includes('..'))
    throw new Error(`invalid git path '${spec}'`);
  if (parts.includes('.git')) return;
  let parent = dir;
  for (const part of parts.slice(0, -1)) {
    parent = joinPath(parent, part);
    const entry = await fs.promises.lstat(parent).catch(absentOnProbe);
    if (!entry) break;
    if (entry.isSymbolicLink()) throw new Error(`pathspec '${spec}' is beyond a symbolic link`);
  }
  const entry = await fs.promises.lstat(joinPath(dir, filepath)).catch(absentOnProbe);
  if (!entry || !entry.isDirectory()) {
    const tracked = (await git.listFiles(args)).includes(filepath);
    if (!entry && tracked) return git.remove({ ...args, filepath });
    return git.add({ ...args, filepath, force: force || tracked });
  }

  const entries = await git.statusMatrix({
    ...args,
    fs: scanFs(fs),
    filepaths: [filepath],
    refresh: false,
    ignored: force,
    filter: (path) => pathspecMatch(path, filepath) && !path.split('/').includes('.git'),
  });
  for (const [path, , workdir, stage] of entries) {
    if (workdir) await git.add({ ...args, filepath: path, force: force || stage !== 0 });
    else if (stage) await git.remove({ ...args, filepath: path });
  }
}
