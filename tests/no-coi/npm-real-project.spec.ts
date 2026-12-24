import {
  packageJson,
  printed,
  program,
  routeRecordedPackuments,
} from '../browser-unit/fixtures/npm-real-project/project.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

/** The no-COI half of `tests/browser-unit/npm-real-project.spec.ts`: one installer, another owner. */
test('no-COI: npm install --ignore-scripts of an ordinary project runs its program', async ({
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
        const packages = async () =>
          (await project.fs.readdir('node_modules')).map((entry: { name: string }) => entry.name);
        const failed = await run('npm install');
        const written = await project.fs.readFile('package-lock.json', 'utf8');
        const install = await run('npm install --ignore-scripts');
        const lock = await project.fs.readFile('package-lock.json', 'utf8');
        const first = await run('node main.js');
        await project.fs.writeFile('.npmrc', 'ignore-scripts=true\n');
        const again = await run('npm install');
        const second = await run('node main.js');
        const relock = await project.fs.readFile('package-lock.json', 'utf8');
        const kept = await packages();
        const removed = await run('npm uninstall typescript');
        return {
          failed,
          install,
          first,
          again,
          second,
          locks: [written, lock, relock],
          kept,
          removed,
          left: await packages(),
          manifest: await project.fs.readFile('package.json', 'utf8'),
          third: await run('node main.js'),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, packageJson, program },
  );
  // The project asks for husky and does not depend on it: as in npm, packages and lock are there.
  expect(result.failed.exitCode, result.failed.stderr).toBe(127);
  expect(result.failed.stderr).toContain('npm error command sh -c husky');
  expect(result.install.exitCode, result.install.stderr).toBe(0);
  expect(result.first).toMatchObject({ exitCode: 0, stdout: printed });
  expect(result.again.exitCode, result.again.stderr).toBe(0);
  expect(result.second).toMatchObject({ exitCode: 0, stdout: printed });
  expect(new Set(result.locks).size).toBe(1);
  expect(result.kept).toContain('typescript');
  expect(result.removed.exitCode, result.removed.stderr).toBe(0);
  expect(result.removed.stdout).toContain('npm: removed typescript, left 5 package(s)');
  expect(result.left).not.toContain('typescript');
  expect(result.manifest).not.toContain('typescript');
  expect(result.third).toMatchObject({ exitCode: 0, stdout: printed });
});
