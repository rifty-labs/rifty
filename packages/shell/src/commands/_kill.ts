/** `kill` as a program, procps 4.0.4's (`xargs kill`, `env kill`, `spawn('kill')`); a line's own `kill` is job-builtins.ts. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { ShellProcesses } from '../processes.ts';
import type { ShellCommand } from '../types.ts';
import type { ProcpsParts } from './procps.ts';

const TABLE = {
  short: 'l::Ls:hVq:',
  long: { list: 'l::', table: 'L', signal: 's:', help: 'h', version: 'V', queue: 'q:' },
};
/** What rifty prints of the usage text. */
const USAGE = '\nUsage:\n kill [options] <pid> [...]\n';

export function kill(
  processes: ShellProcesses,
  { bashSignal, getopt, sendSignal, takeSignal }: ProcpsParts,
): ShellCommand {
  return async (argv, ctx) => {
    const fail = (message: string): number => {
      ctx.stderr.write(message);
      return 1;
    };
    const args = [...argv];
    let signal: number | undefined = takeSignal(args) ?? 15;
    const pids: string[] = [];
    for (const option of getopt('kill', args, TABLE, pids)) {
      if (option.error !== undefined) {
        const letter = /'([^']*)'/u.exec(option.error)![1]!.replace(/^--/u, '');
        // `-99`: a group's number to procps.
        if (/^\d/u.test(letter))
          throw new NotImplementedError(
            'shell.kill.group',
            `no process groups (${args.join(' ')})`,
          );
        return fail(`kill: invalid argument ${letter[0]}\n${USAGE}`);
      }
      if (option.name !== 's')
        throw new NotImplementedError(`shell.kill.-${option.name}`, 'of `kill` as a program');
      signal = bashSignal(option.value);
    }
    if (pids.length === 0) return fail(USAGE);
    let status = 0;
    for (const word of pids) {
      if (!/^\s*[+-]?\d+$/u.test(word)) return fail(`kill: failed to parse argument: '${word}'\n`);
      const error =
        signal === undefined ? 'Invalid argument' : sendSignal(processes, Number(word), signal);
      if (error !== undefined) status = fail(`kill: (${Number(word)}): ${error}\n`);
    }
    return status;
  };
}
