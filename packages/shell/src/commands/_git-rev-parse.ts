/** `git rev-parse`: revisions and the repository's own paths, one argument after another as git does. */
import type { makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { renderCheckoutOrFatal } from './_git-checkout.ts';
import { throwIfStorageFailure } from './_git-errors.ts';

type Git = ReturnType<typeof makeGit>;

const NEEDS_ONE = 'fatal: Needed a single revision\n';

const ambiguous = (name: string): string =>
  `fatal: ambiguous argument '${name}': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
`;

/** A name git does not know is `undefined`; a form rifty does not is a loud throw. */
async function known(lookup: Promise<string>): Promise<string | undefined> {
  try {
    return await lookup;
  } catch (error) {
    if (error instanceof NotImplementedError) throw error;
    throwIfStorageFailure(error);
    return undefined;
  }
}

/** Forms git resolves and rifty does not: ranges, negation, an object by path or message. */
const UNRESOLVED = /^\^|\.\.|:/;

/** The branch or tag `name` stands for, `''` for a revision that is not a ref's name. */
async function shortRef(g: Git, name: string): Promise<string> {
  if (name === 'HEAD') return (await g.currentBranch()) ?? 'HEAD';
  const isRef = !/^[0-9a-f]{40}$/.test(name) && (await known(g.resolveRef(name))) !== undefined;
  return isRef ? name.replace(/^refs\/(heads|tags|remotes)\//, '') : '';
}

export async function doRevParse(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
  root: string,
  vfs: Vfs,
): Promise<number> {
  try {
    return await revParse(g, args.slice(1), ctx, root, vfs);
  } catch (error) {
    return renderCheckoutOrFatal(error, ctx);
  }
}

async function revParse(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
  root: string,
  vfs: Vfs,
): Promise<number> {
  const at = ctx.cwd === root ? '' : ctx.cwd.slice(root === '/' ? 1 : root.length + 1);
  const up = at === '' ? '' : '../'.repeat(at.split('/').length);
  const gitDir = `${root === '/' ? '' : root}/.git`;
  const answers: Record<string, string> = {
    '--show-toplevel': root,
    '--git-dir': at === '' ? '.git' : gitDir,
    '--absolute-git-dir': gitDir,
    '--git-common-dir': `${up}.git`,
    '--is-inside-work-tree': 'true',
    '--show-prefix': at === '' ? '' : `${at}/`,
    '--show-cdup': up,
  };
  if (at === '.git' || at.startsWith('.git/'))
    throw new NotImplementedError('git.rev-parse.inside-git-dir');
  const print = (line: string): void => void ctx.stdout.write(`${line}\n`);

  let verify = false;
  let quiet = false;
  let abbrevRef = false;
  let short = (oid: string): string => oid;
  let single: string | undefined;
  const show = async (arg: string): Promise<boolean> => {
    if (UNRESOLVED.test(arg)) throw new NotImplementedError('git.rev-parse.revision');
    const name = arg.replace(/^@(?=$|[~^])/, 'HEAD');
    const oid = await known(g.resolveObjectRevision(name));
    if (oid === undefined) return false;
    const shown = abbrevRef ? await shortRef(g, name) : short(oid);
    if (shown !== '') print(shown);
    return true;
  };
  for (const arg of args) {
    const answer = Object.hasOwn(answers, arg) ? answers[arg] : undefined;
    const cut = /^--short(?:=(\d+))?$/.exec(arg);
    if (answer !== undefined) print(answer);
    else if (arg === '--is-shallow-repository') print(String(await g.isShallow()));
    else if (arg === '--verify') verify = true;
    else if (arg === '-q' || arg === '--quiet') quiet = true;
    else if (arg === '--abbrev-ref') abbrevRef = true;
    else if (cut) {
      verify = true;
      const shorten = await g.shortIds();
      const digits = cut[1] === undefined ? undefined : Math.min(40, Math.max(4, Number(cut[1])));
      short = (oid) => shorten(oid, digits);
    } else if (arg.startsWith('-')) {
      throw new NotImplementedError(`git.rev-parse.${arg.replace(/^-+/, '') || 'separator'}`);
    } else if (verify) {
      if (single !== undefined) {
        if (quiet) return 1;
        ctx.stderr.write(NEEDS_ONE);
        return 128;
      }
      single = arg;
    } else if (!(await show(arg))) {
      if (await vfs.exists(joinPath(ctx.cwd, arg)))
        throw new NotImplementedError('git.rev-parse.path');
      ctx.stderr.write(ambiguous(arg));
      print(arg);
      return 128;
    }
  }
  if (!verify || (single !== undefined && (await show(single)))) return 0;
  if (quiet) return 1;
  ctx.stderr.write(NEEDS_ONE);
  return 128;
}
