import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { SYNC_FS_TIMEOUT_MS } from '../../packages/service-worker/src/sync-fs-bridge.ts';
import { expect, test } from './fixtures/test.ts';

/**
 * The owner (the root's realm) blocked while a child calls `fs.watchFile`: its first stat gets
 * no answer in `SYNC_FS_TIMEOUT_MS` (the SW's 504, or the child's own wait at the file); the block
 * ends before a second wait does, so the repeat is answered. An edit before the first poll is told, from what it replaced, as in Node. Without the
 * repeat the first answered poll compared with itself: nothing told.
 */
const WORKERS = [
  'packages/workbench/src/workers/no-coi-toolchain-worker.ts',
  // The child's answers come through the Service Worker, not by a file (ADR-0737 §6).
  'tests/no-coi/fixtures/no-coi-toolchain-worker-without-unsafe-handles.ts',
];
// `go` may take 5 s to be heard (the child says), the wait 10 s more to start.
const HEARD_MS = 5_000;
const BLOCK_MS = SYNC_FS_TIMEOUT_MS + HEARD_MS + 10_000;
// The root blocks in the turn it sends `go` in, so no read after `go` is answered before the block
// ends. A first stat that got an answer would pass without the repeat too: the child says it asked
// early enough in the block for its wait to run out, and how long watchFile took.
const program = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, 'watched');
if (process.argv[2] === 'child') {
  process.stdin.once('data', (go) => {
    const asked = Date.now() - Number(go);
    const told = [];
    fs.watchFile(file, { interval: 500 }, (curr, prev) => told.push(prev.size + '->' + curr.size));
    const took = Date.now() - Number(go) - asked;
    setTimeout(() => fs.writeFileSync(file, '22'), 40);
    setTimeout(() => {
      console.log('told', JSON.stringify(told));
      console.log('asked early in the block', asked < ${HEARD_MS});
      console.log('took', took);
      process.exit();
    }, 3000);
  });
  console.log('ready');
} else {
  fs.writeFileSync(file, '1');
  const child = spawn(process.execPath, [__filename, 'child']);
  child.stdout.once('data', () => {
    const blocked = Date.now();
    child.stdin.write(String(blocked));
    for (; Date.now() - blocked < ${BLOCK_MS};);
    child.stdout.pipe(process.stdout);
  });
}
`;

test('the owner is blocked at a child’s watchFile: an edit before the first poll is told, as in Node', async ({
  page,
}) => {
  test.setTimeout(BLOCK_MS + 90_000);
  const root = process.cwd().replaceAll('\\', '/');
  const directory = await mkdtemp(join(tmpdir(), 'rifty-no-coi-watchfile-first-stat-'));
  try {
    await writeFile(join(directory, 'first-stat.cjs'), program);
    // Node's side runs beside rifty's: the block is paid once.
    const oracle = promisify(execFile)(process.execPath, ['first-stat.cjs'], {
      cwd: directory,
      timeout: BLOCK_MS + 30_000,
      env: { NO_COLOR: '1', PATH: dirname(process.execPath) },
    });
    await page.goto('/no-coi-harness.html');
    const rifty = page.evaluate(
      async ({ root, program, withinMs, workers }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandboxes: { dispose(): void }[] = [];
        Reflect.set(globalThis, 'noCoiFirstStatSandboxes', sandboxes);
        const run = async (worker: string) => {
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            storage: { persistence: 'preferred', namespace: worker.replace(/\W/g, '-') },
            toolchain: { workerUrl: `/@fs${root}/${worker}` },
          });
          sandboxes.push(sandbox);
          await sandbox.fs.writeFile('/first-stat/first-stat.cjs', program);
          return await Promise.race([
            sandbox.project({ root: '/first-stat' }).run('node first-stat.cjs').completion,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('first-stat acceptance timed out')), withinMs),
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
    // How long watchFile took is not Node's: a floor of its own, below.
    const tookLine = /took (\d+)\n$/;
    const stdout = node.stdout.replace(tookLine, '');
    expect(stdout).toBe('told ["1->2"]\nasked early in the block true\n');
    expect(observed, JSON.stringify(observed)).toMatchObject(
      WORKERS.map((worker) => ({
        worker,
        result: {
          status: 'exited',
          exitCode: 0,
          stdout: expect.stringMatching(tookLine),
          stderr: node.stderr,
        },
      })),
    );
    for (const { worker, result } of observed) {
      expect(result.stdout.replace(tookLine, ''), worker).toBe(stdout);
      expect(Number(tookLine.exec(result.stdout)?.[1]), worker).toBeGreaterThanOrEqual(
        SYNC_FS_TIMEOUT_MS,
      );
    }
  } finally {
    await page.evaluate(() => {
      for (const sandbox of Reflect.get(globalThis, 'noCoiFirstStatSandboxes') ?? [])
        sandbox.dispose();
    });
    await rm(directory, { recursive: true, force: true });
  }
});
