import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { abortRace, eitherSignal } from './abort-race.ts';
import { trapLetters } from './builtin-options.ts';
import type { Builtin, Call } from './builtin.ts';
import { writerOf } from './fds.ts';
import { bashSignal, dashSignal } from './job-builtins.ts';
import { IGNORED } from './processes.ts';
import { Exit, Interrupted, Return, type State } from './shell-state.ts';
import type { Scope } from './shell.ts';
import type { ForegroundSignals, ShellCommandResult } from './types.ts';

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
  if (!show) state.inheritedTraps = undefined;
  let status = 0;
  for (const word of show && !names.length ? ['EXIT', 'INT'] : names) {
    const number = trapSignal(word, bash);
    if (number === undefined) {
      if (!bash) {
        stderr.write(`trap: ${word}: bad trap\n`);
        return 1;
      }
      if (!show && words.length === 1) {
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
      if (text !== undefined)
        writerOf(fds, 1).write(`trap -- '${text.replaceAll("'", "'\\''")}' ${sig}\n`);
    } else if (exit) state.onExit = action;
    else state.setInt(action);
  }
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
  bash: boolean,
  main: boolean,
): Promise<void> {
  const typed = bash && main;
  let end: Exit | Return | undefined;
  try {
    await run();
    if (typed) return;
  } catch (error) {
    if (error instanceof Exit) {
      if (error.by || (typed && !error.ends)) throw error;
      state.exit = error.exit;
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
    } finally {
      state.exitTrap = undefined;
      state.onExit = undefined;
    }
  }
  if (end) throw end;
}

/** While a trap is installed Ctrl-C can end the command without cancelling the interpreter.
 * A child that's joined the foreground gets the key itself; let it settle before the action. */
export async function interruptibleCommand(
  call: Call,
  bash: boolean,
  scope: Scope,
  run: (inner: Scope) => Promise<ShellCommandResult>,
): Promise<ShellCommandResult> {
  const { state, name } = call;
  for (;;) {
    if (
      state.onInt === undefined ||
      name === 'exec' ||
      name === 'eval' ||
      name === '.' ||
      name === 'source'
    )
      return run(scope);
    const { signal, options } = scope;
    const { foreground } = options;
    const cut = new AbortController();
    const either = eitherSignal(signal, cut.signal);
    const abort = abortRace(either.signal);
    let programs = 0;
    // A Worker receives the key from the kernel, as does each of its children.
    // Count those children too: cutting their command would send an extra SIGTERM.
    const own: ForegroundSignals = {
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
    const previous = state.interrupt;
    state.interrupt = () => {
      if (!programs) cut.abort();
    };
    const leave = foreground?.join((sent) => {
      if (sent !== 'SIGINT') {
        if (!programs && !IGNORED.has(sent)) cut.abort(sent);
      } else if (!bash || name === 'read' || name === 'wait') state.receiveInt();
      else if (state.onInt && !programs) cut.abort();
    });
    try {
      return await run({
        ...scope,
        signal: either.signal,
        race: abort.race,
        options: { ...options, foreground: own },
      });
    } catch (error) {
      if (
        !(error instanceof Interrupted) ||
        signal.aborted ||
        !cut.signal.aborted ||
        typeof cut.signal.reason === 'string'
      )
        throw error;
      if (name !== 'read') return 130;
      if (!bash) return 1;
    } finally {
      state.interrupt = previous;
      leave?.(null);
      abort.cleanup();
      either.leave();
    }
    // Interactive bash handles INT with the status from before read, then resumes reading.
    state.pendingInt = false;
    if (state.onInt) await action(state, state.onInt, (text) => call.evaluate({ text }));
  }
}
