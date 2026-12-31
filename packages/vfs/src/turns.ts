/** Lets the thread's other work in between long runs of file calls, which never wait by themselves. */

/** How long the thread may be held: one `writeFileSync` of a program is several requests to it. */
const TURN_MS = 8;
/** With no program there. Each turn costs: the page is told of the files written so far. */
const ALONE_MS = 100;

// Before a program's own globals replace them.
const HostPromise = Promise;
const HostChannel = globalThis.MessageChannel;
const hostNow = performance.now.bind(performance);

// A posted message, not a timer: nested timers are clamped to 4 ms.
const nextTurn = () =>
  new HostPromise<void>((resolve) => {
    const { port1, port2 } = new HostChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

/**
 * Called at each step: waits for the next turn of the event loop once this one took long.
 * `isAlone`: no program waits for the thread now.
 */
export function takeTurns(isAlone = () => false): () => Promise<void> | undefined {
  let since = hostNow();
  return () => {
    const held = hostNow() - since;
    if (held < TURN_MS || (held < ALONE_MS && isAlone())) return undefined;
    return nextTurn().then(() => {
      since = hostNow();
    });
  };
}
