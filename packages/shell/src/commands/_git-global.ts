import { NotImplementedError } from '@riftydev/io';
import {
  type LinkResolvingFsSync,
  VfsError,
  isAbsolute,
  joinPath,
  normalizePath,
} from '@riftydev/vfs/internal';
import { physicalCwd } from '../program-dirs.ts';
import { GitUsageError } from './_git-options.ts';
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
    if (option === '-v' || option === '--version') return { args: ['version'], cwd };
    if (option === '-C') {
      const to = args.shift();
      if (to === undefined) throw new GitUsageError(`no directory given for '-C' option\n${USAGE}`);
      cwd = enter(to, cwd, fs);
    } else if (!NEEDLESS.has(option)) {
      if (LACKING.test(option)) throw new NotImplementedError(`git.${option.replace(/^-+/, '')}`);
      throw new GitUsageError(`unknown option: ${option}\n${USAGE}`);
    }
  }
  return { args, cwd };
}

function enter(to: string, cwd: string, fs: LinkResolvingFsSync): string {
  const path = isAbsolute(to) ? normalizePath(to) : joinPath(cwd, to);
  let why = 'Not a directory';
  try {
    if (fs.statSync(path).isDirectory) return physicalCwd(fs, path);
  } catch (error) {
    if (!(error instanceof VfsError)) throw error;
    why = strerror(error);
  }
  throw new GitUsageError(`cannot change to '${to}': ${why}`, 128);
}
