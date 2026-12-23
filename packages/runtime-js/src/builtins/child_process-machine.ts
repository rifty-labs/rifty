/** Programs runtime-js itself runs for a started command: `ps`, `kill`, and `node` with no program to run. */
import { NotImplementedError } from '@riftydev/io';
import {
  formatProcessSnapshot,
  globalProcessManager,
  readRootProcessSnapshot,
} from '@riftydev/kernel';
import type { NodeInvocation } from '../node-cli-invocation.ts';
import type { ChildCommandProgram } from './child_process-commands.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';

const says =
  (stream: 'stdout' | 'stderr', text: string, code: number): ChildCommandProgram =>
  async (io) => {
    io[stream].write(text);
    return { code, signal: null };
  };

/** `node`'s own answer to a line that names no program. */
export function nodeAnswer(
  invocation: Exclude<NodeInvocation, { readonly kind: 'entry' | 'eval' }>,
  args: readonly string[],
): ChildCommandProgram {
  switch (invocation.kind) {
    case 'version':
      return says('stdout', `${NODE_PROCESS_IDENTITY.version}\n`, 0);
    case 'usageError':
      return says('stderr', invocation.message, 9);
    case 'evalModulePrintError':
      return says(
        'stderr',
        'Error [ERR_EVAL_ESM_CANNOT_PRINT]: --print cannot be used with ESM input\n',
        1,
      );
    case 'badOption':
      throw new NotImplementedError(
        'child_process.spawn.node-option',
        `node option ${invocation.flag} is not implemented by rifty's launcher`,
      );
    default:
      throw new NotImplementedError(
        `child_process.spawn.node-${invocation.kind}`,
        `node ${args.join(' ')}: this launch form is not implemented by rifty's launcher`,
      );
  }
}

/** `ps`, `kill`: they read the kernel's process table. */
export function machineProgram(name: string, args: readonly string[]): ChildCommandProgram {
  if (name === 'ps') {
    return async (io) => {
      io.stdout.write(renderPs(args));
      return { code: 0, signal: null };
    };
  }
  if (name === 'kill') {
    return async () => {
      runKill(args);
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

function runKill(args: readonly string[]): void {
  if (args.length !== 2 || args[0] !== '-USR2' || !/^[1-9]\d*$/u.test(args[1] ?? '')) {
    throw new NotImplementedError(
      'child_process.kill',
      `unsupported kill form: kill ${args.join(' ')}`,
    );
  }
  const code = globalProcessManager.signal(Number(args[1]), 'SIGUSR2');
  if (code !== 'ok') {
    const reason = code === 'ESRCH' ? 'No such process' : 'Operation not permitted';
    throw Object.assign(new Error(`kill: (${String(args[1])}) - ${reason}`), { code });
  }
}
