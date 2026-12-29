import { LINKED_LINES, LINKED_PROJECT, linkedOnNode } from '../fixtures/npm-linked-project.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

/** The no-COI half of `tests/browser-unit/npm-linked-project.spec.ts`. */
test('no-COI: a project with `file:` dependencies installs and runs as on Node', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const { install, outputs } = await page.evaluate(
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
        const project = sandbox.project({ root: '/project' });
        for (const [path, text] of Object.entries(files)) {
          await project.fs.mkdir(path.split('/').slice(0, -1).join('/') || '.', {
            recursive: true,
          });
          await project.fs.writeFile(path, text);
        }
        const run = async (line: string) => await project.run(line).completion;
        const { exitCode, stderr } = await run('npm install');
        const outputs: string[] = [];
        for (const line of lines) {
          const { stdout, stderr } = await run(line);
          outputs.push(stdout + stderr);
        }
        return { install: { exitCode, stderr }, outputs };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: LINKED_PROJECT, lines: LINKED_LINES },
  );
  expect(install.exitCode, install.stderr).toBe(0);
  expect(outputs).toEqual(linkedOnNode());
});
