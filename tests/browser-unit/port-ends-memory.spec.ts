import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// A thread may get a fresh port with each call (comlink's `proxy`, `@babel/register`): what the two ends
// share (ADR-0447) goes once both are closed, while the thread lives on. The program counts the shared
// words that its own thread can still reach.
test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

const PROGRAM = `const words = [];
const Shared = globalThis.SharedArrayBuffer;
globalThis.SharedArrayBuffer = new Proxy(Shared, {
  construct(target, args, self) {
    const buffer = Reflect.construct(target, args, self);
    words.push(new WeakRef(buffer));
    return buffer;
  },
});
const { MessageChannel, Worker } = require('node:worker_threads');
const { once } = require('node:events');
const PAIRS = 2000;
const THREAD = \`const { parentPort, MessageChannel } = require('node:worker_threads');
parentPort.on('message', ({ port, back }) => {
  if (back) { parentPort.postMessage(port, [port]); return; }
  port.once('message', () => port.close());
  port.on('close', () => {});
});\`;
// \\\`deref\\\` keeps its buffer until the job ends: the collector gets a job of its own.
// It has no stack to scan there: \\\`gc()\\\` alone takes a stale word on it for a reference.
const few = async (name) => {
  for (let i = 0; i < 5; i++) {
    await new Promise((done) => setTimeout(done, 20));
    await globalThis.gc({ type: 'major', execution: 'async' });
    await new Promise((done) => setTimeout(done, 0));
  }
  const left = words.filter((one) => one.deref()).length;
  console.log(\`\${name}: \${words.length >= PAIRS} \${left < 200 ? 'few left' : left + ' left'}\`);
  words.length = 0;
};
(async () => {
  const [one, other] = [new Worker(THREAD, { eval: true }), new Worker(THREAD, { eval: true })];
  await Promise.all([once(one, 'online'), once(other, 'online')]);
  const inTurn = async (count, run) => {
    for (let i = 0; i < count; i += 50) await Promise.all(Array.from({ length: 50 }, run));
  };
  await inTurn(PAIRS, async () => {
    const { port1, port2 } = new MessageChannel();
    one.postMessage({ port: port2 }, [port2]);
    port1.postMessage(1);
    await once(port1, 'close');
  });
  await few('closed by the thread');
  await inTurn(PAIRS, async () => {
    const { port1, port2 } = new MessageChannel();
    one.postMessage({ port: port2 }, [port2]);
    port1.close();
    await once(port1, 'close');
  });
  await few('closed here');
  const came = [];
  one.on('message', (port) => came.shift()(port));
  await inTurn(PAIRS, async () => {
    const { port1, port2 } = new MessageChannel();
    const back = new Promise((done) => came.push(done));
    one.postMessage({ port: port2, back: true }, [port2]);
    const port = await back;
    port1.close();
    await once(port, 'close');
  });
  await few('there and back');
  await inTurn(PAIRS, async () => {
    const { port1, port2 } = new MessageChannel();
    port2.postMessage(1);
    one.postMessage({ port: port1 }, [port1]);
    other.postMessage({ port: port2 }, [port2]);
    await new Promise((done) => setTimeout(done, 20)); // nobody here hears it close
  });
  await few('between two threads');
  await Promise.all([one.terminate(), other.terminate()]);
})();
`;
const OUTPUT = `closed by the thread: true few left
closed here: true few left
there and back: true few left
between two threads: true few left
`;

test('what a closed pair shared goes while its thread lives', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'port-ends-memory',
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

// A thread that has much to do closes its ends late; those closed here are forgotten all the same. One pair at
// a time, so the count is exact: the ends of a thread are swept at each 64th.
const BUSY = `const words = [];
let moving = false;
const Shared = globalThis.SharedArrayBuffer;
globalThis.SharedArrayBuffer = new Proxy(Shared, {
  construct(target, args, self) {
    const buffer = Reflect.construct(target, args, self);
    // Made as a port moves: the words of its pair, and two logs, which grow.
    if (moving && !buffer.growable) words.push(new WeakRef(buffer));
    return buffer;
  },
});
const { MessageChannel, Worker } = require('node:worker_threads');
const { once } = require('node:events');
const turn = (ms) => new Promise((done) => setTimeout(done, ms));
(async () => {
  const gate = new Int32Array(new Shared(4));
  const thread = new Worker('const { parentPort, workerData } = require("node:worker_threads"); parentPort.on("message", () => {}); parentPort.postMessage(0); Atomics.wait(workerData, 0, 0);', { eval: true, workerData: gate });
  await once(thread, 'message');
  for (let i = 0; i < 641; i++) {
    const { port1, port2 } = new MessageChannel();
    moving = true;
    thread.postMessage(port2, [port2]);
    moving = false;
    port1.close();
    await once(port1, 'close');
  }
  for (let i = 0; i < 3; i++) {
    await turn(20);
    await globalThis.gc({ type: 'major', execution: 'async' });
  }
  const left = words.filter((one) => one.deref()).length;
  console.log(\`\${words.length} pairs, \${left} left\`);
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  await thread.terminate();
})();
`;

test('a pair closed here is forgotten while the thread of its other end is busy', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'port-ends-memory-busy',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/main.cjs', BUSY);
    const { exit, out } = await execLine(page, 'node main.cjs');
    expect(out.replaceAll('\r\n', '\n')).toBe('641 pairs, 1 left\n');
    expect(exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
