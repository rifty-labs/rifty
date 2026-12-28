import type { NodeFileProgram } from './node-file-programs.ts';

// `receiveMessageOnPort` on every port `worker_threads` splits between threads (ADR-0653): one listed in
// `postMessage`, read on either side; what a message may hold; reads mixed with `'message'` events.

/** `@babel/register` 8 (a fresh port with each request) and piscina (the thread reads its own port). */
const EITHER_SIDE = `const { MessageChannel, Worker, isMainThread, parentPort, receiveMessageOnPort } = require('node:worker_threads');
const { once } = require('node:events');
const wake = (cell, at) => { Atomics.store(cell, at, 1); Atomics.notify(cell, at); };
const drain = (port) => { const all = []; for (let m; (m = receiveMessageOnPort(port)); ) all.push(m.message); return all; };
if (!isMainThread) {
  parentPort.on('message', ({ cell, port, n }) => {
    if (n === 'reads') {
      parentPort.postMessage('blocked');
      Atomics.wait(cell, 1, 0);
      port.postMessage({ got: drain(port) });
    } else if (n === 'makes') {
      const { port1, port2 } = new MessageChannel();
      parentPort.postMessage({ port: port1 }, [port1]);
      port2.postMessage('from there');
      port.postMessage('made');
      Atomics.wait(cell, 1, 0);
      port.postMessage(['heard there', drain(port2)]);
      port2.close();
    } else port.postMessage({ answer: n * 2 });
    wake(cell, 0);
  });
  return;
}
(async () => {
  const worker = new Worker(__filename);
  const ask = (n) => {
    const cell = new Int32Array(new SharedArrayBuffer(8));
    const { port1, port2 } = new MessageChannel();
    worker.postMessage({ cell, port: port1, n }, [port1]);
    return { cell, port: port2 };
  };
  for (let n = 0; n < 60; n++) {
    const { cell, port } = ask(n);
    Atomics.wait(cell, 0, 0);
    const got = [receiveMessageOnPort(port)?.message.answer, receiveMessageOnPort(port)];
    if (got[0] !== n * 2 || got[1] !== undefined) throw new Error(n + ' ' + got);
    port.close();
  }
  console.log('60 requests');
  let t = ask('reads');
  await once(worker, 'message');
  for (let i = 0; i < 3; i++) t.port.postMessage({ i, s: '\\u044f'.repeat(i) });
  wake(t.cell, 1);
  console.log((await once(t.port, 'message'))[0]);
  t.port.close();
  t = ask('makes');
  const [{ port }] = await once(worker, 'message');
  Atomics.wait(t.cell, 0, 0, 50);
  console.log(drain(t.port), drain(port));
  port.postMessage('to there');
  wake(t.cell, 1);
  console.log((await once(t.port, 'message'))[0]);
  await worker.terminate();
  // One way had messages before the split, the other none.
  const before = new MessageChannel();
  before.port1.postMessage('early');
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const other = new Worker("const { parentPort } = require('node:worker_threads'); parentPort.once('message', ({ port, cell }) => { port.once('message', (m) => { port.postMessage('heard ' + m); Atomics.store(cell, 0, 1); Atomics.notify(cell, 0); }); });", { eval: true });
  other.postMessage({ port: before.port2, cell }, [before.port2]);
  Atomics.wait(cell, 0, 0);
  console.log(drain(before.port1));
  before.port1.close();
  await other.terminate();
})();
`;

/** Every value is posted to a port that is read and to one that is heard. Both get Node's. */
const VALUES = `const { MessageChannel, Worker, isMainThread, parentPort, receiveMessageOnPort } = require('node:worker_threads');
const { inspect } = require('node:util');
const { once } = require('node:events');
const show = (value) => typeof value === 'string' ? value
  : value instanceof Error ? value.name + ' ' + value.message + ' ' + Object.keys(value)
  : value?.pooled ? value.pooled.constructor.name + ' ' + value.pooled.join()
  : inspect(value, { depth: 6, showHidden: true, breakLength: Infinity, maxStringLength: 40 });
class Row extends Array { extra = 1; get sum() { return this.length; } }
class Point { constructor() { this.x = 1; } get y() { return 2; } toJSON() { return 'json'; } }
let ran = 0;
class View extends Uint8Array { get buffer() { ran++; return super.buffer; } get byteLength() { ran++; return 0; } }
const values = {
  literal: () => ({ a: 1, 2: 'two', b: [1, 'x', null, undefined, true], c: { d: -0, e: NaN, f: 1n } }),
  getter: () => { let n = 0; return { get n() { return ++n; }, after: 1 }; },
  'getter in an array': () => { let n = 0; return Object.defineProperty([1, 2], 0, { get: () => ++n, enumerable: true }); },
  'getter among numbers': () => { let n = 0; return Object.defineProperty([1, 2, 'x', 4], 3, { get: () => ++n, enumerable: true }); },
  'named getter of an array': () => { let n = 0; return Object.defineProperty([1], 'name', { get: () => ++n, enumerable: true }); },
  'getter that throws': () => ({ get n() { throw new RangeError('mine'); } }),
  'getter that posts nothing new': () => { const o = { a: 1, get b() { delete o.c; return 2; }, c: 3 }; return o; },
  hidden: () => Object.defineProperty({ a: 1 }, 'b', { value: 2 }),
  symbol: () => ({ a: 1, [Symbol('s')]: 2 }),
  'own toStringTag': () => ({ a: 1, [Symbol.toStringTag]: 'Mine' }),
  proxy: () => new Proxy({ a: 1 }, {}),
  'proxy inside': () => ({ in: [new Proxy([], {})] }),
  subclass: () => Row.from([1, 2, 3]),
  'class instance': () => new Point(),
  'toJSON of its own': () => ({ a: 1, toJSON() { return 'json'; } }),
  'toJSON inherited': () => Object.create({ toJSON() { return 'json'; } }, { a: { value: 1, enumerable: true } }),
  'no prototype': () => Object.assign(Object.create(null), { a: 1 }),
  sparse: () => [1, , 3, , ],
  'long sparse': () => { const a = []; a[1000] = 1; a.name = 'n'; return a; },
  twice: () => { const o = { s: 1 }; return { a: o, b: o, c: [o] }; },
  cycle: () => { const o = { list: [] }; o.self = o; o.list.push(o, o.list); return o; },
  bytes: () => ({ bytes: new Uint8Array([1, 2, 3]).subarray(1), view: new DataView(new ArrayBuffer(4), 1), floats: new Float32Array([1.5]) }),
  'views with getters': () => [new View([3, 4]), Object.defineProperty(new Uint8Array([1, 2, 3]).subarray(1), 'byteOffset', { get() { ran++; return 0; } })],
  'getters of views that ran': () => ran,
  'a view of a resizable buffer': () => new Uint8Array(new ArrayBuffer(8, { maxByteLength: 16 }), 2, 3),
  'a pooled Buffer': () => ({ pooled: Buffer.from('hi') }),
  'two views of one buffer': () => { const b = new ArrayBuffer(4); return [new Uint8Array(b, 1), new Uint16Array(b), b]; },
  resizable: () => new Uint8Array(new ArrayBuffer(2, { maxByteLength: 8 })),
  detached: () => { const b = new Uint8Array(4); structuredClone(b, { transfer: [b.buffer] }); return { b }; },
  arguments: () => (function () { return arguments; })(1, 2),
  boxed: () => ({ s: Object('s'), n: Object(1), b: Object(false) }),
  'date, map, set, regexp': () => [new Date(0), new Map([[{ a: 1 }, new Set([1])]]), /x/g],
  error: () => new TypeError('bad', { cause: { why: 1 } }),
  'object with a function': () => ({ a: 1, f() {} }),
  'symbol value': () => ({ a: 1, s: Symbol('v') }),
  strings: () => ['', '\\xe9', '\\u044f', '\\ud800', 'a'.repeat(5000) + '\\u20ac'].map((s) => s + '|'),
  undefined: () => undefined,
};
if (!isMainThread) {
  parentPort.once('message', ({ cell, port }) => {
    port.postMessage('ready');
    Atomics.wait(cell, 0, 0);
    for (const make of Object.values(values)) {
      try { port.postMessage(make()); } catch (e) { port.postMessage('refused ' + e.name + ' ' + e.message); }
    }
    // A change right after the post is not seen.
    const late = { a: [1], b: new Uint8Array(2) };
    port.postMessage(late);
    late.a.push(2); late.b.fill(9); late.c = 1;
    const moved = { bytes: new Uint8Array(3).fill(5) };
    port.postMessage(moved, [moved.bytes.buffer]);
    port.postMessage(['left', moved.bytes.length]);
    port.postMessage('done');
    Atomics.store(cell, 1, 1); Atomics.notify(cell, 1);
  });
  return;
}
(async () => {
  const run = async (hear) => {
    const worker = new Worker(__filename);
    const cell = new Int32Array(new SharedArrayBuffer(8));
    const { port1, port2 } = new MessageChannel();
    worker.postMessage({ cell, port: port2 }, [port2]);
    await once(port1, 'message');
    Atomics.store(cell, 0, 1); Atomics.notify(cell, 0);
    const got = [];
    if (hear) {
      const over = new Promise((done) => port1.on('message', (m) => { got.push(show(m)); if (m === 'done') done(); }));
      await over;
    } else {
      Atomics.wait(cell, 1, 0);
      for (let m; (m = receiveMessageOnPort(port1)); ) got.push(show(m.message));
    }
    port1.close();
    await worker.terminate();
    return got;
  };
  const [read, heard] = [await run(false), await run(true)];
  const names = [...Object.keys(values), 'changed after', 'moved', 'left', 'end'];
  read.forEach((line, i) => console.log(names[i] + ': ' + line + (heard[i] === line ? '' : ' HEARD ' + heard[i])));
  console.log(read.length, heard.length);
})();
`;

/** Reads and events take the messages of one port between them: none twice, none lost, in order. */
const ORDER = `const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const THREAD = "const { parentPort } = require('node:worker_threads'); parentPort.on('message', ({ port, cell, n }) => { port.on('message', ({ from, count }) => { for (let i = 0; i < count; i++) port.postMessage(from + i); Atomics.add(cell, 0, 1); Atomics.notify(cell, 0); }); Atomics.add(cell, 0, 1); Atomics.notify(cell, 0); });";
const turn = () => new Promise((done) => setTimeout(done, 30));
/** Until that many came, and a turn more for one too many. */
const holds = async (list, count) => { for (let i = 0; i < 300 && list.length < count; i++) await turn(); await turn(); };
(async () => {
  const worker = new Worker(THREAD, { eval: true });
  const open = () => {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(4));
    worker.postMessage({ port: port2, cell }, [port2]);
    Atomics.wait(cell, 0, 0);
    let from = 0;
    return {
      port: port1,
      /** \`count\` more numbers were posted when it returns. */
      fill(count) { const was = Atomics.load(cell, 0); port1.postMessage({ from, count }); Atomics.wait(cell, 0, was); from += count; },
      read: () => receiveMessageOnPort(port1)?.message,
    };
  };
  let t = open();
  t.fill(6);
  const seen = [['read', t.read()], ['read', t.read()]];
  t.port.on('message', (m) => { seen.push(['heard', m]); if (m === 3) seen.push(['read inside', t.read()]); });
  await holds(seen, 6);
  t.fill(3);
  seen.push(['read', t.read()]);
  await holds(seen, 9);
  console.log('a listener after a read', seen.join(' '), t.read());
  t.port.close();

  t = open();
  const first = [];
  const listener = (m) => { first.push(m); if (first.length === 2) t.port.off('message', listener); };
  t.port.on('message', listener);
  t.fill(5);
  await holds(first, 2);
  first.push('left', t.read(), t.read());
  t.port.on('message', listener);
  await holds(first, 6);
  console.log('a listener that leaves and comes back', first.join(' '), t.read());
  t.port.close();

  t = open();
  const all = [];
  t.port.on('message', (m) => all.push(m));
  for (let round = 0; round < 40; round++) {
    t.fill(1 + (round % 4));
    for (let i = 0; i < round % 3; i++) { const m = t.read(); if (m !== undefined) all.push(m); }
    if (round % 5 === 0) await new Promise((done) => setImmediate(done));
  }
  await holds(all, 100);
  console.log('mixed', all.length, all.every((m, i) => m === i));
  t.port.close();
  await worker.terminate();
})();
`;

/** What a pair is read by once a move was refused, or when both its ends leave in one message. */
const MOVES = `const { MessageChannel, Worker, isMainThread, parentPort, receiveMessageOnPort, threadId, workerData } = require('node:worker_threads');
const { once } = require('node:events');
const drain = (port) => { const all = []; for (let m; (m = receiveMessageOnPort(port)); ) all.push(m.message); return all; };
const say = ({ port, cell }) => { for (let i = 0; i < 4; i++) port.postMessage(i); Atomics.store(cell, 0, 1); Atomics.notify(cell, 0); };
if (!isMainThread) {
  if (workerData) say(workerData);
  parentPort.on('message', ({ port1, port2, port, cell, act, count, by }) => {
    if (act === 'back') { port.postMessage(1); port.postMessage(2); return parentPort.postMessage({ port }, [port]); }
    if (act === 'talk') {
      for (let i = 0; i < 3; i++) port.postMessage(threadId + ':' + i);
      Atomics.add(cell, 0, 1); Atomics.notify(cell, 0);
      while (Atomics.load(cell, 0) < 2) Atomics.wait(cell, 0, 1);
      const first = receiveMessageOnPort(port).message;
      return port.once('message', (heard) => parentPort.postMessage([first, heard, ...drain(port)].map((text) => text.slice(2))));
    }
    if (act === 'end') {
      for (let i = 0; i < count; i++) port.postMessage(i);
      if (by === 'there') port.close();
      Atomics.store(cell, 0, 1); return Atomics.notify(cell, 0);
    }
    if (act === 'deep') {
      // More than a post can carry in some engines: whatever it does, the ones after it come once.
      for (const depth of [500, 1150, 1400]) {
        let deep = depth;
        for (let i = 0; i < depth; i++) deep = [deep];
        try { port.postMessage(deep); } catch {}
        port.postMessage('after ' + depth);
      }
      Atomics.store(cell, 0, 1); return Atomics.notify(cell, 0);
    }
    if (port) return say({ port, cell });
    port1.postMessage('one'); port2.postMessage('two'); port2.postMessage('three');
    parentPort.postMessage([drain(port1), drain(port2)]);
    port1.close();
  });
  return;
}
(async () => {
  const worker = new Worker(__filename);
  for (const by of ['workerData', 'post']) {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(4));
    let other = worker;
    try {
      if (by === 'post') worker.postMessage({ port: port2, f() {} }, [port2]);
      else new Worker(__filename, { workerData: { port: port2, f() {} }, transferList: [port2] });
    } catch (e) { console.log(by, e.name); }
    if (by === 'post') worker.postMessage({ port: port2, cell }, [port2]);
    else other = new Worker(__filename, { workerData: { port: port2, cell }, transferList: [port2] });
    Atomics.wait(cell, 0, 0);
    console.log(drain(port1));
    port1.close();
    if (other !== worker) await other.terminate();
  }
  const { port1, port2 } = new MessageChannel();
  worker.postMessage({ port1, port2 }, [port1, port2]);
  console.log((await once(worker, 'message'))[0]);
  // Each end to a thread of its own.
  {
    const other = new Worker(__filename);
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(4));
    worker.postMessage({ port: port1, cell, act: 'talk' }, [port1]);
    other.postMessage({ port: port2, cell, act: 'talk' }, [port2]);
    console.log(await Promise.all([worker, other].map(async (one) => (await once(one, 'message'))[0])));
    await other.terminate();
  }
  // There and back, with messages posted here, there and on the way.
  {
    const { port1, port2 } = new MessageChannel();
    let port = port2;
    for (let i = 0; i < 3; i++) {
      worker.postMessage({ get act() { port1.postMessage('getter ' + i); return 'back'; }, port }, [port]);
      [{ port }] = await once(worker, 'message');
      port1.postMessage('here ' + i);
    }
    console.log(drain(port), drain(port1));
    port1.close();
  }
  {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(4));
    worker.postMessage({ port: port2, cell, act: 'deep' }, [port2]);
    Atomics.wait(cell, 0, 0);
    const texts = [];
    await new Promise((done) => port1.on('message', (m) => { if (typeof m === 'string') texts.push(m); if (m === 'after 1400') done(); }));
    console.log(texts, drain(port1));
    port1.close();
  }
  // Read while its event is on its way, and closed in the same turn, here or there: it does not come again.
  for (const by of ['here', 'there']) for (const count of [1, 3]) {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(4));
    const heard = [];
    port1.on('message', (m) => heard.push(m));
    worker.postMessage({ port: port2, cell, count, by, act: 'end' }, [port2]);
    Atomics.wait(cell, 0, 0);
    const read = Array.from({ length: count }, () => receiveMessageOnPort(port1).message);
    const closed = once(port1, 'close');
    if (by === 'here') port1.close();
    await closed;
    await new Promise((done) => setTimeout(done, 50));
    console.log(by, read, heard);
  }
  // The same from the listener of the first one.
  {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(4));
    const heard = [];
    worker.postMessage({ port: port2, cell, count: 5, act: 'end' }, [port2]);
    Atomics.wait(cell, 0, 0);
    port1.on('message', (m) => {
      heard.push(m);
      heard.push(drain(port1));
      port1.close();
    });
    await once(port1, 'close');
    await new Promise((done) => setTimeout(done, 50));
    console.log('inside', heard);
  }
  // To a thread that takes no messages any more: what it had posted before is read, and it closes.
  {
    const cell = new Int32Array(new SharedArrayBuffer(4));
    const deaf = new Worker("const { parentPort, workerData } = require('node:worker_threads'); parentPort.close(); Atomics.store(workerData, 0, 1); Atomics.notify(workerData, 0); setInterval(() => {}, 1000);", { eval: true, workerData: cell });
    Atomics.wait(cell, 0, 0);
    const { port1, port2 } = new MessageChannel();
    worker.postMessage({ port: port2, act: 'back' }, [port2]);
    const [{ port }] = await once(worker, 'message');
    deaf.postMessage({ port }, [port]);
    await new Promise((done) => setTimeout(done, 200));
    console.log(drain(port1), drain(port1));
    await once(port1, 'close');
    await deaf.terminate();
  }
  await worker.terminate();
})();
`;

export const portLogPrograms: readonly NodeFileProgram[] = [
  {
    name: 'worker-threads-port-log-either-side',
    files: { 'main.cjs': EITHER_SIDE },
    argv: ['main.cjs'],
  },
  {
    name: 'worker-threads-port-log-values',
    files: { 'main.cjs': VALUES },
    argv: ['main.cjs'],
  },
  {
    name: 'worker-threads-port-log-order',
    files: { 'main.cjs': ORDER },
    argv: ['main.cjs'],
  },
  {
    name: 'worker-threads-port-log-moves',
    files: { 'main.cjs': MOVES },
    argv: ['main.cjs'],
  },
];
