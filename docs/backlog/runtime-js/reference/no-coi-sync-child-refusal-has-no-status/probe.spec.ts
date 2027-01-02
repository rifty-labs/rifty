// Copy into tests/no-coi/ to run: `RIFTY_REGISTRY=live pnpm test:no-coi <name>` (live registry for sass-embedded).
import { expect, test } from './fixtures/test.ts';

const files = {
  'package.json':
    '{"name":"app","version":"1.0.0","devDependencies":{"sass":"npm:sass-embedded@1.100.0"}}\n',
  'in.scss': '.a { .b { color: red; } }\n',
  'child2.cjs':
    "try { require('node:child_process').execFileSync(process.execPath, ['missing.js'], { stdio: 'inherit' }); } catch (e) { console.log('caught', e.code, e.status); }\n",
  'launcher.cjs':
    "try { require('node:child_process').execFileSync(process.execPath, ['missing.js'], { stdio: 'inherit' }); } catch (e) { if (e.code) throw e; process.exitCode = e.status; }\n",
};
const LINES = [
  'node node_modules/sass/dist/bin/sass.js --version; echo rc=$?',
  'node_modules/.bin/sass in.scss; echo rc=$?',
  'node child2.cjs; echo rc=$?',
  'node launcher.cjs; echo rc=$?',
];
test('execFileSync refusal under a launcher', async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto('/no-coi-harness.html');
  const runs = await page.evaluate(
    async ({ root, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const out = [];
        for (const line of ['npm install', ...lines]) {
          const { status, exitCode, stdout, stderr } = await project.run(line).completion;
          out.push({ line, status, exitCode, stdout, stderr });
        }
        return out;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), files, lines: LINES },
  );
  console.log(JSON.stringify(runs, null, 1));
  expect(runs.length).toBe(LINES.length + 1);
});
