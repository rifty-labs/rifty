import { OUTPUT, PROGRAM, pageWithLogin } from '../fixtures/page-cookies.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project commands: the twin of browser-unit/page-cookies.
test('no-COI: a program neither sends the cookies of the page’s user nor sets any', async ({
  page,
  context,
  baseURL,
}) => {
  const site = await pageWithLogin(baseURL as string, context);
  const root = process.cwd().replaceAll('\\', '/');
  try {
    await page.goto(`${site.origin}/no-coi-harness.html`);
    const run = await page.evaluate(
      async ({ root, program, line }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          await sandbox.fs.writeFile('/app/package.json', '{"name":"page-cookies"}');
          await sandbox.fs.writeFile('/app/program.mjs', program);
          const { stdout, stderr } = await sandbox.project({ root: '/app' }).run(line).completion;
          return { stdout, stderr };
        } finally {
          sandbox.dispose();
        }
      },
      { root, program: PROGRAM, line: `node program.mjs ${site.origin}/cookies` },
    );
    expect(run.stdout, run.stderr).toBe(OUTPUT);
    expect(await site.names()).toEqual(['login', 'seen']);
  } finally {
    site.close();
  }
});
