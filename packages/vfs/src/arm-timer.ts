/**
 * A timer cleared by the `clearTimeout` that was current when it was armed: a realm may install
 * Node's timers between the two (the no-COI owner, while opening, fs or a snapshot download runs:
 * ADR-0620), whose `clearTimeout` ignores the host's id.
 */
export function armTimer(run: () => void, ms: number): { clear(): void } {
  const clear = globalThis.clearTimeout;
  const id = globalThis.setTimeout(run, ms);
  return { clear: () => clear(id) };
}
