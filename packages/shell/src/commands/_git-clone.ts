import { assertSupportedTransport, configInteger, type makeGit } from '@riftydev/git';
import type { Vfs } from '@riftydev/vfs';
import { isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { renderCheckoutError } from './_git-checkout.ts';
import { renderNetworkError } from './_git-merge.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';

type Git = ReturnType<typeof makeGit>;

export function deepenBy(value: string | undefined): number {
  if (value === undefined) throw new GitUsageError("option `deepen' requires a value");
  if (value === '') throw new GitUsageError("option `deepen' expects a numerical value");
  const n = configInteger(value);
  if (n === undefined)
    throw new GitUsageError(
      "option `deepen' expects an integer value with an optional k/m/g suffix",
    );
  if (Number.isNaN(n))
    throw new GitUsageError(
      `value ${value} for option \`deepen' not in range [-2147483648,2147483647]`,
    );
  if (n < 0) throw new GitUsageError('negative depth in --deepen is not supported', 128);
  return n;
}

const CLONE: VerbOptions = {
  verb: 'clone',
  usage: 'usage: git clone [<options>] [--] <repo> [<dir>]\n',
  names: {
    verbose: 'v',
    quiet: 'q',
    progress: '',
    'reject-shallow': '',
    'no-checkout': 'n',
    checkout: '',
    bare: '',
    mirror: '',
    local: 'l',
    'no-hardlinks': '',
    hardlinks: '',
    shared: 's',
    'recurse-submodules': '?',
    recursive: '?',
    jobs: 'j=',
    template: '=',
    reference: '=',
    'reference-if-able': '=',
    dissociate: '',
    origin: 'o=',
    branch: 'b=',
    revision: '=',
    'upload-pack': 'u=',
    depth: '=',
    'shallow-since': '=',
    'shallow-exclude': '=',
    'single-branch': '',
    tags: '',
    'shallow-submodules': '',
    'separate-git-dir': '=',
    'ref-format': '=',
    config: 'c=',
    'server-option': '=',
    ipv4: '4',
    ipv6: '6',
    filter: '=',
    'also-filter-submodules': '',
    'remote-submodules': '',
    sparse: '',
    'bundle-uri': '=',
  },
};

interface ClonePlan {
  readonly url: string;
  readonly dir?: string;
  readonly quiet: boolean;
  readonly depth?: number;
  readonly singleBranch: boolean;
  readonly noTags: boolean;
  readonly noCheckout: boolean;
  readonly recurseSubmodules: boolean;
  readonly branch?: string;
}

export function parseClone(args: readonly string[]): ClonePlan {
  const { options, operands } = parseOptions(CLONE, args.slice(1));
  const on: Record<string, boolean> = { quiet: false, tags: true, checkout: true };
  let depth: number | undefined;
  let branch: string | undefined;
  let recurseSubmodules = false;
  for (const { name, value } of options) {
    const bare = name.replace(/^no-/, '');
    if (bare === 'single-branch' || Object.hasOwn(on, bare)) on[bare] = bare === name;
    else if (bare === 'recursive' || bare === 'recurse-submodules') {
      if (value !== undefined) throw lacking(CLONE, 'recurse-submodules');
      recurseSubmodules = name === bare;
    } else if (name === 'branch') {
      if (!value) throw lacking(CLONE, 'branch');
      branch = value;
    } else if (name === 'depth' && value !== undefined) {
      if (!/^-?\d+$/.test(value))
        throw new GitUsageError(`transport: invalid depth option '${value}'`, 128);
      depth = Number(value);
      if (depth <= 0) throw new GitUsageError(`depth ${value} is not a positive number`, 128);
    } else throw lacking(CLONE, name);
  }
  const [url, dir, more] = operands;
  if (more !== undefined) throw new GitUsageError(`fatal: Too many arguments.\n\n${CLONE.usage}`);
  if (url === undefined)
    throw new GitUsageError(`fatal: You must specify a repository to clone.\n\n${CLONE.usage}`);
  return {
    url,
    quiet: on.quiet === true,
    singleBranch: on['single-branch'] ?? depth !== undefined,
    noTags: !on.tags,
    noCheckout: !on.checkout,
    recurseSubmodules,
    ...(branch === undefined ? {} : { branch }),
    ...(dir === undefined ? {} : { dir }),
    ...(depth === undefined ? {} : { depth }),
  };
}

/**
 * The directory `git clone <url>` names itself: what follows the last `/` or `:`, without `.git`; the
 * host where there is no path. Empty: git finds none. Never the login or the port.
 */
function basenameFromUrl(url: string): string {
  const path = url
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^[^/]*@/, '')
    .replace(/\/+$/, '')
    .replace(/\/+\.git$/, '');
  const named = path.includes('/') ? path : path.replace(/:\d*$/, '');
  return named
    .slice(Math.max(named.lastIndexOf('/'), named.lastIndexOf(':')) + 1)
    .replace(/\.git$/, '')
    .replace(/\s+/g, ' ');
}

/**
 * Resolve `git clone <url> [<dir>]`'s destination. `display` is the name as git
 * reports it (the `<dir>` arg verbatim, else the url basename); `target` is the
 * absolute VFS path (relative `<dir>`/basename joined onto `cwd`). Exported for
 * unit coverage.
 */
export function cloneDestination(
  url: string,
  arg: string | undefined,
  cwd: string,
): { display: string; target: string } {
  const display = arg ?? basenameFromUrl(url);
  const target = isAbsolute(display)
    ? normalizePath(display)
    : normalizePath(joinPath(cwd, display));
  return { display, target };
}

/**
 * `git clone <url> [<dir>]` — clone into a NEW subdirectory (the url basename, or
 * the explicit `<dir>`), NOT the cwd; refuses a non-empty destination with git's
 * exact `fatal: destination path ... already exists` (exit 128). Unsupported
 * transports / CORS / network errors surface loud (exit 128), never a fake success.
 */
export async function doClone(
  vfs: Vfs,
  args: readonly string[],
  ctx: CommandContext,
  gitAt: (dir: string) => Git,
): Promise<number> {
  let plan: ReturnType<typeof parseClone>;
  try {
    plan = parseClone(args);
  } catch (error) {
    return renderCheckoutError(error, ctx);
  }
  const { url, dir, depth, singleBranch, noTags, quiet } = plan;
  if (dir === '') {
    ctx.stderr.write("fatal: could not create work tree dir '': No such file or directory\n");
    return 128;
  }
  const { display, target } = cloneDestination(url, dir, ctx.cwd);
  if (display === '') {
    ctx.stderr.write('fatal: No directory name could be guessed.\n');
    ctx.stderr.write('Please specify a directory on the command line\n');
    return 128;
  }
  let made = false;
  try {
    // Real git's order: the destination-exists guard fires BEFORE transport
    // handling, so an ssh url + a non-empty dest reports the dest fatal (not the
    // transport ceiling).
    const stands = await vfs.exists(target);
    if (stands) {
      const entries = await vfs.readdir(target);
      if (entries.length > 0) {
        ctx.stderr.write(
          `fatal: destination path '${display}' already exists and is not an empty directory.\n`,
        );
        return 128;
      }
    }
    assertSupportedTransport(url); // ssh/git/… → loud, before any "Cloning into".
    await vfs.mkdir(target, { recursive: true });
    made = !stands;
    if (!quiet) ctx.stderr.write(`Cloning into '${display}'...\n`);
    const { empty } = await gitAt(target).clone({
      url,
      ...(plan.branch && { branch: plan.branch }),
      ...(plan.recurseSubmodules && { recurseSubmodules: true }),
      ...(plan.noCheckout && { noCheckout: true }),
      ...(depth !== undefined ? { depth } : {}),
      ...(singleBranch ? { singleBranch } : {}),
      ...(noTags ? { noTags } : {}),
    });
    if (empty) ctx.stderr.write('warning: You appear to have cloned an empty repository.\n');
    return 0;
  } catch (e) {
    if (made) await vfs.rm(target, { recursive: true, force: true }).catch(() => undefined);
    return renderNetworkError(e, ctx);
  }
}
