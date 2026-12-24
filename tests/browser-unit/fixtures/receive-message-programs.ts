import type { NodeFileProgram } from './node-file-programs.ts';

// `receiveMessageOnPort` on the kept end of a pair whose other end the constructor moved into a
// Worker (ADR-0653): alone, mixed with `'message'` events, and around the end of either side.

const THREAD = `const { workerData: { port, cell, what } } = require('node:worker_threads');
const up = () => { Atomics.add(cell, 0, 1); Atomics.notify(cell, 0); };
if (what === 'four') { for (let i = 0; i < 4; i++) port.postMessage(i); up(); }
if (what === 'close') { port.postMessage(1); port.postMessage(2); port.close(); up(); }
if (what === 'exit') { process.on('exit', () => { port.postMessage('bye'); up(); }); port.postMessage('x'); process.exit(3); }
if (what === 'throw') { port.postMessage('before'); up(); throw new Error('boom'); }
if (what === 'die') process.exit(1);
if (what === 'echo') port.on('message', (value) => { port.postMessage(['echo', value]); port.postMessage(['late', value]); up(); if (value === 2) port.close(); });
if (what === 'listens') port.on('message', (value) => { port.postMessage('got ' + value); up(); });
if (what === 'unref') { port.on('message', () => {}); port.unref(); }
if (what === 'big') { port.postMessage({ text: 'x'.repeat(5e6), wide: '\\u0416'.repeat(5e6), bytes: new Uint8Array(5e6).fill(7) }); up(); }
if (what === 'moved') { const bytes = new Uint8Array(8).fill(3); port.postMessage(bytes, [bytes.buffer]); port.postMessage(bytes.length); up(); }
if (what === 'getter') { let reads = 0; port.postMessage({ get reads() { return ++reads; } }); port.postMessage(reads); try { port.postMessage(() => {}); } catch (e) { port.postMessage(e.name + ' ' + e.message); } up(); }
if (what === 'kinds') {
  const cycle = {}; cycle.self = cycle;
  for (const value of [undefined, null, -0, 1n, 'é', '\\u0416', new Date(0), new Map([[1, new Set([2])]]), /a/gi, new Uint8Array([1, 2]),
    Buffer.from('hi'), [, 1], cycle, Object.assign(new TypeError('bad', { cause: new Error('why') }), { extra: 1 })]) port.postMessage(value);
  up();
}
`;

const MAIN = `const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const { inspect } = require('node:util');
const turn = () => new Promise((done) => setTimeout(done, 60));
const start = (what) => {
  const { port1, port2 } = new MessageChannel();
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker('./w.cjs', { workerData: { port: port2, cell, what }, transferList: [port2] });
  const end = new Promise((done) => {
    let text = '';
    worker.on('error', (e) => { text += 'error ' + e.message + ' '; });
    worker.on('exit', (code) => done(text + 'exit ' + code));
  });
  return { port: port1, cell, end, read: () => receiveMessageOnPort(port1) };
};
const woken = (what) => { const t = start(what); Atomics.wait(t.cell, 0, 0); return t; };
(async () => {
  for (const value of [undefined, {}, 1]) {
    try { receiveMessageOnPort(value); } catch (e) { console.log(e.name, e.code, e.message); }
  }
  let t = woken('four');
  console.log('four', t.read(), t.read(), t.read(), t.read(), t.read());
  await t.end;
  t = woken('four');
  const seen = [];
  t.port.on('message', (value) => { seen.push('event ' + value); if (value === 0) seen.push('read ' + t.read().message); });
  await t.end; await turn();
  console.log('between two events', seen);
  t = woken('four');
  t.read();
  const rest = [];
  t.port.once('message', (value) => rest.push(value));
  await t.end; await turn();
  console.log('after once', rest, t.read(), t.read(), t.read());
  t = woken('close');
  console.log(await t.end);
  await turn();
  console.log('closed there, unread', t.read(), t.read(), t.read());
  t = woken('close');
  t.port.close();
  console.log('closed here', t.read());
  await turn();
  console.log('a turn later', t.read(), await t.end);
  t = woken('exit');
  console.log('exit', t.read(), t.read(), t.read(), await t.end);
  t = woken('throw');
  console.log('throw', t.read(), await t.end);
  t = start('die');
  console.log('died in the wait', Atomics.wait(t.cell, 0, 0, 1500), t.read(), await t.end);
  t = start('echo');
  t.port.postMessage(1);
  Atomics.wait(t.cell, 0, 0);
  console.log('echo', t.read());
  t.port.postMessage(2);
  Atomics.wait(t.cell, 0, 1);
  console.log('echo', t.read(), t.read(), t.read(), t.read(), await t.end);
  t = start('listens');
  t.port.postMessage(1);
  Atomics.wait(t.cell, 0, 0);
  await turn(); await turn();
  t.port.postMessage(2);
  Atomics.wait(t.cell, 0, 1);
  t.port.postMessage(3);
  Atomics.wait(t.cell, 0, 2);
  console.log('listens', t.read(), t.read(), t.read());
  t.port.close();
  console.log('its peer closed', await t.end);
  console.log('unref', await start('unref').end);
  t = woken('big');
  const { text, wide, bytes } = t.read().message;
  console.log('big', text.length, wide.length, wide.at(-1), bytes.length, bytes.at(-1), t.read(), await t.end);
  t = woken('moved');
  console.log('moved', t.read().message.join(), t.read(), await t.end);
  t = woken('getter');
  console.log('getter', t.read(), t.read(), t.read(), await t.end);
  t = woken('kinds');
  for (let read; (read = t.read()) !== undefined; ) {
    const { message } = read;
    console.log(message instanceof Error
      ? [message.name, message.message, message.extra, message.cause.message, message.stack.split('\\n')[0]]
      : ArrayBuffer.isView(message) ? message.constructor.name + ' ' + Array.from(message) : inspect(message));
  }
  await t.end;
  const { port1, port2 } = new MessageChannel();
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(\`const { workerData: { port, cell } } = require('node:worker_threads');
port.on('message', () => {});
port.postMessage('from eval'); port.postMessage('unread');
Atomics.add(cell, 0, 1); Atomics.notify(cell, 0);\`, { eval: true, workerData: { port: port2, cell }, transferList: [port2] });
  Atomics.wait(cell, 0, 0);
  console.log('eval', receiveMessageOnPort(port1));
  const closed = new Promise((done) => port1.once('close', () => done('closed')));
  const code = await worker.terminate();
  console.log('terminated', code, receiveMessageOnPort(port1), receiveMessageOnPort(port1));
  console.log(await Promise.race([closed, new Promise((done) => setTimeout(done, 3000, 'still open'))]));
})();
`;

const REFUSED_THREAD = `const { workerData: { port, cell, what }, parentPort, receiveMessageOnPort } = require('node:worker_threads');
if (what === 'kinds') {
  const { port1, port2 } = new MessageChannel();
  port.postMessage(1);
  port.postMessage({ inner: port2 }, [port2]);
  port1.close();
  port.postMessage(new SharedArrayBuffer(2));
}
if (what === 'unread') for (let i = 0; i < 5; i++) port.postMessage(new Uint8Array(14e6).fill(i));
if (what === 'own') { try { port.postMessage(String(receiveMessageOnPort(parentPort))); } catch (e) { port.postMessage(e.message); } }
Atomics.add(cell, 0, 1); Atomics.notify(cell, 0);
`;

const REFUSED_MAIN = `const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const attempt = (name, call) => {
  try { console.log(name, call()); } catch (e) { console.log(name, e.name, e.feature); }
};
const kind = (m) => (m instanceof Uint8Array ? 'bytes ' + m[0] : m?.inner ? 'port' : m instanceof SharedArrayBuffer ? 'shared ' + m.byteLength : m);
const start = (what) => {
  const { port1, port2 } = new MessageChannel();
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker('./w.cjs', { workerData: { port: port2, cell, what }, transferList: [port2] });
  Atomics.wait(cell, 0, 0);
  return { port: port1, end: new Promise((done) => worker.on('exit', done)), read: () => kind(receiveMessageOnPort(port1)?.message) };
};
const rest = async ({ port, end }) => {
  const seen = [];
  port.on('message', (m) => seen.push(kind(m)));
  await end;
  await new Promise((done) => setTimeout(done, 100));
  port.close();
  return seen.join();
};
(async () => {
  const { port1, port2 } = new MessageChannel();
  port2.postMessage('local');
  attempt('a pair that stays here', () => kind(receiveMessageOnPort(port1)?.message));
  port1.close();
  let t = start('own');
  console.log("the thread's own port", t.read());
  await rest(t);
  t = start('kinds');
  attempt('first', t.read);
  attempt('a port', t.read);
  attempt('the port again', t.read);
  console.log('events', await rest(t));
  t = start('unread');
  for (let i = 0; i < 5; i++) attempt('14 MB no. ' + i, t.read);
  console.log('events', await rest(t));
  attempt('emit', () => new MessageChannel().port1.emit('x'));
})();
`;

export const receiveMessagePrograms: readonly NodeFileProgram[] = [
  {
    name: 'worker-threads-receive-message-on-port',
    files: { 'main.js': MAIN, 'w.cjs': THREAD },
    argv: ['main.js'],
  },
  {
    // What the synchronous read refuses by name (Node reads them); events still bring them.
    name: 'worker-threads-receive-message-refusals',
    files: { 'main.js': REFUSED_MAIN, 'w.cjs': REFUSED_THREAD },
    argv: ['main.js'],
  },
];
