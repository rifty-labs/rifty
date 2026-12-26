import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { abortRace, eitherSignal } from './abort-race.ts';
import type { Builtin, Call } from './builtin.ts';
import { writerOf } from './fds.ts';
import { IGNORED } from './processes.ts';
import { Exit, Interrupted, Return, type State } from './shell-state.ts';
import type { Scope } from './shell.ts';
import type { ForegroundSignals, ShellCommandResult } from './types.ts';

export const trap: Builtin = ({ args, state, fds }, { bash }) => {
  const words = args[0] === '--' ? args.slice(1) : args;
  const list = bash && words[0] === '-p';
  const reset = words.length === 1 || /^\d+$/u.test(words[0] ?? '');
  const action = reset || words[0] === '-' ? undefined : words[0];
  if (!list && action?.startsWith('-') && args === words)
    throw new NotImplementedError('shell.trap.option', action);
  const names = list || !reset ? words.slice(1) : words;
  const show = list || words.length === 0;
  for (const word of show && !names.length ? ['EXIT', 'INT'] : names) {
    const name = bash ? word.toUpperCase().replace(/^SIG/u, '') : word.toUpperCase();
    const exit = name === 'EXIT' || name === '0';
    if (!exit && name !== 'INT' && name !== '2')
      throw new NotImplementedError('shell.trap.signal', word);
    if (show) {
      const text = exit ? state.onExit : state.onInt;
      const sig = exit ? 'EXIT' : bash ? 'SIGINT' : 'INT';
      if (text !== undefined)
        writerOf(fds, 1).write(`trap -- '${text.replaceAll("'", "'\\''")}' ${sig}\n`);
    } else if (exit) state.onExit = action;
    else state.setInt(action);
  }
  return 0;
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
  typed = false,
): Promise<void> {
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
  state.onExit = undefined;
  if (text) await action(state, text, evaluate);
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
