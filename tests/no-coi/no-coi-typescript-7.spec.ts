/**
 * TypeScript 7's `tsc` without cross-origin isolation: its wasip1 build runs in its place
 * (ADR-0614), fetched by the first program that is tsc, not by one beside an installed typescript.
 * Expected output and exit codes: the native 7.1.2 on Node 24.16.0, 2026-12-23. The terminal and a
 * whole react-ts project: `tests/browser-unit/typescript-7.spec.ts`.
 */
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { routeTscTwin, scenarioFile } from '../browser-unit/fixtures/tsc-twin.ts';
import { expect, test } from './fixtures/test.ts';

test('tsc 7 checks, emits and fails a project from npx and an npm script', async ({ page }) => {
  test.setTimeout(180_000);
  const twin = await routeTscTwin(page);
  await page.goto('/no-coi-harness.html');
  const manifest = JSON.parse(scenarioFile('bu-typescript-7', 'package.json'));
  const observed = await page.evaluate(
    async ({ root, origin, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [path, text] of Object.entries(files)) await project.fs.writeFile(path, text);
        const run = async (line: string) => {
          const { exitCode, stdout, stderr } = await project.run(line).completion;
          return { exitCode, stdout, stderr };
        };
        const twins = () =>
          performance.getEntriesByType('resource').filter(({ name }) => name.includes('wasip1'))
            .length;
        const install = await run('npm install');
        const other = await run('node -p 1');
        const before = twins();
        const version = await run('npx tsc --version');
        const emit = await run('npm run build');
        const js = await project.fs.readFile('out/index.js', 'utf8');
        await project.fs.writeFile('index.ts', 'export const count: number = "3";\n');
        return {
          coi: crossOriginIsolated,
          ...{ install, other, before, version, emit, js },
          bad: await run('npx tsc --noEmit'),
          script: await run('npm run build'),
        };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      origin: new URL(registryUpstream({})).origin,
      files: {
        'package.json': JSON.stringify({ ...manifest, scripts: { build: 'tsc -p .' } }),
        'package-lock.json': scenarioFile('bu-typescript-7', 'package-lock.json'),
        'tsconfig.json': JSON.stringify({ compilerOptions: { outDir: 'out', types: [] } }),
        'index.ts': 'export const count: number = 3;\n',
      },
    },
  );
  const error = "index.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  expect(observed.coi).toBe(false);
  expect(observed.install.exitCode, observed.install.stderr).toBe(0);
  expect(observed.other).toEqual({ exitCode: 0, stdout: '1\n', stderr: '' });
  expect(observed.before).toBe(0);
  expect(observed.version).toEqual({ exitCode: 0, stdout: 'Version 7.1.2\n', stderr: '' });
  expect(observed.emit.exitCode, observed.emit.stderr).toBe(0);
  expect(observed.js).toBe('export const count = 3;\n');
  expect(observed.bad).toEqual({ exitCode: 2, stdout: error, stderr: '' });
  expect(observed.script.exitCode).toBe(2);
  expect(observed.script.stdout).toContain(error);
  expect(twin).toEqual(['', '/-/typescript-wasip1-wasm-7.1.2.tgz']);
});
