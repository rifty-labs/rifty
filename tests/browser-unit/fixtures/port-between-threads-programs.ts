import type { NodeFileProgram } from './node-file-programs.ts';

// A `MessagePort` pair whose ends live in different threads (ADR-0447): each end hears that the other
// closed or that its thread ended, after everything that was posted, and holds its loop until then.
// Node's order of a crashed or terminated thread's `'exit'` and its ports' `'close'` is a race: those
// rows print them apart.

const THREAD = `const { parentPort, workerData } = require('node:worker_threads');
const acts = {
  quit(port) { port.postMessage('x'); process.exit(3); },
  crash(port) { port.postMessage('x'); throw new Error('boom'); },
  end(port) { port.postMessage('x'); },
  close(port) { port.postMessage('x'); port.on('close', () => port.hasRef()); port.close(); setTimeout(() => {}, 80); },
  closeFirst(port) { port.close(); port.postMessage('never'); setTimeout(() => {}, 40); },
  hold(port) { port.on('message', () => {}); parentPort.postMessage('up'); },
  echo(port) { port.on('message', (m) => port.postMessage('echo ' + m)); port.on('close', () => parentPort.postMessage('heard')); },
  many(port, cell) { for (let i = 0; i < 2000; i++) port.postMessage(i); Atomics.store(cell, 0, 1); Atomics.notify(cell, 0); },
  manyAndQuit(port) { for (let i = 0; i < 2000; i++) port.postMessage(i); process.exit(); },
  spin(port) { for (let i = 0; ; i++) port.postMessage(i); },
  hang() { for (;;); },
};
const run = ({ port, act, cell }) => { if (act === 'many') setTimeout(() => {}, 1e6); acts[act](port, cell); };
if (workerData) run(workerData); else parentPort.once('message', run);
`;

const COMMON = `const { MessageChannel, Worker } = require('node:worker_threads');
const turn = (ms = 40) => new Promise((done) => setTimeout(done, ms));
const once = (target, event) => new Promise((done) => target.once(event, done));
const start = (by, act, cell) => {
  const { port1, port2 } = new MessageChannel();
  const load = { port: port2, act, cell };
  const worker = by === 'post' ? new Worker('./thread.cjs') : new Worker('./thread.cjs', { workerData: load, transferList: [port2] });
  if (by === 'post') worker.postMessage(load, [port2]);
  return { port: port1, worker };
};
`;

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
    const apart = act === 'crash' || act === 'hold';
    port.on('message', (m) => seen.push(m));
    port.on('close', () => (apart ? seen : ends).push('close'));
    worker.on('error', (e) => ends.push(e.message));
    worker.on('exit', (code) => ends.push('exit ' + code));
    const both = Promise.all([once(port, 'close'), once(worker, 'exit')]);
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
