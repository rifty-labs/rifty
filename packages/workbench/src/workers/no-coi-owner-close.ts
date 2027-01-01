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
  const tellNotKept = (error: unknown): void => {
    const tell = (reason: string) =>
      send({ type: 'stderr', chunk: `[rifty] the files it wrote are not kept: ${reason}\n` });
    try {
      tell(`${(error as Error).message ?? error}`);
    } catch {
      tell('unknown error'); // what a program threw may refuse to be text, or be too long
    }
  };
  /** `image`: the files the page keeps for the next realm. One it cannot read or clone is told on `stderr`. */
  const close = (
    end: { error?: SerializedRuntimeError; exitCode?: number } = {},
    image: (() => ToolchainActivationState) | null = null,
  ): void => {
    if (ownerStopped()) return; // its program's end there (`exited`: its port went) awaits the flush
    if (signalled) {
      nativeClose();
      return;
    }
    signalled = true;
    const frame = { type: 'toolchain-terminal', reason: 'closed', ...end };
    let sent = false;
    try {
      if (image !== null) {
        send({ ...frame, activationState: image() });
        sent = true;
      }
    } catch (error) {
      tellNotKept(error);
    } finally {
      // Whatever threw above, the page hears the end.
      if (!sent) send(frame);
      nativeClose();
    }
  };
  Object.defineProperty(self, 'close', {
    configurable: true,
    enumerable: false,
    writable: false,
    value: () => close(),
  });
  return close;
}
