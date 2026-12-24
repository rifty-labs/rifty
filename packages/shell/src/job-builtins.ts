/** `kill`, `wait` and `jobs`: bash 5.3's for a typed line, dash 0.5.12's for `sh`. */
import {
  NotImplementedError,
  SIGNALS,
  type SignalName,
  shellCommandExitCode,
  signalName,
} from '@riftydev/io/internal/primitives';
import { type Builtin, type BuiltinHost, parse } from './builtin.ts';
import { writerOf } from './fds.ts';
import { type Job, type Jobs, describe } from './jobs.ts';
import type { ShellProcesses } from './processes.ts';
import type { Call } from './runner.ts';

const KILL_USAGE =
  'kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]';
const DASH_KILL_USAGE =
  'Usage: kill [-s sigspec | -signum | -sigspec] [pid | job]... or\nkill -l [exitstatus]';
const LAST_SIGNAL = 64;
/** They stop a process until SIGCONT; a Worker cannot be stopped. */
const STOPS: ReadonlySet<number> = new Set([
  SIGNALS.SIGSTOP,
  SIGNALS.SIGTSTP,
  SIGNALS.SIGTTIN,
  SIGNALS.SIGTTOU,
]);

/** glibc's name without `SIG`; `undefined`: a number without one. */
function nameOf(number: number): string | undefined {
  if (number < 34) return signalName(number)?.slice(3);
  if (number > LAST_SIGNAL) return undefined;
  const down = LAST_SIGNAL - number;
  if (number === 34) return 'RTMIN';
  if (down === 0) return 'RTMAX';
  return number < 50 ? `RTMIN+${number - 34}` : `RTMAX-${down}`;
}

function numberOf(name: string): number | undefined {
  for (let number = 1; number <= LAST_SIGNAL; number++)
    if (nameOf(number) === name.toUpperCase()) return number;
  return undefined;
}

/** As bash reads it: a number, or a name in either case, `SIG` before it or not. */
export function bashSignal(word: string): number | undefined {
  if (/^\d+$/u.test(word)) return Number(word) <= LAST_SIGNAL ? Number(word) : undefined;
  const name = word.replace(/^SIG/iu, '');
  return name.toUpperCase() === 'EXIT' ? 0 : numberOf(name);
}

/** procps' `-9`, `-KILL`: the first word that is a signal goes, wherever it stands. */
export function takeSignal(args: string[]): number | undefined {
  const at = args.findIndex((word) => word[0] === '-' && bashSignal(word.slice(1)) !== undefined);
  return at === -1 ? undefined : bashSignal(args.splice(at, 1)[0]!.slice(1));
}

const dashSignal = (word: string): number | undefined =>
  /^\d+$/u.test(word) && Number(word) <= LAST_SIGNAL ? Number(word) : numberOf(word);

const ERRORS = { EPERM: 'Operation not permitted', ESRCH: 'No such process' } as const;

/** kill(2), or its error's text. */
export function sendSignal(
  processes: ShellProcesses,
  pid: number,
  number: number,
): string | undefined {
  const target = Math.abs(pid);
  const found = target === 0 ? 'ok' : processes.signal(target, null);
  if (found !== 'ok') return ERRORS[found];
  if (pid <= 0) throw new NotImplementedError('shell.kill.group', `no process groups (pid ${pid})`);
  if (number === 0) return undefined;
  const name = signalName(number);
  if (name === undefined || STOPS.has(number))
    throw new NotImplementedError(
      `shell.kill.${name ?? nameOf(number)}`,
      name === undefined ? 'real-time signals' : 'a stopped process',
    );
  const outcome = processes.signal(pid, name);
  return outcome === 'ok' ? undefined : ERRORS[outcome];
}

export const kill: Builtin = (call, host) => (host.bash ? bashKill : dashKill)(call, host);

const bashKill = ({ args, state, fds, report }: Call, host: BuiltinHost): number => {
  const usage = (): number => {
    writerOf(fds, 2).write(`kill: usage: ${KILL_USAGE}\n`);
    return 2;
  };
  const refused = (what: string): number => {
    report(`kill: ${what}`);
    return 1;
  };
  let at = 0;
  let list = false;
  let given: string | undefined;
  for (; at < args.length; at++) {
    const word = args[at]!;
    if (word === '-l' || word === '-L') list = true;
    else if (word === '-s' || word === '-n') {
      given = args[++at];
      if (given === undefined) return refused(`${word}: option requires an argument`);
    } else if (word === '--') {
      at++;
      break;
    } else if (word === '-?') return usage();
    else if (/^-[sn]./u.test(word)) given = word.slice(2);
    else if (word[0] === '-' && given === undefined) given = word.slice(1);
    else break;
  }
  const rest = args.slice(at);
  if (list) return listed(rest, fds, refused);
  if (rest.length === 0) return usage();
  const number = given === undefined ? SIGNALS.SIGTERM : bashSignal(given);
  if (number === undefined) return refused(`${given}: invalid signal specification`);
  let sent = false;
  for (const word of rest) {
    let pid: number;
    if (word[0] === '%') {
      const job = state.jobs.find(word, true);
      if (typeof job === 'string') {
        refused(job === 'none' ? `${word}: no such job` : `${word.slice(1)}: ambiguous job spec`);
        continue;
      }
      if (job.exit) {
        // Nothing to signal, and it is on the list again.
        job.told = false;
        sent = true;
        continue;
      }
      pid = job.pid;
    } else if (/^\s*[+-]?\d+\s*$/u.test(word)) pid = Number(word);
    else {
      refused(`\`${word}': not a pid or valid job spec`);
      continue;
    }
    const error = sendSignal(host.processes, pid, number);
    if (error === undefined) sent = true;
    else refused(`(${pid}) - ${error}`);
  }
  return sent ? 0 : 1;
};

/** `kill -l`: the table, or a name for a number (a status too) and a number for a name. */
function listed(
  words: readonly string[],
  fds: Call['fds'],
  refused: (what: string) => number,
): number {
  const stdout = writerOf(fds, 1);
  if (words.length === 0) {
    let table = '';
    let column = 0;
    for (let number = 1; number <= LAST_SIGNAL; number++) {
      const name = nameOf(number);
      if (name === undefined) continue;
      table += `${String(number).padStart(2)}) SIG${name}${++column % 5 === 0 ? '\n' : '\t'}`;
    }
    stdout.write(`${table}\n`);
    return 0;
  }
  let status = 0;
  for (const word of words) {
    const number = /^\d+$/u.test(word) ? Number(word) : undefined;
    const plain = number !== undefined && number > 128 ? number - 128 : number;
    const text = plain === undefined ? bashSignal(word) : plain === 0 ? 'EXIT' : nameOf(plain);
    if (text === undefined) status = refused(`${word}: invalid signal specification`);
    else stdout.write(`${text}\n`);
  }
  return status;
}

const dashKill = ({ args, state, fds, report }: Call, host: BuiltinHost): number => {
  const refused = (what: string): number => {
    report(`kill: ${what}`);
    return 2;
  };
  const usage = (): number => refused(DASH_KILL_USAGE);
  let rest = args;
  let list = false;
  let number: number | undefined;
  if (args[0]?.startsWith('-')) {
    number = dashSignal(args[0].slice(1));
    if (number !== undefined) rest = args.slice(1);
    else {
      const parsed = parse({ ...{ args, fds, report, state }, name: 'kill' } as Call, false);
      if (typeof parsed === 'number') return parsed;
      rest = parsed.rest;
      list = parsed.flags.has('l');
      const given = parsed.flags.get('s');
      if (given !== undefined) {
        number = dashSignal(given);
        if (number === undefined) return refused(`invalid signal number or name: ${given}`);
      }
    }
  }
  if (list) {
    if (number !== undefined) return usage();
    return dashListed(rest, fds, refused);
  }
  if (rest.length === 0) return usage();
  let status = 0;
  for (const word of rest) {
    let error: string | undefined;
    if (word[0] === '%') {
      const job = state.jobs.find(word, false);
      if (typeof job === 'string') return refused(noJob(word, job));
      // Without job control its jobs lead no group, and a group is what dash signals here.
      error = 'No such process';
    } else if (/^\s*[+-]?\d+$/u.test(word))
      error = sendSignal(host.processes, Number(word), number ?? 15);
    else return refused(`Illegal number: ${word.startsWith('-') ? word.slice(1) || word : word}`);
    if (error === undefined) continue;
    report(`kill: ${error}\n`);
    status = 1;
  }
  return status;
};

/** dash's table has no 16. */
const dashName = (number: number): string =>
  (number === SIGNALS.SIGSTKFLT ? undefined : nameOf(number)) ?? String(number);

function dashListed(
  words: readonly string[],
  fds: Call['fds'],
  refused: (what: string) => number,
): number {
  const stdout = writerOf(fds, 1);
  const [word] = words;
  if (word === undefined) {
    const names = Array.from({ length: LAST_SIGNAL }, (_, i) => dashName(i + 1));
    stdout.write(`${['0', ...names].join('\n')}\n`);
    return 0;
  }
  if (!/^\s*\+?\d+$/u.test(word)) return refused(`Illegal number: ${word}`);
  const number = Number(word) > 128 ? Number(word) - 128 : Number(word);
  if (number < 1 || number > LAST_SIGNAL)
    return refused(`invalid signal number or exit status: ${word}`);
  stdout.write(`${dashName(number)}\n`);
  return 0;
}

const noJob = (word: string, why: 'none' | 'ambiguous'): string => {
  if (why === 'ambiguous') return `${word}: ambiguous`;
  return /^%[%+-]?$/u.test(word)
    ? `No ${word === '%-' ? 'previous' : 'current'} job`
    : `No such job: ${word}`;
};

/** Deaths a waiting shell does not write of. */
const QUIET: ReadonlySet<SignalName> = new Set<SignalName>(['SIGINT', 'SIGPIPE']);

export const wait: Builtin = async (call, host) => {
  const { bash } = host;
  const { state, report, fds } = call;
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  const { jobs } = state;
  /** `by`: how the line names it. */
  const finished = async (job: Job, by: 'pid' | '%' | 'all' | 'ended'): Promise<number> => {
    await host.wait(job.done);
    const exit = job.exit!;
    const stderr = writerOf(fds, 2);
    const loud = exit.signal !== null && !QUIET.has(exit.signal) && !job.told;
    if (host.notices) stderr.write(jobs.line(job, bash));
    else if (bash && loud && exit.signal !== 'SIGTERM')
      report(`${job.pid} ${describe(exit.signal).padEnd(27)}${job.command}`);
    else if (!bash && loud && by !== 'all' && by !== 'ended')
      stderr.write(`${describe(exit.signal)}\n`);
    // Without a terminal a job waited for by pid stays on the list, as all of dash's do.
    if (bash && (host.notices || by !== 'pid')) jobs.drop(job, !host.notices && by === 'all');
    else job.told = true;
    return shellCommandExitCode(exit);
  };
  if (parsed.rest.length === 0) {
    // bash forgets the jobs it waited for, not those that had ended.
    const running = new Set(jobs.own().filter((job) => !job.exit));
    for (const job of jobs.own()) await finished(job, running.has(job) ? 'all' : 'ended');
    return 0;
  }
  let status = 0;
  for (const word of parsed.rest) {
    if (word[0] === '%') {
      const job = jobs.find(word, bash);
      if (typeof job !== 'string') status = await finished(job, '%');
      else if (!bash) {
        report(`wait: ${noJob(word, job)}`);
        return 2;
      } else {
        report(
          job === 'none'
            ? `wait: ${word}: no such job`
            : `wait: ${word.slice(1)}: ambiguous job spec`,
        );
        status = 127;
      }
    } else if (/^\s*\+?\d+$/u.test(word)) {
      const pid = Number(word);
      const job = jobs.byPid(pid);
      const told = jobs.exitOf(pid);
      if (job) status = await finished(job, 'pid');
      else if (told) status = shellCommandExitCode(told);
      else {
        if (bash) report(`wait: pid ${pid} is not a child of this shell`);
        status = 127;
      }
    } else {
      report(
        bash ? `wait: \`${word}': not a pid or valid job spec` : `wait: Illegal number: ${word}`,
      );
      if (!bash) return 2;
      status = 1;
    }
  }
  return status;
};

export const jobs: Builtin = (call, { bash }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  const { flags, rest } = parsed;
  const table = call.state.jobs.seen(bash);
  const chosen: Job[] = [];
  let status = 0;
  for (const word of rest) {
    const job = table.find(word[0] === '%' ? word : `%${word}`, bash);
    if (typeof job !== 'string') chosen.push(job);
    else if (bash) {
      call.report(
        job === 'none' ? `jobs: ${word}: no such job` : `jobs: ${word}: ambiguous job spec`,
      );
      status = 1;
    } else {
      call.report(`jobs: ${noJob(word, job)}`);
      return 2;
    }
  }
  const own = table === call.state.jobs;
  // Those waited for go first: none is the current one in what follows.
  if (bash && own && rest.length === 0)
    told(
      table,
      table.own().filter((job) => job.told),
    );
  const all = rest.length > 0 ? chosen : table.own().filter((job) => !bash || !job.told);
  const stdout = writerOf(call.fds, 1);
  // dash: the newest first.
  for (const job of bash || rest.length > 0 ? all : [...all].reverse())
    stdout.write(flags.has('p') ? `${job.pid}\n` : table.line(job, bash, flags.has('l')));
  // Told of, an ended job leaves the list; a subshell tells its own copy.
  if (own && !flags.has('p')) told(table, all, !bash);
  return status;
};

/** An interactive bash tells of its ended jobs before the next prompt. */
export function tell(table: Jobs, write: (text: string) => void): void {
  const ended = table.own().filter((job) => job.exit);
  for (const job of ended) write(table.line(job, true));
  told(table, ended);
}

function told(table: Jobs, of: readonly Job[], forgotten = false): void {
  for (const job of of) if (job.exit) table.drop(job, forgotten);
}
