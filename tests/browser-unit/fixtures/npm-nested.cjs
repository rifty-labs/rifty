const { parentPort, workerData } = require('node:worker_threads');
if (process.env.RIFTY_HTTP_REGISTRY) throw Error('host mapping exposed');
process.env.RIFTY_HTTP_REGISTRY = 'invalid';
const base = workerData || process.argv[2];
require('npm-registry-fetch')(`${base}/nested`, { fetchRetries: 0 })
  .then((r) => r.text())
  .then((text) => {
    if (parentPort) parentPort.postMessage(text);
    else {
      console.log(text);
      // An unassigned socket's idle timer cannot keep the child alive.
      require('node:http')
        .request({
          host: new URL(base).hostname,
          timeout: 500,
          lookup(host, options) {
            require('node:dns').lookup(host, options, () => {});
          },
          createConnection(options) {
            const socket = require('node:net').connect(options);
            socket.on('timeout', () => console.log('kept alive'));
            throw Error('declined');
          },
        })
        .on('error', (e) => {
          if (e.message !== 'declined') throw e;
        });
    }
  });
