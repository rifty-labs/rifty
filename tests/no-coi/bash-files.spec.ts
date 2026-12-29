import { checks, files } from '../fixtures/bash-files.ts';
import { expect, test } from './fixtures/test.ts';

test('bash files from npm scripts, Node, git pre-commit and Husky without COI', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, files, steps }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const results = [];
        for (const [line] of steps) {
          const { exitCode, stdout, stderr } = await project.run(line).completion;
          results.push({ exitCode, out: stdout + stderr });
        }
        return { coi: crossOriginIsolated, results };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), files, steps: checks(false) },
  );
  expect(result.coi).toBe(false);
  for (const [i, [line, contains = '', status = 0]] of checks(false).entries()) {
    const { exitCode, out } = result.results[i]!;
    expect(exitCode, `${line}\n${out}`).toBe(status);
    expect(out, line).toContain(contains);
  }
});
