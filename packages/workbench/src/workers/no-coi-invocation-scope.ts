import { captureEventEmitterListenerScope } from '@riftydev/io';
import { globalProcessManager } from '@riftydev/kernel';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import {
  captureInvocationEnvironment,
  captureSubmittedIo,
  captureTimerBoundary,
  clearTimersSince,
} from '@riftydev/runtime-js/internal';

/**
 * One Node process run in place in the reused no-COI realm (project command,
 * runBin). Its terminal ends it (ADR-0445): none of its timers (an `'exit'`
 * listener's, an unref'd one), late `fs` requests or process/stdio listeners runs afterwards.
 * Open before guest code.
 */
export interface NoCoiInvocationScope {
  /** Its timers and the `fs` requests its end did not join. */
  clearWork(): void;
  /** Ends the processes it started: each releases its hold of the loop before this returns. */
  killChildren(): void;
  end(): void;
}

export function openNoCoiInvocationScope(): NoCoiInvocationScope {
  const endEnvironment = captureInvocationEnvironment();
  const timerBoundary = captureTimerBoundary();
  const dropSubmittedIo = captureSubmittedIo();
  const priorChildren = new Set(globalProcessManager.snapshot().map((process) => process.pid));
  const listenerScopes = [
    riftyProcess,
    riftyProcess.stdin,
    riftyProcess.stdout,
    riftyProcess.stderr,
  ].map(captureEventEmitterListenerScope);
  const killChildren = (): void => {
    for (const child of globalProcessManager.snapshot()) {
      if (child.ppid === riftyProcess.pid && !priorChildren.has(child.pid))
        globalProcessManager.kill(child.pid);
    }
  };
  const clearWork = (): void => {
    dropSubmittedIo();
    clearTimersSince(timerBoundary);
  };
  return {
    clearWork,
    killChildren,
    end() {
      endEnvironment();
      for (const retire of listenerScopes) retire();
      killChildren();
      clearWork();
    },
  };
}
