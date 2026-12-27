// A server that compresses its replies (`compression`), a child process and a worker thread that
// compress on their own. It calls itself and prints what a client gets; Node prints the same lines.
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import {
  brotliDecompressSync,
  crc32,
  deflateSync,
  gunzipSync,
  gzipSync,
  inflateSync,
} from 'node:zlib';
import compression from 'compression';
import express from 'express';

const file = fileURLToPath(import.meta.url);
const text = 'a line of a page that repeats itself\n'.repeat(400);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const here = () => `${digest(gzipSync(text))} ${gunzipSync(gzipSync(text)).length} ${crc32(text)}`;

if (process.argv[2] === 'child') process.send(here());
else if (!isMainThread) parentPort.postMessage(here());
else {
  const app = express();
  app.use(compression({ threshold: 1024 }));
  // The Workbench opens a listening port in its preview.
  app.get('/', (_req, res) => res.send('compressed'));
  app.get('/page', (_req, res) => res.type('text').send(text));
  app.get('/data', (_req, res) => res.json(Array.from({ length: 500 }, (_, id) => ({ id }))));
  app.get('/stream', (_req, res) => {
    res.type('text').write(text);
    res.flush();
    res.end('the end\n');
  });
  const server = app.listen(4383, '127.0.0.1', async () => {
    const get = (path, accept) =>
      new Promise((resolve, reject) => {
        const headers = { 'accept-encoding': accept };
        request(`http://127.0.0.1:4383${path}`, { headers }, (response) => {
          const chunks = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('end', () => {
            const coding = response.headers['content-encoding'];
            const body = Buffer.concat(chunks);
            const decoders = { br: brotliDecompressSync, gzip: gunzipSync, deflate: inflateSync };
            const open = decoders[coding] ?? ((bytes) => bytes);
            resolve(`${response.statusCode} ${coding} ${digest(body)} ${digest(open(body))}`);
          });
        })
          .on('error', reject)
          .end();
      });
    for (const path of ['/page', '/data', '/stream'])
      for (const accept of ['br', 'gzip', 'deflate', 'identity'])
        console.log(path, accept, await get(path, accept));
    const heard = (from) => new Promise((resolve) => from.once('message', resolve));
    console.log('child', await heard(fork(file, ['child'])));
    console.log('thread', await heard(new Worker(file)));
    console.log('deflate', digest(deflateSync(text)));
    server.close();
  });
}
