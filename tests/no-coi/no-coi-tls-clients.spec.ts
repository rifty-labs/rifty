import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { serveRegistry, serveYarnPackument, tlsClients } from '../fixtures/tls-clients.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/tls-clients.
test('no-COI: request with strictSSL and yarn 1 take an https answer as in Node', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const root = process.cwd().replaceAll('\\', '/');
  await serveRegistry(page);
  await serveYarnPackument(page);
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await page.goto('/no-coi-harness.html');
  const { request, pinned, unhandled, yarn, npx, installed } = tlsClients;
  // Each line starts at the root.
  const inClean = [npx, ...Object.keys(installed)].map((line) => `cd clean && ${line}`);
  const [asked, checked, ended, ...yarns] = await page.evaluate(
    async ({ root, files, lines, registryOrigin }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          registryUrl: '/npm-registry',
          registryOrigin,
          npmImageUrl: '/npm.bin',
          npmImageMode: 'fallback',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        for (const [path, body] of Object.entries(files))
          await sandbox.fs.writeFile(`/app/${path}`, body);
        const project = sandbox.project({ root: '/app' });
        const run = async (line: string) => {
          const { status, exitCode, stdout, stderr, error } = await project.run(line).completion;
          return { status, exitCode, stdout, stderr, error };
        };
        const install = await run('npm install');
        if (install.exitCode !== 0) throw new Error(JSON.stringify(install));
        const results = [];
        for (const line of lines) results.push(await run(line));
        return results;
      } finally {
        sandbox.dispose();
      }
    },
    {
      root,
      files: tlsClients.files,
      lines: [request.line, pinned.line, unhandled.line, yarn, ...inClean],
      registryOrigin: new URL(registryUpstream({})).origin,
    },
  );
  const done = { status: 'exited', exitCode: 0, stderr: '' };
  expect.soft(asked).toEqual({ ...done, stdout: request.output });
  expect.soft(checked).toEqual({ ...done, stdout: pinned.output });
  // The SDK's word for a program that a declared gap ended.
  expect.soft(ended).toMatchObject({ status: 'failed', error: { feature: unhandled.gap } });
  const [first, second, ...read] = yarns;
  expect.soft(first, JSON.stringify(first)).toMatchObject({ status: 'exited', exitCode: 0 });
  expect.soft(second, JSON.stringify(second)).toMatchObject({ status: 'exited', exitCode: 0 });
  expect(read.map(({ stdout }) => stdout)).toEqual(Object.values(installed));
});
