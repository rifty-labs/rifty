// README §startBin: a `runtime.eval()` beside the resident bin is part of its process, which ends as Node's does:
// with nothing left to wait for. The Worker ends with it, so what the eval began is waited for too (ADR-0748 §6).
import { expect, test } from './fixtures/test.ts';

const BEATS = 12;
const WORK = {
  'an interval': `let n = 0; const t = setInterval(() => { console.log('beat'); if (++n === ${BEATS}) clearInterval(t); }, 100); void 0`,
  'a timer after each await': `(async () => { for (let n = 0; n < ${BEATS}; n++) { await new Promise((r) => setTimeout(r, 100)); console.log('beat'); } })(); void 0`,
  immediates: `const until = Date.now() + 1200; let n = 0; const go = () => { if (Date.now() < until) return void setImmediate(go); while (n++ < ${BEATS}) console.log('beat'); }; go(); void 0`,
};
for (const [name, work] of Object.entries(WORK))
  for (const when of ['before', 'beside'] as const)
    test(`no-COI: ${name} of an eval ${when} a resident bin that closes its server is waited for`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await page.goto('/no-coi-harness.html');
      const seen = await page.evaluate(
        async ({ root, work, when }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            skipServiceWorker: true,
            storage: { persistence: 'ephemeral' },
            toolchain: {
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          try {
            let out = '';
            const exited = new Promise((done) =>
              sandbox.runtime.on(
                (event: { type: string; chunk?: string; reason?: string; exitCode?: number }) => {
                  if (event.type === 'stdout') out += event.chunk;
                  if (event.type === 'exit') done([event.reason, event.exitCode]);
                },
              ),
            );
            const binPath = '/app/node_modules/.bin/serve';
            await sandbox.fs.writeFile(
              '/app/serve.cjs',
              "const s = require('http').createServer((q, r) => r.end('x')).listen(5197); setTimeout(() => s.close(), 300);",
            );
            await sandbox.fs.writeFile(
              binPath,
              "#!/usr/bin/env node\nimport('../../serve.cjs');\n",
            );
            if (when === 'before') await sandbox.runtime.eval(work);
            await sandbox.toolchain.startBin({ cwd: '/app', binPath, args: [], port: 5197 });
            if (when === 'beside') await sandbox.runtime.eval(work);
            return { end: await exited, beats: out.split('beat').length - 1 };
          } finally {
            sandbox.dispose();
          }
        },
        { root: process.cwd().replaceAll('\\', '/'), work, when },
      );
      expect(seen).toEqual({ end: ['exited', 0], beats: BEATS });
    });
