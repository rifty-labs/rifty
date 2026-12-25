/**
 * The replica's async view reads the committed store (ADR-0425 §5); a read sees
 * the writes made before it (ADR-0643 §7). An embedder's real composition, real
 * OPFS: `initBackend({ namespace })` + `new Shell({})` — `git add` right after
 * `echo`, and the ambient async view right after a sync write, both inside the
 * spacing that follows an admission; the no-COI installer's bin claim behind a
 * commit in flight.
 */
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

const workspacePath = process.cwd().replaceAll('\\', '/');
const workerModuleUrl = `/@fs${workspacePath}/tests/browser-unit/fixtures/replica-async-read-worker.ts?worker&url`;

test('the replica async view reads the writes made before it that change its answer: git add after echo, reads, renames, a directory, a link, a bin claim', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  const result = await page.evaluate(async (moduleUrl) => {
    const module = (await import(/* @vite-ignore */ moduleUrl)) as { readonly default: string };
    const worker = new Worker(module.default, { type: 'module' });
    try {
      return await new Promise<{
        git: { exitCode: number; stdout: string; stderr: string };
        reads: Record<string, unknown>;
      }>((resolve, reject) => {
        worker.onmessage = ({ data }) =>
          data.ok ? resolve(data.result) : reject(new Error(data.error));
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage({ namespace: `replica-async-read-${crypto.randomUUID()}` });
      });
    } finally {
      worker.terminate();
    }
  }, workerModuleUrl);
  expect.soft(result.git).toEqual({ exitCode: 0, stdout: 'A  a\n', stderr: '' });
  expect(result.reads).toEqual({
    readFile: 'one',
    statSize: 4,
    readdir: true,
    exists: true,
    renameSourceGone: true,
    renameDestination: 'two!',
    dirRenameChild: 'D',
    dirMtime: true,
    removedWithParent: true,
    throughLink: 'new',
    binClaim: { waited: false, clean: true },
    dirMtimeAcrossCommit: true,
    beforeClose: ['z', 1, 2, true],
  });
});
