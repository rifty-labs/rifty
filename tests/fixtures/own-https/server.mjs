// Another process: Express and `ws` over HTTPS, with a certificate of its own.
import { readFileSync } from 'node:fs';
import https from 'node:https';
import express from 'express';
import { WebSocketServer } from 'ws';

const read = (name) => readFileSync(new URL(`./${name}.pem`, import.meta.url));
const app = express().use(express.json({ limit: '1mb' }));
app.get('/hello', (req, res) =>
  res.json({ hello: req.query.name, secure: req.secure, protocol: req.protocol }),
);
app.post('/echo', (req, res) => res.json({ items: req.body.items.length }));
app.get('/stream', (_req, res) => {
  res.write('one ');
  setTimeout(() => res.end('two'), 10);
});
const server = https.createServer({ key: read('agent1-key'), cert: read('agent1-cert') }, app);
new WebSocketServer({ server }).on('connection', (s) =>
  s.on('message', (m) => s.send(`echo ${m}`)),
);
server.listen(0, () => process.send(server.address().port));
process.on('message', () => server.close(() => process.exit()));
