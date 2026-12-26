/** Middleware that wraps the response: `writeHead` hooks, `res._implicitHeader()`, its own `res.body`. */
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import Eleventy from '@11ty/eleventy-dev-server';
import compression from 'compression';
import express from 'express';
import session from 'express-session';
import morgan from 'morgan';

let cookie = '';
const get = (port, path) =>
  new Promise((resolve, reject) => {
    const headers = { 'accept-encoding': 'gzip', cookie };
    http
      .get({ host: '127.0.0.1', port, path, agent: false, headers }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          cookie = res.headers['set-cookie']?.[0].split(';')[0] ?? cookie;
          const encoding = res.headers['content-encoding'];
          const bytes = Buffer.concat(chunks);
          const body = String(encoding === 'gzip' ? gunzipSync(bytes) : bytes);
          console.log(`${path} ${res.statusCode} ${encoding} ${body}`);
          resolve();
        });
      })
      .on('error', reject);
  });

const app = express();
app.use(morgan(':method :url :status', { stream: { write: (line) => console.log(line.trim()) } }));
app.use(session({ secret: 's', resave: false, saveUninitialized: true }));
app.use(compression({ threshold: 0 }));
app.get('/visits', (req, res) => {
  req.session.visits = (req.session.visits ?? 0) + 1;
  res.status(201).json(req.session.visits);
});
app.get('/stream', (_req, res) => {
  res.write('a');
  setTimeout(() => res.end('b'), 10);
});
// As Next's `pipeToNodeResponse`: the head goes first, through `compression`.
app.get('/piped', (_req, res) => {
  res.setHeader('content-type', 'text/plain');
  res.flushHeaders();
  Readable.from(['pi', 'ped']).pipe(res);
});
await new Promise((resolve) => {
  const server = app.listen(4321, async function () {
    console.log(`this ${this === server}`);
    for (const path of ['/visits', '/visits', '/stream', '/piped']) await get(4321, path);
    server.close(resolve);
  });
});

mkdirSync('_site', { recursive: true });
writeFileSync('_site/index.html', '<!doctype html><body><p>page</p></body>');
const quiet = () => {};
const eleventy = Eleventy.getServer('site', '_site', {
  liveReload: false,
  domDiff: false,
  logger: { info: quiet, log: quiet, logWithOptions: quiet, error: console.log },
});
eleventy.serve(4322);
await eleventy.ready();
await get(4322, '/');
process.exit(0);
