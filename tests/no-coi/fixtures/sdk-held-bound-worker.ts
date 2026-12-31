/// <reference lib="webworker" />
/**
 * The toolchain Worker with one reading supplied: the timer that bounds a stopped program's run (ADR-0697)
 * never comes, so what the program tries in the wait takes the time it takes. That bound to the ms: unit
 * `no-coi-owner-stop.fault.test.ts`; on the real clock, `sdk-stop-guest.fault.spec.ts`: "writes without a
 * pause", "a chain longer than its bound", "exits / throws / aborts in the wait", "a server an eval binds in
 * the wait", "past the death every way out", "the writes a program began before the call land whole".
 */
declare const self: DedicatedWorkerGlobalScope;
const { setTimeout: host } = globalThis;
let bound: number | undefined;
self.addEventListener('message', ({ data }) => {
  if (data?.type !== 'fs' || data.request.op !== 'stop') return;
  bound = data.request.within;
  host(() => {
    bound = undefined;
  }, 0);
});
globalThis.setTimeout = ((run: () => void, ms?: number, ...args: unknown[]) =>
  bound !== undefined && ms === bound ? 0 : host(run, ms, ...args)) as typeof setTimeout;
await import('@riftydev/workbench/no-coi-toolchain-worker');
