/** Internal Worker composition before the runtime captures its authoritative FS. */
let compose: (() => void) | undefined;

export function setRuntimeWorkerFsComposition(callback: () => void): void {
  if (compose !== undefined) throw new Error('runtime Worker filesystem composition already set');
  compose = callback;
}

export function composeRuntimeWorkerFs(): void {
  compose?.();
}

let invalidateModules: (() => void) | undefined;

export function setRuntimeWorkerModuleInvalidation(callback: () => void): void {
  invalidateModules = callback;
}

/** No loader yet (the no-COI owner before its first program): no module cache to drop. */
export function invalidateRuntimeWorkerModules(): void {
  invalidateModules?.();
}
