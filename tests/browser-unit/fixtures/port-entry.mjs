// A project's server entry: its port answers other threads while the entry still runs, and a server that
// takes the port over gets each request once.
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Worker } from 'node:worker_threads';

const port = Number(process.env.PORT);
const ask = async (path) => {
  const client = new Worker(
    `const { parentPort, workerData } = require('node:worker_threads');
    require('node:http')
      .get({ ...workerData, agent: false }, (res) => res.on('data', (data) => parentPort.postMessage(String(data))))
      .on('error', (err) => parentPort.postMessage(err.code));`,
    { eval: true, workerData: { port, path } },
  );
  return (await once(client, 'message'))[0];
};
const hits = [];
const listen = async (name) => {
  const server = createServer((req, res) => {
    if (req.url === '/count') hits.push(name);
    res.end(name);
  }).listen(port);
  await once(server, 'listening');
  return server;
};
const first = await listen('first');
console.log('while the entry runs:', await ask('/count'));
setTimeout(async () => {
  first.close();
  await listen('second');
  console.log('after it:', await ask('/count'), hits.join());
  console.log('done');
}, 1500);
