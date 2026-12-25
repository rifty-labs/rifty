/** Packages that name the calling module run in a no-COI project command (ADR-0638). */
import { readFileSync } from 'node:fs';
import { CALLSITES_OUTPUT, callsitesFiles } from '../fixtures/callsites.ts';
import { registryLock } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const PACKAGE_JSON = readFileSync(
  new URL('../registry-locks/nocoi-callsites/package.json', import.meta.url),
  'utf8',
);

test('no-COI: callers are found by file name', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, lock }) => {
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
      try {
        const project = sandbox.project({ root: '/callsites' });
        await project.fs.mkdir('lib', { recursive: true });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        if (lock !== undefined) await project.fs.writeFile('package-lock.json', lock);
        const ends: { exitCode: number | null; out: string }[] = [];
        for (const line of ['npm install', 'node main.js']) {
          const end = await project.run(line).completion;
          ends.push({ exitCode: end.exitCode, out: end.stdout + end.stderr });
        }
        return { coi: crossOriginIsolated, ends };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      files: { ...callsitesFiles, 'package.json': PACKAGE_JSON },
      lock: registryLock('nocoi-callsites'),
    },
  );
  expect(observed.coi).toBe(false);
  const [install, main] = observed.ends;
  expect(install?.exitCode, install?.out).toBe(0);
  expect(main).toEqual({ exitCode: 0, out: CALLSITES_OUTPUT });
});
