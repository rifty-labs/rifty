/** Programs runtime-js itself runs for a started command: `ps`, and `node` with no program to run. */
import { NotImplementedError } from '@riftydev/io';
import { formatProcessSnapshot, readRootProcessSnapshot } from '@riftydev/kernel';
import { type NodeInvocation, nodeInfoText } from '../node-cli-invocation.ts';
import type { ChildCommandProgram } from './child_process-commands.ts';

const says =
  (stream: 'stdout' | 'stderr', text: string, code: number): ChildCommandProgram =>
  async (io) => {
    io[stream].write(text);
    return { code, signal: null };
  };

/** `node`'s own answer to a line that names no program. */
export function nodeAnswer(
  invocation: Exclude<NodeInvocation, { readonly kind: 'entry' | 'eval' }>,
): ChildCommandProgram {
  if (invocation.kind === 'usageError') return says('stderr', invocation.message, 9);
  return async (io) => {
    io.stdout.write(await nodeInfoText(invocation.kind));
    return { code: 0, signal: null };
  };
}

/** `ps`: it reads the kernel's process table. */
export function machineProgram(name: string, args: readonly string[]): ChildCommandProgram {
  if (name === 'ps') {
    return async (io) => {
      io.stdout.write(renderPs(args));
      return { code: 0, signal: null };
    };
  }
  throw new Error(`child_process: no machine program ${name}`);
}

function renderPs(args: readonly string[]): string {
  const output = formatProcessSnapshot(args, readRootProcessSnapshot());
  if (output !== null) return output;
  throw new NotImplementedError('child_process.ps', `unsupported ps form: ps ${args.join(' ')}`);
}
