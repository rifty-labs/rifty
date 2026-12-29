/// <reference lib="webworker" />
/**
 * rifty takes the realm's timers when it loads, so a clock put there later does not move them. The
 * first import of a Worker that puts one there on purpose: what rifty takes follows the timers of the
 * moment, and each is cleared by its own kind. `riftyLoaded` gives the realm its own back.
 */
const { setTimeout, clearTimeout } = globalThis;
const clears = new Map<unknown, (id: number) => void>();

globalThis.setTimeout = ((run: () => void, ms?: number) => {
  const isFaked = globalThis.setTimeout !== setTimeout;
  const clear = isFaked ? globalThis.clearTimeout : clearTimeout;
  const id = (isFaked ? globalThis.setTimeout : setTimeout)(run, ms);
  clears.set(id, clear);
  return id;
}) as typeof globalThis.setTimeout;
globalThis.clearTimeout = ((id: number) => {
  clears.get(id)?.(id);
  clears.delete(id);
}) as typeof globalThis.clearTimeout;

export function riftyLoaded(): void {
  Object.assign(globalThis, { setTimeout, clearTimeout });
}
