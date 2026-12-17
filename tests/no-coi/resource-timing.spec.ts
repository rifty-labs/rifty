import {
  fetchProgram,
  oracle,
  timingProgram,
  undiciFiles,
} from '../browser-unit/fixtures/resource-timing.ts';
import { expect, test } from './fixtures/test.ts';

test('resource timeline and pnpm Undici match Node across SDK commands', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const results = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        for (const [name, source] of Object.entries(files))
          await sandbox.fs.writeFile(`/timing/${name}`, source);
        const project = sandbox.project({ root: '/timing' });
        const out = [];
        for (const name of ['timing.cjs', 'fetch.cjs']) {
          const { exitCode, stdout, stderr } = await project.run(`node ${name}`).completion;
          out.push({ exitCode, stdout, stderr });
        }
        return out;
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd(),
      files: { ...undiciFiles(), 'timing.cjs': timingProgram, 'fetch.cjs': fetchProgram },
    },
  );
  expect(results).toEqual(
    [timingProgram, fetchProgram].map((source) => ({
      exitCode: 0,
      stdout: oracle(source),
      stderr: '',
    })),
  );
});
