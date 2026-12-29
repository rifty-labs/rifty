/**
 * rifty takes the realm's timers when it loads, so a clock faked later does not move them. For a test
 * that fakes it on purpose: the timers taken now follow the ones it fakes, and each is cleared by its
 * own kind, as the realm's are. Call it in `vi.hoisted`, and what it returns after the imports.
 */
export function followFakedTimers(): () => void {
  const { setTimeout, clearTimeout } = globalThis;
  const clears = new Map<unknown, (id: never) => void>();
  Object.assign(globalThis, {
    setTimeout(run: () => void, ms?: number) {
      const isFaked = globalThis.setTimeout !== setTimeout;
      const clear = isFaked ? globalThis.clearTimeout : clearTimeout;
      const id = (isFaked ? globalThis.setTimeout : setTimeout)(run, ms);
      clears.set(id, clear);
      return id;
    },
    clearTimeout: (id: never) => clears.get(id)?.(id),
  });
  return () => void Object.assign(globalThis, { setTimeout, clearTimeout });
}
