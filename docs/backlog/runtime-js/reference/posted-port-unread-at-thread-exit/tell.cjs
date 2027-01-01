const {
  parentPort,
  workerData: { port, cell },
} = require('node:worker_threads');
port.on('message', () => cell[1]++);
port.on('close', () => {
  Atomics.store(cell, 0, 1);
  Atomics.notify(cell, 0);
});
parentPort.postMessage('up');
