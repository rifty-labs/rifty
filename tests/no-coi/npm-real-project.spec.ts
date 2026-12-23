import {
  packageJson,
  printed,
  program,
  routeRecordedPackuments,
} from '../browser-unit/fixtures/npm-real-project/project.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

/** The no-COI half of `tests/browser-unit/npm-real-project.spec.ts`: one installer, another owner. */
test('no-COI: npm install --ignore-scripts and npm ci of an ordinary project run its program', async ({
  page,
}) => {
  await routeRecordedPackuments(page);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, packageJson, program }) => {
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
        const project = sandbox.project({ root: '/project' });
        await project.fs.writeFile('package.json', packageJson);
        await project.fs.writeFile('main.js', program);
        const run = async (line: string) => {
          const { exitCode, stdout, stderr } = await project.run(line).completion;
          return { exitCode, stdout, stderr };
        };
        const refused = await run('npm install');
        const install = await run('npm install --ignore-scripts');
        const lock = await project.fs.readFile('package-lock.json', 'utf8');
        const first = await run('node main.js');
        await project.fs.writeFile('.npmrc', 'ignore-scripts=true\n');
        await project.fs.writeFile('node_modules/stale.js', 'stale');
        const ci = await run('npm ci');
        return {
          refused,
          install,
          first,
          ci,
          second: await run('node main.js'),
          sameLock: (await project.fs.readFile('package-lock.json', 'utf8')) === lock,
          stale: await project.fs.readFile('node_modules/stale.js', 'utf8').then(
            () => true,
            () => false,
          ),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, packageJson, program },
  );
  expect(result.refused.exitCode).toBe(1);
  expect(result.refused.stderr).toContain('npm-client.lifecycle.prepare');
  expect(result.install.exitCode, result.install.stderr).toBe(0);
  expect(result.first).toMatchObject({ exitCode: 0, stdout: printed });
  expect(result.ci.exitCode, result.ci.stderr).toBe(0);
  expect(result.second).toMatchObject({ exitCode: 0, stdout: printed });
  expect(result).toMatchObject({ sameLock: true, stale: false });
});
