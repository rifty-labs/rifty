/** `npx <package>` of an installed scoped package in a no-COI project command. */
import { registryLock } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

test('no-COI: npx starts an installed scoped package by its name', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, lock }) => {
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
        const project = sandbox.project({ root: '/npx-packages' });
        await project.fs.writeFile(
          'package.json',
          '{"name":"npx-packages","private":true,"devDependencies":{"@babel/parser":"7.29.21"}}',
        );
        if (lock !== undefined) await project.fs.writeFile('package-lock.json', lock);
        await project.fs.writeFile('in.js', 'let a;');
        const ends: { exitCode: number | null; out: string }[] = [];
        for (const line of ['npm install', 'npx @babel/parser in.js', 'npx @babel/none']) {
          const end = await project.run(line).completion;
          ends.push({ exitCode: end.exitCode, out: end.stdout + end.stderr });
        }
        return { coi: crossOriginIsolated, ends };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), lock: registryLock('nocoi-npx-packages') },
  );
  expect(observed.coi).toBe(false);
  const [install, parser, none] = observed.ends;
  expect(install?.exitCode, install?.out).toBe(0);
  expect(parser?.exitCode, parser?.out).toBe(0);
  expect(JSON.parse(parser?.out ?? '')).toMatchObject({
    type: 'File',
    program: { body: [{ type: 'VariableDeclaration', kind: 'let' }] },
  });
  expect(none?.out).toContain('Not implemented: shell.npx.acquire');
});
