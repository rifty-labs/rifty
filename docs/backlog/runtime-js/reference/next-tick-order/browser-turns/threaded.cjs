const { parentPort } = require('node:worker_threads');
parentPort.on('message', () => {
  const o = [];
  Promise.resolve().then(() => o.push('p'));
  process.nextTick(() => o.push('t'));
  setTimeout(() => {
    parentPort.postMessage(o);
    parentPort.close();
  }, 5);
});
