import { VfsError, askedPath } from '@riftydev/vfs/internal';
import type { ShellCommand } from '../types.ts';
import { childName, commandFileSystem, guardOperands, strerror } from './_shared.ts';
import { parse } from './_small.ts';

const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function randomName(length: number): string {
  let result = '';
  while (result.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(Math.min(256, length - result.length)));
    for (const byte of bytes) if (byte < 248) result += alphabet[byte % 62];
  }
  return result;
}

export const mktemp: ShellCommand = async (args, ctx) => {
  const opts = parse('mktemp', args, 'dtp:', ctx, { directory: 'd', tmpdir: 'p::' });
  if (!opts) return 1;
  const { operands, flags, fail, quote } = opts;
  if (operands.length > 1) return fail('too many templates', true);
  const [pattern = 'tmp.XXXXXXXXXX'] = operands;
  const last = pattern.lastIndexOf('X');
  let start = last;
  while (start > 0 && pattern[start - 1] === 'X') start--;
  const count = last - start + 1;
  if (last < 0 || count < 3) return fail(`too few X's in template ${quote(pattern)}`);
  const suffix = pattern.slice(last + 1);
  if (suffix.includes('/'))
    return fail(`invalid suffix ${quote(suffix)}, contains directory separator`);
  let template = pattern;
  if (flags.has('t')) {
    if (pattern.includes('/'))
      return fail(`invalid template, ${quote(pattern)}, contains directory separator`);
    template = childName(ctx.env.TMPDIR || flags.get('p') || '/tmp', pattern);
  } else if (!operands.length || flags.has('p')) {
    if (pattern.startsWith('/'))
      return fail(`invalid template, ${quote(pattern)}; with --tmpdir, it may not be absolute`);
    template = childName(flags.get('p') || ctx.env.TMPDIR || '/tmp', pattern);
  }
  const dir = flags.has('d');
  const fs = commandFileSystem(ctx);
  const prefix = template.slice(0, template.length - count - suffix.length);
  const error = (reason: string) =>
    fail(
      `failed to create ${dir ? 'directory' : 'file'} via template ${quote(template)}: ${reason}`,
    );
  for (let i = 0; i < alphabet.length ** 3; i++) {
    const name = prefix + randomName(count) + suffix;
    const asked = askedPath(name, ctx.cwd);
    try {
      await guardOperands(
        ctx.mutationGuard,
        [{ kind: dir ? 'mkdir' : 'write', path: asked.entry }],
        () => {
          ctx.signal?.throwIfAborted();
          if (dir) fs.mkdirSync(asked.entry, { mode: 0o700 });
          else fs.create(asked, (path) => fs.writeFileSync(path, new Uint8Array(), 0o600), true);
        },
      );
      ctx.stdout.write(`${name}\n`);
      return 0;
    } catch (e) {
      if (!(e instanceof VfsError)) throw e;
      if (e.code !== 'EEXIST') return error(strerror(e));
    }
  }
  return error('File exists');
};
