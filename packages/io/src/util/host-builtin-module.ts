/** `NodeProcess`'s own symbol (runtime-js `process.ts`). */
const RIFTY_PROCESS = Symbol.for('rifty.runtime-js.process-bootstrap-identity.v1');

/**
 * Real Node's `process.getBuiltinModule`, for rifty's own files on a Node host; `undefined` in a browser.
 * Read at load: embedders put the rifty process in `globalThis.process` before the first use. A rifty
 * process has the method too, over the guest's files: a second copy of rifty must not take it for Node's.
 */
export const hostBuiltinModule: ((id: string) => unknown) | undefined = (() => {
  if (typeof process === 'undefined' || RIFTY_PROCESS in process) return undefined;
  const { getBuiltinModule } = process as { getBuiltinModule?: (id: string) => unknown };
  return typeof getBuiltinModule === 'function' ? getBuiltinModule : undefined;
})();
