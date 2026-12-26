// Each event of a path socket is a turn of the event loop: its ticks, then its promise jobs, come
// before the next event.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turns-'));
const file = path.join(dir, 'a.sock');
/** What was sent waits at the reader: it holds all it takes. */
const full = (socket) =>
  new Promise(function check(ok) {
    if (socket.readableLength >= socket.readableHighWaterMark) ok();
    else setImmediate(check, ok);
  });
/** A turn past the event: its ticks and promise jobs are told. */
const past = (emitter, name) => new Promise((ok) => emitter.once(name, () => setImmediate(ok)));
let log = [];
const mark = (name) => {
  log.push(name);
  process.nextTick(() => log.push('tick'));
  Promise.resolve()
    .then(() => log.push('job'))
    .then(() => {})
    .then(() => log.push('last job'));
};
const show = (name) => {
  console.log(`${name}: ${log.join(', ')}`);
  log = [];
};
let server;
/** Its events are told. */
const connect = () => {
  const client = net.connect(file);
  for (const name of ['connect', 'ready', 'end', 'finish', 'drain', 'close', 'error'])
    client.on(name, (e) => mark(e?.code ?? name));
  client.on('data', (d) => mark(`data ${d.length}`));
  return client;
};
const listener = net.createServer({ allowHalfOpen: true }, (socket) => {
  server = socket;
  mark('connection');
});
/** Both ends, connected. */
const pair = async () => {
  const client = connect();
  await Promise.all([past(client, 'connect'), past(listener, 'connection')]);
  return client;
};
await new Promise((ok) => listener.listen(file, ok));

let client = await pair();
show('connected');
server.write('a');
await past(client, 'data');
server.end('bb');
await past(client, 'close');
show('flowing');

client = await pair();
client.pause();
for (let i = 0; i < 3; i++) server.write(Buffer.alloc(65536));
server.end('z');
// Time for the rest to arrive too: events due at once show a missing turn between. Too short, no
// line changes, only that check is weaker.
await new Promise((ok) => setTimeout(ok, 100));
log = [];
setTimeout(() => client.resume());
await past(client, 'close');
show('resumed');

// The store what waited comes in: an accepted socket's none, a client's its connect's.
const store = new AsyncLocalStorage();
client = await pair();
server.pause();
for (let i = 0; i < 2; i++) client.write(Buffer.alloc(65536));
client.end('z');
await past(client, 'finish');
await full(server);
log = [];
for (const name of ['data', 'end']) server.on(name, () => log.push(name, String(store.getStore())));
server.pause();
store.run('resume', () => server.resume());
await past(server, 'end');
log = log.filter((name) => !/tick|job/.test(name));
show('served');
server.end();
await past(client, 'close');

// Its listener throws twice. Node loses its own store after that: the last row with one.
client = await store.run('connect', () => pair());
client.pause();
for (let i = 0; i < 3; i++) server.write(Buffer.alloc(65536));
server.end('z');
await full(client);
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
await past(client, 'close');
log = log.filter((name) => !/tick|job/.test(name));
show('thrown');
process.off('uncaughtException', caught);

client = await pair();
log = [];
client.write('1', () => mark('written 1'));
client.write('2', () => mark('written 2'));
client.end(() => mark('ended'));
await past(client, 'finish');
server.on('end', () => mark('server end')).resume();
await past(server, 'end');
server.end();
await past(client, 'close');
show('writes');

client = await pair();
log = [];
const written = new Promise((ok) =>
  client.write(Buffer.alloc(300_000), () => {
    mark('written');
    setImmediate(ok);
  }),
);
await full(server);
server.resume();
await written;
show('room');
server.pause();
client.write(Buffer.alloc(900_000), () => mark('failed'));
await full(server);
log = [];
server.on('error', () => {}).destroy();
await past(client, 'close');
show('left');

listener.close();
await past(connect(), 'close');
show('nobody');
fs.rmSync(dir, { recursive: true });
