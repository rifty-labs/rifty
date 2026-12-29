// msw 2 and 3, nock 13, 14 and 15 on the no-COI tier print what they print under native Node: the programs of
// `browser-unit/request-mocks.spec.ts` (its vitest rows need isolation, compat `vitest.md`).
import { projectFiles, runsInNode } from '../browser-unit/native-project.ts';
import { outsideServer } from '../outside-server.ts';
import { expect, test } from './fixtures/test.ts';

const SCENARIOS = {
  'request-mocks': ['node msw.mjs', 'node nock.mjs', 'node nock.mjs nock-13'],
  'socket-mocks': ['node msw.mjs', 'node nock.mjs', 'node sockets.mjs'],
};

for (const [name, lines] of Object.entries(SCENARIOS))
  test(`msw and nock answer as in Node: ${name}`, async ({ page, baseURL }) => {
    test.setTimeout(300_000);
    const files = await projectFiles('request-mocks', `nocoi-${name}`);
    const outside = await outsideServer();
    try {
      const native = await runsInNode({ ...files, 'outside.txt': outside.own }, lines, baseURL);
      await page.goto('/no-coi-harness.html');
      const observed = await page.evaluate(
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
            const project = sandbox.project({ root: '/app' });
            for (const [file, text] of Object.entries(files))
              await project.fs.writeFile(file, text);
            const install = await project.run('npm install').completion;
            const runs = [];
            for (const line of lines) runs.push(await project.run(line).completion);
            return { coi: crossOriginIsolated, install, runs };
          } finally {
            sandbox.dispose();
          }
        },
        {
          root: process.cwd().replaceAll('\\', '/'),
          files: { ...files, 'outside.txt': outside.guest } as Record<string, string>,
          lines,
        },
      );
      expect(observed.coi).toBe(false);
      expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
      for (const [index, { line, exit, out, err }] of native.entries()) {
        const { exitCode, stdout, stderr } = observed.runs[index];
        expect([exitCode, stdout, stderr.trim()], line).toEqual([exit, out, err.join('\n')]);
      }
    } finally {
      outside.close();
    }
  });
