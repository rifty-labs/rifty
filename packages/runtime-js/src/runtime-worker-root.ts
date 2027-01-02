/// <reference lib="webworker" />
/**
 * The generic runtime Worker's root (B45): a REPL's, idle between evaluations
 * (`resetNodeProcessExit(…, true)`), answered at the end of the code. Its end — an `exit()`, an error
 * or a rejection nobody took — while an evaluation waits is that evaluation's answer, as a synchronous
 * `exit()`'s; after the answer it is told on stderr. Once a same-realm child has run in the Worker,
 * an asynchronous realm error may be a continuation of the child's, which runs as its parent, even
 * evaluations later (`backlog/runtime-js/same-realm-child-after-await`): nobody's, told so, given to
 * no process. A throw or an `exit()` the call stack tells stays the program's.
 */
import { browserGlobals } from '@riftydev/io';
import { isGuestDead } from '@riftydev/kernel/internal';
import {
  type RiftyProcessExitSignal,
  hearIdleNodeProcessEnds,
} from './builtins/process-lifecycle-events.ts';
import { riftyProcess } from './builtins/process.ts';
import { claimUnownedErrors } from './internal/realm-error-traps.ts';
import { sameRealmChildHasRun } from './internal/same-realm-starts.ts';
import type { EvalResult, WorkerMessage } from './protocol.ts';
import { inspect } from './repl/inspect.ts';
import type { RuntimeProgram } from './runtime-program.ts';

type Answer = Extract<EvalResult, { ok: false }>['error'];

/** What a guest value is, whatever its getters do. */
function describe(value: unknown): string {
  try {
    return inspect(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/** An `Error`'s fields; `undefined` for another value, or when a trap or getter of it throws. */
function fieldsOf(error: unknown): Answer | undefined {
  try {
    if (!(error instanceof Error)) return undefined;
    return {
      name: String(error.name),
      message: String(error.message),
      stack: String(error.stack ?? ''),
    };
  } catch {
    return undefined;
  }
}

const hostSetTimeout = globalThis.setTimeout.bind(globalThis);
const NOT_YET = Symbol('not yet');
interface Episode {
  ended?: RiftyProcessExitSignal;
  tell(): void;
}

export function answerRootEnds(program: RuntimeProgram): RuntimeProgram {
  const { postMessage } = browserGlobals() as unknown as { postMessage(m: WorkerMessage): void };
  const stderr = (chunk: string): void => {
    if (!isGuestDead()) postMessage({ type: 'stderr', chunk });
  };
  let waiting: Episode | undefined;
  const fatal = (signal: RiftyProcessExitSignal): boolean => Object.hasOwn(signal, 'cause');
  hearIdleNodeProcessEnds(riftyProcess, (signal) => {
    if (waiting !== undefined) {
      waiting.ended ??= signal;
      waiting.tell();
    }
    // A fatal's report is on stderr already; an exit's is told as a synchronous one's.
    else if (!fatal(signal)) stderr(`${signal.stack}\n`);
  });
  claimUnownedErrors((reason, kind) => {
    // The one place: a same-realm child has run in this Worker.
    if (!sameRealmChildHasRun()) return false;
    const what = kind === 'error' ? 'an uncaught error' : 'an unhandled rejection';
    stderr(
      `rifty: ${what} no process is known to own (a same-realm child has run in this Worker): ${describe(reason)}\n`,
    );
    return true;
  });
  return {
    ...program,
    async evaluate(request, post) {
      const episode: Episode = { tell: () => {} };
      const ended = new Promise<typeof NOT_YET>((resolve) => {
        episode.tell = () => resolve(NOT_YET);
      });
      waiting = episode;
      const evaluating = program.evaluate(request, post);
      let result: EvalResult | typeof NOT_YET;
      try {
        result = await Promise.race([evaluating, ended]);
        // The code may answer it itself within its task (a synchronous exit); else it never will.
        if (result === NOT_YET)
          result = await Promise.race([
            evaluating,
            new Promise<typeof NOT_YET>((resolve) => hostSetTimeout(() => resolve(NOT_YET), 0)),
          ]);
      } finally {
        if (waiting === episode) waiting = undefined;
      }
      const signal = episode.ended;
      // No end: the code's own answer (`ended` told only with one).
      if (signal === undefined) return result as EvalResult;
      if (result !== NOT_YET && !result.ok) return result;
      const exit = { name: 'Error', message: signal.message, stack: signal.stack ?? '' };
      if (!fatal(signal)) {
        post({ type: 'stderr', chunk: `${exit.stack}\n` });
        return { id: request.id, ok: false, error: exit };
      }
      const { cause } = signal as { cause?: unknown };
      return {
        id: request.id,
        ok: false,
        error: fieldsOf(cause) ?? exit,
      };
    },
  };
}
