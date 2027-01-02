/**
 * The shell's own commands of a line that read or change its state: bash 5's for a typed line,
 * dash 0.5.12's for `sh -c` (ADR-0618). An option known to that shell and missing here is refused by
 * name: with the whole line when it is literal (`missingOption`), else when it is reached.
 */
import { NotImplementedError, shellCommandExitCode } from '@riftydev/io/internal/primitives';
import { VfsError } from '@riftydev/vfs/internal';
import { optionOn } from './bash-program.ts';
import { bashNumber } from './bash-variables.ts';
import {
  type Flag,
  OPTIONS,
  SET_LACKS,
  SET_LACKS_NAMES,
  SET_LETTERS,
  SET_NAMES,
  SET_USAGE,
  setLetters,
} from './builtin-options.ts';
import { type Builtin, parse } from './builtin.ts';
import type { Call } from './builtin.ts';
import { isLineBuiltin } from './command-names.ts';
import { encodeText } from './commands/_line-text.ts';
import { resolve, strerror } from './commands/_shared.ts';
import { ESCAPES, byteChar } from './commands/echo.ts';
import { DEFAULT_PATH } from './executable-file.ts';
import { dashNumber, exactExit, exitStatus } from './exit-status.ts';
import { deviceFd, openInput, writerOf } from './fds.ts';
import { jobs, kill, wait } from './job-builtins.ts';
import { type ReadChar, readFields, readRecord } from './read-fields.ts';
import { Exit, Jump, Return, Unassignable } from './shell-state.ts';
import { evaluateTest } from './test-expression.ts';
import { readByShell, trap } from './traps.ts';

export function lineBuiltin(name: string, bash: boolean): Builtin | undefined {
  if (!bash && name === 'echo') return dashEcho;
  return isLineBuiltin(name, bash) ? BUILTINS[name] : undefined;
}

/** dash reads escapes in every word and knows `-n` alone; `\\c` ends the output. */
const dashEcho: Builtin = ({ args, fds }) => {
  const bare = args[0] === '-n';
  const [text] = `${args.slice(bare ? 1 : 0).join(' ')}${bare ? '' : '\n'}`.split(
    /(?<=(?<!\\)(?:\\\\)*)\\c/su,
    1,
  );
  const read = text!.replace(/\\(?:0([0-7]{0,3})|([abefnrtv\\]))/gu, (_, octal, letter) => {
    if (letter !== undefined) return ESCAPES[letter]!;
    return byteChar(Number.parseInt(octal || '0', 8) & 0xff);
  });
  writerOf(fds, 1).write(encodeText(read));
  return 0;
};

const NAME = /^[a-zA-Z_]\w*$/u;

/** False: the variable is not to be assigned, and that is said. */
function assign({ state, report }: Call, name: string, value: string): boolean {
  try {
    state.assign(name, value);
    return true;
  } catch (error) {
    if (!(error instanceof Unassignable)) throw error;
    report(error.message);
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

const unset: Builtin = async (call, { bash }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  let status = 0;
  for (const name of parsed.rest) {
    if (!bash && !NAME.test(name)) {
      call.report(`unset: ${name}: bad variable name`);
      throw new Exit(2, false);
    }
    const { state } = call;
    const element = bash && /^([a-zA-Z_]\w*)\[(.+)\]$/su.exec(name);
    if (parsed.flags.has('f')) state.functions.delete(name);
    else if (element) status = Math.max(status, await unsetElement(call, element[1]!, element[2]!));
    // bash's own arrays it will not unset: rifty holds none of them to answer as bash.
    else if (bash && /^(?:BASH_(?:ARGC|ARGV|LINENO|SOURCE|VERSINFO)|PIPESTATUS)$/u.test(name))
      throw new NotImplementedError('shell.special-parameter', name);
    else if (state.readonly.has(name)) {
      call.report(`unset: ${name}: cannot unset: readonly variable`);
      status = 1;
    } else if (!bash) {
      state.vars.delete(name);
      state.exported.delete(name);
    }
    // bash: a name that is no variable is a function's.
    else if (!state.unset(name) && !parsed.flags.has('v')) state.functions.delete(name);
  }
  return status;
};

/** bash's `unset 'a[i]'`: a scalar is element 0; `a[@]` is the whole array. */
async function unsetElement({ state, report, index }: Call, name: string, sub: string) {
  if (state.readonly.has(name)) {
    report(`unset: ${name}: cannot unset: readonly variable`);
    return 1;
  }
  state.checkArray(name);
  // No such name: bash reads no subscript.
  if (!state.has(name)) return 0;
  if (sub === '@' || sub === '*') {
    if (state.isArray(name)) {
      state.unset(name);
      return 0;
    }
    report(`unset: ${name}: not an array variable`);
    return 1;
  }
  const n = await index(sub);
  if (!state.isArray(name)) {
    if (n === 0n) state.unset(name);
    else if (state.has(name)) report(`unset: ${name}: not an array variable`);
    return n !== 0n && state.has(name) ? 1 : 0;
  }
  const i = state.index(name, n);
  if (i >= 0n) state.unsetElement(name, i);
  else report(`unset: [${sub}]: bad array subscript`);
  return i >= 0n ? 0 : 1;
}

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

const exit: Builtin = ({ args, state, report }, { bash }) => {
  const last = state.exitTrap?.active ? state.exitTrap.status : state.status;
  if (!bash) {
    const status = exitStatus(args, last);
    if (typeof status === 'number') throw new Exit(status);
    report(`exit: Illegal number: ${status.illegal}`);
    throw new Exit(2, false);
  }
  const [word, more] = args[0] === '--' ? args.slice(1) : args;
  if (word === undefined) throw new Exit(last, true, undefined, true);
  const n = bashNumber(word);
  if (n === undefined) {
    report(`exit: ${word}: numeric argument required`);
    // Bash 5.3 lets the action handle status 2. Outside EXIT the terminal ends the line.
    if (state.exitTrap) return 2;
    throw new Exit(2);
  }
  if (more !== undefined) {
    report('exit: too many arguments');
    throw state.exitTrap ? new Exit(state.exitTrap.status) : new Exit(1, false);
  }
  throw new Exit(Number(BigInt.asUintN(8, n)), true, undefined, true);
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
  // dash: a command that failed, as any.
  if (!bash && state.errexit && !state.tested && n !== 0n) throw new Exit(Number(n) & 255);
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
    if (state.readonly.has(name!)) {
      report(`local: ${name}: readonly variable`);
      status = 1;
      continue;
    }
    // bash starts it unset, dash with the outer value.
    if (state.local(name!) && bash) state.vars.delete(name!);
    if (value !== undefined) state.assign(name!, append ? state.appended(name!, value) : value);
  }
  return status;
};

const evaluate: Builtin = async (call, { bash }) => {
  const parsed = bash ? parse(call, bash) : { rest: call.args };
  if (typeof parsed === 'number') return parsed;
  await call.evaluate({ text: parsed.rest.join(' ') });
  return call.state.exit;
};

/** `.`, bash's `source`. */
const source: Builtin = async (call, { bash, fs, signal }) => {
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
        .map((dir) => (bash ? `${dir || '.'}/`.replace(/\/\/$/u, '/') : dir && `${dir}/`) + file)
        .concat(bash ? file : [])
        .find((each) => file !== '' && fs.statSyncOrNull(resolve(state.cwd, each))?.isFile);
  if (path === undefined) {
    const directory = bash && file && fs.statSyncOrNull(resolve(state.cwd, file))?.isDirectory;
    if (directory) return failed(`${name}: ${file}: is a directory`);
    return failed(bash ? `${file}: No such file or directory` : `.: ${file}: not found`);
  }
  let text = '';
  try {
    const { reader } = deviceFd(path, fds) ?? openInput({ fs, cwd: state.cwd }, path);
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const act = bash ? (text: string) => call.evaluate({ text }) : undefined;
    const next = async () => reader && readByShell(reader, state, signal, act);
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
  const { params: outer, running } = state;
  if (bash && params.length > 0) state.params = params;
  if (running !== undefined) state.running = 'source';
  try {
    await state.returning(() => call.evaluate({ text, file: path }));
    return state.exit;
  } finally {
    state.running = running;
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
    if (!assign(call, name, values[i]!)) return 1;
  }
  return ended ? 1 : 0;
};

const command: Builtin = async (call, { bash, run, find }) => {
  const parsed = parse(call, bash);
  if (typeof parsed === 'number') return parsed;
  const [name, ...args] = parsed.rest;
  if (name === undefined) return 0;
  // `-p`: the machine's own programs, whatever `PATH` is.
  const standard = { search: DEFAULT_PATH, standard: true } as const;
  const from: Call = parsed.flags.has('p') ? { ...call, ...standard } : call;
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

const exec: Builtin = async (call, { bash, notices, exec: start }) => {
  const parsed = bash ? parse(call, bash) : { rest: call.args };
  if (typeof parsed === 'number') return parsed;
  const [name, ...args] = parsed.rest;
  if (name === undefined) {
    call.keep();
    return 0;
  }
  const { state } = call;
  const { onInt } = state;
  // The program does not have the shell's actions; a shell that finds none keeps them.
  if (onInt) state.setTrap('onInt', undefined);
  let result: Awaited<ReturnType<typeof start>>;
  try {
    result = await start({ ...call, name, args });
  } catch (error) {
    if (!(error instanceof Exit)) throw error;
    if (onInt) state.setTrap('onInt', onInt);
    // A typed line goes on.
    if (notices) return error.code;
    // bash has given its actions up when execve fails: no EXIT.
    if (bash && name.includes('/')) throw new Exit(error.code, true, error.exit);
    throw error;
  }
  // Not the shell's own death of INT, even where a key ended the program: no EXIT.
  throw new Exit(shellCommandExitCode(result), true, { ...exactExit(result) });
};

const test: Builtin = ({ name, args, state, fds, report, value }, { bash, fs, program }) => {
  const { status, message } = evaluateTest(name, args, {
    bash,
    fs,
    cwd: state.cwd,
    program,
    terminal: (fd) => fds.get(fd)?.tty === true,
    variable: (variable) => value(variable) !== undefined,
    option: (option) => optionOn(option, state, state.bash),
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
  trap,
  export: exportCommand,
  jobs,
  kill,
  local,
  read,
  return: returnCommand,
  set,
  shift,
  source,
  test,
  unset,
  wait,
};
