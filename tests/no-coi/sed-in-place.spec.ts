import { buildLine, checkInstall, editManifest, sedFiles } from '../fixtures/sed-in-place.ts';
import { expect, test } from './fixtures/test.ts';

test('no-COI npm builds es.js and installs from a manifest edited by sed -i', async ({ page }) => {
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const results = await page.evaluate(
    async ({ root, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      try {
        const project = sandbox.project({ root: '/p' });
        await project.fs.mkdir('dep', { recursive: true });
        for (const [path, text] of Object.entries(files)) await project.fs.writeFile(path, text);
        const results = [];
        for (const line of lines) {
          const { exitCode, stdout, stderr } = await project.run(line).completion;
          results.push({ exitCode, stdout, stderr });
        }
        return results;
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: sedFiles, lines: [buildLine, editManifest, 'npm install', checkInstall] },
  );
  expect(results).toMatchObject([
    { exitCode: 0, stdout: 'self.answer = 42;\n' },
    { exitCode: 0, stdout: '' },
    { exitCode: 0 },
    { exitCode: 0, stdout: 'installed\n' },
  ]);
});
