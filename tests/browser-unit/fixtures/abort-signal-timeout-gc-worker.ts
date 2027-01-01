/** `abort-signal-timeout-gc.spec.ts`: rifty's own module over this Worker's timers, under forced GC. */
const g = globalThis as unknown as {
  gc(options: { type: 'major'; execution: 'async' }): Promise<void>;
};
const { setTimeout: arm, clearTimeout: clear } = globalThis;
const armed = new Set<unknown>();
// Before the module takes them: what the browser holds for it.
globalThis.setTimeout = ((run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const id = arm(() => {
    armed.delete(id);
    run(...args);
  }, ms);
  armed.add(id);
  return id;
}) as typeof setTimeout;
globalThis.clearTimeout = ((id) => {
  armed.delete(id);
  clear(id);
}) as typeof clearTimeout;

// Called from script, `gc()` takes a stale word on the stack for a reference: a task of its own has none.
const collected = async () => {
  for (let i = 0; i < 4; i++) {
    await g.gc({ type: 'major', execution: 'async' });
    await new Promise((resolve) => arm(resolve, 30));
  }
};
const COUNT = 1000;
const HOUR = 3_600_000;

async function measure() {
  const { installAbortSignalTimeout } = await import(
    '../../../packages/runtime-js/src/builtins/abort-signal-timeout.ts'
  );
  installAbortSignalTimeout();
  const times = (run: (i: number) => void) => {
    for (let i = 0; i < COUNT; i++) run(i);
  };
  const before = armed.size;
  for (let i = 0; i < 100_000; i++) AbortSignal.timeout(HOUR);
  const made = armed.size - before;
  await collected();
  const dropped = armed.size - before;

  // What ended at once, or refused, follows nothing.
  times(() => AbortSignal.any([AbortSignal.abort(), AbortSignal.timeout(HOUR)]));
  times(() => {
    try {
      AbortSignal.any([AbortSignal.timeout(HOUR), 123 as unknown as AbortSignal]);
    } catch {}
  });
  await collected();
  const unfollowed = armed.size - before;

  // Nobody holds these: only who listens.
  let heard = 0;
  const DUE = 2000;
  const hear = () => {
    heard++;
  };
  times(() => {
    AbortSignal.timeout(DUE).onabort = hear;
  });
  times(() => AbortSignal.any([AbortSignal.timeout(DUE)]).addEventListener('abort', hear));
  times(() =>
    AbortSignal.any([AbortSignal.any([AbortSignal.timeout(DUE)])]).addEventListener('abort', hear),
  );
  const followers = Array.from({ length: COUNT }, () =>
    AbortSignal.any([AbortSignal.timeout(DUE)]),
  );
  await collected();
  await new Promise((resolve) => arm(resolve, DUE * 2));
  const aborted = followers.filter((signal) => signal.aborted).length;
  await collected();
  return { made, dropped, unfollowed, heard, aborted, left: armed.size - before };
}
measure().then(postMessage, (error) => postMessage({ error: String(error?.stack ?? error) }));
