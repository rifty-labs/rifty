import type { NodeFileProgram } from './node-file-programs.ts';

/**
 * `receiveMessageOnPort` of a message that holds ports and shared memory, read by a thread that sleeps in
 * `Atomics.wait`: piscina's loop, as `ng build` runs it (ADR-0653).
 */
const main = (
  send: string,
): string => `const { Worker, MessageChannel } = require('node:worker_threads');
const worker = new Worker('./thread.cjs');
const { port1: tasks, port2: port } = new MessageChannel();
const cell = new Int32Array(new SharedArrayBuffer(4));
worker.postMessage({ port, cell }, [port]);
worker.on('error', (e) => console.log('thread', e.name, e.message));
worker.on('exit', (code) => { ends.push('exit ' + code); tasks.close(); });
const wake = () => { Atomics.add(cell, 0, 1); Atomics.notify(cell, 0); };
// The thread's lines first; what ended when differs from run to run.
const said = [], ends = [];
const log = (...line) => said.push(line);
process.on('exit', () => { for (const line of said) console.log(...line); console.log(ends.sort().join()); });
${send}`;
/** \`run\` has the message as soon as the sleeping thread read it. */
const thread = (
  run: string,
): string => `const { parentPort, receiveMessageOnPort, MessagePort } = require('node:worker_threads');
const lines = [];
const log = (...line) => lines.push(line.map(String).join(' '));
const attempt = (name, f) => { try { log(name, f()); } catch (e) { log(name, e.name, e.message.split('\\n')[0]); } };
const turn = () => new Promise((done) => setTimeout(done, 20));
const end = () => { console.log(lines.join('\\n')); parentPort.close(); };
parentPort.once('message', async ({ port, cell }) => {
  Atomics.wait(cell, 0, 0);
  const { message } = receiveMessageOnPort(port);
  ${run}
});
`;
const row = (name: string, send: string, run: string): NodeFileProgram => ({
  name: `worker-threads-late-${name}`,
  files: { 'main.js': main(send), 'thread.cjs': thread(run) },
  argv: ['main.js'],
});

export const latePortPrograms: readonly NodeFileProgram[] = [
  // Angular's `initialize`: one port to talk by events, one with shared memory to talk synchronously.
  row(
    'ports',
    `const style = new MessageChannel(), web = new MessageChannel();
const signal = new Int32Array(new SharedArrayBuffer(4));
style.port1.on('message', (m) => { log('style', m); if (m === 'third') style.port1.postMessage('answer'); });
web.port1.on('message', (m) => { web.port1.postMessage({ code: m + '!' }); Atomics.store(signal, 0, 1); Atomics.notify(signal, 0); });
style.port1.on('close', () => ends.push('style closed'));
web.port1.on('close', () => ends.push('web closed'));
tasks.postMessage({ name: 'initialize', request: { list: [1, style.port2], style: style.port2, web: web.port2, signal } }, [style.port2, web.port2]);
wake();
`,
    `const { request } = message;
  const { style, web } = request;
  log(style instanceof MessagePort, style === request.list[1], Object.keys(request), style.on('message', (m) => {
    log('thread heard', m);
    style.close();
    port.close();
    end();
  }) === style);
  style.postMessage('first');
  style.postMessage({ toString() { return ''; } }.toString() + 'second');
  await turn();
  style.postMessage('third');
  log('signal', request.signal instanceof Int32Array, request.signal.length);
  for (const file of ['a', 'b']) {
    Atomics.store(request.signal, 0, 0);
    web.postMessage(file);
    Atomics.wait(request.signal, 0, 0);
    log('sync', receiveMessageOnPort(web).message.code);
  }
  web.close();`,
  ),
  // Declared: shared memory is there with the thread's next turn.
  row(
    'memory',
    `const cells = new Int32Array(new SharedArrayBuffer(8), 4, 1);
cells[0] = 7;
tasks.postMessage({ cells, twice: [cells], plain: new Uint8Array([1, 2]) });
wake();
`,
    `attempt('at once', () => message.cells[0]);
  attempt('keys', () => Object.keys(message));
  attempt('plain', () => message.plain);
  await turn();
  attempt('later', () => message.cells[0]);
  attempt('one memory', () => message.cells === message.twice[0] && message.cells.byteOffset);
  attempt('a member', () => JSON.stringify(Object.getOwnPropertyDescriptor(message, 'cells')));
  port.close();
  end();`,
  ),
  // Declared: what is posted before the port is there goes with the next turn, so nobody may sleep on it.
  row(
    'wait',
    `const { port1, port2 } = new MessageChannel();
const signal = new Int32Array(new SharedArrayBuffer(4));
port1.on('message', (m) => { log('main heard', m); });
tasks.postMessage({ port: port2 }, [port2]);
wake();
`,
    `const own = new Int32Array(new SharedArrayBuffer(4));
  attempt('no listener', () => message.port.on('message', 42) === message.port);
  message.port.postMessage('question');
  attempt('a while', () => Atomics.wait(own, 0, 0, 5));
  attempt('for ever', () => Atomics.wait(own, 0, 1));
  attempt('a file', () => require('fs').readFileSync(__filename, 'utf8').length > 0);
  attempt('sleep', () => typeof require('child_process').execSync('true'));
  await turn();
  attempt('for ever, later', () => Atomics.wait(own, 0, 1));
  message.port.close();
  port.close();
  end();`,
  ),
  // A program that keeps or wraps `Atomics.wait` in between has a working one later.
  row(
    'wrapped-wait',
    `const first = new MessageChannel(), second = new MessageChannel();
first.port1.on('message', (m) => {
  log('main heard', m);
  if (m === 'now') { tasks.postMessage({ port: second.port2 }, [second.port2]); wake(); }
});
second.port1.on('message', (m) => log('main heard', m));
tasks.postMessage({ port: first.port2 }, [first.port2]);
wake();
`,
    `const own = new Int32Array(new SharedArrayBuffer(4));
  message.port.postMessage('one');
  const kept = Atomics.wait;
  let calls = 0;
  const mine = (...args) => { calls += 1; return kept(...args); };
  Atomics.wait = mine;
  log('a while', Atomics.wait(own, 0, 0, 5));
  await turn();
  log('for ever', kept(own, 0, 1), Atomics.wait(own, 0, 1), calls, Atomics.wait === mine);
  message.port.postMessage('now');
  Atomics.wait(cell, 0, 1);
  const next = receiveMessageOnPort(port).message.port;
  next.postMessage('two');
  log('a while', Atomics.wait(own, 0, 0, 5));
  await turn();
  log('for ever', Atomics.wait(own, 0, 1), calls, Atomics.wait === mine);
  message.port.close();
  next.close();
  port.close();
  end();`,
  ),
  row(
    'moves',
    `const a = new MessageChannel(), b = new MessageChannel();
a.port1.on('message', (m) => log('a', m));
b.port1.on('message', (m) => log('b', m));
tasks.postMessage({ a: a.port2, b: b.port2 }, [a.port2, b.port2]);
tasks.postMessage('next');
wake();
`,
    `port.close();
  const { a, b } = message;
  a.ref();
  a.unref();
  a.onmessage = null;
  log(a.onmessage, a.start(), a.addEventListener('message', () => {}));
  a.postMessage(new Map([[1, new Uint8Array([1])]]));
  attempt('not cloneable', () => a.postMessage(() => {}));
  await turn();
  a.postMessage('after');
  attempt('moved on', () => { const { port1 } = new MessageChannel(); port1.postMessage(b, [b]); });
  a.close();
  end();`,
  ),
  // Declared: an exit would lose what is not sent yet.
  row(
    'exit',
    `const { port1, port2 } = new MessageChannel();
port1.on('message', (m) => log('main got', m));
tasks.postMessage({ port: port2 }, [port2]);
wake();
`,
    `process.on('exit', (code) => console.log('ends', code));
  message.port.postMessage('result');
  attempt('at once', () => process.exit(0));
  await turn();
  console.log(lines.join('\\n'));
  process.exit(0);`,
  ),
  // The carrier closes with the message unread: its port ends, and lets the program end.
  {
    name: 'worker-threads-late-carrier-closed',
    files: {
      'main.js': `const { Worker, MessageChannel } = require('node:worker_threads');
const worker = new Worker('./thread.cjs');
const { port1, port2 } = new MessageChannel();
const unread = new MessageChannel(), after = new MessageChannel();
const closed = [];
unread.port1.on('message', () => {});
unread.port1.on('close', () => closed.push('unread'));
after.port1.on('message', () => {});
worker.on('message', (m) => {
  if (m === 'closed') port1.postMessage({ x: after.port2 }, [after.port2]);
  worker.unref();
});
worker.postMessage(port2, [port2]);
port1.postMessage({ x: unread.port2 }, [unread.port2]);
process.on('exit', (code) => console.log('main ends', code, closed.sort().join()));
`,
      'thread.cjs': `const { parentPort } = require('node:worker_threads');
parentPort.on('message', (port) => setTimeout(() => { port.close(); parentPort.postMessage('closed'); }, 50));
`,
    },
    argv: ['main.js'],
  },
  // A port outlives its carrier once a program has it, wherever it went since. The thread is busy when it comes.
  {
    name: 'worker-threads-late-carrier-gone',
    files: {
      'main.js': `const { Worker, MessageChannel } = require('node:worker_threads');
const run = (fate, closes) => new Promise((done) => {
  const worker = new Worker('./thread.cjs', { workerData: { fate, closes } });
  const carrier = new MessageChannel(), x = new MessageChannel(), got = [];
  const cell = new Int32Array(new SharedArrayBuffer(4));
  x.port1.on('message', (m) => {
    got.push(m);
    if (!/echo|still/.test(m)) return;
    x.port1.close();
    carrier.port1.close();
    done([fate, closes, ...got].join(' '));
  });
  worker.once('message', () => {
    carrier.port1.postMessage({ x: x.port2 }, [x.port2]);
    if (closes === 'main') carrier.port1.close();
    x.port1.postMessage('ping');
    Atomics.store(cell, 0, 1);
    Atomics.notify(cell, 0);
  });
  worker.postMessage({ port: carrier.port2, cell }, [carrier.port2]);
});
const all = ['keep', 'forward', 'failed'].flatMap((fate) => ['main', 'thread'].map((closes) => run(fate, closes)));
Promise.all(all).then((lines) => console.log(lines.join('\\n')));
`,
      'thread.cjs': `const { parentPort, workerData: { fate, closes }, Worker } = require('node:worker_threads');
parentPort.once('message', ({ port, cell }) => {
  port.once('message', ({ x }) => {
    if (fate === 'forward') new Worker('./nested.cjs').postMessage({ x }, [x]);
    else if (fate === 'keep') require('./echo.cjs')(x);
    else {
      try { port.postMessage({ x, f() {} }, [x]); } catch (e) { x.postMessage(e.name); }
      x.postMessage('still');
      x.close();
    }
    if (closes === 'thread') port.close();
  });
  parentPort.postMessage('have');
  Atomics.wait(cell, 0, 0);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
});
`,
      'nested.cjs': `require('node:worker_threads').parentPort.once('message', ({ x }) => require('./echo.cjs')(x));
`,
      'echo.cjs': `module.exports = (x) => {
  x.on('message', (m) => { x.postMessage('echo ' + m); x.close(); });
  x.postMessage('hello');
};
`,
    },
    argv: ['main.js'],
  },
  // A linked port one thread hands on to another: its messages stay the program's.
  {
    name: 'worker-threads-late-third-thread',
    files: {
      'main.js': `const { Worker, MessageChannel } = require('node:worker_threads');
const a = new Worker('./thread.cjs'), b = new Worker('./thread.cjs');
const between = new MessageChannel(), c = new MessageChannel(), reply = new MessageChannel();
b.postMessage({ to: between.port2 }, [between.port2]);
a.postMessage({ on: c.port2, by: between.port1 }, [c.port2, between.port1]);
c.port1.postMessage({ shared: new Int32Array(new SharedArrayBuffer(8)) });
c.port1.postMessage({ reply: reply.port2 }, [reply.port2]);
reply.port1.once('message', (m) => { console.log(m); a.terminate(); b.terminate(); c.port1.close(); });
`,
      'thread.cjs': `const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ on, by, to }) => {
  if (on) return by.postMessage(on, [on]);
  const keys = [];
  to.once('message', (port) => port.on('message', (m) => {
    keys.push(...Object.keys(m));
    m.reply?.postMessage(keys.join());
  }));
});
`,
    },
    argv: ['main.js'],
  },
  // Each event is told from the next one's: only the second brings memory.
  row(
    'after-plain',
    `const { port2 } = new MessageChannel();
tasks.postMessage('plain', [port2]);
tasks.postMessage({ cells: new Int32Array(new SharedArrayBuffer(8)) });
wake();
`,
    `const next = receiveMessageOnPort(port).message;
  await turn();
  log(message, next.cells.length);
  port.close();
  end();`,
  ),
  // Declared: what a message waits for comes by its own port, so that one stays, open.
  row(
    'carrier',
    `const a = new MessageChannel(), b = new MessageChannel(), second = new MessageChannel();
a.port1.on('message', (m) => log('a', m));
tasks.postMessage({ a: a.port2 }, [a.port2]);
worker.postMessage({ second: second.port2 }, [second.port2]);
second.port1.postMessage({ b: b.port2 }, [b.port2]);
wake();
`,
    `const other = new Promise((done) => parentPort.once('message', done));
  message.a.postMessage('kept');
  attempt('moves', () => parentPort.postMessage(port, [port]));
  const { second } = await other;
  second.close();
  attempt('read once closed', () => receiveMessageOnPort(second).message.b instanceof MessagePort);
  await turn();
  message.a.close();
  port.close();
  end();`,
  ),
  // The same message by an event: its ports tell their end, and answer a synchronous read.
  {
    name: 'worker-threads-late-event',
    files: {
      'main.js': main(`const { port1, port2 } = new MessageChannel();
const signal = new Int32Array(new SharedArrayBuffer(4));
port1.on('message', (m) => { port1.postMessage(m * 2); Atomics.store(signal, 0, 1); Atomics.notify(signal, 0); });
port1.on('close', () => ends.push('closed'));
const { port1: from, port2: other } = new MessageChannel();
tasks.postMessage({ port: port2, other, signal }, [port2, other]);
from.postMessage({ cells: new Int32Array(new SharedArrayBuffer(8)) });
`),
      'thread.cjs': `const { parentPort, receiveMessageOnPort } = require('node:worker_threads');
parentPort.once('message', ({ port }) => port.once('message', ({ port: inner, other, signal }) => {
  inner.postMessage(21);
  Atomics.wait(signal, 0, 0);
  console.log(receiveMessageOnPort(inner).message, receiveMessageOnPort(inner));
  inner.close();
  port.close();
  const moved = structuredClone(other, { transfer: [other] });
  moved.on('message', (m) => {
    console.log(Object.keys(m), m.cells.length);
    moved.close();
    parentPort.close();
  });
}));
`,
    },
    argv: ['main.js'],
  },
];
