/// <reference lib="webworker" />
/** The toolchain Worker whose thread the page's word on `old-thread` keeps busy for good, its program dead or alive:
 * Chromium runs such a one on for some 2 s after terminate() (ADR-0428), and what it holds with it. */
const page = new BroadcastChannel('old-thread');
page.onmessage = () => {
  page.postMessage('a turn');
  while (true) {}
};
await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
