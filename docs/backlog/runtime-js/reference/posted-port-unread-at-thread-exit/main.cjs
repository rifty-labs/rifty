// `node main.cjs`. Node 24.16: `posted-unheard ok` and `posted-empty ok` (woken within ms).
// rifty COI (Chromium, main 62b4e944f0): both `timed-out` after 4 s; without the timeout, for ever.
const { MessageChannel, Worker } = require('node:worker_threads');
const once = (t, e) => new Promise((d) => t.once(e, d));
(async () => {
  // The thread holds parentPort without a 'message' listener, or never touches worker_threads.
  for (const [name, file] of [
    ['posted-unheard', './holdparent.cjs'],
    ['posted-empty', './empty.cjs'],
  ]) {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(8));
    const listens = new Worker('./tell.cjs', {
      workerData: { port: port1, cell },
      transferList: [port1],
    });
    await once(listens, 'message');
    const b = new Worker(file);
    b.postMessage({ port: port2 }, [port2]);
    console.log(name, Atomics.wait(cell, 0, 0, 4000));
    await once(b, 'exit');
    await listens.terminate();
  }
})();
