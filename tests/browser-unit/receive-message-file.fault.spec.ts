import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// A split pair's bytes are V8's format, `v8-serdes.js` (ADR-0640, ADR-0653): a read of it that fails
// takes no message and no transferred buffer with it.
const THREAD = `const { port, cell } = require('node:worker_threads').workerData;
const { buffer } = Uint8Array.of(1, 2, 3);
try { port.postMessage(buffer, [buffer]); } catch (error) { port.postMessage([error.message.slice(0, 48), buffer.byteLength]); }
port.postMessage(buffer, [buffer]);
Atomics.store(cell, 0, 1); Atomics.notify(cell, 0);
`;
const MAIN = `const { MessageChannel, Worker, receiveMessageOnPort } = require('node:worker_threads');
const { port1, port2 } = new MessageChannel();
const cell = new Int32Array(new SharedArrayBuffer(4));
new Worker('./w.cjs', { workerData: { port: port2, cell }, transferList: [port2] });
Atomics.wait(cell, 0, 0, 10_000);
try { console.log(receiveMessageOnPort(port1)); } catch (error) { console.log(error.message.slice(0, 48)); }
console.log(receiveMessageOnPort(port1)?.message.join(' | '));
console.log([receiveMessageOnPort(port1)?.message.byteLength, receiveMessageOnPort(port1)].map(String).join());
port1.close();
`;
const FAILED = 'rifty: node:v8 could not load v8-serdes.js (http';

test('a failed read of v8-serdes.js loses no message of a port and detaches nothing', async ({
  page,
}) => {
  let reads = 0;
  // Every other one fails: the thread's first, then its parent's first.
  await page.context().route(/\/v8-serdes\.js/u, (route) => {
    reads += 1;
    return reads % 2 === 1 ? route.fulfill({ status: 503 }) : route.continue();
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
    const { out } = await execLine(page, 'node main.cjs');
    expect(out.replaceAll('\r\n', '\n').trim().split('\n')).toEqual([
      FAILED,
      `${FAILED} | 3`,
      '3,undefined',
    ]);
    expect(reads).toBe(4);
  } finally {
    await closeOwner(page);
  }
});
