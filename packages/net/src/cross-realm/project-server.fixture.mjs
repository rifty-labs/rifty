// A process of one project that serves `port`: with its project's table of ports (Workbench), or without
// one (the SDK's toolchain Worker). It tells what its server read; `x-slow` names the one that answers late.
import { parentPort, workerData } from 'node:worker_threads';
import { inheritPortTable } from '@riftydev/io';
import { createServer } from '../http/server.ts';

const { name, port, table, busy } = workerData;
inheritPortTable(table);
const saw = [];
const server = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    saw.push(`${req.method} ${req.url} ${body}`);
    const late = req.headers['x-slow'] === name ? 200 : 0;
    setTimeout(() => res.end(`from ${name}`), late);
  });
});
parentPort.on('message', () => parentPort.postMessage(saw));
server.listen(port, () => {
  parentPort.postMessage('listening');
  // Its thread computes: it hears nothing until it is ended.
  if (busy) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
});
