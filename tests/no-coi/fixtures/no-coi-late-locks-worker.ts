/// <reference lib="webworker" />
// The stock Worker, and its children, where the browser is late to send a realm's first requests for a
// lock: Chromium does so once the thread is free.
const { locks } = navigator;
const request = locks.request.bind(locks) as (...args: unknown[]) => Promise<unknown>;
let sends = false;
const free = new Promise<void>((resolve) => {
  setTimeout(() => {
    sends = true;
    resolve();
  }, 4000);
});
Object.defineProperty(locks, 'request', {
  value: (...args: unknown[]) => (sends ? request(...args) : free.then(() => request(...args))),
});
void import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
