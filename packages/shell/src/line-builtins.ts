/**
 * The shell's own commands of a line that read or change its state: bash 5's for a typed line,
 * dash 0.5.12's for `sh -c` (ADR-0618). An option known to that shell and missing here is refused by
 * name: with the whole line when it is literal (`missingOption`), else when it is reached.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { bashNumber } from './bash-variables.ts';
import {
  type Flag,
  OPTIONS,
  SET_LACKS,
  SET_LACKS_NAMES,
  SET_LETTERS,
  SET_NAMES,
  SET_USAGE,
  optionsOf,
  setLetters,
  spec,
} from './builtin-options.ts';
import { LINE_BUILTIN_NAMES } from './command-names.ts';
import { exitStatus } from './exit-status.ts';
import { writerOf } from './fds.ts';
import { type ReadChar, readFields, readRecord } from './read-fields.ts';
import type { Call } from './runner.ts';
import { Exit, Jump, type State, Unassignable } from './shell-state.ts';
import { evaluateTest } from './test-expression.ts';
import type { ShellCommandResult } from './types.ts';

export interface BuiltinHost {
  readonly bash: boolean;
  readonly fs: FsSync;
  readonly signal: AbortSignal;
  /** Ctrl+C ends the wait, and the line. */
  wait<T>(work: Promise<T>): Promise<T>;
  /** Runs `command`'s operand. */
  run(call: Call): Promise<ShellCommandResult>;
  /** What `command -v` prints for a name that runs. */
  find(name: string, call: Call): string | undefined;
  /** `path` is a program of this machine without a file. */
  program(path: string): boolean;
}
type Result = ShellCommandResult | Promise<ShellCommandResult>;
type Builtin = (call: Call, host: BuiltinHost) => Result;

export function lineBuiltin(name: string): Builtin | undefined {
  return LINE_BUILTIN_NAMES.has(name) ? BUILTINS[name] : undefined;
}

/** The options read, or the status of a wrong one, its diagnostic written. */
function parse(
  { name, args, report, fds }: Call,
  bash: boolean,
): { flags: ReadonlyMap<string, string>; rest: readonly string[] } | number {
  const { options, rest } = optionsOf(name, args, bash);
  const { runs, lacks } = spec(name, bash);
  const flags = new Map<string, string>();
  for (const { letter, value } of options) {
    const known = letter !== ':' && `${runs}${lacks}`.includes(letter);
    if (known && (value !== undefined || !`${runs}${lacks}`.includes(`${letter}:`))) {
      flags.set(letter, value ?? '');
      continue;
    }
    if (!bash) {
      report(
        `${name}: ${known ? 'No arg for' : 'Illegal option'} -${letter}${known ? ' option' : ''}`,
      );
      if (name === 'export' || name === 'unset') throw new Exit(2, false);
      return 2;
    }
    report(`${name}: -${letter}: ${known ? 'option requires an argument' : 'invalid option'}`);
    writerOf(fds, 2).write(`${name}: usage: ${OPTIONS[name]!.usage}\n`);
    return 2;
  }
  return { flags, rest: args.slice(rest) };
}

const NAME = /^[a-zA-Z_]\w*$/u;

/** False: the variable is not to be assigned, and that is said. */
function assign({ state, report }: Call, name: string, value: string): boolean {
  try {
    state.assign(name, value);
    return true;
  } catch (error) {
    if (!(error instanceof Unassignable)) throw error;
    report(error.message);
    if (error.ends) throw new Exit(1);
    return false;
  }
}

const exportCommand: Builtin = (call, { bash }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  const { state, assigned, report } = call;
  let status = 0;
  for (const operand of parsed.rest) {
    const equals = operand.indexOf('=');
    const append = bash && equals > 0 && operand[equals - 1] === '+';
    const name = equals < 0 ? operand : operand.slice(0, append ? equals - 1 : equals);
    if (!NAME.test(name)) {
      if (!bash) {
        report(`export: ${name}: bad variable name`);
        throw new Exit(2, false);
      }
      report(`export: \`${operand}': not a valid identifier`);
      status = 1;
      continue;
    }
    if (equals >= 0) {
      const value = operand.slice(equals + 1);
      // One not assigned is exported all the same.
      if (!assign(call, name, append ? state.appended(name, value) : value)) status = 1;
    }
    if (parsed.flags.has('n')) state.exported.delete(name);
    else {
      state.export(name);
      // bash: `X=1 export X` keeps it.
      if (bash) assigned.delete(name);
    }
  }
  return status;
};

const unset: Builtin = (call, { bash }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  let status = 0;
  for (const name of parsed.rest) {
    if (!bash && !NAME.test(name)) {
      call.report(`unset: ${name}: bad variable name`);
      throw new Exit(2, false);
    }
    // No functions to unset (`shell.compound-command`).
    if (parsed.flags.has('f')) continue;
    if (call.state.readonly.has(name)) {
      call.report(`unset: ${name}: cannot unset: readonly variable`);
      status = 1;
      continue;
    }
    call.state.plain(name);
    call.state.vars.delete(name);
    call.state.exported.delete(name);
  }
  return status;
};

const set: Builtin = ({ args, state, report, fds }, { bash }) => {
  const { options, rest } = setLetters(args);
  const known = (letter: string): boolean => letter === 'o' || Object.hasOwn(SET_LETTERS, letter);
  const wrong = (word: string, on: boolean): number => {
    const option = `${on ? '-' : '+'}${word}`;
    if (!bash) {
      report(`set: Illegal option ${option}`);
      throw new Exit(2, false);
    }
    report(`set: ${option}: invalid option`);
    writerOf(fds, 2).write(`set: usage: ${SET_USAGE}\n`);
    return 2;
  };
  const lacks = SET_LACKS[bash ? 'bash' : 'dash'];
  const invalid = options.find(({ letter }) => !known(letter) && !lacks.includes(letter));
  if (invalid) return wrong(invalid.letter, invalid.on);
  for (const { letter, on, value } of options) {
    const name = letter === 'o' ? value! : SET_LETTERS[letter];
    if (name !== undefined && SET_NAMES.has(name)) state[name as Flag] = on;
    else if (name !== undefined && !SET_LACKS_NAMES.has(name)) {
      if (!bash) return wrong(`o ${name}`, on);
      report(`set: ${name}: invalid option name`);
      return 2;
    }
  }
  // `-` alone turns -x and -v off: they never are on.
  const operands = args.slice(rest);
  if (args[rest - 1] === '--') state.params = operands;
  else if (operands[0] === '-') {
    if (operands.length > 1) state.params = operands.slice(1);
  } else if (operands.length > 0) state.params = operands;
  return 0;
};

const exit: Builtin = ({ args, state, report }, { bash }) => {
  if (!bash) {
    const status = exitStatus(args, state.status);
    if (typeof status === 'number') throw new Exit(status);
    report(`exit: Illegal number: ${status.illegal}`);
    throw new Exit(2, false);
  }
  const [word, more] = args[0] === '--' ? args.slice(1) : args;
  if (word === undefined) throw new Exit(state.status);
  const n = bashNumber(word);
  if (n === undefined || more !== undefined)
    report(
      `exit: ${n === undefined ? `${word}: numeric argument required` : 'too many arguments'}`,
    );
  // 5.3 goes on after a wrong number; 5.2 and dash end, as the line asks.
  if (n === undefined) throw new Exit(2);
  throw more === undefined ? new Exit(Number(BigInt.asUintN(8, n))) : new Exit(1, false);
};

const jump =
  (kind: 'break' | 'continue'): Builtin =>
  ({ args, state, report }, { bash }) => {
    const [word, more] = bash && args[0] === '--' ? args.slice(1) : args;
    if (bash && state.loops === 0) {
      report(`${kind}: only meaningful in a \`for', \`while', or \`until' loop`);
      return 0;
    }
    const n = word === undefined ? 1n : bashNumber(word);
    if (!bash && (n === undefined || n <= 0n || n > 2_147_483_647n)) {
      report(`${kind}: Illegal number: ${word}`);
      throw new Exit(2, false);
    }
    if (n === undefined) {
      report(`${kind}: ${word}: numeric argument required`);
      throw new Exit(2, false);
    }
    if (bash && more !== undefined) {
      report(`${kind}: too many arguments`);
      throw new Exit(1, false);
    }
    if (state.loops === 0) return 0;
    state.status = 0;
    if (n > 0n) throw new Jump(kind, n > BigInt(state.loops) ? state.loops : Number(n));
    report(`${kind}: ${word}: loop count out of range`);
    // bash leaves every loop.
    state.status = 1;
    throw new Jump('break', state.loops);
  };

const read: Builtin = async (call, { bash, signal, wait }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  const { flags, rest } = parsed;
  const { state, fds, report } = call;
  if (!bash && rest.length === 0) {
    report('read: arg count');
    return 2;
  }
  const input = fds.get(0);
  const prompt = flags.get('p');
  if (prompt && input?.tty) writerOf(fds, 2).write(prompt);
  const raw = flags.has('r');
  const delimiter = flags.has('d') ? (flags.get('d')!.codePointAt(0) ?? 0) : 10;
  if (delimiter > 127) throw new NotImplementedError('shell.read', '-d with a non-ASCII delimiter');
  const { text, ended } = await wait(readRecord(input?.reader, delimiter, raw, signal));
  const ifs = state.vars.get('IFS') ?? ' \t\n';
  // Without a name bash keeps the line whole.
  const names = rest.length > 0 ? rest : ['REPLY'];
  const values: readonly string[] =
    rest.length > 0
      ? readFields(text, names.length, ifs)
      : [text.map(({ char }: ReadChar) => char).join('')];
  for (const [i, name] of names.entries()) {
    if (!NAME.test(name)) {
      report(
        bash ? `read: \`${name}': not a valid identifier` : `read: ${name}: bad variable name`,
      );
      return bash ? 1 : 2;
    }
    if (!assign(call, name, values[i]!)) return 1;
  }
  return ended ? 1 : 0;
};

const command: Builtin = (call, { bash, run, find }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  const [name, ...args] = parsed.rest;
  if (name === undefined) return 0;
  if (!parsed.flags.has('v')) {
    const ran = run({ ...call, name, args });
    if (bash) return ran;
    // dash: behind `command` a special builtin's error is its status.
    return ran.catch((error: unknown) => {
      if (error instanceof Exit && !error.ends) return error.code;
      throw error;
    });
  }
  let found = false;
  // dash looks at the first name only.
  for (const each of bash ? parsed.rest : [name]) {
    const text = find(each, call);
    if (text !== undefined) writerOf(call.fds, 1).write(`${text}\n`);
    found ||= text !== undefined;
  }
  return found ? 0 : bash ? 1 : 127;
};

const isSet = (state: State, name: string): boolean =>
  /^\d+$/u.test(name)
    ? name === '0' || Number(name) <= state.params.length
    : state.get(name) !== undefined || name === 'PWD';

const test: Builtin = ({ name, args, state, fds, report }, { bash, fs, program }) => {
  const { status, message } = evaluateTest(name, args, {
    bash,
    fs,
    cwd: state.cwd,
    program,
    terminal: (fd) => fds.get(fd)?.tty === true,
    variable: (variable) => isSet(state, variable),
    option: (option) => SET_NAMES.has(option) && state[option as Flag],
  });
  if (message !== undefined) report(message);
  return status;
};

const BUILTINS: Readonly<Record<string, Builtin>> = {
  ':': () => 0,
  '[': test,
  break: jump('break'),
  command,
  continue: jump('continue'),
  exit,
  export: exportCommand,
  read,
  set,
  test,
  unset,
};
