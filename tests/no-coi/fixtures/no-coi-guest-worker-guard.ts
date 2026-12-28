/// <reference lib="webworker" />
// ADR-0673: a guest realm (a no-COI child) constructs no Worker; the owner constructs every one.
// Here a child realm that tries is refused, so each tree row says who constructed its Workers.

if (self.name === 'rifty-no-coi-node-child/v1') {
  // A Proxy: `Worker.prototype` stays the native one, which the realm's runtime wraps.
  const refused = new Proxy(Worker, {
    construct() {
      throw new Error('a guest realm constructed a Worker (ADR-0673)');
    },
  });
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    writable: true,
    value: refused,
  });
}

await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
