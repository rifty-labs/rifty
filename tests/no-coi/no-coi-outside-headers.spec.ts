import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { headersServer, outsideHeaders, warned } from '../fixtures/outside-headers.ts';
import { outsideOrigin } from '../outside-origin.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project commands: the twin of browser-unit/outside-headers, without jsdom (it needs `SharedArrayBuffer`).
test('no-COI: a request to a host outside goes out with whatever headers its program set', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { files, outputs } = outsideHeaders('nocoi-outside-headers', ['proxies', 'clients']);
  const { server, hosts } = headersServer();
  await once(server.listen(0), 'listening');
  const root = process.cwd().replaceAll('\\', '/');
  const { port } = server.address() as AddressInfo;
  const target = outsideOrigin(`http://localhost:${port}`);
  await page.goto('/no-coi-harness.html');
  try {
    const runs = await page.evaluate(
      async ({ root, files, lines }) => {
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
          const runs = [];
          for (const line of lines) {
            const { exitCode, stdout, stderr } = await project.run(line).completion;
            runs.push({ exitCode, stdout, stderr });
          }
          return runs;
        } finally {
          sandbox.dispose();
        }
      },
      { root, files, lines: outputs.map(({ name }) => `node ${name}.mjs ${target}`) },
    );
    outputs.forEach(({ name, output, told }, i) => {
      const { exitCode, stdout, stderr } = runs[i] ?? { exitCode: -1, stdout: '', stderr: '' };
      expect.soft(stdout, `${name}: ${stderr}`).toBe(output);
      expect.soft(exitCode, stderr).toBe(0);
      expect.soft(warned(stderr), stderr).toEqual(told);
    });
    expect([...hosts]).toEqual([new URL(target).host]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
