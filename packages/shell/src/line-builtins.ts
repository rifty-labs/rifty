/**
 * The shell's own commands of a line that read or change its state: bash 5's for a typed line,
 * dash 0.5.12's for `sh -c` (ADR-0618). An option known to that shell and missing here is refused by
 * name: with the whole line when it is literal (`missingOption`), else when it is reached.
 */
import { NotImplementedError, shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs/internal';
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
import { isLineBuiltin } from './command-names.ts';
import { encodeText } from './commands/_line-text.ts';
import { resolve, strerror } from './commands/_shared.ts';
import { DEFAULT_PATH } from './executable-file.ts';
import { dashNumber, exactExit, exitStatus } from './exit-status.ts';
import { deviceFd, openInput, writerOf } from './fds.ts';
import { type ReadChar, readFields, readRecord } from './read-fields.ts';
import type { Call } from './runner.ts';
import type { Source } from './script-tree.ts';
import { Exit, Jump, Return, type State } from './shell-state.ts';
import { evaluateTest } from './test-expression.ts';
import type { ShellCommandResult } from './types.ts';
import { ScriptSyntaxError } from './word-syntax.ts';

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
  /** Runs `exec`'s program: its exit, or the status of there being none, the diagnostic written. */
  exec(call: Call): Promise<ShellCommandResult>;
  /** `path` is a program of this machine without a file. */
  program(path: string): boolean;
}
type Result = ShellCommandResult | Promise<ShellCommandResult>;
type Builtin = (call: Call, host: BuiltinHost) => Result;

export function lineBuiltin(name: string, bash: boolean): Builtin | undefined {
  if (!bash && name === 'echo') return dashEcho;
  return isLineBuiltin(name, bash) ? BUILTINS[name] : undefined;
}

const ESCAPES: Readonly<Record<string, string>> = {
  ...{ a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' },
};
/** dash reads escapes in every word and knows `-n` alone; `\\c` ends the output. */
const dashEcho: Builtin = ({ args, fds }) => {
  const bare = args[0] === '-n';
  const [text] = `${args.slice(bare ? 1 : 0).join(' ')}${bare ? '' : '\n'}`.split(
    /(?<=(?<!\\)(?:\\\\)*)\\c/su,
    1,
  );
  const read = text!.replace(/\\(?:0([0-7]{0,3})|([abefnrtv\\]))/gu, (_, octal, letter) => {
    if (letter !== undefined) return ESCAPES[letter]!;
    const byte = Number.parseInt(octal || '0', 8) & 0xff;
    // A byte that is no character: `encodeText`'s spelling of it.
    return String.fromCharCode(byte < 0x80 ? byte : 0xdc00 + byte);
  });
  writerOf(fds, 1).write(encodeText(read));
  return 0;
};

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
    if (equals >= 0)
      state.assign(name, (append ? (state.vars.get(name) ?? '') : '') + operand.slice(equals + 1));
    if (parsed.flags.has('n')) state.exported.delete(name);
    else {
      state.exported.add(name);
      // bash: `X=1 export X` keeps it.
      if (bash) assigned.delete(name);
    }
  }
  return status;
};

const unset: Builtin = (call, { bash }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  for (const name of parsed.rest) {
    if (!bash && !NAME.test(name)) {
      call.report(`unset: ${name}: bad variable name`);
      throw new Exit(2, false);
    }
    const { vars, exported, functions } = call.state;
    // bash: a name that is no variable is a function's.
    const lone = bash && !parsed.flags.has('v') && !vars.has(name);
    if (parsed.flags.has('f') || lone) functions.delete(name);
    if (parsed.flags.has('f')) continue;
    vars.delete(name);
    exported.delete(name);
  }
  return 0;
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
  const operands = args.slice(rest);
  if (args[rest - 1] === '--') state.params = operands;
  else if (operands[0] === '-') {
    // -v too, which never is on.
    state.xtrace = false;
    if (operands.length > 1) state.params = operands.slice(1);
  } else if (operands.length > 0) state.params = operands;
  return 0;
};

/** bash: `[+-]digits`, blanks around, in 64 bits. */
function bashNumber(word: string): bigint | undefined {
  const digits = /^[\t\n\v\f\r ]*([+-]?\d+)[\t\n\v\f\r ]*$/u.exec(word)?.[1];
  if (digits === undefined) return undefined;
  const n = BigInt(digits.replace('+', ''));
  return BigInt.asIntN(64, n) === n ? n : undefined;
}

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

/** The one number `return` and `shift` take; none: `otherwise`. */
function numberOf<T>(
  { name, args, report }: Call,
  bash: boolean,
  otherwise: T,
): bigint | T | { readonly wrong: number } {
  const [word, more] = bash && args[0] === '--' ? args.slice(1) : args;
  if (word === undefined) return otherwise;
  if (!bash) {
    const n = dashNumber(word);
    if (n !== undefined) return BigInt(n);
    report(`${name}: Illegal number: ${word}`);
    throw new Exit(2, false);
  }
  if (more !== undefined) {
    report(`${name}: too many arguments`);
    throw new Exit(1, false);
  }
  const n = bashNumber(word);
  if (n !== undefined) return n;
  report(`${name}: ${word}: numeric argument required`);
  return { wrong: 2 };
}

const returnCommand: Builtin = (call, { bash }) => {
  const { state, report } = call;
  if (bash && state.returns === 0) {
    report("return: can only `return' from a function or sourced script");
    return 2;
  }
  const n = numberOf(call, bash, BigInt(state.status));
  if (typeof n !== 'bigint') throw new Return(n.wrong);
  throw new Return(Number(bash ? BigInt.asUintN(8, n) : n));
};

const shift: Builtin = (call, { bash }) => {
  const { state, report } = call;
  const n = numberOf(call, bash, 1n);
  if (typeof n !== 'bigint') return n.wrong;
  if (n < 0n) {
    report(`shift: ${n}: shift count out of range`);
    return 1;
  }
  if (n > BigInt(state.params.length)) {
    if (bash) return 1;
    report("shift: can't shift that many");
    throw new Exit(2, false);
  }
  state.params = state.params.slice(Number(n));
  return 0;
};

const local: Builtin = (call, { bash }) => {
  const { state, report } = call;
  if (!state.inFunction) {
    report(`local: ${bash ? 'can only be used' : 'not'} in a function`);
    if (bash) return 1;
    throw new Exit(2, false);
  }
  const parsed = bash ? parse(call, bash) : { rest: call.args };
  if (typeof parsed === 'number') return parsed;
  let status = 0;
  for (const operand of parsed.rest) {
    if (operand === '-') {
      state.localOptions();
      continue;
    }
    const [, name, append, value] = /^([^=]*?)(\+?)(?:=(.*))?$/su.exec(operand)!;
    if (!NAME.test(name!) || (append && (!bash || value === undefined))) {
      if (!bash) {
        report(`local: ${name}${append}: bad variable name`);
        throw new Exit(2, false);
      }
      report(`local: \`${operand}': not a valid identifier`);
      status = 1;
      continue;
    }
    // bash starts it unset, dash with the outer value.
    if (state.local(name!) && bash) state.vars.delete(name!);
    if (value !== undefined)
      state.assign(name!, (append ? (state.vars.get(name!) ?? '') : '') + value);
  }
  return status;
};

const evaluate: Builtin = async (call, { bash }) => {
  const parsed = bash ? parse(call, bash) : { rest: call.args };
  if (typeof parsed === 'number') return parsed;
  return runText(call, bash, { text: parsed.rest.join(' ') });
};

/** The status of the text; one that is no syntax does not run, and ends a dash. */
async function runText(call: Call, bash: boolean, source: Source): Promise<ShellCommandResult> {
  try {
    await call.evaluate(source);
    return call.state.exit;
  } catch (error) {
    if (!(error instanceof ScriptSyntaxError)) throw error;
    const why = error.message.replace(/^shell: /u, '');
    if (source.file !== undefined && bash) writerOf(call.fds, 2).write(`${source.file}: ${why}\n`);
    else call.report(`${source.file ?? 'eval'}: ${why}`, error.line);
    if (bash) return 2;
    throw new Exit(2, false);
  }
}

/** `.`, bash's `source`. */
const source: Builtin = async (call, { bash, fs, wait }) => {
  const { name, state, fds, search, report } = call;
  const parsed = bash ? parse(call, bash) : { rest: call.args };
  if (typeof parsed === 'number') return parsed;
  const [file, ...params] = parsed.rest;
  if (file === undefined) {
    if (!bash) return 0;
    report(`${name}: filename argument required`);
    writerOf(fds, 2).write(`${name}: usage: ${OPTIONS[name]!.usage}\n`);
    return 2;
  }
  const failed = (message: string): number => {
    report(message);
    if (bash) return 1;
    throw new Exit(2, false);
  };
  // On `PATH` a name without a slash needs no `x`; bash looks in the current directory last.
  const path = file.includes('/')
    ? file
    : (search ?? '')
        .split(':')
        .map((dir) => (dir === '' ? file : `${dir}/${file}`))
        .concat(bash ? file : [])

        .find((each) => file !== '' && fs.statSyncOrNull(resolve(state.cwd, each))?.isFile);
  if (path === undefined)
    return failed(bash ? `${file}: No such file or directory` : `.: ${file}: not found`);
  let text = '';
  try {
    const { reader } = deviceFd(path, fds) ?? openInput({ fs, cwd: state.cwd }, path);
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const next = async () => reader && wait(reader.read());
    for (let chunk = await next(); chunk; chunk = await next())
      text += decoder.decode(chunk, { stream: true });
    text += decoder.decode();
  } catch (error) {
    if (!(error instanceof VfsError)) throw error;
    // dash reads a directory as an empty file.
    if (error.code === 'EISDIR') return bash ? failed(`${name}: ${file}: is a directory`) : 0;
    const absent = error.code === 'ENOENT' || error.code === 'ENOTDIR';
    const why = absent && !bash ? 'No such file' : strerror(error);
    return failed(bash ? `${file}: ${why}` : `.: cannot open ${file}: ${why}`);
  }
  const outer = state.params;
  if (bash && params.length > 0) state.params = params;
  try {
    let status: ShellCommandResult = 0;
    const run = async (): Promise<void> => {
      status = await runText(call, bash, { text, file });
    };
    return (await state.returning(run)) ? state.exit : status;
  } finally {
    if (bash && params.length > 0) state.params = outer;
  }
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
    state.assign(name, values[i]!);
  }
  return ended ? 1 : 0;
};

const command: Builtin = async (call, { bash, run, find }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  const [name, ...args] = parsed.rest;
  if (name === undefined) return 0;
  // `-p`: the machine's own programs, whatever `PATH` is.
  const from = parsed.flags.has('p') ? { ...call, search: DEFAULT_PATH } : call;
  if (!parsed.flags.has('v')) {
    try {
      return await run({ ...from, name, args });
    } catch (error) {
      // An error of a special builtin does not end a dash then.
      if (!bash && error instanceof Exit && !error.ends) return error.code;
      throw error;
    }
  }
  let found = false;
  // dash looks at the first name only.
  for (const each of bash ? parsed.rest : [name]) {
    const text = find(each, from);
    if (text !== undefined) writerOf(call.fds, 1).write(`${text}\n`);
    found ||= text !== undefined;
  }
  return found ? 0 : bash ? 1 : 127;
};

const exec: Builtin = async (call, { bash, exec: start }) => {
  const parsed = bash ? parse(call, bash) : { rest: call.args };
  if (typeof parsed === 'number') return parsed;
  const [name, ...args] = parsed.rest;
  if (name === undefined) {
    call.keep();
    return 0;
  }
  const result = await start({ ...call, name, args });
  throw new Exit(shellCommandExitCode(result), true, exactExit(result));
};

const isSet = (state: State, name: string): boolean =>
  /^\d+$/u.test(name)
    ? name === '0' || Number(name) <= state.params.length
    : state.vars.has(name) || name === 'PWD';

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
  '.': source,
  ':': () => 0,
  '[': test,
  break: jump('break'),
  command,
  continue: jump('continue'),
  eval: evaluate,
  exec,
  exit,
  export: exportCommand,
  local,
  read,
  return: returnCommand,
  set,
  shift,
  source,
  test,
  unset,
};
