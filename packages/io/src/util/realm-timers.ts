import { existingRealmRecord, openRealmRecord } from '../realm-record.ts';
/**
 * The program's timers as `installTimerGlobals` put them: they hold its process and end with it.
 * Node's own modules keep theirs when a program (a test's fake clock) replaces those of the global or
 * of `node:timers`. In `net`, `io` and the builtins a timer's bare name is this file's (biome,
 * `noRestrictedGlobals`); `globalThis.` before it says that the global is meant, and why. Without a program's timers in the realm: the global's, whatever they are now.
 */
import { asyncContext, bindFrame, enqueueMicrotask } from './async-context.ts';

const KEY = Symbol.for('rifty.io.timers.v1');
type SetImmediate = (run: () => void) => unknown;
/** `setImmediate` by hand: a consumer of the package may have no types of Node. */
type Timers = Pick<
  typeof globalThis,
  'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'
> & { readonly setImmediate?: SetImmediate };

/** `undefined`: as before the installation, for a test that ends its program. */
export function keepTimers(timers: Timers | undefined): void {
  openRealmRecord()[KEY] = timers;
}

const kept = (): Timers | undefined => existingRealmRecord()?.[KEY] as Timers | undefined;
const timers = (): Timers => kept() ?? globalThis;

export const setTimeout = ((...args: Parameters<Timers['setTimeout']>) =>
  timers().setTimeout(...args)) as typeof globalThis.setTimeout;
export const clearTimeout: typeof globalThis.clearTimeout = (timer) => timers().clearTimeout(timer);
export const setInterval = ((...args: Parameters<Timers['setInterval']>) =>
  timers().setInterval(...args)) as typeof globalThis.setInterval;
export const clearInterval: typeof globalThis.clearInterval = (timer) =>
  timers().clearInterval(timer);
/** None in a realm of the browser's own, which has no `setImmediate`. */
export const keptSetImmediate = (): SetImmediate | undefined => kept()?.setImmediate;
/** As the global's: the job runs in the async context of the call. */
export const queueMicrotask = (run: () => void): void =>
  enqueueMicrotask(asyncContext.active ? bindFrame(run) : run);
