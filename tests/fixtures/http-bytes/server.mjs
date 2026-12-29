// Servers of another process: Express and Fastify on a path, and one that answers on its stdin and stdout.
import http from 'node:http';
import { Duplex } from 'node:stream';
import express from 'express';
import fastify from 'fastify';
import { WebSocketServer } from 'ws';

const app = express().use(express.json({ limit: '1mb' }));
app.get('/hello', (req, res) => res.json({ hello: req.query.name, ip: req.ip ?? null }));
app.post('/echo', (req, res) => res.json({ items: req.body.items.length }));
app.get('/stream', (_req, res) => {
  res.write('one ');
  setTimeout(() => res.end('two'), 10);
});
const [, , dir] = process.argv;
if (dir === 'stdio') {
  const server = http.createServer(app);
  server.emit('connection', Duplex.from({ readable: process.stdin, writable: process.stdout }));
} else if (dir === 'upload') {
  http
    .request({ socketPath: process.argv[3], method: 'POST' })
    .on('error', () => {})
    .write('half');
} else {
  const server = app.listen(`${dir}/express.sock`);
  new WebSocketServer({ server }).on('connection', (s) =>
    s.on('message', (m) => s.send(`echo ${m}`)),
  );
  const fast = fastify();
  fast.get('/hello', async (req) => ({ fast: req.query.name }));
  fast.post('/echo', async (req) => ({ items: req.body.items.length }));
  await fast.listen({ path: `${dir}/fastify.sock` });
  process.on('message', async () => {
    await new Promise((ok) => server.close(ok));
    await fast.close();
    process.exit();
  });
  process.send('ready');
}
