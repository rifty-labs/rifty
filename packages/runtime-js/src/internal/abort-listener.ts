import { installAbortSignalPatch } from '@riftydev/io';

const apply = Reflect.apply;
const nativeRemove = globalThis.AbortSignal?.prototype.removeEventListener;
let installedRemove: typeof nativeRemove | undefined;

/** Chromium registers wrappers. Capture their remover once, before guest code. */
export function installRuntimeAbortListeners(): void {
  installAbortSignalPatch();
  installedRemove ??= globalThis.AbortSignal.prototype.removeEventListener;
}

/** Never run a retired child's removeEventListener override inside the kernel. */
export function retireAbortListener(signal: AbortSignal, listener: () => void): void {
  try {
    apply(installedRemove ?? nativeRemove, signal, ['abort', listener]);
  } catch {
    // A structural signal can forward registration but fail the native brand check.
    // The listener has already dropped its guest callback.
  }
}
