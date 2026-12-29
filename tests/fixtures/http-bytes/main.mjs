import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, rmdirSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import express from 'express';
import got from 'got';
import { Agent, request } from 'undici';
import WebSocket from 'ws';

/** A terminal gets its objects in colour. */
const say = (who, value) => console.log(` ${who}`, JSON.stringify(value));
const file = fileURLToPath(new URL('./server.mjs', import.meta.url));
const items = Array.from({ length: 20_000 }, (_, i) => i);
const dir = `/tmp/http-bytes-${process.pid}`;
mkdirSync(dir);
const child = fork(file, [dir]);
await once(child, 'message');
for (const name of ['express', 'fastify']) {
  const socketPath = `${dir}/${name}.sock`;
  console.log(name);
  say('axios', (await axios.get('http://x/hello?name=a', { socketPath })).data);
  say('axios', (await axios.post('http://x/echo', { items }, { socketPath })).data);
  say('got', await got(`unix:${socketPath}:/hello?name=b`, { enableUnixSockets: true }).json());
  const dispatcher = new Agent({ connect: { socketPath } });
  say('undici', await (await request('http://x/hello?name=c', { dispatcher })).body.json());
  await dispatcher.close();
}
const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });
const get = (path) =>
  new Promise((ok, no) => {
    const req = http.get({ socketPath: `${dir}/express.sock`, path, agent }, async (res) => {
      let text = '';
      for await (const part of res) text += part;
      ok(`${res.statusCode} ${text} ${req.reusedSocket}`);
    });
    req.on('error', no);
  });
console.log(
  await get('/stream'),
  '|',
  await get('/none').then((t) => t.slice(0, 3)),
  '|',
  await get('/stream'),
);
agent.destroy();
const ws = new WebSocket(`ws+unix:${dir}/express.sock:/`);
await once(ws, 'open');
ws.send('hi');
console.log(String((await once(ws, 'message'))[0]));
ws.close();
await once(ws, 'close');
child.send('stop');
await once(child, 'exit');
console.log(`left ${readdirSync(dir).length}`);
rmdirSync(dir);

// A client killed in the middle of its upload.
const upload = http.createServer();
upload.listen(`${dir}-up.sock`);
await once(upload, 'listening');
const client = fork(file, ['upload', `${dir}-up.sock`]);
const [half] = await once(upload, 'request');
half.on('error', (e) => say('upload', [e.code, half.complete]));
await new Promise((ok) => {
  half.on('data', () => client.kill('SIGKILL')).on('close', ok);
});
await new Promise((ok) => upload.close(ok));
console.log('upload closed');

// HTTP over the pipes of a child.
const piped = spawn(process.execPath, [file, 'stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
const over = Duplex.from({ readable: piped.stdout, writable: piped.stdin });
const answer = await new Promise((ok, no) => {
  http
    .get({ createConnection: () => over, path: '/hello?name=pipe' }, async (res) => {
      let text = '';
      for await (const part of res) text += part;
      ok(text);
    })
    .on('error', no);
});
console.log('stdio', answer);
piped.kill();

// One port for HTTP and what is not: the first byte tells, and the socket is handed on.
const app = http.createServer(express().get('/', (_req, res) => res.send('web')));
const both = net.createServer((socket) => {
  socket.once('data', (first) => {
    if (first[0] !== 0x47) return void socket.end(`raw ${first}`);
    socket.pause().unshift(first);
    app.emit('connection', socket);
    socket.resume();
  });
});
await new Promise((ok) => both.listen(0, '127.0.0.1', ok));
const { port } = both.address();
console.log(await (await request(`http://127.0.0.1:${port}/`)).body.text());
const s = net.connect(port, '127.0.0.1');
s.on('error', () => {}).write('hello');
let raw = '';
s.on('data', (d) => {
  raw += d;
});
await once(s, 'close');
console.log(raw);
process.exit();
