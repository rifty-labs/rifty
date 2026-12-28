import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, type Worker, expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineOutcome,
  gotoHarness,
  readOwnerFile,
  writeOwnerFile,
} from './fixtures.ts';

// A process that ends its idle `worker_threads` Workers in an `'exit'` listener, then ends: on
// `main` Chromium kept its realm's thread (20 of 20, 2026-12-09), because the Workers' termination
// notices were still queued when the realm began shutdown (ADR-0548). Node ends every thread with
// the process. Rolldown's WASI binding ≥ 1.3.4 does this at every `vite build` exit (#565).
const ROUNDS = 3;

const MAIN = `import { Worker } from 'node:worker_threads';
const shape = process.argv[2];
const threads = [];
for (let i = 0; i < 2; i += 1) {
  const thread = new Worker(new URL('./idle.mjs', import.meta.url));
  await new Promise((resolve) => thread.once('message', resolve));
  threads.push(thread);
}
process.once('exit', () => {
  for (const thread of threads) void thread.terminate();
  if (shape === 'called-off') throw new Error('called off');
});
if (shape === 'exit') process.exit(3);
else if (shape === 'natural') for (const thread of threads) thread.unref();
else if (shape === 'uncaught') setTimeout(() => { throw new Error('uncaught'); }, 0);
else if (shape === 'rejection') void Promise.reject(new Error('rejection'));
else if (shape === 'called-off') {
  try { process.exit(3); } catch {}
  setTimeout(() => {}, 100);
} else if (shape === 'thread-fatal') {
  // The threads fail as their process goes: whoever would end them is gone.
  for (let i = 0; i < 2; i += 1) {
    const thread = new Worker(new URL('./fatal.mjs', import.meta.url));
    await new Promise((resolve) => thread.once('message', resolve));
    thread.on('error', () => {});
    thread.postMessage('fail');
  }
  process.exit(0);
} else if (shape === 'in-thread') {
  const mid = new Worker(new URL('./mid.mjs', import.meta.url));
  await new Promise((resolve) => mid.once('exit', resolve));
  for (const thread of threads) thread.unref();
}
`;
const IDLE = `import { parentPort } from 'node:worker_threads';
parentPort.on('message', () => {});
parentPort.postMessage('up');
`;
const FATAL = `import { parentPort } from 'node:worker_threads';
parentPort.on('message', () => { throw new Error('in thread'); });
parentPort.postMessage('up');
`;
const PARK = `import { parentPort } from 'node:worker_threads';
parentPort.postMessage('up');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
`;
const PARK_CHILD = `process.send('up');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
`;
// A Worker's own process.exit(): its nested Workers ended in its 'exit' listener go with it.
const MID = `import { Worker } from 'node:worker_threads';
const leaves = [];
for (let i = 0; i < 2; i += 1) {
  const leaf = new Worker(new URL('./idle.mjs', import.meta.url));
  await new Promise((resolve) => leaf.once('message', resolve));
  leaves.push(leaf);
}
process.once('exit', () => {
  for (const leaf of leaves) void leaf.terminate();
});
process.exit(0);
`;
// An exit called off (`exit()` throws, Node): the Workers its listener ended are released while the
// end runs, then must still end while the process lives on. Parked threads: a released idle one ends
// by itself once its channels are cut, a parked one only by terminate(). The quiet child's SIGTERM
// (`kill()`) finishes inside the exit; a thread's terminate() (SIGKILL) a task later. Each step
// waits for a file.
const HOLD = `import { fork } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
const until = (file) => new Promise((resolve) => {
  const poll = setInterval(() => { if (existsSync(file)) { clearInterval(poll); resolve(); } }, 20);
});
const threads = [];
for (let i = 0; i < 2; i += 1) {
  const thread = new Worker(new URL('./park.mjs', import.meta.url));
  await new Promise((resolve) => thread.once('message', resolve));
  threads.push(thread);
}
const child = fork(fileURLToPath(new URL('./park-child.mjs', import.meta.url)));
await new Promise((resolve) => child.once('message', resolve));
process.once('exit', () => {
  for (const thread of threads) void thread.terminate();
  child.kill();
  throw new Error('called off');
});
writeFileSync('spawned', '');
await until('go');
try { process.exit(3); } catch {}
writeFileSync('called-off', '');
await until('done');
`;

// Node 24.16.0: the status of each shape (`called-off` keeps exit()'s 3 after its listener threw).
const SHAPES = {
  exit: 3,
  natural: 0,
  uncaught: 1,
  rejection: 1,
  'called-off': 3,
  'thread-fatal': 0,
  'in-thread': 0,
} as const;

function added(page: Page, baseline: readonly Worker[]): number {
  return page.workers().filter((worker) => !baseline.includes(worker)).length;
}

test('Workers a process ends while it exits go with the process, for every way it ends', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-worker-end-at-process-exit',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    await writeOwnerFile(page, '/scratch/main.mjs', MAIN);
    await writeOwnerFile(page, '/scratch/idle.mjs', IDLE);
    await writeOwnerFile(page, '/scratch/mid.mjs', MID);
    await writeOwnerFile(page, '/scratch/fatal.mjs', FATAL);
    const baseline = page.workers();
    for (const [shape, status] of Object.entries(SHAPES)) {
      for (let round = 0; round < ROUNDS; round += 1) {
        const run = await execLineOutcome(page, `node main.mjs ${shape}`);
        expect(run.exitCode, `${shape} ${String(round)}: ${run.out}`).toBe(status);
        // Chromium forcibly ends a busy Worker 2 s after terminate() (measured 2.0–2.1 s here); a
        // kept realm never leaves.
        await expect
          .poll(() => added(page, baseline), {
            message: `${shape} ${String(round)}: a Worker outlived its process`,
            timeout: 10_000,
          })
          .toBe(0);
      }
    }
  } finally {
    await closeOwner(page);
  }
});

test('an exit called off still ends the Workers its listeners ended, while the process lives on', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-worker-end-exit-called-off',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/hold.mjs', HOLD);
    await writeOwnerFile(page, '/scratch/park.mjs', PARK);
    await writeOwnerFile(page, '/scratch/park-child.mjs', PARK_CHILD);
    const baseline = page.workers();
    const exists = async (path: string) => (await readOwnerFile(page, path)).ok;
    const run = execLineOutcome(page, 'node hold.mjs');
    await expect.poll(() => exists('/scratch/spawned'), { timeout: 60_000 }).toBe(true);
    const alive = added(page, baseline);
    await writeOwnerFile(page, '/scratch/go', '');
    await expect.poll(() => exists('/scratch/called-off'), { timeout: 30_000 }).toBe(true);
    // Chromium forcibly ends a parked Worker 2 s after terminate() (2.0–2.1 s here); a released one
    // lives until its realm ends.
    await expect
      .poll(() => added(page, baseline), {
        message: 'the Workers an exit called off released are still alive',
        timeout: 10_000,
      })
      .toBe(alive - 3);
    await writeOwnerFile(page, '/scratch/done', '');
    const outcome = await run;
    expect(outcome.exitCode, outcome.out).toBe(3);
    await expect.poll(() => added(page, baseline), { timeout: 10_000 }).toBe(0);
  } finally {
    await closeOwner(page);
  }
});

// #825: the child's termination notice can land while its caller is busy in 'close'.
// End the caller in that task. The child has already flushed its last write.
test('a caller exiting in child close retires both Workers', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-natural-leaf-close',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(
      page,
      '/scratch/leaf.cjs',
      `
      require('fs').writeFileSync('written', 'done');
      process.stdout.write('child\\n');
      process.on('exit', () => Promise.resolve().then(() => {
        const end = Date.now() + 30;
        while (Date.now() < end) {}
      }));
    `,
    );
    await writeOwnerFile(
      page,
      '/scratch/parent.cjs',
      `
      const child = require('child_process').spawn(process.execPath, ['leaf.cjs'], { stdio: 'inherit' });
      child.once('close', (code, signal) => {
        const end = Date.now() + 100;
        while (Date.now() < end) {}
        process.exit(signal ? 1 : code);
      });
    `,
    );
    const baseline = page.workers();
    for (let round = 0; round < ROUNDS; round++) {
      const run = await execLineOutcome(page, 'node parent.cjs');
      expect(run.exitCode, run.out).toBe(0);
      expect(run.out).toBe('child\n');
      expect((await readOwnerFile(page, '/scratch/written')).text).toBe('done');
      await expect.poll(() => added(page, baseline)).toBe(0);
    }
  } finally {
    await closeOwner(page);
  }
});

test('a closed child cannot broadcast a later task to a live caller', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-natural-leaf-broadcast',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(
      page,
      '/scratch/leaf.cjs',
      `
      const channel = new BroadcastChannel('after-exit');
      channel.unref();
      process.on('exit', () => {
        const cell = new Int32Array(new SharedArrayBuffer(4));
        channel.postMessage('exiting');
        Atomics.waitAsync(cell, 0, 0, 20).value.then(() => channel.postMessage('later'));
      });
    `,
    );
    await writeOwnerFile(
      page,
      '/scratch/parent.cjs',
      `
      const channel = new BroadcastChannel('after-exit');
      channel.onmessage = ({data}) => console.log(data);
      const child = require('child_process').spawn(process.execPath, ['leaf.cjs'], { stdio: 'inherit' });
      child.once('close', (code, signal) => {
        process.exitCode = signal ? 1 : code;
        setTimeout(() => channel.close(), 160);
      });
    `,
    );
    const baseline = page.workers();
    const run = await execLineOutcome(page, 'node parent.cjs');
    expect(run.exitCode, run.out).toBe(0);
    expect(run.out).toBe('exiting\n');
    await expect.poll(() => added(page, baseline)).toBe(0);
  } finally {
    await closeOwner(page);
  }
});

// A parked thread's waitAsync still consumes notifications until Chromium retires it.
test('a naturally exited thread leaves the next wake for the live waiter', async ({ page }) => {
  const source = `
    const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
    if (isMainThread) {
      const cell = new Int32Array(new SharedArrayBuffer(4));
      const thread = new Worker(__filename, { workerData: cell });
      thread.on('message', ready => console.log('waiting ' + ready));
      thread.on('exit', code => {
        console.log('exit ' + code);
        setTimeout(() => {
          Atomics.waitAsync(cell, 0, 0);
          console.log('woken ' + Atomics.notify(cell, 0, 1) + ' remaining ' + Atomics.notify(cell, 0));
        }, 200);
      });
    } else {
      parentPort.postMessage(Atomics.waitAsync(workerData, 0, 0).async);
    }
  `;
  const dir = mkdtempSync(join(tmpdir(), 'rifty-thread-wake-'));
  let expected: string;
  try {
    const file = join(dir, 'wake.cjs');
    writeFileSync(file, source);
    expected = execFileSync(process.execPath, [file], { encoding: 'utf8', timeout: 10_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(expected).toBe('waiting true\nexit 0\nwoken 1 remaining 0\n');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-thread-wake',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/wake.cjs', source);
    const run = await execLineOutcome(page, 'node wake.cjs');
    expect(run.exitCode, run.out).toBe(0);
    expect(run.out).toBe(expected);
  } finally {
    await closeOwner(page);
  }
});
