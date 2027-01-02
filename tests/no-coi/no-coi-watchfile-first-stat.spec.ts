import { SYNC_FS_TIMEOUT_MS } from '../../packages/service-worker/src/sync-fs-bridge.ts';
import { expect, test } from './fixtures/test.ts';

/**
 * The owner (the root's realm) blocked while a child calls `fs.watchFile`: its first stat gets no
 * answer in `SYNC_FS_TIMEOUT_MS` (the SW's 504, or the child's own wait at the file), the repeat gets
 * one. An edit before the first poll is told, from what it replaced: Node's `1->2`, parity
 * `fs/watchfile-edit-before-first-poll`. Without the repeat the first answered poll compared with
 * itself: nothing told, and the child ends at its ceiling.
 * The same block at a child's `fs.watch` of a tree: the repeat's answer is what it watches, and an
 * entry made at once is told, Node's `rename new` (its first event). Without it the unanswered stat
 * was taken for a missing tree: a watcher that tells nothing.
 * Blocked past the repeat too, a tree that is missing throws as one that is there: the declared
 * difference from Node's silent watcher (compat `fs.watch`).
 */
const WORKERS = [
  'packages/workbench/src/workers/no-coi-toolchain-worker.ts',
  // The child's answers come through the Service Worker, not by a file (ADR-0737 §6).
  'tests/no-coi/fixtures/no-coi-toolchain-worker-without-unsafe-handles.ts',
];
// Halfway between the end of the first wait and the end of the repeat's.
const BLOCK_MS = 1.5 * SYNC_FS_TIMEOUT_MS;
// Past both, as `no-coi-blocked-owner.spec.ts`.
const LONG_BLOCK_MS = 2 * SYNC_FS_TIMEOUT_MS + 5_000;
// Ceilings, waited out only by a red run.
const TOLD_WITHIN_MS = 60_000;
const RUN_WITHIN_MS = LONG_BLOCK_MS + 2 * TOLD_WITHIN_MS;
// The root blocks in the turn it sends `go` in: no read after `go` is answered before the block ends.
// The edit is in the watch's own turn, so no poll comes between them.
const programOf = (watching: string, edit: string, blockMs = BLOCK_MS) => `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, 'watched');
if (process.argv[2] === 'child') {
  process.stdin.once('data', () => {
    const asked = Date.now();
    let took;
    const end = (told) => {
      console.log(JSON.stringify({ told, took }));
      process.exit();
    };
    ${watching};
    took = Date.now() - asked;
    ${edit};
    setTimeout(end, ${TOLD_WITHIN_MS}, 'nothing');
  });
  console.log('ready');
} else {
  fs.writeFileSync(file, '1');
  // A namespace kept from an earlier run keeps its files: the entry is new to this watch.
  fs.rmSync(path.join(__dirname, 'tree'), { recursive: true, force: true });
  fs.mkdirSync(path.join(__dirname, 'tree'));
  const child = spawn(process.execPath, [__filename, 'child']);
  child.stdout.once('data', () => {
    const blocked = Date.now();
    child.stdin.write('go');
    for (; Date.now() - blocked < ${blockMs};);
    child.stdout.pipe(process.stdout);
  });
}
`;

const ROWS = [
  {
    title: 'the owner is blocked at a child’s watchFile: an edit before the first poll is told',
    program: programOf(
      "fs.watchFile(file, { interval: 100 }, (curr, prev) => end(prev.size + '->' + curr.size))",
      "fs.writeFileSync(file, '22')",
    ),
    told: '1->2',
    waited: SYNC_FS_TIMEOUT_MS,
  },
  {
    title: 'the owner is blocked at a child’s recursive fs.watch: an entry made at once is told',
    program: programOf(
      "fs.watch(path.join(__dirname, 'tree'), { recursive: true, interval: 100 }, (event, name) => end(event + ' ' + name))",
      "fs.writeFileSync(path.join(__dirname, 'tree', 'new'), '1')",
    ),
    told: 'rename new',
    waited: SYNC_FS_TIMEOUT_MS,
  },
  {
    title:
      'the owner is blocked past the repeat at a child’s recursive fs.watch of a missing path: it throws',
    program: programOf(
      `try {
      fs.watch(path.join(__dirname, 'none'), { recursive: true }, () => {});
    } catch (error) {
      took = Date.now() - asked;
      return end(error.message);
    }`,
      '',
      LONG_BLOCK_MS,
    ),
    told: 'child filesystem transport failed (504); mutation outcome unknown',
    waited: 2 * SYNC_FS_TIMEOUT_MS,
  },
];

for (const { title, program, told: expected, waited } of ROWS)
  test(title, async ({ page }) => {
    test.setTimeout(RUN_WITHIN_MS + 60_000);
    const root = process.cwd().replaceAll('\\', '/');
    try {
      await page.goto('/no-coi-harness.html');
      const observed = await page.evaluate(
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
        { root, program, withinMs: RUN_WITHIN_MS, workers: WORKERS },
      );
      await test.info().attach('observed', {
        body: JSON.stringify(observed),
        contentType: 'application/json',
      });
      for (const { worker, result } of observed) {
        const seen = `${worker} ${JSON.stringify(result)}`;
        expect(result, seen).toMatchObject({ status: 'exited', exitCode: 0, stderr: '' });
        const { told, took } = JSON.parse(result.stdout);
        expect(told, seen).toBe(expected);
        // The first stat's wait ran out (the throw: the repeat's too): an answered one passes without the repeat.
        expect(took, seen).toBeGreaterThanOrEqual(waited);
      }
    } finally {
      await page.evaluate(() => {
        for (const sandbox of Reflect.get(globalThis, 'noCoiFirstStatSandboxes') ?? [])
          sandbox.dispose();
      });
    }
  });
