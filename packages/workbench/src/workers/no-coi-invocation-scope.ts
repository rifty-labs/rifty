import { type SignalName, captureEventEmitterListenerScope } from '@riftydev/io';
import { asyncContext, endTakes, pageWork, runInFrame, startOwner } from '@riftydev/io/internal';
import { globalProcessManager } from '@riftydev/kernel';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import {
  type RunNodeEntryOptions,
  captureDatagramSockets,
  captureHeldPorts,
  captureInvocationEnvironment,
  captureSubmittedIo,
  captureTimerBoundary,
  captureTrapListeners,
  childFrames,
  clearTimersSince,
  runNodeEntry,
} from '@riftydev/runtime-js/internal';

/**
 * One Node process run in place in the reused no-COI realm (project command,
 * runBin). Its terminal ends it (ADR-0445): none of its timers (an `'exit'`
 * listener's, an unref'd one), late `fs` requests, held ports or process, stdio and realm error
 * listeners runs afterwards.
 * Open before guest code.
 */
export interface NoCoiInvocationScope {
  /** Its timers, its UDP sockets, the `fs` requests its end did not join and the ports that held it. */
  clearWork(): void;
  /** Ends the processes it started: each releases its hold of the loop before this returns. */
  killChildren(): void;
  /** To each process it started, and theirs. */
  signalChildren(signal: SignalName): void;
  end(): void;
}

export function openNoCoiInvocationScope(): NoCoiInvocationScope {
  const endEnvironment = captureInvocationEnvironment();
  const timerBoundary = captureTimerBoundary();
  const dropSubmittedIo = captureSubmittedIo();
  const closeSockets = captureDatagramSockets();
  const dropTrapListeners = captureTrapListeners();
  const closeHeldPorts = captureHeldPorts();
  const priorChildren = new Set(globalProcessManager.snapshot().map((process) => process.pid));
  const listenerScopes = [
    riftyProcess,
    riftyProcess.stdin,
    riftyProcess.stdout,
    riftyProcess.stderr,
  ].map(captureEventEmitterListenerScope);
  const children = () =>
    globalProcessManager
      .snapshot()
      // The page's are no part of this process: neither its signal nor its end is theirs (ADR-0748).
      .filter(
        ({ pid, ppid }) =>
          ppid === riftyProcess.pid &&
          !priorChildren.has(pid) &&
          !pageWork(childFrames.get(pid) ?? null),
      );
  const killChildren = (): void => {
    for (const { pid } of children())
      if (endTakes(childFrames.get(pid))) globalProcessManager.kill(pid);
  };
  const clearWork = (): void => {
    dropSubmittedIo();
    closeHeldPorts();
    clearTimersSince(timerBoundary);
    closeSockets();
  };
  return {
    clearWork,
    killChildren,
    signalChildren(signal) {
      for (const { pid } of children()) globalProcessManager.signal(pid, signal, true);
    },
    end() {
      endEnvironment();
      for (const retire of listenerScopes) retire();
      dropTrapListeners();
      killChildren();
      clearWork();
    },
  };
}

/**
 * A program in the no-COI realm. Beside a page that has evaluated, its work carries an owner, so that its end
 * tells its own from work of nobody known (ADR-0748 §3). Beside none it runs in no frame.
 */
export function runCommandEntry(entry: RunNodeEntryOptions): Promise<void> {
  const owner = startOwner(asyncContext.active);
  if (owner === null) return runNodeEntry(entry);
  return runInFrame(owner, () => runNodeEntry(entry), undefined, []) as Promise<void>;
}
