import type { NodeFileProgram } from './node-file-programs.ts';

// A `MessagePort` pair whose ends live in different threads (ADR-0447): each end hears that the other
// closed or that its thread ended, after everything that was posted, and holds its loop until then.
// Node's order of a thread's `'exit'` and the `'close'` its end brings to its ports is a race: rows
// print them apart.

const THREAD = `const { parentPort, workerData } = require('node:worker_threads');
const acts = {
  quit(port) { port.postMessage('x'); process.exit(3); },
  crash(port) { port.postMessage('x'); throw new Error('boom'); },
  end(port) { port.postMessage('x'); },
  close(port) { port.postMessage('x'); port.on('close', () => port.hasRef()); port.close(); parentPort.once('message', () => {}); },
  closeFirst(port) { port.close(); port.postMessage('never'); parentPort.once('message', () => {}); },
  hold(port) { port.on('message', () => {}); parentPort.postMessage('up'); },
  echo(port) { port.on('message', (m) => port.postMessage('echo ' + m)); port.on('close', () => parentPort.postMessage('heard')); },
  many(port, cell) { for (let i = 0; i < 2000; i++) port.postMessage(i); Atomics.store(cell, 0, 1); Atomics.notify(cell, 0); },
  manyAndQuit(port) { for (let i = 0; i < 2000; i++) port.postMessage(i); process.exit(); },
  spin(port) { for (let i = 0; ; i++) port.postMessage(i); },
  hang() { for (;;); },
  tell(port, cell) {
    port.on('message', () => cell[1]++);
    port.on('close', () => { Atomics.store(cell, 0, 1); Atomics.notify(cell, 0); });
    parentPort.postMessage('up');
  },
  back(port, cell) { parentPort.postMessage({ port }, [port]); Atomics.store(cell, 0, 1); Atomics.notify(cell, 0); for (;;); },
};
const run = ({ port, act, cell }) => { if (act === 'many') setTimeout(() => {}, 1e6); acts[act](port, cell); };
if (workerData) run(workerData); else parentPort.once('message', run);
`;

const COMMON = `const { MessageChannel, Worker } = require('node:worker_threads');
const turn = (ms = 40) => new Promise((done) => setTimeout(done, ms));
const once = (target, event) => new Promise((done) => target.once(event, done));
const closing = (port) => Promise.race([once(port, 'close').then(() => 'close'), new Promise((done) => setTimeout(done, 5000, 'silence').unref())]);
const start = (by, act, cell) => {
  const { port1, port2 } = new MessageChannel();
  const load = { port: port2, act, cell };
  const worker = by === 'post' ? new Worker('./thread.cjs') : new Worker('./thread.cjs', { workerData: load, transferList: [port2] });
  if (by === 'post') worker.postMessage(load, [port2]);
  return { port: port1, worker };
};
`;

/** Threads that end without taking the port they started with. */
const UNREAD = {
  'empty.cjs': '\n',
  'exit.cjs': 'process.exit(0);\n',
  'throws.cjs': "throw new Error('at its start');\n",
};

const row = (name: string, main: string, files: Record<string, string> = {}): NodeFileProgram => ({
  name: `worker-threads-port-between-${name}`,
  files: { 'main.cjs': `${COMMON}${main}`, 'thread.cjs': THREAD, ...files },
  argv: ['main.cjs'],
});

export const portBetweenThreadsPrograms: readonly NodeFileProgram[] = [
  row(
    'ends',
    `(async () => {
  for (const by of ['post', 'workerData']) for (const act of ['quit', 'end', 'close', 'closeFirst', 'crash', 'hold']) {
    const { port, worker } = start(by, act);
    const seen = [], ends = [];
    const apart = !act.startsWith('close');
    port.on('message', (m) => seen.push(m));
    port.on('close', () => (apart ? seen : ends).push('close'));
    worker.on('error', (e) => ends.push(e.message));
    worker.on('exit', (code) => ends.push('exit ' + code));
    // The thread that closed its port lives until this end heard of it.
    const closed = apart ? once(port, 'close') : closing(port).then((how) => { if (how !== 'close') ends.push(how); worker.postMessage('heard'); });
    const both = Promise.all([closed, once(worker, 'exit')]);
    if (act === 'hold') { await once(worker, 'message'); console.log('terminated', await worker.terminate()); }
    await both;
    console.log(by, act, seen, ends, port.hasRef());
    port.ref();
    console.log(port.hasRef());
  }
})();
`,
  ),
  row(
    'counts',
    `(async () => {
  for (const by of ['post', 'workerData']) {
    const cell = new Int32Array(new SharedArrayBuffer(4));
    for (const act of ['many', 'manyAndQuit']) {
      const { port, worker } = start(by, act, cell);
      let next = 0, inOrder = true, closed = false;
      port.on('message', (m) => { inOrder &&= m === next++ && !closed; });
      port.on('close', () => { closed = true; });
      if (act === 'many') { Atomics.wait(cell, 0, 0); cell[0] = 0; worker.terminate(); }
      await once(port, 'close');
      await turn();
      console.log(by, act, next, inOrder);
    }
    const { port, worker } = start(by, 'spin');
    let next = 0, inOrder = true, late = 0, closed = false;
    port.on('message', (m) => { inOrder &&= m === next++; if (closed) late++; if (next === 100) worker.terminate(); });
    port.on('close', () => { closed = true; });
    await once(port, 'close');
    await turn(100);
    console.log(by, 'spin', next >= 100, inOrder, late);
  }
})();
`,
  ),
  row(
    'hung',
    `const { port, worker } = start('post', 'hang');
worker.unref();
port.on('message', () => {});
port.on('close', () => console.log('close', port.hasRef()));
// Nothing but the port holds the process: its thread never ends by itself.
setTimeout(() => {
  console.log('held', port.hasRef());
  worker.unref();
  worker.terminate().then((code) => console.log('terminated', code));
}, 400).unref();
process.on('exit', () => console.log('exit'));
`,
  ),
  row(
    'here-closes',
    `(async () => {
  for (const by of ['post', 'workerData']) {
    const { port, worker } = start(by, 'echo');
    port.postMessage(1);
    console.log(await once(port, 'message'));
    port.postMessage('last');
    const ends = Promise.all([once(port, 'close'), once(worker, 'message'), once(worker, 'exit')]);
    port.close();
    console.log((await ends).slice(1));
  }
  // A ref'd end without a listener, its thread not counted.
  const { port, worker } = start('post', 'quit');
  worker.unref();
  port.ref();
  port.on('close', () => console.log('never: its message was not taken'));
  setTimeout(() => { console.log('ref holds', port.hasRef()); port.unref(); }, 300).unref();
})();
`,
  ),
  row(
    'moves',
    `(async () => {
  const hold = (worker) => once(worker, 'message').then(() => worker.terminate());
  // The object a port moved from, until its 'close'.
  for (const by of ['thread', 'clone']) {
    const { port1, port2 } = new MessageChannel();
    const load = { port: port2, act: 'hold' };
    const worker = by === 'thread' && new Worker('./thread.cjs', { workerData: load, transferList: [port2] });
    if (!worker) structuredClone(port2, { transfer: [port2] });
    port2.ref();
    console.log(by, port2.hasRef());
    await once(port2, 'close');
    port2.ref();
    console.log(port2.hasRef());
    if (worker) await hold(worker);
  }
  // A getter of what one thread starts with moves its port to another.
  {
    const { port1, port2 } = new MessageChannel();
    const other = new Worker('./thread.cjs');
    const workerData = { get act() { other.postMessage({ port: port2, act: 'end' }, [port2]); return 'end'; }, port: port2 };
    try { new Worker('./thread.cjs', { workerData, transferList: [port2] }); } catch (e) { console.log(e.name); }
    port1.on('message', (m) => console.log(m));
    await once(port1, 'close');
  }
  // One whose getter's own move is refused goes on.
  {
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker('./thread.cjs');
    const value = { port: port2, get act() {
      try { worker.postMessage({ port: port2, f() {} }, [port2]); } catch (e) { console.log('inner', e.name); }
      return 'end';
    } };
    worker.postMessage(value, [port2]);
    port1.on('message', (m) => console.log(m));
    console.log(await closing(port1));
  }
  // Two threads tell each other while the one that made them is blocked; the other one may end
  // before it took its port: an empty program, process.exit(), a throw.
  for (const act of ['end', 'quit', 'crash', 'close', 'empty', 'exit', 'throws']) {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(8));
    const listens = new Worker('./thread.cjs', { workerData: { port: port1, act: 'tell', cell }, transferList: [port1] });
    await once(listens, 'message');
    const file = ['empty', 'exit', 'throws'].includes(act) ? \`./\${act}.cjs\` : './thread.cjs';
    const ends = new Worker(file, { workerData: { port: port2, act }, transferList: [port2] });
    ends.on('error', () => {});
    console.log(act, Atomics.wait(cell, 0, 0, 20000), cell[1]);
    ends.postMessage('heard');
    await once(ends, 'exit');
  }
  // On its way back when its thread is terminated; then to one more thread, and back again.
  {
    const { port1, port2 } = new MessageChannel();
    let port = port2;
    for (const act of ['back', 'back', 'back']) {
      const cell = new Int32Array(new SharedArrayBuffer(4));
      const worker = new Worker('./thread.cjs', { workerData: { port, act, cell }, transferList: [port] });
      Atomics.wait(cell, 0, 0, 20000);
      const exit = once(worker, 'exit');
      worker.terminate();
      ({ port } = await once(worker, 'message'));
      await exit;
    }
    port1.on('message', (m) => { console.log(m); port1.close(); });
    port.on('close', () => console.log('closed'));
    port.ref();
    port.postMessage('alive');
  }
})();
`,
    UNREAD,
  ),
  row(
    'unread',
    `const { setEnvironmentData } = require('node:worker_threads');
(async () => {
  // Taken late: what came, then the close of its other end, here or in a thread that ended or closed it.
  for (const peer of ['here', 'end', 'close']) {
    const { port1, port2 } = new MessageChannel();
    const late = new Worker('./late.cjs', { workerData: { port: port2 }, transferList: [port2] });
    if (peer === 'here') { port1.postMessage('hi'); port1.close(); }
    else new Worker('./gives.cjs', { workerData: { port: port1, act: peer }, transferList: [port1] });
    const [seen] = await Promise.all([once(late, 'message'), once(late, 'exit')]);
    console.log('late', peer, seen);
  }
  // Its thread ends, the port taken or not: Node's 'close' and 'exit' race, printed apart.
  for (const file of ['empty.cjs', 'reads.cjs']) {
    const { port1, port2 } = new MessageChannel();
    const seen = [];
    port1.on('message', (m) => seen.push(m));
    port1.on('close', () => seen.push('close'));
    port1.postMessage('never read');
    const worker = new Worker('./' + file, { workerData: { port: port2 }, transferList: [port2] });
    const [, code] = await Promise.all([once(port1, 'close'), once(worker, 'exit')]);
    console.log('ends', file, seen, code, port1.hasRef());
  }
  // Its only way to the port: the environment data it started with.
  {
    const { port1, port2 } = new MessageChannel();
    setEnvironmentData('port', port2);
    const worker = new Worker('./environment.cjs', { transferList: [port2] });
    setEnvironmentData('port', undefined);
    const got = [];
    port1.on('message', (m) => { got.push(m); port1.close(); });
    const told = new Promise((done) => { worker.once('message', done); worker.once('error', (e) => done(e.name)); });
    const [closed, code] = await Promise.all([told, once(worker, 'exit')]);
    console.log('environment', got, closed, code);
  }
  // Heard only for 'messageerror': its messages wait, its thread ends.
  {
    const { port1, port2 } = new MessageChannel();
    const seen = [];
    port1.on('close', () => seen.push('close'));
    const worker = new Worker('./errors.cjs', { workerData: { port: port2 }, transferList: [port2] });
    port1.postMessage('one');
    const [, code] = await Promise.all([once(port1, 'close'), once(worker, 'exit')]);
    console.log('messageerror', seen, code);
  }
  // Through the creator to a third thread, after the second ended; the third takes it late, or never.
  for (const last of ['slow.cjs', 'empty.cjs']) {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(8));
    const listens = new Worker('./thread.cjs', { workerData: { port: port1, act: 'tell', cell }, transferList: [port1] });
    await once(listens, 'message');
    const forwards = new Worker('./forward.cjs', { workerData: { port: port2 }, transferList: [port2] });
    const [{ port }] = await Promise.all([once(forwards, 'message'), once(forwards, 'exit')]);
    const third = new Worker('./' + last, { workerData: { port }, transferList: [port] });
    console.log('third', last, Atomics.wait(cell, 0, 0, 20000), cell[1]);
    await once(third, 'exit');
    await listens.terminate();
  }
})();
`,
    {
      'empty.cjs': '\n',
      'reads.cjs': "require('node:worker_threads').workerData;\n",
      'late.cjs': `const { parentPort } = require('node:worker_threads');
setTimeout(() => {
  const { port } = require('node:worker_threads').workerData;
  const seen = [];
  port.on('message', (m) => seen.push(m));
  port.on('close', () => { seen.push('close'); parentPort.postMessage(seen); });
}, 200);
`,
      'gives.cjs': `const { workerData: { port, act } } = require('node:worker_threads');
port.postMessage('from the peer');
if (act === 'close') port.close();
`,
      'environment.cjs': `const port = require('node:worker_threads').getEnvironmentData('port');
port.on('close', () => require('node:worker_threads').parentPort.postMessage('closed'));
port.ref();
port.postMessage(port.hasRef());
`,
      'errors.cjs': `const { workerData: { port } } = require('node:worker_threads');
port.on('messageerror', () => console.log('never'));
`,
      'slow.cjs': `setTimeout(() => require('node:worker_threads').workerData.port.postMessage('from the third'), 200);\n`,
      'forward.cjs': `const { parentPort, workerData: { port } } = require('node:worker_threads');
port.postMessage('before');
parentPort.postMessage({ port }, [port]);
`,
    },
  ),
  // The other end closed before the thread started, and nothing was posted: Node closes the port on the
  // loop's second turn, behind two rounds of immediates, and who listens later hears nothing.
  row(
    'closed-first',
    `const turns = ['taken in an immediate', 'in the second', 'after an await and an immediate', 'after 200 ms'];
const all = [...turns, 'in the third', 'heard in an immediate', 'heard in the second', 'heard in the third', 'passed on in an immediate', 'among immediates'];
(async () => {
  for (const peer of ['here', 'thread']) for (const how of peer === 'here' ? all : turns) {
    const { port1, port2 } = new MessageChannel();
    const cell = new Int32Array(new SharedArrayBuffer(8));
    const other = peer === 'here' ? null : new Worker('./closes.cjs', { workerData: { port: port1, cell }, transferList: [port1] });
    if (other) {
      await once(other, 'message');
      // In one turn: the creator itself has not heard of the close when it passes the port on.
      Atomics.store(cell, 0, 1);
      console.log(Atomics.wait(cell, 1, 0, 20000) === 'timed-out');
    }
    const worker = new Worker('./first.cjs', { workerData: { port: port2 }, transferList: [port2], env: { HOW: how } });
    if (!other) port1.close();
    const seen = [];
    worker.on('message', (m) => seen.push(m));
    console.log(peer, how, seen, await once(worker, 'exit'));
  }
})();
`,
    {
      'first.cjs': `const wt = require('node:worker_threads');
const how = process.env.HOW;
const say = (m) => wt.parentPort.postMessage(m);
const take = () => wt.workerData.port;
const told = (port) => port.on('close', () => say('close'));
/** Its 'message' listener holds the thread. */
const hear = (port) => told(port).on('message', say);
const after = (n, run) => (n === 0 ? run() : setImmediate(() => after(n - 1, run)));
const ways = {
  'taken in an immediate': () => after(1, () => hear(take())),
  'in the second': () => after(2, () => hear(take())),
  'in the third': () => after(3, () => hear(take())),
  'after an await and an immediate': async () => {
    await null;
    await new Promise((done) => setImmediate(done));
    hear(take());
  },
  'after 200 ms': () => setTimeout(() => hear(take()), 200),
  'heard in an immediate': () => { const port = take(); after(1, () => hear(port)); },
  'heard in the second': () => { const port = take(); after(2, () => hear(port)); },
  'heard in the third': () => { const port = take(); after(3, () => hear(port)); },
  'passed on in an immediate': () => after(1, () => {
    const port = take();
    new wt.Worker('./hears.cjs', { workerData: { port }, transferList: [port] }).on('message', say);
  }),
  'among immediates': () => {
    told(take()).ref();
    for (const n of [1, 2, 3]) after(n, () => say(n));
  },
};
ways[how]();
`,
      'closes.cjs': `const { parentPort, workerData: { port, cell } } = require('node:worker_threads');
port.on('close', () => { Atomics.store(cell, 1, 1); Atomics.notify(cell, 1); });
const asked = setInterval(() => {
  if (Atomics.load(cell, 0) === 0) return;
  clearInterval(asked);
  port.close();
}, 5);
parentPort.postMessage('up');
`,
      'hears.cjs': `const { parentPort, workerData: { port } } = require('node:worker_threads');
port.on('message', () => {}).on('close', () => parentPort.postMessage('close'));
`,
    },
  ),
  row(
    'dying',
    `(async () => {
  setInterval(() => {}, 1000); // Node's ends with the thread, else, before the last 'close'
  // Ports sent all the while a thread ends: Node closes every one it did not take.
  for (const end of ['process.exit(1)', 'throw new Error(1)', 'terminate']) {
    const worker = new Worker("require('node:worker_threads').parentPort.on('message', ({ n, port }) => { if (n === 5) { " + (end === 'terminate' ? '' : end) + " } port.postMessage(n); port.close(); })", { eval: true });
    worker.on('error', () => {});
    const closes = [];
    let over = false;
    worker.on('exit', () => { over = true; });
    for (let n = 0; !over; n++) {
      const { port1, port2 } = new MessageChannel();
      port1.on('message', () => {});
      if (n === 5 && end === 'terminate') worker.terminate();
      worker.postMessage({ n, port: port2 }, [port2]);
      closes.push(closing(port1));
      await new Promise((done) => setImmediate(done));
    }
    console.log(end, new Set(await Promise.all(closes)));
  }
  // And one sent from the 'close' of another, whose thread has ended by then. In Node 'exit' may come
  // before that 'close', and a Worker sends nothing after it: then once more.
  for (const end of ['process.exit()', 'terminate']) for (let sent = false; !sent; ) {
    const worker = new Worker("require('node:worker_threads').parentPort.on('message', ({ port }) => { port.postMessage('up'); " + (end === 'terminate' ? '' : 'setTimeout(() => ' + end + ', 50);') + " })", { eval: true });
    let over = false;
    const exit = once(worker, 'exit').then(() => { over = true; });
    const send = () => {
      const { port1, port2 } = new MessageChannel();
      worker.postMessage({ port: port2 }, [port2]);
      return port1;
    };
    const first = send();
    await once(first, 'message');
    const closed = closing(first).then(() => { sent = !over; return sent && closing(send()); });
    if (end === 'terminate') worker.terminate();
    const how = await closed;
    if (sent) console.log(end, ['the next one', how]);
    await exit;
  }
  process.exit(); // a port that never closed would hold it
})();
`,
  ),
  row(
    'closed-already',
    `const { receiveMessageOnPort } = require('node:worker_threads');
(async () => {
  // Read between turns of the loop, down to the last message.
  {
    const { port1, port2 } = new MessageChannel();
    new Worker("const { workerData: port } = require('node:worker_threads'); port.postMessage(1); port.postMessage(2);",
      { eval: true, workerData: port2, transferList: [port2] });
    const got = [];
    port1.on('close', () => got.push('close'));
    port1.ref();
    for (let i = 0; i < 100 && got.at(-1) !== 'close'; i++) {
      const read = receiveMessageOnPort(port1);
      if (read) got.push(read.message);
      await turn(30);
    }
    console.log(got);
    port1.unref();
  }
  // Sent to a thread that closes, or has closed, its own port.
  const closes = new Worker("const { parentPort: p } = require('node:worker_threads'); p.ref(); p.postMessage('up'); setTimeout(() => p.close(), 200); setTimeout(() => {}, 1e6);", { eval: true });
  await once(closes, 'message');
  for (const wait of [0, 400]) {
    await turn(wait);
    const { port1, port2 } = new MessageChannel();
    closes.postMessage(port2, [port2]);
    port1.ref();
    console.log(wait, await closing(port1));
  }
  await closes.terminate();
  // Its other end closed before it moves; then the other way: it is closed itself.
  const { port1, port2 } = new MessageChannel();
  port1.postMessage('a');
  port1.close();
  await turn(100);
  const { worker } = start('post', 'echo');
  const other = new Worker('./thread.cjs', { workerData: { port: port2, act: 'echo' }, transferList: [port2] });
  console.log(await Promise.race([once(other, 'message'), turn(5000)]));
  await other.terminate();
  const pair = new MessageChannel();
  pair.port1.close();
  await once(pair.port2, 'close');
  try { worker.postMessage(pair.port2, [pair.port2]); console.log('sent'); } catch (e) { console.log(e.name, e.message); }
  await worker.terminate();
  process.exit();
})();
`,
  ),
  row(
    'two-threads',
    `(async () => {
  const ways = {
    workerData: (port, act) => new Worker('./peer.cjs', { workerData: { port, act }, transferList: [port] }),
    post(port, act) { const w = new Worker('./peer.cjs'); w.postMessage({ port, act }, [port]); return w; },
  };
  for (const one of ['workerData', 'post']) for (const other of ['workerData', 'post']) {
    const { port1, port2 } = new MessageChannel();
    port1.postMessage('before');
    const listens = ways[one](port1, 'listen');
    const says = ways[other](port2, 'say');
    console.log(one, other, await Promise.all([once(listens, 'message'), once(listens, 'exit'), once(says, 'exit')]));
  }
})();
`,
    {
      'peer.cjs': `const { parentPort, workerData } = require('node:worker_threads');
const run = ({ port, act }) => {
  const seen = [];
  port.on('message', (m) => { seen.push(m); if (act === 'say') { port.postMessage('one'); port.postMessage('two'); process.exit(4); } });
  if (act === 'listen') { port.postMessage('hi'); port.on('close', () => parentPort.postMessage(seen)); }
};
if (workerData) run(workerData); else parentPort.once('message', run);
`,
    },
  ),
  row(
    'made-there',
    `(async () => {
  for (const act of ['end', 'terminate', 'both', 'down', 'downKilled', 'back']) {
    const worker = new Worker('./made.cjs', { workerData: act });
    const { port, port2 } = await once(worker, 'message');
    const seen = [];
    port.on('message', (m) => { seen.push(m); if (act !== 'end' && act !== 'both') worker.terminate(); });
    port.on('close', () => seen.push('close'));
    if (port2) { port2.postMessage('from the other'); port2.close(); }
    port.postMessage('go');
    await once(port, 'close');
    console.log(act, seen);
    await worker.terminate();
  }
  // An end that comes back, its pair here.
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker('./made.cjs', { workerData: 'back' });
  await once(worker, 'message');
  worker.postMessage({ port: port2 }, [port2]);
  const { port } = await once(worker, 'message');
  await worker.terminate();
  await turn();
  const seen = [];
  port1.on('close', () => seen.push('one'));
  port.on('close', () => seen.push('two'));
  port1.on('message', (m) => { seen.push(m); port1.close(); });
  port.ref();
  port.postMessage('home');
  await once(port, 'close');
  console.log('back', seen);
})();
`,
    {
      'made.cjs': `const { MessageChannel, Worker, parentPort, workerData: act } = require('node:worker_threads');
const { port1, port2 } = new MessageChannel();
if (act === 'both') parentPort.postMessage({ port: port1, port2 }, [port1, port2]);
else parentPort.postMessage({ port: port1 }, [port1]);
if (act === 'end') port2.once('message', (m) => { port2.postMessage('got ' + m); port2.unref(); });
if (act === 'terminate' || act === 'back') port2.on('message', (m) => port2.postMessage('got ' + m));
if (act.startsWith('down')) {
  const below = new Worker("require('node:worker_threads').parentPort.once('message', (port) => port.on('message', (m) => { port.postMessage('below ' + m); }))", { eval: true });
  below.postMessage(port2, [port2]);
  if (act === 'down') port2.on('close', () => {});
}
if (act === 'back') parentPort.on('message', ({ port }) => parentPort.postMessage({ port }, [port]));
`,
    },
  ),
];
