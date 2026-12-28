import { NotImplementedError } from '@riftydev/io';
import {
  type LinkResolvingFsSync,
  VfsError,
  joinPath,
  normalizePath,
} from '@riftydev/vfs/internal';
import { alternate, checkIndex } from '../index-lock.ts';
import { reach } from '../program-dirs.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';
import { strerror } from './_shared.ts';

/** The git whose text and codes rifty's are compared with. */
export const GIT_VERSION = '2.53.0';

const USAGE = `usage: git [-v | --version] [-h | --help] [-C <path>] [-c <name>=<value>]
           [--exec-path[=<path>]] [--html-path] [--man-path] [--info-path]
           [-p | --paginate | -P | --no-pager] [--no-replace-objects] [--no-lazy-fetch]
           [--no-optional-locks] [--no-advice] [--bare] [--git-dir=<path>]
           [--work-tree=<path>] [--namespace=<name>] [--config-env=<name>=<envvar>]
           <command> [<args>]
`;
/** Nothing is paged here and no lock is optional. */
const NEEDLESS = new Set(['-P', '--no-pager', '--no-optional-locks']);
const LACKING =
  /^(-c|-h|-p|--help|--paginate|--bare|--(exec|html|man|info)-path|--(git-dir|work-tree|namespace|config-env|exec-path|attr-source|list-cmds)(=.*)?|--no-(replace-objects|lazy-fetch|advice)|--(glob|noglob|icase|literal)-pathspecs)$/s;

/** What stands before the verb: the directory to run in, and the verb with its own arguments. */
export function globalOptions(
  line: readonly string[],
  start: string,
  fs: LinkResolvingFsSync,
): { readonly args: string[]; readonly cwd: string } {
  const args = [...line];
  let cwd = start;
  for (let option = args[0]; option?.startsWith('-'); option = args[0]) {
    args.shift();
    if (option === '-v' || option === '--version') return { args: ['version', ...args], cwd };
    if (option === '-C') {
      const to = args.shift();
      if (to === undefined) throw new GitUsageError(`no directory given for '-C' option\n${USAGE}`);
      cwd = enter(to, cwd, fs);
    } else if (!NEEDLESS.has(option)) {
      if (LACKING.test(option))
        throw new NotImplementedError(`git.${option.replace(/^-+|=.*/gs, '')}`);
      throw new GitUsageError(`unknown option: ${option}\n${USAGE}`);
    }
  }
  return { args, cwd };
}

function enter(to: string, cwd: string, fs: LinkResolvingFsSync): string {
  if (to === '') return cwd;
  const found = reach(fs, cwd, to);
  if (found.kind === 'dir') return found.path;
  const code = found.kind === 'missing' ? found.code : 'ENOTDIR';
  const why = strerror(new VfsError(code, `${code}: chdir '${to}'`));
  throw new GitUsageError(`cannot change to '${to}': ${why}`, 128);
}

const VERSION: VerbOptions = {
  verb: 'version',
  usage: 'usage: git version [--build-options]\n',
  names: { 'build-options': '' },
};

export function version(args: readonly string[]): string {
  if (parseOptions(VERSION, args).options.some(({ name }) => name === 'build-options'))
    throw lacking(VERSION, 'build-options');
  return `git version ${GIT_VERSION}\n`;
}

/** The environment names another repository, worktree or index than the ones git finds from `cwd`. */
export async function refuseOtherRepository(
  fs: LinkResolvingFsSync,
  env: Readonly<Record<string, string>>,
  cwd: string,
  root: string,
  writing: boolean,
): Promise<void> {
  const refuse = (name: string, own: string, from: string): void => {
    const to = env[name];
    if (to === undefined) return;
    const { path } = reach(fs, from, to);
    if (path !== normalizePath(joinPath(root, own))) throw new NotImplementedError(`git.${name}`);
  };
  refuse('GIT_DIR', '.git', cwd);
  // Told the repository alone, git takes `cwd` for the worktree.
  if (env.GIT_DIR !== undefined && env.GIT_WORK_TREE === undefined && cwd !== root)
    throw new NotImplementedError('git.GIT_DIR');
  refuse('GIT_WORK_TREE', '', cwd);
  // From the root, as git tells it to a hook: `.git/index` holds in a subdirectory too.
  const index = env.GIT_INDEX_FILE;
  const name = index?.split('/').at(-1);
  const repo = { fileSystem: fs, root };
  if (name && alternate.test(name) && index === joinPath(root, '.git', name)) {
    if (!(await checkIndex(repo, name, writing)))
      throw new NotImplementedError('git.GIT_INDEX_FILE');
    return;
  }
  refuse('GIT_INDEX_FILE', '.git/index', root);
  if (writing) await checkIndex(repo);
}
