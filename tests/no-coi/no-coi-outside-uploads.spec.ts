import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { warned } from '../fixtures/outside-headers.ts';
import { outsideUploads, uploadServer } from '../fixtures/outside-uploads.ts';
import { outsideOrigin } from '../outside-origin.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/outside-uploads.
test('no-COI: http.request sends a body to an HTTP/1.1 host outside', async ({ page }) => {
  const { server, seen } = uploadServer();
  await once(server.listen(0), 'listening');
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const { port } = server.address() as AddressInfo;
  try {
    const observed = await page.evaluate(
      async ({ root, files, line }) => {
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
          const install = await project.run('npm install').completion;
          if (install.exitCode !== 0) throw new Error(JSON.stringify(install));
          const { status, exitCode, stdout, stderr } = await project.run(line).completion;
          return { status, exitCode, stdout, stderr };
        } finally {
          sandbox.dispose();
        }
      },
      {
        root,
        files: outsideUploads.files,
        line: `node main.mjs ${outsideOrigin(`http://localhost:${port}`)}`,
      },
    );
    expect({ ...observed, stderr: warned(observed.stderr) }, observed.stderr).toEqual({
      status: 'exited',
      exitCode: 0,
      stdout: outsideUploads.output,
      stderr: ['user-agent'],
    });
    expect(seen).not.toContain('/never');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
