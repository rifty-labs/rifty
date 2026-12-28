/**
 * The program's timers as `installTimerGlobals` put them: they hold its process and end with it.
 * Node's own modules keep theirs when a program (a test's fake clock) replaces those of the global or
 * of `node:timers`. Without a program's timers in the realm: the global's, whatever they are now.
 */
import { existingRealmRecord, openRealmRecord } from '../realm-record.ts';

const KEY = Symbol.for('rifty.io.timers.v1');
type Timers = Pick<
  typeof globalThis,
  'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval' | 'setImmediate'
>;

export function keepTimers(timers: Timers): void {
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
export const keptSetImmediate = (): typeof globalThis.setImmediate | undefined =>
  kept()?.setImmediate;
