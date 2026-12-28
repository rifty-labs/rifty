/// <reference lib="webworker" />
import type { SerializedRuntimeError } from '@riftydev/runtime-js/internal';
import { ownerStopped } from './no-coi-owner-stop.ts';

declare const self: DedicatedWorkerGlobalScope;

/** The realm's `close`, a program's too: the page hears `toolchain-terminal` once, then the Worker ends. */
export function installToolchainCloseSignal(send: (message: unknown) => void) {
  const nativeClose = self.close.bind(self);
  let signalled = false;
  const close = (end: { error?: SerializedRuntimeError; exitCode?: number } = {}): void => {
    if (ownerStopped()) return; // its program's end there (`exited`: its port went) awaits the flush
    if (!signalled) {
      signalled = true;
      send({
        type: 'toolchain-terminal',
        reason: 'closed',
        ...end,
      });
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
