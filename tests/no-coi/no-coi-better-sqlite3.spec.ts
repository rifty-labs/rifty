// Without isolation too `better-sqlite3` keeps its files and locks as in Node, between processes (ADR-0743).
import { projectFiles, runsInNode } from '../browser-unit/native-project.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const LINES = ['node raw.cjs better-sqlite3', 'node raw.cjs better-sqlite3 count'];

test('better-sqlite3 does as in Node, and so does the next program', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('better-sqlite3', 'nocoi-better-sqlite3');
  const native = await runsInNode({ ...files, '.npmrc': 'ignore-scripts=true' }, LINES, baseURL);

  await page.goto('/no-coi-harness.html');
  const runs = await page.evaluate(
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
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const runs = [];
        for (const line of ['npm install --no-audit --no-fund', ...lines])
          runs.push(await project.run(line).completion);
        return runs.slice(1);
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: LINES },
  );
  for (const [at, run] of runs.entries()) {
    expect(run.exitCode, run.stderr).toBe(0);
    expect(run.stdout, run.stderr).toBe(native[at]?.out);
  }
});
