import { type SignalName, captureEventEmitterListenerScope, isSignalName } from '@riftydev/io';
import { globalProcessManager } from '@riftydev/kernel';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import {
  captureDatagramSockets,
  captureHeldPorts,
  captureInvocationEnvironment,
  captureSubmittedIo,
  captureTimerBoundary,
  captureTrapListeners,
  clearTimersSince,
  isDetachedChild,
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
  /** The processes it has started by now in its group: the returned call sends the signal to them and theirs. */
  childrenInGroup(): (signal: SignalName) => void;
  /** The signal listeners there before it, the page's: Stop is not theirs. */
  readonly signalListenersBefore: ReadonlyMap<string, ReturnType<typeof riftyProcess.rawListeners>>;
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
  const signalListenersBefore = new Map(
    riftyProcess
      .eventNames()
      .filter(isSignalName)
      .map((name) => [name, riftyProcess.rawListeners(name)]),
  );
  const children = () =>
    globalProcessManager
      .snapshot()
      .filter(({ pid, ppid }) => ppid === riftyProcess.pid && !priorChildren.has(pid));
  const killChildren = (): void => {
    for (const { pid } of children()) globalProcessManager.kill(pid);
  };
  const clearWork = (): void => {
    dropSubmittedIo();
    closeHeldPorts();
    clearTimersSince(timerBoundary);
    closeSockets();
  };
  return {
    signalListenersBefore,
    clearWork,
    killChildren,
    childrenInGroup() {
      const group = children().filter(({ pid }) => !isDetachedChild(globalProcessManager.get(pid)));
      return (signal) => {
        for (const { pid } of group) globalProcessManager.signal(pid, signal, true);
      };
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
