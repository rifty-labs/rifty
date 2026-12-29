/**
 * Without isolation: what a program would wait for in vain, a thread or a port, and the refusal why
 * (ADR-0747 §9). Of the program that runs now.
 */
interface Awaited {
  hasRef(): boolean;
}

const refusals = new Map<Awaited, unknown>();

export function awaitInVain(what: Awaited, refusal: unknown): void {
  refusals.set(what, refusal);
}

/** It is heard of again, or is over. `false`: it was not awaited in vain. */
export const awaitNoMore = (what: Awaited): boolean => refusals.delete(what);

export const awaitedInVain = (what: Awaited): boolean => refusals.has(what);

/** The first refusal that still leaves something waited for; `undefined`: none does. */
export function refusalLeft(): unknown {
  for (const [what, refusal] of refusals) if (what.hasRef()) return refusal;
  return undefined;
}

/** The program is over. */
export function forgetRefusals(): void {
  refusals.clear();
}
