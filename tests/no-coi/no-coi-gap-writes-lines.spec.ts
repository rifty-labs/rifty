import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { cli, withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';
import { registry } from '../browser-unit/fixtures/npm-two-installers.ts';
import { expect, test } from './fixtures/test.ts';

const manifest = JSON.stringify({
  name: 'app',
  version: '1.0.0',
  scripts: { build: 'node a.js' },
  optionalDependencies: { 'optional-build': '1.0.0' },
  allowScripts: { 'optional-build': true },
});
const script = `require('node:fs').writeFileSync(__dirname + '/built', 'written');
new (require('node:worker_threads').Worker)('./worker.js', {execArgv:['--invalid-option']});`;

// npm itself forgives a failed optional install. The SDK still owes its caller the structured gap.
test('no-COI: a gap inside a shell line, npm script or optional install still fails the command', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await withRegistry(registry, async (dir, origin, node) => {
    writeFileSync(join(dir, 'app/package.json'), manifest);
    writeFileSync(join(dir, 'app/a.js'), script);
    await node([cli, 'install', '--no-audit', '--no-fund']);
    const built = readFileSync(join(dir, 'app/built'), 'utf8');
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    await page.goto('/no-coi-harness.html');
    const results = await page.evaluate(
      async ({ root, manifest, script }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = (await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { persistence: 'ephemeral' },
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        })) as ToolchainSandbox;
        try {
          const results = [];
          for (const [index, line] of [
            'node a.js || echo recovered',
            '(node a.js)',
            "trap 'echo cleanup' EXIT; node a.js",
            'npm run build',
            'npm install',
            'node globals.js',
            // The realm cannot take this binding back; the gap still keeps the files.
            `node -e "Object.defineProperty(globalThis, '__dirname', { value: 1, configurable: false }); require('./a.js')"`,
          ].entries()) {
            const project = sandbox.project({ root: `/app${index}` });
            await project.fs.writeFile('package.json', manifest);
            await project.fs.writeFile('a.js', script);
            await project.fs.writeFile(
              'globals.js',
              `globalThis.Promise = class extends Promise {};
globalThis.setTimeout = () => { throw new Error('guest timer'); };
${script}`,
            );
            const end = await project.run(line).completion;
            const built = await project.fs
              .readFile('built', 'utf8')
              .catch((error: { code: string }) => error.code);
            results.push({ line, end, built });
          }
          return results;
        } finally {
          await sandbox.dispose();
        }
      },
      { root: process.cwd(), manifest, script },
    );
    for (const { line, end, built: actual } of results) {
      expect.soft(end, line).toMatchObject({
        status: 'failed',
        exitCode: null,
        worker: 'replaced',
        error: { name: 'NotImplementedError', feature: 'worker_threads.Worker' },
        effects: { applied: 'yes', persistence: 'memory' },
      });
      expect.soft(end.stdout, line).not.toContain('recovered');
      expect.soft(actual, line).toEqual(built);
    }
  });
});
