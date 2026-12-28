import type { SupportedStatusEntry } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { FsSync, Vfs } from '@riftydev/vfs';
import { VfsError, dirname, joinPath } from '@riftydev/vfs/internal';
import { lstatOrNull } from './_shared.ts';

/** `args[0]` is `rm`. What follows `--` is a name. */
export function parseRm(args: readonly string[]) {
  const plan = { cached: false, force: false, recursive: false, rawSpecs: [] as string[] };
  const end = args.includes('--') ? args.indexOf('--') : args.length;
  for (const arg of args.slice(1, end)) {
    if (arg === '--cached') plan.cached = true;
    else if (arg === '--force') plan.force = true;
    else if (arg === '--recursive') plan.recursive = true;
    else if (arg.startsWith('--')) throw new NotImplementedError(`git.rm.${arg.slice(2)}`);
    else if (arg.startsWith('-') && arg !== '-') {
      for (const flag of arg.slice(1)) {
        if (flag === 'f') plan.force = true;
        else if (flag === 'r') plan.recursive = true;
        else throw new NotImplementedError(`git.rm.${flag}`);
      }
    } else plan.rawSpecs.push(arg);
  }
  plan.rawSpecs.push(...args.slice(end + 1));
  return plan;
}

const KEEP_OR_FORCE = '(use --cached to keep the file, or -f to force removal)';

/** What only `git rm` would lose, in the order it is told. */
const RM_LOSSES = {
  both: ['staged content different from both the\nfile and the HEAD:', '(use -f to force removal)'],
  staged: ['changes staged in the index:', KEEP_OR_FORCE],
  local: ['local modifications:', KEEP_OR_FORCE],
} as const;

function rmLoss(
  status: SupportedStatusEntry['status'] | undefined,
  cached: boolean,
): keyof typeof RM_LOSSES | undefined {
  // The status leaves submodules out. What stands there is not known: count it as modified.
  const [, disk, index] = status ?? '121';
  if (disk === '0') return undefined;
  const staged = index !== '1';
  const local = index !== disk;
  if (staged && local) return 'both';
  if (cached) return undefined;
  if (staged) return 'staged';
  return local ? 'local' : undefined;
}

/** The text `git rm` refuses with, `''` where it goes on. */
export function rmRefusal(
  paths: readonly string[],
  statuses: ReadonlyMap<string, SupportedStatusEntry['status']>,
  cached: boolean,
): string {
  let text = '';
  for (const [loss, [what, hint]] of Object.entries(RM_LOSSES)) {
    const lost = paths.filter((path) => rmLoss(statuses.get(path), cached) === loss);
    if (lost.length === 0) continue;
    const subject = lost.length === 1 ? 'file has' : 'files have';
    const names = lost.map((path) => `    ${path}\n`).join('');
    text += `error: the following ${subject} ${what}\n${names}${hint}\n`;
  }
  return text;
}

interface Worktree {
  readonly vfs: Vfs;
  readonly disk: Pick<FsSync, 'lstatSync'>;
  readonly root: string;
  readonly cwd: string;
}

/** What stands in the place of a submodule and is none: it stays, and so does all else. `''`: nothing. */
export function submoduleRefusal(
  { disk, root }: Worktree,
  paths: readonly string[],
  submodules: readonly string[],
): string {
  for (const path of paths.filter((p) => submodules.includes(p))) {
    const stat = lstatOrNull(disk, joinPath(root, path));
    if (stat?.isSymbolicLink)
      return `error: expected submodule path '${path}' not to be a symbolic link\n`;
    if (stat && !stat.isDirectory) return `fatal: could not remove '${path}'\n`;
  }
  return '';
}

/** Deletes `paths`. If the first cannot go none does, and the answer says why. */
export async function unlinkAll(
  worktree: Worktree,
  paths: readonly string[],
  submodules: readonly string[],
): Promise<string> {
  let removed = false;
  for (const path of paths) {
    const barred = await unlinkTracked(worktree, path, submodules.includes(path));
    if (barred === undefined) removed = true;
    else if (!removed) return `fatal: git rm: '${path}': ${barred}\n`;
  }
  return '';
}

/** Deletes the file and the directories that empties, short of the caller's own. Answers why it cannot. */
export async function unlinkTracked(
  { vfs, disk, root, cwd }: Worktree,
  path: string,
  submodule: boolean,
): Promise<string | undefined> {
  try {
    const directory = lstatOrNull(disk, joinPath(root, path))?.isDirectory;
    if (directory && !submodule) return 'Is a directory';
    await vfs.rm(joinPath(root, path), { force: true });
    for (let at = dirname(path); at !== '.'; at = dirname(at)) {
      const directory = joinPath(root, at);
      if (`${cwd}/`.startsWith(`${directory}/`)) return undefined;
      if (disk.lstatSync(directory).isSymbolicLink) return undefined;
      if ((await vfs.readdir(directory)).length > 0) return undefined;
      await vfs.rm(directory);
    }
  } catch (error) {
    const code = error instanceof VfsError ? error.code : '';
    if (code === 'ELOOP') return 'Too many levels of symbolic links';
    // It is gone, or its directory is, or is a file; or a directory got a file meanwhile.
    if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY'].includes(code)) throw error;
  }
  return undefined;
}
