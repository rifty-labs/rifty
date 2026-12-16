const { parentPort, workerData } = require('node:worker_threads');
if (process.env.RIFTY_HTTP_REGISTRY) throw Error('host mapping exposed');
process.env.RIFTY_HTTP_REGISTRY = 'invalid';
const base = workerData || process.argv[2];
require('npm-registry-fetch')(`${base}/nested`, { fetchRetries: 0 })
  .then((r) => r.text())
  .then((text) => {
    if (parentPort) parentPort.postMessage(text);
    else console.log(text);
  });
