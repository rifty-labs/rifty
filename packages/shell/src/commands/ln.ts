import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { VfsError, askedPath } from '@riftydev/vfs/internal';
import type { ShellCommand } from '../types.ts';
import {
  bareName,
  canonicalOrNull,
  childName,
  commandFileSystem,
  guardOperands,
  lstatOrNull,
  resolve,
  strerror,
} from './_shared.ts';
import { parse } from './_small.ts';

export const ln: ShellCommand = async (args, ctx) => {
  const opts = parse('ln', args, 'sfn', ctx, { symbolic: 's', force: 'f', 'no-dereference': 'n' });
  if (!opts) return 1;
  const { operands, flags, fail, quote } = opts;
  if (!flags.has('s')) throw new NotImplementedError('shell.ln.hard-link');
  if (operands.length > 2) throw new NotImplementedError('shell.ln.multiple-targets');
  const [source, dest = '.'] = operands;
  if (source === undefined) return fail('missing file operand', true);
  const fs = commandFileSystem(ctx);
  let name = dest;
  const error = (reason: string) =>
    fail(
      `failed to create symbolic link ${quote(name)}${source === '' ? " -> ''" : ''}: ${reason}`,
    );
  try {
    const at = askedPath(dest, ctx.cwd);
    const dir =
      flags.has('n') && !at.slashed ? lstatOrNull(fs, at.entry) : fs.statSyncOrNull(at.entry);
    if (dir?.isDirectory) name = childName(dest, source && askedPath(source, ctx.cwd).name);
    else if (at.slashed) {
      if (dir && flags.has('f')) return fail(`failed to access ${quote(dest)}: Not a directory`);
      return error(dir ? 'File exists' : 'No such file or directory');
    }
    if (!source || name.endsWith('/')) return error('No such file or directory');
    const path = askedPath(name, ctx.cwd).entry;
    const force = flags.has('f');
    // Stage beside the destination. A failed replacement must leave its old contents intact.
    const next = `${path.slice(0, path.lastIndexOf('/') + 1)}.ln-${crypto.randomUUID()}`;
    const intents = force
      ? [
          { kind: 'symlink' as const, path: next },
          { kind: 'rename' as const, sourcePath: next, targetPath: path },
        ]
      : [];
    return await guardOperands(ctx.mutationGuard, [{ kind: 'symlink', path }, ...intents], () => {
      ctx.signal?.throwIfAborted();
      const current = lstatOrNull(fs, path);
      if (!current) fs.symlinkSync(source, path);
      else {
        if (!force) return error('File exists');
        if (current.isDirectory) return fail(`${bareName(name)}: cannot overwrite directory`);
        if (
          !current.isSymbolicLink &&
          canonicalOrNull(fs, resolve(ctx.cwd, source), true) === fs.canonical(path, false)
        )
          return fail(`${quote(source)} and ${quote(name)} are the same file`);
        fs.symlinkSync(source, next);
        try {
          fs.renameSync(next, path);
        } catch (e) {
          fs.rmSync(next, {});
          throw e;
        }
      }
      return 0;
    });
  } catch (e) {
    if (!(e instanceof VfsError)) throw e;
    return error(strerror(e));
  }
};
