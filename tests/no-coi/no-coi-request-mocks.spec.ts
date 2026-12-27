// msw 2, nock 13 and nock 14 on the no-COI tier print what they print under native Node: the programs of
// `browser-unit/request-mocks.spec.ts` (its vitest rows need isolation, compat `vitest.md`).
import { projectFiles, runsInNode } from '../browser-unit/native-project.ts';
import { outsideServer } from '../outside-server.ts';
import { expect, test } from './fixtures/test.ts';

const LINES = ['node msw.mjs', 'node nock.mjs', 'node nock.mjs nock-13'];
/** The page's `XMLHttpRequest` is in sight here, and axios asks it: `backlog/runtime-js/guest-browser-only-globals.md`. */
const NO_DOCUMENT = 'throws ReferenceError  Document is not defined';
const DECLARED: Record<string, string> = {
  axios: NO_DOCUMENT,
  'axios POST': NO_DOCUMENT,
  'error axios': NO_DOCUMENT,
  // Their three mocks stay unused.
  'done and pending': '[4,0]',
  'own server: axios': NO_DOCUMENT,
};
const declared = (out: string): string =>
  out
    .split('\n')
    .map((line) => {
      const name = Object.keys(DECLARED).find((it) => line.startsWith(`${it}: `));
      return name === undefined ? line : `${name}: ${DECLARED[name]}`;
    })
    .join('\n');

test('msw and nock answer as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('request-mocks', 'nocoi-request-mocks');
  const outside = await outsideServer();
  try {
    const native = await runsInNode({ ...files, 'outside.txt': outside.own }, LINES, baseURL);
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
          for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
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
        lines: LINES,
      },
    );
    expect(observed.coi).toBe(false);
    expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
    for (const [index, { line, exit, out, err }] of native.entries()) {
      const { exitCode, stdout, stderr } = observed.runs[index];
      expect([exitCode, stdout, stderr.trim()], line).toEqual([
        exit,
        line === 'node nock.mjs' ? declared(out) : out,
        err.join('\n'),
      ]);
    }
  } finally {
    outside.close();
  }
});
