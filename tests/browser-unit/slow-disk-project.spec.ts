import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  flushOwnerDurable,
  gotoHarness,
  readOwnerFile,
  sourceWorkerAssets,
  writeOwnerFile,
} from './fixtures.ts';

const ownerModule = `/@fs${process.cwd()}/tests/browser-unit/fixtures/slow-disk-owner.ts?worker&url`;

test('a disk silent past the report time fails the edit and leaves the project open', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await gotoHarness(page);
  const assets = await sourceWorkerAssets(page);
  const owner = await page.evaluate(
    async (url) => new URL((await import(/* @vite-ignore */ url)).default, location.href).href,
    ownerModule,
  );
  const boot = {
    workspaceId: 'bu-slow-disk',
    template: 'hidden-empty' as const,
    persistence: 'required' as const,
  };
  await bootOwner(page, {
    ...boot,
    workerAssets: { ...assets, workers: { ...assets.workers, owner } },
  });
  await flushOwnerDurable(page);
  const disk = (hold: boolean) =>
    page.evaluate(
      (hold) =>
        new Promise<number>((resolve) => {
          const channel = new BroadcastChannel('slow-disk-owner');
          channel.onmessage = ({ data }) => {
            if (data.holding !== hold) return;
            channel.close();
            resolve(data.held);
          };
          channel.postMessage({ hold });
        }),
      hold,
    );
  await disk(true);
  const started = Date.now();
  await expect(writeOwnerFile(page, '/scratch/note.txt', 'while silent')).rejects.toThrow(
    /writeFile \/note\.txt failed \(applied\)/,
  );
  // The report time of the shipped store (ADR-0358).
  expect(Date.now() - started).toBeGreaterThan(29_000);
  expect(await disk(false)).toBeGreaterThan(0);
  await flushOwnerDurable(page);
  await writeOwnerFile(page, '/scratch/note.txt', 'after the disk answered');
  await writeOwnerFile(page, '/scratch/other.txt', 'and another');
  await flushOwnerDurable(page);
  await closeOwner(page);
  await page.reload();

  await bootOwner(page, boot);
  expect(await readOwnerFile(page, '/scratch/note.txt')).toMatchObject({
    text: 'after the disk answered',
  });
  expect(await readOwnerFile(page, '/scratch/other.txt')).toMatchObject({ text: 'and another' });
  await closeOwner(page);
});
