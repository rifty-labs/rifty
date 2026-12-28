import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import {
  NO_COI_OTHER,
  OUTSIDE,
  PROJECT,
  notNodes,
  outsideTable,
  requestFiles,
} from '../fixtures/http-requests.ts';
import { outsideOrigin } from '../outside-origin.ts';
import { expect, test } from './fixtures/test.ts';

// The no-COI twin of browser-unit/http-requests.
test("no-COI: a request of node:http is Node's to a server of the project, and refuses outside what a browser would change", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const far = await outsideTable();
  await once(far.listen(0), 'listening');
  const own = `http://localhost:${(far.address() as AddressInfo).port}`;
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  try {
    const outs = await page.evaluate(
      async ({ root, files, modes }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          for (const [path, body] of Object.entries(files))
            await sandbox.fs.writeFile(`/app/${path}`, body);
          const project = sandbox.project({ root: '/app' });
          const outs: string[] = [];
          for (const mode of modes)
            outs.push((await project.run(`node table.mjs ${mode}`).completion).stdout);
          return outs;
        } finally {
          sandbox.dispose();
        }
      },
      { root, files: requestFiles, modes: ['own', 'other', outsideOrigin(own)] },
    );
    const [here = '', other = '', outside = ''] = outs;
    expect.soft(await notNodes(here, 'own'), 'own').toEqual(PROJECT);
    expect.soft(await notNodes(other, 'other'), 'other').toEqual(NO_COI_OTHER);
    expect.soft(await notNodes(outside, own), 'outside').toEqual(OUTSIDE);
  } finally {
    far.closeAllConnections();
    far.close();
  }
});
