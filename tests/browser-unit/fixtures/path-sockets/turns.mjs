// Each event of a path socket is a turn of the event loop: its ticks, then its promise jobs, come
// before the next event.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turns-'));
const file = path.join(dir, 'a.sock');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
let log = [];
const mark = (name) => {
  log.push(name);
  process.nextTick(() => log.push('tick'));
  Promise.resolve()
    .then(() => log.push('job'))
    .then(() => {})
    .then(() => log.push('last job'));
};
const show = async (name, ms = 100) => {
  await wait(ms);
  console.log(`${name}: ${log.join(', ')}`);
  log = [];
};
let server;
/** Both ends, connected; the client's events are told. */
const pair = async (path = file) => {
  const client = net.connect(path);
  for (const name of ['connect', 'ready', 'end', 'finish', 'drain', 'close', 'error'])
    client.on(name, (e) => mark(e?.code ?? name));
  client.on('data', (d) => mark(`data ${d.length}`));
  await wait(100);
  return client;
};
const listener = net.createServer({ allowHalfOpen: true }, (socket) => {
  server = socket;
  mark('connection');
});
await new Promise((ok) => listener.listen(file, ok));

await pair();
await show('connected', 0);
server.write('a');
await wait(50);
server.end('bb');
await show('flowing');

let client = await pair();
client.pause();
for (let i = 0; i < 3; i++) server.write(Buffer.alloc(65536));
server.end('z');
await wait(100);
log = [];
setTimeout(() => client.resume());
await show('resumed');

// The store what waited comes in: an accepted socket's none, a client's its connect's.
const store = new AsyncLocalStorage();
client = await pair();
server.pause();
for (let i = 0; i < 2; i++) client.write(Buffer.alloc(65536));
client.end('z');
await wait(100);
log = [];
for (const name of ['data', 'end']) server.on(name, () => log.push(name, String(store.getStore())));
server.pause();
store.run('resume', () => server.resume());
await wait(100);
log = log.filter((name) => !/tick|job/.test(name));
await show('served', 0);
server.end();

// Its listener throws twice. Node loses its own store after that: the last row with one.
client = await store.run('connect', () => pair());
client.pause();
for (let i = 0; i < 3; i++) server.write(Buffer.alloc(65536));
server.end('z');
await wait(100);
log = [];
const caught = (e) => log.push(e.message);
process.on('uncaughtException', caught);
let left = 2;
for (const name of ['data', 'end', 'close'])
  client.on(name, () => {
    log.push(store.getStore());
    if (name === 'data' && left-- > 0) throw new Error('thrown');
  });
setTimeout(() => store.run('resume', () => client.resume()));
await wait(100);
log = log.filter((name) => !/tick|job/.test(name));
await show('thrown', 0);
process.off('uncaughtException', caught);

client = await pair();
log = [];
client.write('1', () => mark('written 1'));
client.write('2', () => mark('written 2'));
client.end(() => mark('ended'));
await wait(50);
server.on('end', () => mark('server end')).resume();
await wait(50);
server.end();
await show('writes');

client = await pair();
log = [];
client.write(Buffer.alloc(300_000), () => mark('written'));
await wait(100);
server.resume();
await show('room');
server.pause();
await wait(50);
client.write(Buffer.alloc(900_000), () => mark('failed'));
await wait(100);
log = [];
server.on('error', () => {}).destroy();
await show('left');

listener.close();
await wait(50);
log = [];
await pair();
await show('nobody');
fs.rmSync(dir, { recursive: true });
