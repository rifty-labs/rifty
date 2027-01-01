/// <reference lib="webworker" />
import type {
  SerializedRuntimeError,
  ToolchainActivationState,
} from '@riftydev/runtime-js/internal';
import { ownerStopped } from './no-coi-owner-stop.ts';

declare const self: DedicatedWorkerGlobalScope;

/** The realm's `close`, a program's too: the page hears `toolchain-terminal` once, then the Worker ends. */
export function installToolchainCloseSignal(send: (message: unknown) => void) {
  const nativeClose = self.close.bind(self);
  let signalled = false;
  /** With the files the page keeps for the next realm; one it cannot read or clone is told on `stderr`. */
  const sentWith = (frame: object, image: () => ToolchainActivationState): boolean => {
    try {
      send({ ...frame, activationState: image() });
      return true;
    } catch (error) {
      let reason = 'unknown error';
      try {
        reason = `${(error as Error).message ?? error}`;
      } catch {} // what a program threw may refuse to be text; its end is told all the same
      send({ type: 'stderr', chunk: `[rifty] the files it wrote are not kept: ${reason}\n` });
      return false;
    }
  };
  const close = (
    end: { error?: SerializedRuntimeError; exitCode?: number } = {},
    image: (() => ToolchainActivationState) | null = null,
  ): void => {
    if (ownerStopped()) return; // its program's end there (`exited`: its port went) awaits the flush
    if (!signalled) {
      signalled = true;
      const frame = { type: 'toolchain-terminal', reason: 'closed', ...end };
      if (image === null || !sentWith(frame, image)) send(frame);
    }
    nativeClose();
  };
  Object.defineProperty(self, 'close', {
    configurable: true,
    enumerable: false,
    writable: false,
    value: () => close(),
  });
  return close;
}
