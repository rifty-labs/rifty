import { answerInPause, pausedAnswers, slowRoute } from '../fixtures/preview-paused.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const PORT = 5201;
const MAIN = `import http from 'node:http';
const ran = [];
const server = http.createServer((req, res) => {
  ${slowRoute}
  res.setHeader('content-type', 'text/html');
  res.end('<!doctype html>');
});
server.listen(${PORT});`;

const closes = { method: 'POST', path: '/closes', status: 200, text: 'done' };
for (const { method, path = '/slow', ...said } of [...pausedAnswers, closes] as (typeof closes)[])
  test(`no-COI: a ${method} of ${path} whose answer comes while a debugger pauses the host`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const sandbox = await page.evaluateHandle(
      async ({ root, main }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        await sandbox.fs.writeFile('/app/main.mjs', main);
        const serve = "#!/usr/bin/env node\nimport('../../main.mjs');\n";
        await sandbox.fs.writeFile('/app/node_modules/.bin/serve', serve);
        return sandbox;
      },
      { root, main: MAIN },
    );
    try {
      const url: string = await sandbox.evaluate(
        async (sandbox, port) =>
          (
            await sandbox.toolchain.startBin({
              cwd: '/app',
              binPath: '/app/node_modules/.bin/serve',
              args: [],
              port,
            })
          ).previewUrl,
        PORT,
      );
      expect(await answerInPause(page, url, PORT, method, path)).toEqual(said);
    } finally {
      await sandbox.evaluate((sandbox) => sandbox.dispose());
    }
  });
