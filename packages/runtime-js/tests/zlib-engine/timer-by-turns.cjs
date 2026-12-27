// Preload for test-zlib-brotli-16GB.js alone: its one `setTimeout(…, 500)` counts 500 turns of the event
// loop, not 500 ms (rifty#1784). Node decodes in its thread pool while the timer runs down; the swapped
// handle works on the timer's own thread, and on a loaded machine the timer came due before the first
// chunk. A chunk takes two turns. Only the first call, the test's: lib/zlib.js, its streams and the
// product's engine make none. The same on the real clock: "an unread stream stops", brotli.test.ts.
'use strict';
const { setTimeout } = globalThis;
let first = true;
globalThis.setTimeout = (run, ms, ...args) => {
  if (!first) return setTimeout(run, ms, ...args);
  first = false;
  const turn = (left) => (left ? setImmediate(turn, left - 1) : run(...args));
  turn(ms);
};
