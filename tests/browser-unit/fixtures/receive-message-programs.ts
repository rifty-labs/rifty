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
  const pair = new MessageChannel();
  const made = new Worker(\`import { workerData, parentPort } from 'node:worker_threads'; import fs from 'node:fs'; import { sum } from './sum.mjs';
const { port, cell } = workerData; await null;
port.postMessage(['from a module', typeof fs.readFileSync, sum(20, 22)]); Atomics.add(cell, 0, 1); Atomics.notify(cell, 0);\`, { eval: true, workerData: { port: pair.port2, cell }, transferList: [pair.port2] });
  Atomics.wait(cell, 0, 1);
  console.log('eval', receiveMessageOnPort(pair.port1));
  await made.terminate();
  const code = await worker.terminate();
  console.log('terminated', code, receiveMessageOnPort(port1), receiveMessageOnPort(port1));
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
if (what === 'on') { port.postMessage('here'); new (require('node:worker_threads').Worker)('require("node:worker_threads").workerData.postMessage("there")', { eval: true, workerData: port, transferList: [port] }); }
Atomics.add(cell, 0, 1); Atomics.notify(cell, 0);
`;

const REFUSED_MAIN = `const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const attempt = (name, call) => {
  try { console.log(name, call()); return true; } catch (e) { console.log(name, e.name, e.feature); }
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
  t = start('on');
  attempt('before it went on to a third thread', t.read);
  attempt('and from there', t.read);
  await t.end;
  t = start('kinds');
  attempt('first', t.read);
  attempt('a port', t.read);
  attempt('the port again', t.read);
  console.log('events', await rest(t));
  t = start('unread');
  for (let i = 0; i < 5; i++) attempt('14 MB no. ' + i, t.read);
  console.log('events', await rest(t));
  const ECHO = "const { workerData, parentPort } = require('node:worker_threads'); const use = (port) => port.on('message', (m) => { port.postMessage('echo ' + m); port.close(); }); if (workerData) use(workerData); else parentPort.on('message', use);";
  const ways = {
    constructor: (port) => new Worker(ECHO, { eval: true, workerData: port, transferList: [port] }),
    postMessage(port, idle) { idle.postMessage(port, [port]); return idle; },
    'constructor after a post'(port) { port.postMessage('before'); return ways.constructor(port); },
  };
  for (const [one, other] of [['constructor after a post', 'postMessage'], ['constructor', 'constructor'], ['postMessage', 'constructor'], ['constructor', 'postMessage']]) {
    const { port1, port2 } = new MessageChannel();
    const idle = new Worker(ECHO, { eval: true });
    const first = ways[one](port2, idle);
    attempt('one end by ' + one + ', the other by ' + other, () => { ways[other](port1, idle).unref(); return 'goes'; });
    await Promise.all([first.terminate(), idle.terminate()]);
  }
  attempt('one end by a getter of the other', () => {
    const { port1, port2 } = new MessageChannel();
    const idle = new Worker(ECHO, { eval: true });
    idle.unref();
    new Worker('', { eval: true, workerData: { port: port2, get x() { idle.postMessage(port1, [port1]); return 1; } }, transferList: [port2] }).unref();
    return 'go';
  });
  {
    let { port1, port2 } = new MessageChannel();
    const other = new MessageChannel();
    attempt('one end in a post, the other by its getter', () => {
      other.port1.postMessage({ port1, get x() { ways.constructor(port2).unref(); return 1; } }, [port1]);
      return 'goes';
    });
    ({ port1, port2 } = new MessageChannel());
    attempt('the same after a post inside that failed', () => {
      other.port1.postMessage({ port1, get x() {
        try { other.port1.postMessage(() => {}, [port1]); } catch (e) { console.log('inside', e.name); }
        ways.constructor(port2).unref();
        return 1;
      } }, [port1]);
      return 'goes';
    });
    ({ port1, port2 } = new MessageChannel());
    const bare = Object.setPrototypeOf(port1, null);
    attempt('an end without its prototype', () => { other.port1.postMessage(1, [bare]); return 'goes'; });
  }
  {
    const { port1, port2 } = new MessageChannel();
    attempt('a constructor stopped by its getter', () => new Worker('', { eval: true, workerData: { get x() { structuredClone(port2, { transfer: [port2] }); throw new Error('stop'); } }, transferList: [port2] }));
    attempt('then the end it left', () => { new MessageChannel().port1.postMessage(port1, [port1]); return 'goes'; });
  }
  attempt('an end structuredClone moved, then the other', () => {
    const { port1, port2 } = new MessageChannel();
    structuredClone(port1, { transfer: [port1] });
    new Worker('', { eval: true, workerData: port2, transferList: [port2] }).unref();
    return 'goes';
  });
  attempt('both ends to one Worker', () => {
    const { port1, port2 } = new MessageChannel();
    new Worker('', { eval: true, workerData: [port1, port2], transferList: [port1, port2] }).unref();
    return 'go';
  });
  attempt('emit', () => new MessageChannel().port1.emit('x'));
  attempt('an ES module in an eval Worker', () => {
    const { port1, port2 } = new MessageChannel();
    port1.unref();
    new Worker("import 'node:fs';", { eval: true, workerData: port2, transferList: [port2] }).unref();
    return 'starts';
  });
  attempt("on('close')", () => typeof new MessageChannel().port1.on('close', () => {}));
  attempt("on('close') of a kept end", () => {
    const { port1, port2 } = new MessageChannel();
    new Worker('', { eval: true }).postMessage(port2, [port2]);
    return typeof port1.on('close', () => {}).unref;
  });
  attempt("an end moved after its pair's on('close')", () => {
    const { port1, port2 } = new MessageChannel();
    port1.on('close', () => {});
    structuredClone(port2, { transfer: [port2] });
    return 'goes';
  });
})();
`;

/** Each program in a process of its own, over a pair `a`, `b`: what it prints before it ends. */
const eachInAProcess = (
  programs: string,
): string => `const { execFileSync } = require('node:child_process');
const programs = {
${programs}};
for (const [name, program] of Object.entries(programs)) {
  const source = 'const { MessageChannel, MessagePort, Worker } = require("node:worker_threads");' +
    'const { port1: a, port2: b } = new MessageChannel();' +
    'const log = (name) => () => console.log(name);(' + program + ')()';
  console.log(name + ': ' + execFileSync(process.execPath, ['-e', source], { encoding: 'utf8' }).trim().split('\\n').join(', '));
}
`;
/** What comes before a close, and the process's end around it. */
const PORT_CLOSE_LOOP = eachInAProcess(`  'after a web listener left, the port moves': () => {
    const f = () => {};
    a.addEventListener('close', f);
    a.removeEventListener('close', f);
    b.postMessage('hi');
    setTimeout(() => {
      const x = structuredClone(a, { transfer: [a] });
      x.onmessage = (event) => { console.log(event.data); x.close(); };
    }, 20);
  },
  'start() loses nothing before the next turn': () => {
    a.once('message', console.log);
    b.postMessage(1);
    b.postMessage(2);
    b.close();
    setTimeout(() => { a.start(); a.on('message', console.log); a.on('close', log('close')); }, 20);
  },
  'start() with nobody': () => {
    b.postMessage(1);
    b.close();
    a.on('close', log('close'));
    a.start();
    setTimeout(log('end'), 20);
  },
  'an unread message keeps it open': () => {
    b.on('close', log('never'));
    b.ref();
    a.postMessage(1);
    a.close();
    setTimeout(() => { console.log(b.hasRef()); b.unref(); }, 20);
  },
  'unless ref()': () => { b.on('close', log('b')); a.close(); b.ref(); console.log(b.hasRef()); },
  'one listener, both ways': () => {
    const f = log('f');
    a.addEventListener('close', f);
    a.once('close', f);
    a.close(f);
  },
  'taken off the other way': () => {
    const f = log('never');
    a.addEventListener('close', f);
    a.off('close', f);
    a.on('close', f);
    a.removeEventListener('close', f);
    a.close();
  },
  'from an immediate': () => setImmediate(() => {
    a.close(log('a'));
    b.on('close', log('b'));
    setImmediate(log('i2'));
  }),
  'a refused post is not waited for': () => {
    b.on('message', console.log);
    b.on('close', log('b'));
    for (const args of [[() => {}], [2, [{}]]]) try { a.postMessage(...args); } catch (error) { console.log(error.name); }
    a.postMessage(1);
    a.close();
    a.postMessage(3);
  },
  'a message its listener never sees is not waited for': () => {
    EventTarget.prototype.addEventListener.call(b, 'message', (event) => event.stopImmediatePropagation());
    b.on('message', log('never'));
    b.on('close', log('b'));
    a.postMessage(1);
    a.close(log('a'));
  },
  'nor by one that listens after the close': () => {
    EventTarget.prototype.addEventListener.call(b, 'message', (event) => event.stopImmediatePropagation());
    b.on('close', log('b'));
    a.postMessage(1);
    a.close(log('a'));
    setTimeout(() => b.on('message', log('never')), 20);
  },
  'messages first': () => {
    b.on('message', console.log);
    b.on('close', log('b'));
    a.on('close', log('a'));
    a.postMessage(1);
    a.postMessage(2);
    a.close();
  },
  'closed inside a close': () => {
    a.on('close', () => { console.log('a'); b.close(log('callback')); });
    b.on('close', log('b'));
    a.close();
  },
  'the object it moved from': () => {
    a.addEventListener('close', log('web, before'));
    a.on('close', log('before'));
    const x = structuredClone(a, { transfer: [a] });
    a.on('close', log('after'));
    x.addEventListener('close', log('new'));
    setTimeout(() => x.close(), 20);
  },
  'moved to a thread': () => {
    a.on('close', log('before'));
    b.addEventListener('close', () => {});
    const w = new Worker('require("node:worker_threads").parentPort.once("message", (p) => p.close())', { eval: true });
    w.postMessage(a, [a]);
    w.on('exit', log('exit'));
  },
`);
/** Close callbacks: every one comes, each with its own context. Their order among several is not Node's (compat). */
const PORT_CLOSE_PHASE = eachInAProcess(`  'each in the context of its channel': () => {
    const { AsyncLocalStorage } = require('node:async_hooks');
    const als = new AsyncLocalStorage();
    const lines = [];
    const print = (what) => () => lines.push([what, als.getStore()].join(' '));
    for (const id of ['one', 'two']) {
      const { port1, port2 } = als.run(id, () => new MessageChannel());
      als.run('listens', () => {
        port1.on('close', print('on'));
        port1.addEventListener('close', print('web'));
        port2.on('close', print('peer'));
        port2.ref();
      });
      als.run('closes', () => port1.close(print('callback')));
    }
    process.on('exit', () => console.log(lines.sort().join()));
  },
  'many': () => {
    const lines = [];
    for (let i = 0; i < 8; i++) {
      const { port1, port2 } = new MessageChannel();
      port2.on('close', () => lines.push('peer ' + i));
      port2.ref();
      port1.close(() => lines.push('own ' + i));
    }
    process.on('exit', () => console.log(lines.sort().join()));
  },
  'a loop of immediates does not keep it off': () => {
    let done = 0;
    let started = 0;
    const next = async () => {
      if (done || started === 100) return console.log(done > 0, started < 5);
      started += 1;
      new MessageChannel().port1.close(() => { done += 1; });
      setImmediate(next);
    };
    setImmediate(next);
  },
  'channels one after another do not keep it off': async () => {
    let done = 0;
    let first;
    for (let i = 0; i < 300; i++) {
      const { port1, port2 } = new MessageChannel();
      await new Promise((resolve) => { port1.onmessage = resolve; port2.postMessage(1); port2.close(() => { done += 1; }); });
      if (done && first === undefined) first = i;
    }
    console.log(first < 5);
  },
  'inside a close': () => a.close(() => {
    console.log('close');
    new MessageChannel().port1.close(log('inner'));
    process.nextTick(log('tick'));
    Promise.resolve().then(log('job'));
  }),
  'hasRef() in it': () => {
    b.on('close', () => console.log('peer', b.hasRef()));
    b.ref();
    a.on('message', () => {});
    a.close(() => console.log('own', a.hasRef()));
    console.log(a.hasRef());
  },
  'hasRef() after close()': () => {
    const f = () => {};
    const { port1, port2 } = new MessageChannel();
    port1.on('message', f);
    port1.close();
    port1.off('message', f);
    a.on('message', f);
    a.close();
    a.unref();
    b.on('message', f);
    port2.ref();
    console.log(port1.hasRef(), port2.hasRef(), a.hasRef(), b.hasRef(), (a.ref(), a.hasRef()));
    const moved = new MessageChannel().port1;
    moved.on('message', f);
    structuredClone(moved, { transfer: [moved] }).close();
    console.log(moved.hasRef());
  },
  'in beforeExit': () => {
    const after = new MessageChannel();
    after.port1.close(log('once'));
    process.on('beforeExit', () => { console.log('beforeExit'); a.close(); after.port1.close(); after.port2.close(); });
  },
  'the closed end moves': () => {
    a.close(log('close'));
    console.log(structuredClone(b, { transfer: [b] }) instanceof MessagePort);
  },
  'under a DOM environment': () => {
    for (const name of ['Event', 'MessageEvent']) globalThis[name] = class {};
    a.on('message', console.log);
    a.on('message', log('also'));
    a.on('close', log('close'));
    b.postMessage(1);
    b.close();
  },
  'a throw': () => {
    process.once('uncaughtException', (error) => console.log('caught', error));
    a.close(() => { setTimeout(() => new MessageChannel().port1.close(log('later')), 5); throw 'boom'; });
  },
`);
/** Node refs a port with its first `'message'` listener and unrefs it with the last one. */
const PORT_LISTENER_HOLDS = eachInAProcess(`  'on': () => {
    a.on('message', console.log);
    console.log(a.hasRef(), b.hasRef());
    setTimeout(() => { b.postMessage(1); b.close(); }, 50).unref();
  },
  'onmessage': () => {
    a.onmessage = (event) => { console.log(event.data); a.close(); };
    console.log(a.hasRef());
    setTimeout(() => b.postMessage(1), 50).unref();
  },
  'addEventListener, the global class': () => {
    const { port1, port2 } = new globalThis.MessageChannel();
    port1.addEventListener('message', (event) => { console.log(event.data); port1.close(); }, { once: true });
    setTimeout(() => port2.postMessage(1), 50).unref();
  },
  'the last one leaves': () => {
    const f = log('never');
    a.on('message', f);
    a.off('message', f);
    b.onmessage = f;
    b.onmessage = null;
    console.log(a.hasRef(), b.hasRef());
  },
  'once takes a ref() too': () => {
    a.ref();
    a.once('message', console.log);
    b.postMessage(1);
    setTimeout(() => console.log(a.hasRef()), 20);
  },
  'unref() stays': () => {
    a.on('message', log('never'));
    a.unref();
    a.on('message', log('never'));
    console.log(a.hasRef());
  },
  'the end that moves lets go': () => {
    a.on('message', log('never'));
    console.log(structuredClone(a, { transfer: [a] }).hasRef());
  },
`);
// `'close'` of a pair that stays here: when, after which messages, to whom, with what.
const PORT_CLOSE = `const { MessageChannel } = require('node:worker_threads');
const turn = () => new Promise((resolve) => setTimeout(resolve, 10));
const pair = (name, run) => {
  const { port1, port2 } = new MessageChannel();
  const seen = [];
  const log = (text) => (...args) => seen.push([text, ...args.map((a) => (typeof a === 'object' ? a.type : a))].join(' '));
  return run(port1, port2, log).then(() => console.log(name + ': ' + seen.join(', ')));
};
(async () => {
  await pair('order', async (a, b, log) => {
    a.on('close', function (event) { log('a')(this === a, event.target === a, event instanceof Event); });
    b.once('close', log('b'));
    b.addEventListener('close', log('web'));
    a.on('message', log('a got'));
    b.on('message', log('b got'));
    a.postMessage(1);
    b.postMessage(2);
    a.close(log('callback'));
    log('sync')();
    process.nextTick(log('tick'));
    await turn();
    a.close(log('never'));
    b.close();
    a.on('close', log('never'));
    await turn();
  });
  await pair('unread', async (a, b, log) => {
    a.on('close', log('close'));
    b.postMessage(1);
    b.postMessage(2);
    b.close();
    await turn();
    log('still')();
    a.on('message', log('got'));
    await turn();
  });
  await pair('unread, started', async (a, b, log) => {
    a.on('close', log('close'));
    b.postMessage(1);
    b.close();
    await turn();
    log('still')();
    a.start();
    await turn();
  });
  await pair('started, nobody listens', async (a, b, log) => {
    a.start();
    b.postMessage(1);
    await turn();
    a.on('message', log('got'));
    a.on('close', log('close'));
    b.postMessage(2);
    b.close();
    await turn();
  });
  await pair('late', async (a, b, log) => {
    b.close();
    a.on('close', log('same turn'));
    await turn();
    a.on('close', log('never'));
    await turn();
  });
  await pair('posted by a closed end', async (a, b, log) => {
    a.addEventListener('close', log('web'));
    b.postMessage(1);
    b.close();
    b.postMessage(2);
    a.postMessage(3);
    await turn();
    log('still')();
    a.on('message', log('got'));
    await turn();
  });
  await pair('left', async (a, b, log) => {
    const off = log('never');
    a.on('close', off);
    b.on('close', { handleEvent: log('object') });
    a.close();
    a.off('close', off);
    await turn();
  });
  await pair('closed by a message', async (a, b, log) => {
    a.on('close', log('a'));
    b.on('close', log('b'));
    a.on('message', (value) => { log('got')(value); a.close(); });
    b.postMessage(1);
    await turn();
  });
  await pair('a throw', async (a, b, log) => {
    process.once('uncaughtException', (error) => log(error.message)());
    a.on('close', () => { throw new Error('thrown'); });
    b.on('close', log('b'));
    a.close();
    await turn();
  });
  const last = new MessageChannel();
  last.port2.on('close', () => console.log('holds the process'));
  last.port2.close();
})();
`;

// One account of `'message'` listeners, however added, on a kept end, a moved end and a pair that
// stays here; what a read message leaves behind; what the thread's own posts refuse.
const LISTENERS_THREAD = `const { workerData: { port, cell, what } } = require('node:worker_threads');
const up = () => { Atomics.add(cell, 0, 1); Atomics.notify(cell, 0); };
const answer = ({ data }) => { port.postMessage(data * 2); up(); };
if (what === 'three') { for (let i = 1; i < 4; i++) port.postMessage(i); up(); }
if (what === 'onmessage') port.onmessage = answer;
if (what === 'addEventListener') port.addEventListener('message', answer);
if (what === 'one left') { const f = () => {}; port.on('message', f); port.addEventListener('message', answer); port.off('message', f); }
if (what === 'removed') { port.onmessage = answer; port.onmessage = null; }
if (what === 'stream') {
  const send = (n) => port.postMessage(new Uint8Array(9e6).fill(n));
  send(0); send(1); up();
  for (let i = 2; i < 12; i++) { Atomics.wait(cell, 1, i - 2); send(i); up(); }
}
if (what === 'ports') {
  const { port1, port2 } = new (require('node:worker_threads').MessageChannel)();
  for (const m of [1, 2, 3, 4]) port.postMessage(m);
  port.postMessage({ inner: port2 }, [port2]);
  port.onmessage = () => { port.postMessage('last'); };
  up();
}
if (what === 'passes on') {
  const { Worker } = require('node:worker_threads');
  port.onmessage = () => {};
  const third = new Worker("require('node:worker_threads').parentPort.once('message', (port) => { port.onmessage = ({ data }) => console.log('third got', data); port.postMessage('hello'); port.unref(); setTimeout(() => {}, 300); })", { eval: true });
  third.postMessage(port, [port]);
}
if (what === 'unref, held') port.once('message', () => setTimeout(() => { port.on('message', (m) => { const end = Date.now() + 5; while (Date.now() < end); port.postMessage(m); }); port.unref(); }, 100));
if (what === 'echo') { require('node:worker_threads').parentPort.postMessage('up'); port.on('message', (m) => { port.postMessage('echo ' + m); port.close(); }); }
if (what === undefined) require('node:worker_threads').parentPort.once('message', ({ port }) => { require('node:worker_threads').parentPort.postMessage('up'); port.on('message', (m) => { port.postMessage('echo ' + m); port.close(); }); setTimeout(() => {}, 1500); });
if (what === 'getter') { port.postMessage('after'); up(); }
if (what === 'ref') { port.ref(); up(); }
if (what === 'lists') {
  for (const list of [5, { transfer: 5 }, { transfer: null }, 'x', [port], [{}]]) {
    try { port.postMessage('sent', list); } catch (e) { port.postMessage(e.name + ' ' + e.code + ' ' + e.message); }
  }
  port.postMessage('kept', null); up();
}
`;

const LISTENERS_MAIN = `const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const turn = (ms = 60) => new Promise((done) => setTimeout(done, ms));
const start = (what, more) => {
  const { port1, port2 } = new MessageChannel();
  const cell = new Int32Array(new SharedArrayBuffer(8));
  const workerData = { port: port2, cell, what };
  if (more) Object.defineProperty(workerData, 'more', { enumerable: true, get: () => more(port2) });
  const worker = new Worker('./w.cjs', { workerData, transferList: [port2] });
  return { worker, port: port1, cell, end: new Promise((done) => worker.on('exit', done)), wait: (n) => Atomics.wait(cell, 0, n, 20000) };
};
const read = (port) => receiveMessageOnPort(port)?.message;
const inTime = async ({ worker, end }) => {
  const how = await Promise.race([end, turn(4000).then(() => 'still runs')]);
  await worker.terminate();
  return how;
};
let seen = [];
const f = (v) => seen.push('f' + (v?.data ?? v));
const g = (v) => seen.push('g' + (v?.data ?? v));
const kept = async (name, act) => {
  seen = [];
  const t = start('three');
  t.wait(0);
  await act(t.port);
  await turn();
  const first = seen.join();
  const left = [read(t.port), read(t.port), read(t.port), read(t.port)];
  console.log(name, first, left, await t.end);
};
const here = async (name, act) => {
  seen = [];
  const { port1, port2 } = new MessageChannel();
  for (let i = 1; i < 4; i++) port2.postMessage(i);
  await act(port1);
  await turn();
  const first = seen.splice(0).join();
  if (act.length < 2) port1.on('message', (v) => seen.push(v)); // what is left, if it is open
  await turn();
  console.log('here:', name, first, 'then', seen.filter((v) => typeof v === 'number').join());
  port1.close();
};
const both = async (name, act) => { await kept(name, act); await here(name, act); };
(async () => {
  await both('once, addEventListener', (p) => { p.once('message', f); p.addEventListener('message', g); });
  await both('addEventListener once', (p) => { p.addEventListener('message', g, { once: true }); });
  await both('one function twice', (p) => { p.on('message', f); p.addEventListener('message', f); });
  await both('removed the other way', (p) => { p.on('message', f); p.removeEventListener('message', f); });
  await both('onmessage taken away', (p) => { p.onmessage = (e) => { f(e); if (e.data === 2) p.onmessage = null; }; });
  await both('once, then onmessage', async (p) => { p.once('message', f); await turn(); p.onmessage = g; });
  await both('once, then addEventListener', async (p) => { p.once('message', f); await turn(); p.addEventListener('message', g); });
  await both('once, then once', async (p) => { p.once('message', f); await turn(); p.once('message', g); });
  await both('aborted', (p) => { const stop = new AbortController(); p.addEventListener('message', f, { signal: stop.signal }); stop.abort(); });
  await both('off, the other stays', async (p) => { p.addEventListener('message', g); p.on('message', f); p.off('message', f); });
  await both('onmessage replaced by a listener', (p) => { p.on('message', (v) => { if (v === 2) p.onmessage = g; }); p.onmessage = f; });
  await both('onmessage replaced keeps its place', (p) => { p.onmessage = () => seen.push('never'); p.addEventListener('message', g); p.onmessage = f; });
  await here('once, then on and close', async (p, _closes) => { p.once('message', f); await turn(); p.on('message', g); p.close(); });
  {
    // Held messages: one a turn, a synchronous read first, new ones behind them, ports kept.
    seen = [];
    const t = start('ports');
    t.wait(0);
    console.log('read', read(t.port));
    await turn();
    t.port.addEventListener('message', async ({ data, ports }) => {
      const name = data.inner ? 'port ' + (data.inner === ports[0]) : data;
      for (let i = 0; i < 4; i++) { seen.push(name + ' ' + i); await null; }
      if (data === 'last') t.port.close();
    });
    await null;
    console.log('read before the turn', read(t.port));
    t.port.postMessage('go');
    console.log(await t.end, seen.join());
  }
  {
    // Held messages come before what their listeners start.
    const begin = {
      immediate: (go) => setImmediate(go),
      timeout: (go) => { setTimeout(go, 0); const end = Date.now() + 5; while (Date.now() < end); },
      message: (go) => go(),
    };
    for (const [name, later] of Object.entries(begin)) {
      seen = [];
      const { port1, port2 } = new MessageChannel();
      port1.once('message', f);
      for (let i = 1; i < 5; i++) port2.postMessage(i);
      await turn();
      port1.on('message', (v) => {
        f(v);
        if (v === 2) later(() => { seen.push(name); port2.postMessage('new'); });
      });
      await turn();
      console.log('held, then', seen.join());
      port1.close();
    }
  }
  for (const how of ['constructor', 'constructor after a post', 'postMessage']) {
    // One end stays, the other goes to a thread: piscina, tinypool, synckit.
    const { port1, port2 } = new MessageChannel();
    const given = how !== 'postMessage';
    if (how.endsWith('post')) port2.postMessage('before');
    const worker = new Worker('./w.cjs', given ? { workerData: { port: port2, what: 'echo' }, transferList: [port2] } : { workerData: {} });
    if (!given) worker.postMessage({ port: port2 }, [port2]);
    const answers = [];
    port1.on('message', (v) => answers.push(v));
    const end = new Promise((done) => worker.on('exit', done));
    await new Promise((done) => worker.once('message', done));
    await turn(400); // nothing but its listener holds the thread
    port1.postMessage('hi');
    console.log('one end by', how, await end, await turn(), answers);
  }
  {
    const t = start('passes on');
    t.port.on('message', (v) => { console.log('by the third thread:', v); t.port.close(); });
    console.log(await t.end);
  }
  for (const what of ['onmessage', 'addEventListener', 'one left']) {
    const t = start(what);
    await turn(500);
    const answers = [];
    for (let i = 0; i < 2; i++) { t.port.postMessage(20 + i); t.wait(i); answers.push(read(t.port)); }
    t.port.close();
    console.log('thread:', what, answers, await t.end);
  }
  console.log('thread: removed', await start('removed').end);
  let t = start('ref');
  t.wait(0);
  await turn();
  t.port.close();
  console.log('thread: ref, no listener', await inTime(t));
  t = start('three', (port) => { try { port.postMessage(() => {}); } catch (e) { return e.name; } });
  t.wait(0);
  console.log('after a refused post', read(t.port), await t.end);
  // Held messages do not keep a thread whose port is unref'd, however many come.
  t = start('unref, held');
  t.port.on('message', (v) => { t.port.postMessage(v); t.port.postMessage(v); });
  for (let i = 1; i < 21; i++) t.port.postMessage(i);
  console.log('thread: unref, held', await inTime(t));
  t = start('onmessage');
  t.port.postMessage(4);
  t.wait(0);
  console.log('read', read(t.port));
  await turn(500);
  // It moves only if the message read above left it: nothing keeps it any more.
  console.log('moves after', structuredClone(t.port, { transfer: [t.port] }) instanceof MessagePort);
  await t.worker.terminate();
  t = start('stream');
  t.wait(0);
  const marks = [read(t.port)[0]];
  for (let i = 1; i < 11; i++) { Atomics.add(t.cell, 1, 1); Atomics.notify(t.cell, 1); t.wait(i); marks.push(read(t.port)[0]); }
  t.port.close();
  console.log('108 MB, 18 unread at most', marks.join());
  t = start('getter', (port) => { port.postMessage('before'); return 1; });
  t.wait(0);
  t.port.on('message', f);
  seen = [];
  await t.end; await turn();
  console.log('posted by a getter of workerData', seen);
  t = start('lists');
  t.wait(0);
  for (let i = 0; i < 7; i++) console.log(read(t.port));
})();
`;

const EVENTS = `const { MessageChannel } = require('node:worker_threads');
const turn = () => new Promise((done) => setTimeout(done, 60));
(async () => {
  const { port1: a, port2: b } = new MessageChannel();
  const seen = [];
  const log = (what) => { console.log(what, JSON.stringify(seen.splice(0))); };
  const f = function (value) { seen.push(['f', value, this === a, arguments.length]); };
  const g = (value) => seen.push(['g', value]);
  console.log(a.on('message', g) === a, a.once('message', f) === a, a.off('message', () => {}) === a);
  a.on('message', g);
  a.addEventListener('message', (event) => seen.push(['event', event.data]));
  b.postMessage(1);
  b.postMessage(2);
  await turn();
  log('once');
  a.once('message', f);
  a.removeListener('message', f);
  b.postMessage(3);
  await turn();
  log('removed');
  const c = new MessageChannel();
  const until2 = (value) => { seen.push(value); if (value === 2) c.port1.off('message', until2); };
  c.port1.addListener('message', until2);
  for (let i = 1; i < 5; i++) c.port2.postMessage(i);
  await turn();
  log('off in a listener');
  c.port2.postMessage(5);
  await turn();
  c.port1.on('message', (value) => seen.push(['next', value]));
  seen.push('sync');
  await turn();
  log('held');
  try { a.on('message', 1); } catch (e) { console.log(e.code, e.message); }
  console.log(['on', 'once', 'off', 'addListener', 'removeListener'].map((name) => a[name].length));
  a.close();
  c.port1.close();
})();
`;

// A message is one turn of the loop: every listener, then the ticks, then the promise jobs, then the
// next message; one read synchronously opens none.
const TURNS_THREAD = `const { workerData: { port, cell, what } } = require('node:worker_threads');
const seen = [];
const log = (name) => {
  seen.push(name);
  process.nextTick(() => seen.push(name + ' tick'));
  Promise.resolve().then(() => { seen.push(name + ' job'); process.nextTick(() => seen.push(name + ' tick of a job')); });
};
if (what === 'four') { for (let i = 1; i < 5; i++) port.postMessage(i); Atomics.add(cell, 0, 1); Atomics.notify(cell, 0); }
if (what === 'listens') {
  port.on('message', (v) => { log('a' + v); if (v === 3) setTimeout(() => { port.postMessage(seen.join()); port.close(); }, 50); });
  port.addEventListener('message', ({ data }) => log('b' + data));
}
`;

const TURNS_MAIN = `const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const turn = (ms = 80) => new Promise((done) => setTimeout(done, ms));
let seen = [];
const log = (name) => {
  seen.push(name);
  process.nextTick(() => seen.push(name + ' tick'));
  Promise.resolve().then(() => { seen.push(name + ' job'); process.nextTick(() => seen.push(name + ' tick of a job')); });
};
const show = (name) => { console.log(name); for (const line of seen.splice(0)) console.log('  ' + line); };
const start = (what) => {
  const { port1, port2 } = new MessageChannel();
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker('./w.cjs', { workerData: { port: port2, cell, what }, transferList: [port2] });
  if (what === 'four') Atomics.wait(cell, 0, 0);
  return { port: port1, end: new Promise((done) => worker.on('exit', done)) };
};
const read = (port) => receiveMessageOnPort(port)?.message;
(async () => {
  let t = start('four');
  t.port.on('message', (v) => { log('got ' + v); if (v % 2) log('read ' + read(t.port)); });
  await t.end; await turn(); show('read in a listener');
  t = start('four');
  t.port.on('message', (v) => log('a' + v));
  t.port.addEventListener('message', ({ data }) => log('b' + data));
  t.port.onmessage = ({ data }) => log('c' + data);
  await t.end; await turn(); show('three listeners');
  t = start('four');
  log('before'); log('read ' + read(t.port)); log('after');
  await null;
  log('job'); log('read ' + read(t.port));
  await t.end; await turn(); show('read outside a listener');
  t.port.on('message', (v) => { log('held ' + v); if (v === 3) log('read ' + read(t.port)); });
  await turn(); show('held, read in a listener');
  t = start('listens');
  for (let i = 1; i < 4; i++) t.port.postMessage(i);
  t.port.on('message', (v) => seen.push(...v.split(',')));
  await t.end; await turn(); show('in the thread');
  const { port1, port2 } = new MessageChannel();
  port1.on('message', (v) => log('a' + v)); port1.on('message', (v) => log('b' + v));
  port2.postMessage(1); port2.postMessage(2);
  Promise.resolve().then(() => log('job beside'));
  await turn(); port1.close(); show('a pair that stays here');
  const c = new MessageChannel();
  const errors = []; // apart: when they are reported differs (compat process.md)
  process.on('uncaughtException', (e) => errors.push(e.message));
  c.port1.once('message', (v) => { seen.push('once ' + v); throw new Error('of once ' + v); });
  c.port1.on('message', (v) => { seen.push('a' + v); if (v < 3) throw new Error('of a' + v); });
  c.port1.on('message', function b(v) { seen.push('b' + v); if (v === 2) c.port1.off('message', b); });
  c.port1.on('message', (v) => seen.push('c' + v));
  for (let i = 1; i < 5; i++) c.port2.postMessage(i);
  await turn(); c.port1.close(); show('listeners that throw and leave'); console.log(errors);
})();
`;

// A listener's error nobody takes: no `on` listener runs once `'exit'` was heard, on a fresh message or a waiting one.
const FATAL_CHILD = `const { MessageChannel } = require('node:worker_threads');
const { port1, port2 } = new MessageChannel();
let ended = false;
process.on('exit', (code) => { ended = true; console.log('exit ' + code); });
const listen = () => {
  port1.on('message', (v) => { console.log('a' + v); throw new Error('thrown'); });
  port1.on('message', (v) => { if (ended) console.log('b' + v + ' after exit'); });
};
if (process.argv[2] === 'waiting') setTimeout(listen, 50);
else listen();
port2.postMessage(1); port2.postMessage(2);
`;
const FATAL_MAIN = `const { execFile } = require('node:child_process');
const run = (how) => new Promise((done) => execFile(process.execPath, ['child.js', how], (error, out) => {
  console.log(how, error.code, out.trim().split('\\n')); done();
}));
run('fresh').then(() => run('waiting'));
`;

const THROWING = `const { port1, port2 } = new (require('node:worker_threads').MessageChannel)();
process.on('uncaughtExceptionMonitor', (e, origin) => console.log(e.message, origin));
process.on('exit', (code) => console.log('exit', code));
port2.on('message', (value) => {
  console.log('first', value);
  process.nextTick(() => console.log('tick', value));
  throw new Error('sync ' + value);
});
port2.on('message', async (value) => { console.log('second', value); throw new Error('async ' + value); });
port2.onmessage = ({ data }) => { console.log('third', data); if (data === 2) port2.close(); };
port1.postMessage(1);
port1.postMessage(2);
`;

export const receiveMessagePrograms: readonly NodeFileProgram[] = [
  {
    name: 'worker-threads-receive-message-on-port',
    files: {
      'main.js': MAIN,
      'w.cjs': THREAD,
      'sum.mjs': 'export const sum = (a, b) => a + b;\n',
    },
    argv: ['main.js'],
  },
  {
    // What the synchronous read refuses by name (Node reads them); events still bring them.
    name: 'worker-threads-receive-message-refusals',
    files: { 'main.js': REFUSED_MAIN, 'w.cjs': REFUSED_THREAD },
    argv: ['main.js'],
  },
  {
    name: 'worker-threads-port-close',
    files: { 'main.js': PORT_CLOSE },
    argv: ['main.js'],
  },
  {
    // Only `ref()` or a `'message'` listener holds the loop for the other end: Node ends first. rifty's
    // ending loop still gives what is queued its turn (compat process.md, `Immediate#unref`).
    name: 'worker-threads-port-close-unheld',
    files: {
      'main.js': `const { port1, port2 } = new (require('node:worker_threads').MessageChannel)();
port1.on('close', () => console.log('closed'));
port2.on('close', () => console.log('its peer'));
port1.close();
`,
    },
    argv: ['main.js'],
    nodeStdout: 'closed\n',
  },
  {
    name: 'worker-threads-port-listener-holds',
    files: { 'main.js': PORT_LISTENER_HOLDS },
    argv: ['main.js'],
  },
  {
    name: 'worker-threads-port-close-loop',
    files: { 'main.js': PORT_CLOSE_LOOP },
    argv: ['main.js'],
  },
  {
    name: 'worker-threads-port-close-phase',
    files: { 'main.js': PORT_CLOSE_PHASE },
    argv: ['main.js'],
  },
  {
    name: 'worker-threads-port-listeners',
    files: { 'main.js': LISTENERS_MAIN, 'w.cjs': LISTENERS_THREAD },
    argv: ['main.js'],
  },
  {
    name: 'worker-threads-port-turns',
    files: { 'main.js': TURNS_MAIN, 'w.cjs': TURNS_THREAD },
    argv: ['main.js'],
  },
  {
    name: 'worker-threads-port-fatal-listener',
    files: { 'main.js': FATAL_MAIN, 'child.js': FATAL_CHILD },
    argv: ['main.js'],
  },
  {
    name: 'worker-threads-port-listener-errors',
    files: { 'main.js': `process.on('uncaughtException', () => {});\n${THROWING}` },
    argv: ['main.js'],
  },
  {
    name: 'worker-threads-port-listener-errors-unheard',
    files: { 'main.js': THROWING },
    argv: ['main.js'],
  },
  {
    // Node calls an object's method from an `async` function: a promise job before its error.
    name: 'worker-threads-port-listener-object',
    files: {
      'main.js': `const { port1, port2 } = new MessageChannel();
port2.addEventListener('message', { handleEvent() { console.log('object'); throw new Error('object'); } });
port2.addEventListener('message', () => {
  port2.close();
  queueMicrotask(() => process.on('uncaughtException', (e) => console.log('caught', e.message)));
  throw new Error('function');
});
process.once('uncaughtException', (e) => console.log('first', e.message));
port2.start();
port1.postMessage(1);
`,
    },
    argv: ['main.js'],
  },
  {
    // The error is answered before what its listener queued.
    name: 'worker-threads-port-listener-ends',
    files: {
      'main.js': `const { port1, port2 } = new (require('node:worker_threads').MessageChannel)();
port2.on('message', () => {
  port2.close();
  queueMicrotask(() => process.on('uncaughtException', () => console.log('late')));
  throw new Error('listener');
});
port1.postMessage(1);
`,
    },
    argv: ['main.js'],
  },
  {
    // `on`/`once`/`off`: the value, not the event; a port whose last listener left holds its messages.
    name: 'message-port-events',
    files: { 'main.js': EVENTS },
    argv: ['main.js'],
  },
];
