import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// The byte log beside a port of a thread (ADR-0653) is memory no program asked for: it holds what is
// unread, and goes with the port. The program watches the shared buffers its own thread makes.
test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

const PROGRAM = `const logs = [];
const Shared = globalThis.SharedArrayBuffer;
globalThis.SharedArrayBuffer = new Proxy(Shared, {
  construct(target, args, self) {
    const buffer = Reflect.construct(target, args, self);
    if (args[1]?.maxByteLength > 0) logs.push(new WeakRef(buffer));
    return buffer;
  },
});
const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const { once } = require('node:events');
const THREAD = \`const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ port, cell, waits, count, size, ahead }) => {
  if (waits) Atomics.wait(cell, 1, 0);
  const text = 'x'.repeat(size);
  let left = count;
  const post = () => { for (let i = 0; i < ahead && left > 0; i++, left--) port.postMessage(text); };
  port.on('message', post);
  post();
  Atomics.store(cell, 0, 1);
  Atomics.notify(cell, 0);
});\`;
const MB = 1 << 20;
const sizes = () => logs.map((log) => log.deref()?.byteLength ?? 0);
// \`deref\` keeps its buffer until the job ends: the collector gets a job of its own.
// It has no stack to scan there: \`gc()\` alone takes a stale word on it for a reference.
const collected = async () => {
  const left = () => logs.filter((log) => log.deref()).length;
  for (let i = 0; i < 50 && left() > 0; i++) {
    await new Promise((done) => setTimeout(done, 20));
    await globalThis.gc({ type: 'major', execution: 'async' });
    await new Promise((done) => setTimeout(done, 0));
  }
  return left();
};
const open = (worker, ask) => {
  const { port1, port2 } = new MessageChannel();
  const cell = new Int32Array(new Shared(8));
  worker.postMessage({ port: port2, cell, ...ask }, [port2]);
  return { port: port1, cell };
};
(async () => {
  let worker = new Worker(THREAD, { eval: true });
  // 10 000 messages of 50 KB to a listener, 50 on their way at a time.
  await (async () => {
    const { port } = open(worker, { count: 10_000, size: 50_000, ahead: 50 });
    let most = 0;
    let heard = 0;
    await new Promise((done) => port.on('message', () => {
      if (++heard % 50 === 0) { port.postMessage(null); most = Math.max(most, ...sizes()); }
      if (heard === 10_000) done();
    }));
    console.log(\`heard \${heard} logs \${logs.length} largest under 5 MB \${most < 5 * MB}\`);
    port.close();
  })();
  console.log(\`left after close \${await collected()}\`);

  // Unread: at most the ring, and only while the port lives.
  logs.length = 0;
  const unread = async () => {
    const { port, cell } = open(worker, { count: 1000, size: 50_000, ahead: 1000 });
    Atomics.wait(cell, 0, 0);
    if (receiveMessageOnPort(port).message.length !== 50_000) throw new Error('unread');
    const [largest] = sizes().sort((a, b) => b - a);
    port.close();
    await once(port, 'close');
    return largest > 40 * MB && largest <= 64 * MB + 28;
  };
  const full = [];
  for (let i = 0; i < 6; i++) full.push(await unread());
  console.log('unread', full.join(' '));
  console.log(\`left after closes \${await collected()}\`);

  // Closed here while the thread still posts: it writes no more bytes.
  logs.length = 0;
  {
    const { port, cell } = open(worker, { count: 1000, size: 50_000, ahead: 1000, waits: true });
    port.close();
    Atomics.store(cell, 1, 1);
    Atomics.notify(cell, 1);
    Atomics.wait(cell, 0, 0);
    console.log(\`closed here under 32 KB \${Math.max(...sizes()) < 32 << 10}\`);
  }

  // Many pairs with a word each cost little; a closed port the program keeps holds no bytes.
  logs.length = 0;
  const kept = [];
  for (let i = 0; i < 100; i++) {
    const { port, cell } = open(worker, { count: 1, size: 20, ahead: 1 });
    Atomics.wait(cell, 0, 0);
    kept.push(port);
  }
  console.log(\`100 pairs under 32 KB \${logs.length === 200 && sizes().reduce((sum, size) => sum + size) < 32 << 10}\`);
  for (const port of kept) port.close();
  console.log(\`left while \${kept.length} closed ports are kept \${await collected()}\`);

  // The thread ended, and nobody closed the port.
  logs.length = 0;
  await (async () => {
    const { port, cell } = open(worker, { count: 100, size: 50_000, ahead: 100 });
    Atomics.wait(cell, 0, 0);
    port.on('message', () => {});
    const ended = once(port, 'close');
    await worker.terminate();
    await ended;
  })();
  worker = null;
  console.log(\`left after the thread ended \${await collected()}\`);
})();
`;
const OUTPUT = `heard 10000 logs 2 largest under 5 MB true
left after close 0
unread true true true true true true
left after closes 0
closed here under 32 KB true
100 pairs under 32 KB true
left while 100 closed ports are kept 0
left after the thread ended 0
`;

test('the log of a port holds what is unread, and goes with the port', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'port-log-memory',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/main.cjs', PROGRAM);
    const { exit, out } = await execLine(page, 'node main.cjs');
    expect(out.replaceAll('\r\n', '\n')).toBe(OUTPUT);
    expect(exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
