import {
  watchedEdits,
  watchedExpress,
} from '../browser-unit/fixtures/watch-mode/express-project.ts';
import { expect, test } from './fixtures/test.ts';

test('no-COI: npm run dev with node --watch: a server that failed starts after an edit, the preview follows each save, stop() frees the port', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, files, edits }) => {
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
      const get = async () => {
        const signal = AbortSignal.timeout(5000);
        return fetch('/preview/3112/', { cache: 'no-store', signal }).then(
          (response) => response.text(),
          String,
        );
      };
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [path, body] of Object.entries(files)) await project.fs.writeFile(path, body);
        const install = await project.run('npm install').completion;
        if (install.exitCode !== 0) throw new Error(install.stderr);

        const run = project.run('npm run dev');
        let out = '';
        const failed = new Promise<void>((resolve) =>
          run.onOutput(({ chunk }: { chunk: string }) => {
            out += chunk;
            if (out.includes('Failed running')) resolve();
          }),
        );
        await Promise.race([failed, run.completion]);
        const answers: string[] = [];
        for (const [path, text, answer] of edits) {
          await project.fs.writeFile(path, text);
          const end = performance.now() + 30_000;
          let last = await get();
          while (last !== answer && performance.now() < end) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            last = await get();
          }
          answers.push(last);
        }
        await run.stop();
        await run.completion;
        const probe = `node -e "require('http').get('http://localhost:3112/').on('error',e=>console.log(e.code))"`;
        const after = await project.run(probe).completion;
        return { out, answers, after: after.stdout, coi: crossOriginIsolated };
      } finally {
        await sandbox.dispose();
      }
    },
    { root: process.cwd(), files: watchedExpress(), edits: watchedEdits },
  );
  expect(result).toMatchObject({
    answers: watchedEdits.map(([, , answer]) => answer),
    after: 'ECONNREFUSED\n',
    coi: false,
  });
  expect(result.out.split('Restarting').length - 1, result.out).toBe(watchedEdits.length);
  expect(result.out).not.toContain('EADDRINUSE');
});
