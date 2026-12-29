// nyc on the no-COI tier measures the children of a program as native Node does: `browser-unit/nyc.spec.ts`
// without the synchronous ones, which need isolation.
import { projectFiles, report, runsInNode } from '../browser-unit/native-project.ts';
import { ASYNC_LINES } from '../browser-unit/nyc.ts';
import { expect, test } from './fixtures/test.ts';

test('nyc measures a program with its children as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('nyc', 'nocoi-nyc');
  const native = await runsInNode(files, ASYNC_LINES, baseURL);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
        const install = await project.run('npm install').completion;
        const runs = [];
        for (const line of lines) runs.push(await project.run(line).completion);
        return { coi: crossOriginIsolated, install, runs };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), files, lines: ASYNC_LINES },
  );
  expect(observed.coi).toBe(false);
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  for (const [index, { line, exit, out, err }] of native.entries()) {
    const { exitCode, stdout, stderr } = observed.runs[index];
    const { out: own, err: said } = report(line, exitCode, stdout, stderr, '/app');
    expect([exitCode, own, said], line).toEqual([exit, out, err]);
  }
});
