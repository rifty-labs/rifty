import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// A split pair's bytes are V8's format, `v8-serdes.js` (ADR-0640, ADR-0653). Whichever end cannot read it,
// the thread's post goes out and wakes its parent (synckit catches nothing there), the read fails by
// name, and no message is lost.
const THREAD = `const { port, cell } = require('node:worker_threads').workerData;
const { buffer } = Uint8Array.of(1, 2, 3);
port.postMessage(buffer, [buffer]);
Atomics.store(cell, 0, 1); Atomics.notify(cell, 0);
`;
const MAIN = `const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const { port1, port2 } = new MessageChannel();
const cell = new Int32Array(new SharedArrayBuffer(4));
new Worker('./w.cjs', { workerData: { port: port2, cell }, transferList: [port2] });
console.log(Atomics.wait(cell, 0, 0, 10_000));
for (let i = 0; i < 2; i++) {
  try { console.log('read ' + receiveMessageOnPort(port1)?.message.byteLength); }
  catch (error) { console.log(error.feature ? error.feature + ' ' + /could not read \\S+/.exec(error.message) : error.message.slice(0, 48)); }
}
port1.on('message', (message) => console.log('event ' + message.byteLength));
setTimeout(() => port1.close(), 300);
`;
const FAILED = 'rifty: node:v8 could not load v8-serdes.js (http';
const OPAQUE = 'worker_threads.receiveMessageOnPort.message could not read v8-serdes.js;';
const CASES = [
  ['neither end reads it', () => true, [FAILED, FAILED, 'event 3']],
  ['the parent fails once', (read: number) => read === 2, [FAILED, 'read 3']],
  ['the thread fails once', (read: number) => read === 1, [OPAQUE, OPAQUE, 'event 3']],
] as const;

test('a failed read of v8-serdes.js neither hangs a port pair nor loses its message', async ({
  page,
}) => {
  let reads = 0;
  let fails: (read: number) => boolean = () => false;
  await page.context().route(/\/v8-serdes\.js/u, (route) => {
    reads += 1;
    return fails(reads) ? route.fulfill({ status: 503 }) : route.continue();
  });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'receive-message-file',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/main.cjs', MAIN);
    await writeOwnerFile(page, '/scratch/w.cjs', THREAD);
    for (const [name, failing, expected] of CASES) {
      reads = 0;
      fails = failing;
      const { out } = await execLine(page, 'node main.cjs');
      const lines = out.replaceAll('\r\n', '\n').trim().split('\n');
      expect.soft(lines, name).toEqual(['ok', ...expected]);
    }
  } finally {
    await closeOwner(page);
  }
});
