import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { SYNC_FS_TIMEOUT_MS } from '../../packages/service-worker/src/sync-fs-bridge.ts';
import { expect, test } from './fixtures/test.ts';

/**
 * ADR-0673 §2: the owner (the root's realm) blocked; a nested parent kills its child, whose write
 * waits at the owner. As in Node, the write lands before the parent's `'close'`. Without the end's
 * retry on the SW's 504 it lands after once the block outlasts two owner calls of the parent (the
 * end, then its settle), each waiting out the SW's timeout: so the block is derived from it.
 * A process beside them watches files nobody touches: its poll too waits out two calls, the count of
 * writes and then a read, and that read without an answer is no removal (ADR-0701).
 */
const WORKERS = [
  'packages/workbench/src/workers/no-coi-toolchain-worker.ts',
  // The child's answers come through the Service Worker, not by a file (ADR-0737 §6).
  'tests/no-coi/fixtures/no-coi-toolchain-worker-without-unsafe-handles.ts',
];
const BLOCK_MS = 2 * SYNC_FS_TIMEOUT_MS + 5_000;
// The write starts once the root is blocked (300 ms after `ready`; the root's last line says it did,
// else a write before the block would pass without the retry too), the kill well after it is sent.
const program = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, 'blocked-owner-write');
const role = process.argv[2] ?? 'root';
if (role === 'child') {
  console.log('ready');
  setTimeout(() => fs.writeFileSync(file, 'sent before the kill'), 300);
  setInterval(() => {}, 1000);
} else if (role === 'parent') {
  const child = spawn(process.execPath, [__filename, 'child']);
  child.stdout.once('data', () => {
    console.log('child ready');
    setTimeout(() => child.kill('SIGKILL'), 1500);
  });
  child.on('close', (code, signal) => {
    const closed = Date.now();
    console.log('write before close', fs.statSync(file).mtimeMs <= closed, code, signal);
  });
} else if (role === 'watcher') {
  const dir = path.join(__dirname, 'untouched');
  const told = [];
  fs.watch(dir, (event) => told.push('directory ' + event));
  fs.watch(path.join(dir, 'a'), (event) => told.push('file ' + event));
  fs.watchFile(path.join(dir, 'a'), { interval: 250 }, (now) => told.push('size ' + now.size));
  // Past the first polls.
  setTimeout(() => console.log('watching'), 1000);
  process.stdin.once('data', () =>
    setTimeout(() => {
      console.log('told of untouched files', told);
      process.exit();
    }, 1000),
  );
} else {
  fs.mkdirSync(path.join(__dirname, 'untouched'));
  fs.writeFileSync(path.join(__dirname, 'untouched', 'a'), 'a');
  let blocked;
  const watcher = spawn(process.execPath, [__filename, 'watcher']);
  watcher.stdout.once('data', () => {
    const parent = spawn(process.execPath, [__filename, 'parent']);
    parent.stdout.once('data', () => {
      blocked = Date.now();
      for (; Date.now() - blocked < ${BLOCK_MS};);
    });
    parent.stdout.pipe(process.stdout, { end: false });
    parent.on('close', () => {
      console.log('write while blocked', fs.statSync(file).mtimeMs >= blocked);
      watcher.stdout.pipe(process.stdout);
      watcher.stdin.write('done');
    });
  });
}
`;

test('the owner is blocked: a killed child’s write lands before its parent’s close, a watcher tells nothing, as in Node', async ({
  page,
}) => {
  test.setTimeout(BLOCK_MS + 90_000);
  const root = process.cwd().replaceAll('\\', '/');
  const directory = await mkdtemp(join(tmpdir(), 'rifty-no-coi-blocked-owner-'));
  try {
    await writeFile(join(directory, 'blocked-owner.cjs'), program);
    // Node's side runs beside rifty's: the block is paid once.
    const oracle = promisify(execFile)(process.execPath, ['blocked-owner.cjs'], {
      cwd: directory,
      timeout: BLOCK_MS + 30_000,
      env: { NO_COLOR: '1', PATH: dirname(process.execPath) },
    });
    await page.goto('/no-coi-harness.html');
    const rifty = page.evaluate(
      async ({ root, program, withinMs, workers }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandboxes: { dispose(): void }[] = [];
        Reflect.set(globalThis, 'noCoiBlockedOwnerSandboxes', sandboxes);
        const run = async (worker: string) => {
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            storage: { persistence: 'preferred', namespace: worker.replace(/\W/g, '-') },
            toolchain: { workerUrl: `/@fs${root}/${worker}` },
          });
          sandboxes.push(sandbox);
          await sandbox.fs.writeFile('/blocked/blocked-owner.cjs', program);
          return await Promise.race([
            sandbox.project({ root: '/blocked' }).run('node blocked-owner.cjs').completion,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('blocked-owner acceptance timed out')), withinMs),
            ),
          ]);
        };
        return await Promise.all(
          workers.map(async (worker) => ({ worker, result: await run(worker) })),
        );
      },
      { root, program, withinMs: BLOCK_MS + 30_000, workers: WORKERS },
    );
    const [node, observed] = await Promise.all([oracle, rifty]);
    await test.info().attach('node-oracle', {
      body: JSON.stringify({ version: process.version, ...node }),
      contentType: 'application/json',
    });
    expect(node.stdout).toBe(
      'child ready\nwrite before close true null SIGKILL\nwrite while blocked true\ntold of untouched files []\n',
    );
    const { stdout, stderr } = node;
    expect(observed, JSON.stringify(observed)).toMatchObject(
      WORKERS.map((worker) => ({
        worker,
        result: { status: 'exited', exitCode: 0, stdout, stderr },
      })),
    );
    await expect
      .poll(() => page.workers().length, {
        message: 'only the SDK owners remain after process completion',
      })
      .toBe(WORKERS.length);
  } finally {
    await page.evaluate(() => {
      for (const sandbox of Reflect.get(globalThis, 'noCoiBlockedOwnerSandboxes') ?? [])
        sandbox.dispose();
    });
    await rm(directory, { recursive: true, force: true });
  }
});
