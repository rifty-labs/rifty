import { NotImplementedError, guestMaxCpus } from '@riftydev/io/internal/primitives';
import type { ShellCommand } from '../types.ts';
import { parse } from './_small.ts';

export const nproc: ShellCommand = async (args, ctx) => {
  const opts = parse('nproc', args, '', ctx);
  if (!opts) return 1;
  if (opts.operands.length)
    return opts.fail(`extra operand ${opts.quote(opts.operands[0]!)}`, true);
  for (const key of ['OMP_NUM_THREADS', 'OMP_THREAD_LIMIT'])
    if (ctx.env[key]) throw new NotImplementedError(`shell.nproc.${key}`);
  // ADR-0629: toolchain Workers share their navigator with the host. Node's os sees one CPU there.
  const toolchain = Reflect.get(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'));
  const count =
    toolchain === true
      ? 1
      : Math.min(globalThis.navigator?.hardwareConcurrency ?? 1, guestMaxCpus());
  ctx.stdout.write(`${count}\n`);
  return 0;
};
