/**
 * `pgrep` and `pkill` of procps 4.0.4 over the machine's process table. Known options left out are
 * refused by name; of the usage text only the first line is printed.
 */
import { NotImplementedError, processName } from '@riftydev/io/internal/primitives';
import type { ProcessRow, ShellProcesses } from '../processes.ts';
import type { ShellCommand } from '../types.ts';
import type { RegexNode } from './_posix-regex.ts';
import type { ProcpsParts } from './procps.ts';

const SHORT = 'cfg:G:inoO:P:s:t:u:U:xF:Lr:AhV';
const LONG = {
  count: 'c',
  full: 'f',
  pgroup: 'g:',
  group: 'G:',
  'ignore-case': 'i',
  newest: 'n',
  oldest: 'o',
  older: 'O:',
  parent: 'P:',
  session: 's:',
  signal: 'signal:',
  terminal: 't:',
  euid: 'u:',
  uid: 'U:',
  exact: 'x',
  pidfile: 'F:',
  logpidfile: 'L',
  runstates: 'r:',
  'ignore-ancestors': 'A',
  cgroup: '--cgroup:',
  ns: '--ns:',
  nslist: '--nslist:',
  help: 'h',
  version: 'V',
};
const TABLES = {
  pgrep: {
    short: `${SHORT}d:lavw`,
    long: {
      ...LONG,
      delimiter: 'd:',
      'list-name': 'l',
      'list-full': 'a',
      inverse: 'v',
      lightweight: 'w',
    },
  },
  pkill: {
    short: `${SHORT}eHq:`,
    long: { ...LONG, echo: 'e', 'require-handler': 'H', queue: 'q:' },
  },
};
const RUNS = new Set(['c', 'f', 'i', 'n', 'o', 'P', 'x', 'd', 'l', 'a', 'e', 'signal']);
/** Linux keeps this much of a process's name. */
const NAME_LIMIT = 15;

/** regcomp's extended syntax: what `grep -E` reads as a plain character there is an error. */
function parseExtended(
  source: string,
  ignoreCase: boolean,
  { PatternError, parsePattern }: ProcpsParts,
): RegexNode {
  const { node, warnings } = parsePattern(source, true, ignoreCase);
  if (warnings.some((text) => text.endsWith('at start of expression')))
    throw new PatternError('Invalid preceding regular expression');
  const operators = source.replace(/\\.|\[\^?\]?[^\]]*\]/gu, '');
  const brace = /\{(?!\d+,?\d*\}|,\d*\})(.*)/u.exec(operators);
  if (brace)
    throw new PatternError(brace[1]!.includes('}') ? 'Invalid content of \\{\\}' : 'Unmatched \\{');
  return node;
}

/** Status 2 and why. */
class Usage extends Error {}

function matching(
  rows: readonly ProcessRow[],
  pattern: string | undefined,
  given: ReadonlyMap<string, string>,
  parts: ProcpsParts,
): ProcessRow[] {
  const parents = given.get('P')?.split(',');
  const wrong = parents?.find((word) => !/^\d+$/u.test(word));
  if (wrong !== undefined) throw new Usage(`not a number: ${wrong}`);
  let test = (_: string): boolean => true;
  if (pattern !== undefined) {
    const source = given.has('x') ? `^(${pattern})$` : pattern;
    try {
      const matcher = parts.lineMatcher([parseExtended(source, given.has('i'), parts)]);
      test = (text) => matcher.test(text);
    } catch (error) {
      if (error instanceof parts.PatternError) throw new Usage(`regex error: ${error.message}`);
      throw error;
    }
  }
  const found = rows.filter(
    ({ ppid, command }) =>
      (parents?.some((parent) => Number(parent) === ppid) ?? true) &&
      test(given.has('f') ? command : processName(command)),
  );
  if (given.has('n')) return found.slice(-1);
  if (given.has('o')) return found.slice(0, 1);
  return found.sort((a, b) => a.pid - b.pid);
}

export function pgrep(
  name: 'pgrep' | 'pkill',
  processes: ShellProcesses,
  parts: ProcpsParts,
): ShellCommand {
  const { bashSignal, getopt, sendSignal, takeSignal } = parts;
  return async (argv, ctx) => {
    const kills = name === 'pkill';
    const args = [...argv];
    // What rifty prints of the usage text.
    const usage = `\nUsage:\n ${name} [options] <pattern>\n`;
    const tryHelp = `Try \`${name} --help' for more information.\n`;
    const fail = (message: string): number => {
      ctx.stderr.write(`${name}: ${message}\n`);
      return 2;
    };
    let signal = (kills ? takeSignal(args) : undefined) ?? 15;
    const given = new Map<string, string>();
    const operands: string[] = [];
    for (const option of getopt(name, args, TABLES[name], operands)) {
      if (option.error !== undefined) {
        ctx.stderr.write(`${option.error.split('\n', 1)[0]}\n${usage}`);
        return 2;
      }
      if (!RUNS.has(option.name))
        throw new NotImplementedError(
          `shell.${name}.${option.name[0] === '-' ? '' : '-'}${option.name}`,
          'this option is not implemented',
        );
      given.set(option.name, option.value);
    }
    const word = given.get('signal');
    if (word !== undefined) {
      const number = bashSignal(word);
      if (number === undefined) {
        ctx.stderr.write(`Unknown signal "${word}".${usage}`);
        return 2;
      }
      signal = number;
    }
    if (given.has('n') && given.has('o')) {
      ctx.stderr.write(usage);
      return 2;
    }
    const [pattern, second] = operands;
    if (second !== undefined) return fail(`only one pattern can be provided\n${tryHelp.trimEnd()}`);
    if (pattern === undefined && !given.has('P'))
      return fail(`no matching criteria specified\n${tryHelp.trimEnd()}`);
    if (!given.has('f') && (pattern?.length ?? 0) > NAME_LIMIT)
      ctx.stderr.write(
        `${name}: pattern that searches for process name longer than 15 characters will result in zero matches\nTry \`${name} -f' option to match against the complete command line.\n`,
      );

    const own = ctx.process?.replace ? ctx.process.pid : undefined;
    let found: ProcessRow[];
    try {
      const rows = processes.list().filter(({ pid }) => pid !== own);
      found = matching(rows, pattern, given, parts);
    } catch (error) {
      if (error instanceof Usage) return fail(error.message);
      throw error;
    }
    let done = found.length;
    if (kills) {
      done = 0;
      for (const { pid, command } of found) {
        const error = sendSignal(processes, pid, signal);
        if (error === undefined) {
          done++;
          if (given.has('e')) ctx.stdout.write(`${processName(command)} killed (pid ${pid})\n`);
        } else if (error !== 'No such process') {
          ctx.stderr.write(`pkill: killing pid ${pid} failed: ${error}\n`);
        }
      }
    }
    if (given.has('c')) ctx.stdout.write(`${found.length}\n`);
    else if (!kills && found.length > 0) {
      const line = ({ pid, command }: ProcessRow): string =>
        given.has('a')
          ? `${pid} ${command}`
          : given.has('l')
            ? `${pid} ${processName(command)}`
            : `${pid}`;
      ctx.stdout.write(`${found.map(line).join(given.get('d') ?? '\n')}\n`);
    }
    return done > 0 ? 0 : 1;
  };
}
