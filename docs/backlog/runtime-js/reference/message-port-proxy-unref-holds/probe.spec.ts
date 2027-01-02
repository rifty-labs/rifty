// Copy into tests/no-coi/ to run: `pnpm test:no-coi <name>`. Node: `node fallback.mjs`, `node ref.mjs` with the same texts.
import { expect, test } from './fixtures/test.ts';

const files = {
  'fallback.mjs': `const { port1, port2 } = new MessageChannel();
port1.on('message', () => {});
try { console.log('proxy.unref() ->', new Proxy(port1, {}).unref()); } catch (e) { console.log('proxy.unref() throws', e.constructor.name); port1.unref(); }
console.log('end of main');
`,
  'ref.mjs': `const { port1, port2 } = new MessageChannel();
port1.ref();
const p = new Proxy(port1, {});
for (const m of ['unref', 'hasRef']) {
  try { console.log(\`proxy.\${m}() ->\`, p[m]()); } catch (e) { console.log(\`proxy.\${m}() throws\`, e.constructor.name, e.message); }
}
console.log('port1.hasRef()', port1.hasRef());
port1.close(); port2.close();
`,
};
test('MessagePort unref through a Proxy', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/no-coi-harness.html');
  const runs = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const out = [];
        for (const line of ['node ref.mjs', 'node fallback.mjs']) {
          const run = project.run(line);
          const at = await Promise.race([
            run.completion,
            new Promise((r) => setTimeout(() => r('not ended at 5 s'), 5000)),
          ]);
          const end = typeof at === 'string' ? await run.stop() : at;
          out.push({
            line,
            at5s: typeof at === 'string' ? at : 'ended',
            status: end.status,
            exitCode: end.exitCode,
            stdout: end.stdout,
          });
        }
        return out;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), files },
  );
  console.log(JSON.stringify(runs, null, 1));
  expect(runs.length).toBe(2);
});
