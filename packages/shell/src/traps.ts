import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { abortRace, eitherSignal } from './abort-race.ts';
import { trapLetters } from './builtin-options.ts';
import type { Builtin, Call } from './builtin.ts';
import { runsProgram } from './command-names.ts';
import { exactExit } from './exit-status.ts';
import { writerOf } from './fds.ts';
import { bashSignal, dashSignal } from './job-builtins.ts';
import { Exit, Interrupted, Return, type State } from './shell-state.ts';
import type { Scope } from './shell.ts';
import type { ForegroundSignals, ProcessExit, RunOptions, ShellCommandResult } from './types.ts';

export const INT: ProcessExit = { code: null, signal: 'SIGINT' };
const USAGE = 'trap: usage: trap [-Plp] [[action] signal_spec ...]\n';

/** Invalid operands are shell errors. Only valid, unsupported signals are refusals. */
function trapSignal(word: string, bash: boolean): number | undefined {
  const name = word.toUpperCase();
  if (name === 'EXIT') return 0;
  if (!bash) return name === 'STKFLT' ? undefined : dashSignal(word);
  if (name === 'SIGEXIT') return undefined;
  if (name === 'DEBUG' || name === 'RETURN' || name === 'ERR')
    throw new NotImplementedError('shell.trap.signal', word);
  return bashSignal(/^\s*[+-]?\d+\s*$/u.test(word) ? String(Number(word)) : word);
}

/** As each shell prints a word it can read again. */
function quoted(text: string, bash: boolean): string {
  if (bash) return `'${text.replaceAll("'", "'\\''")}'`;
  const at = text.search(/'|$/u);
  const rest = text
    .slice(at)
    .replace(/('+)([^']*)/gu, (_, marks, more) => `"${marks}"${more && `'${more}'`}`);
  return `'${text.slice(0, at)}'${rest}`;
}

export const trap: Builtin = ({ args, state, fds, report }, { bash }) => {
  const stderr = writerOf(fds, 2);
  const { options, rest } = trapLetters(args);
  for (const { letter } of options) {
    if (!bash) {
      report(`trap: Illegal option -${letter}`);
      throw new Exit(2, false);
    }
    if (letter === 'l' || letter === 'P')
      throw new NotImplementedError('shell.trap.option', `-${letter}`);
    if (letter !== 'p') {
      report(`trap: -${letter}: invalid option`);
      stderr.write(USAGE);
      return 2;
    }
  }
  const words = args.slice(rest);
  const show = options.length > 0 || words.length === 0;
  const [first = ''] = words;
  const reset = words.length === 1 || (/^\d+$/u.test(first) && dashSignal(first) !== undefined);
  const action = reset || first === '-' ? undefined : first;
  const names = show || reset ? words : words.slice(1);
  let status = 0;
  // A refused signal changes nothing: every word is read first.
  const taken: boolean[] = [];
  const take = (): void => {
    if (!show) state.inheritedTraps = undefined;
    for (const exit of taken) state.setTrap(exit ? 'onExit' : 'onInt', action);
  };
  for (const word of show && !names.length ? ['EXIT', 'INT'] : names) {
    const number = trapSignal(word, bash);
    if (number === undefined) {
      if (!bash) {
        take();
        stderr.write(`trap: ${word}: bad trap\n`);
        return 1;
      }
      if (!show && words.length === 1) {
        take();
        stderr.write(USAGE);
        return 2;
      }
      report(`trap: ${word}: invalid signal specification`);
      status = 1;
      continue;
    }
    const exit = number === 0;
    if (!exit && number !== 2) throw new NotImplementedError('shell.trap.signal', word);
    if (show) {
      const listed = (bash && state.inheritedTraps) || state;
      const text = exit ? listed.onExit : listed.onInt;
      const sig = exit ? 'EXIT' : bash ? 'SIGINT' : 'INT';
      if (text !== undefined) writerOf(fds, 1).write(`trap -- ${quoted(text, bash)} ${sig}\n`);
    } else taken.push(exit);
  }
  take();
  return status;
};

/** A trap's ordinary status is discarded. An explicit exit replaces it. */
export async function action(
  state: State,
  text: string,
  evaluate: (text: string) => Promise<void>,
): Promise<void> {
  const saved = state.exit;
  await evaluate(text);
  state.exit = saved;
}

/** A typed shell survives the end of a line. exec and an uncaught signal leave no shell. */
export async function finish(
  state: State,
  run: () => Promise<void>,
  evaluate: (text: string) => Promise<void>,
  typed: boolean,
  bash: boolean,
): Promise<void> {
  let end: Exit | Return | undefined;
  let cut = false;
  try {
    await run();
    if (typed) return;
  } catch (error) {
    if (error instanceof Exit) {
      // bash runs EXIT when INT ends it, an interactive one that of its ( ) alone. `$?` is the
      // status before a command the key cut.
      if (error.by === INT && bash && !typed && !state.skipsExit) cut = true;
      else if (error.by || (typed && !error.ends)) throw error;
      else state.exit = error.exit;
    } else if (error instanceof Return) state.status = error.code & 255;
    else throw error;
    end = error;
  }
  const text = state.onExit;
  // A bash substitution inside EXIT is still in that action. It cannot re-enter EXIT.
  if (text && !(bash && state.exitTrap?.active)) {
    // bash still lists the active action. Neither shell runs it a second time.
    if (!bash) state.onExit = undefined;
    state.exitTrap = { status: state.status, active: true };
    try {
      await action(state, text, evaluate);
    } catch (error) {
      // dash's `return` ends the action alone; the dead ( ) keeps its signal.
      if (!(error instanceof Return || (cut && error instanceof Exit))) throw error;
      state.status = state.exitTrap.status;
    } finally {
      state.exitTrap = undefined;
      state.onExit = undefined;
    }
  }
  if (end) throw end;
}

/** After each command of a list: what a key did to this shell while the command ran. */
export async function afterCommand(
  state: State,
  bash: boolean,
  before: ProcessExit,
  evaluate: (text: string) => Promise<void>,
): Promise<void> {
  if (!state.pendingInt) {
    // Interactive bash ends the line when a program dies of it, in a loop even with an action.
    if (
      bash &&
      !state.waits &&
      state.exit.signal === 'SIGINT' &&
      (state.loops > 0 || state.onInt === undefined)
    )
      throw new Interrupted();
    return;
  }
  state.pendingInt = false;
  if (state.onInt === undefined) {
    if (state.exit.signal) state.exit = before;
    else state.childDied = false;
    throw new Exit(130, false, INT);
  }
  if (state.onInt) await action(state, state.onInt, evaluate);
  // dash: an action inside EXIT gives back the status EXIT began with.
  if (!bash && state.exitTrap) state.status = state.exitTrap.status;
}

/** The two of the shell's own words that wait. */
function reads({ name, args }: Call): 'read' | 'wait' | undefined {
  const word = name === 'command' ? args.find((arg) => !arg.startsWith('-')) : name;
  return word === 'read' || word === 'wait' ? word : undefined;
}

/**
 * While a shell here catches INT, a key ends the running command and not the whole line. A program
 * that joined the foreground gets the key itself; it settles before the action.
 */
export async function interruptibleCommand(
  call: Call,
  bash: boolean,
  scope: Scope,
  run: (inner: Scope) => Promise<ShellCommandResult>,
): Promise<ShellCommandResult> {
  const { state } = call;
  const typed = bash && !state.within;
  const program = runsProgram([call.name, ...call.args]);
  const own = reads(call);
  for (;;) {
    // Its other words end by themselves: the key is for the shell, after them.
    if (!state.catchesInt || !(program || own)) return run(scope);
    const { signal, options } = scope;
    const { foreground } = options;
    const cut = new AbortController();
    const either = eitherSignal(signal, cut.signal);
    const abort = abortRace(either.signal);
    let programs = 0;
    // A Worker receives the key from the kernel, as does each of its children.
    // Count those children too: cutting their command would send an extra SIGTERM.
    const joined: ForegroundSignals = {
      get ending() {
        return foreground?.ending ?? 'SIGTERM';
      },
      ...(foreground?.outer && { outer: foreground.outer }),
      join(deliver) {
        programs++;
        const leave = foreground?.join(deliver);
        return (died) => {
          programs--;
          leave?.(died);
        };
      },
    };
    const { top } = state;
    const { interrupt, program: outer } = top;
    top.interrupt = () => {
      if (!programs) cut.abort();
    };
    top.program = typed && program;
    try {
      const result = await run({
        ...scope,
        signal: either.signal,
        race: abort.race,
        options: { ...options, foreground: joined },
      });
      if (program) state.waited(exactExit(result));
      return result;
    } catch (error) {
      if (!(error instanceof Interrupted) || signal.aborted || !cut.signal.aborted) throw error;
      if (program) state.waited(INT);
      if (own !== 'read' || (bash && !typed)) return INT;
      if (!bash) return 1;
    } finally {
      Object.assign(top, { interrupt, program: outer });
      abort.cleanup();
      either.leave();
    }
    // Interactive bash handles INT with the status from before read, then resumes reading.
    state.pendingInt = false;
    if (state.onInt) await action(state, state.onInt, (text) => call.evaluate({ text }));
  }
}

/** Where a shell's process hears INT. A typed line does as one of its terminal's programs. */
export function intOf({ listenInt, foreground }: RunOptions, bash: boolean): State['listen'] {
  if (listenInt || !bash || !foreground) return listenInt;
  let leave: ReturnType<ForegroundSignals['join']> | undefined;
  return (listener) => {
    leave?.(null);
    leave = listener && foreground.join((sent) => sent === 'SIGINT' && listener());
  };
}
