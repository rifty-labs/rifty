/** `git init`: a new repository, or the one that is there once more. */
import { dirname } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { getSwitch, setSettings } from './repo-config.ts';
import { assertNewName } from './switch-ref.ts';

/** What git sets in every new repository, over a `config` that is there too. */
const CORE = [
  ['core.repositoryformatversion', '0'],
  ['core.filemode', 'true'],
  ['core.bare', 'false'],
] as const;
/** Git sets it where nothing does. */
const LOGS = ['core.logallrefupdates', 'true'] as const;
/** In a `config` rifty makes. */
const LINKS_AND_CASE = [
  ['core.symlinks', 'false'],
  ['core.ignorecase', 'false'],
] as const;

/** `gitdir`: the repository, which a file `.git` can name elsewhere; git leaves that one as it is. */
export async function initRepository(
  fs: GitFs,
  dir: string,
  branch = 'main',
): Promise<{ fresh: boolean; gitdir: string }> {
  const io = fs.promises;
  const dotgit = joinPath(dir, '.git');
  const found = await io.stat(dotgit).catch(absentOnProbe);
  if (found !== false && found.isFile()) {
    const pointer = (await io.readFile(dotgit, 'utf8')) as string;
    const gitdir = pointer.slice('gitdir: '.length);
    // ENOENT without HEAD: it is none.
    await io.lstat(`${gitdir}/HEAD`);
    return { fresh: false, gitdir };
  }
  const present = async (path: string) => (await io.lstat(path).catch(absentOnProbe)) !== false;
  const make = async (path: string): Promise<void> => {
    if (await present(path)) return;
    await make(dirname(path));
    await io.mkdir(path);
  };
  // As git: no HEAD is a new repository. What is missing is made; a HEAD there stays.
  const fresh = !(await present(`${dotgit}/HEAD`));
  if (fresh) assertNewName(branch);
  for (const sub of ['hooks', 'info', 'objects/info', 'objects/pack', 'refs/heads', 'refs/tags'])
    await make(`${dotgit}/${sub}`);
  const configured = await present(`${dotgit}/config`);
  // In one write, and HEAD last: an init that ended early is made again, whole.
  if (!configured) await (await setSettings(fs, dir, [...CORE, LOGS, ...LINKS_AND_CASE]))();
  else if (fresh) {
    const logs = (await getSwitch(fs, dir, LOGS[0])) === undefined ? [LOGS] : [];
    await (await setSettings(fs, dir, [...CORE, ...logs]))();
  }
  if (fresh) await io.writeFile(`${dotgit}/HEAD`, `ref: refs/heads/${branch}\n`);
  return { fresh, gitdir: dotgit };
}
