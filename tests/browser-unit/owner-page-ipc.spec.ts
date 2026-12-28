import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

test('only the owner can claim the native page send, once, on the ordered IPC port', async ({
  page,
}) => {
  await gotoHarness(page);
  const result = await page.evaluate(
    async (root) => {
      // The entry is a source module: it needs the source kernel's module instances.
      const assets = '/src/browser-unit/workbench-vite-host-assets.ts?source';
      const { workbenchViteHostAssets } = await import(/* @vite-ignore */ assets);
      const { ProcessManager, setKernelWorkerUrl } = await import(
        /* @vite-ignore */ `${root}/packages/kernel/src/index.ts`
      );
      setKernelWorkerUrl(workbenchViteHostAssets.workers.kernel);
      const manager = new ProcessManager();
      async function run(role: 'owner' | 'ordinary') {
        const worker = manager.spawnWorker(role, {
          entry: {
            kind: 'url',
            url: `${location.origin + root}/tests/browser-unit/fixtures/owner-page-ipc-worker.ts`,
            ...(role === 'owner'
              ? { bootstrap: { protocol: 'rifty.workbench-owner/v1', payload: null } }
              : {}),
          },
          argv: ['rifty', role],
          env: {},
          cwd: '/',
        });
        const messages: unknown[] = [];
        let stderr = '';
        worker.stderr().on('data', (bytes: Uint8Array) => {
          stderr += new TextDecoder().decode(bytes);
        });
        worker.on('message', (message: unknown) => messages.push(message));
        const code = await new Promise<number>((resolve) => worker.on('close', resolve));
        if (code !== 0) throw new Error(`${role} exited ${code}: ${stderr}`);
        return messages;
      }
      return { owner: await run('owner'), ordinary: await run('ordinary') };
    },
    `/@fs${process.cwd().replaceAll('\\', '/')}`,
  );

  const checked = { name: 'DataCloneError', message: 'Cannot clone object of unsupported type.' };
  const claim = { name: 'Error', message: 'Workbench owner requires its private page port' };
  expect(result.ordinary).toEqual([{ checked, claim }]);
  const nativeError = { name: 'DataCloneError', message: expect.any(String) };
  expect(result.owner).toEqual([
    { seq: 1 },
    { checked, claim, before: nativeError, after: nativeError },
    { seq: 3 },
  ]);
  const refusal = result.owner[1] as { before: unknown; after: unknown };
  expect(refusal.after).toEqual(refusal.before);
});
