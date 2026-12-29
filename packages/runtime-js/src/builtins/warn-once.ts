import { deferTick, primordials } from '@riftydev/io';
import { publicNodeProcess } from './process-public.ts';
import type { NodeProcess } from './process.ts';
import { PROCESS_FDS } from './stdio-fd-source.ts';

const { Promise: PromisePrimordial } = primordials as unknown as { Promise: PromiseConstructor };

/** By a process's fds, not its replaceable `stderr`: a no-COI project's commands share one process, each with its own. */
const told = new WeakMap<object, Set<string>>();

export function warnOnce(key: string, message: string, code = 'RIFTY_FETCH_HEADER'): void {
  const process = publicNodeProcess() as { [PROCESS_FDS]?: object };
  const program = process[PROCESS_FDS] ?? process;
  const warned = told.get(program) ?? new Set();
  told.set(program, warned);
  if (warned.has(key)) return;
  warned.add(key);
  try {
    (process as unknown as Pick<NodeProcess, 'emitWarning'>).emitWarning(message, { code });
  } catch {
    // Node says nothing here: a program whose `emitWarning` throws goes on all the same.
  }
}

/**
 * Behind the tick that prints what was just told. rifty's word on a failure stands before the program hears
 * of it: one that leaves in its `catch` (`create-react-router`) took the word along.
 */
export const onceTold = (): Promise<void> => new PromisePrimordial((go) => deferTick(go));
