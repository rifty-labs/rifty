import { installRegistry } from './fixtures/npm-install-registry.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
let registry: Awaited<ReturnType<typeof installRegistry>>;
test.beforeAll(async () => {
  registry = await installRegistry();
});
test.afterAll(async () => {
  await registry.close();
});

test('a restart in memory keeps an install and the modes chmod -R gave it', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, registryUrl }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await sdk.createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl,
        },
      });
      const run = async (line: string) => {
        const { exitCode, stdout, stderr } = await sandbox.project({ root: '/project' }).run(line)
          .completion;
        return { exitCode, stdout, stderr };
      };
      try {
        await sandbox
          .project({ root: '/project' })
          .fs.writeFile(
            'package.json',
            '{"name":"a","version":"1.0.0","dependencies":{"ms":"2.0.0"}}',
          );
        const install = await run('npm install');
        const chmod = await run('chmod -R g+w .');
        const before = await run('ls -lA node_modules');
        await sandbox.restart({ preview: { src: '' } });
        const after = await run('ls -lA node_modules');
        return { install: install.exitCode, chmod, before, after };
      } finally {
        sandbox.dispose();
      }
    },
    { root, registryUrl: registry.origin },
  );
  expect(seen.install).toBe(0);
  expect(seen.chmod).toEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(seen.before.stdout).toMatch(/^-rw-rw-r-- .*\.rifty-install-stamp\.json$/m);
  // Mode and name: the record is written anew, with a new time.
  const modes = (stdout: string) => stdout.split('\n').map((line) => line.replace(/ .* /, ' '));
  expect(modes(seen.after.stdout)).toEqual(modes(seen.before.stdout));
});
