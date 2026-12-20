import { expect, test } from './fixtures/test.ts';

// #914: SDK `serviceWorkerScope` narrower than the host page.
const root = process.cwd().replaceAll('\\', '/');
const workerUrl = `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`;
const inScope = `/@fs${root}/packages/workbench/src/workers/`;

test('a narrow scope restarts with children and refuses preview', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, workerUrl, inScope }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        serviceWorkerScope: inScope,
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl },
      });
      try {
        await sandbox.fs.writeFile(
          '/narrow/parent.cjs',
          "require('node:child_process').fork('./child.cjs').on('exit', (code) => console.log('child', code));",
        );
        await sandbox.fs.writeFile(
          '/narrow/child.cjs',
          "console.log(require('node:fs').readFileSync(__filename, 'utf8').length);",
        );
        const run = () => sandbox.project({ root: '/narrow' }).run('node parent.cjs').completion;
        const before = await run();
        await sandbox.restart({ preview: { src: '' } });
        const after = await run();
        const preview = await sandbox.toolchain
          .startBin({ cwd: '/narrow', binPath: '/narrow/parent.cjs', args: [], port: 4173 })
          .then(
            () => 'resolved',
            (error: { name: string; feature?: string }) => `${error.name} ${error.feature}`,
          );
        return {
          controlled: navigator.serviceWorker.controller !== null,
          before,
          after,
          preview,
          features: sandbox.capabilityReport.features.filter((row: { feature: string }) =>
            ['child_process.spawn', 'toolchain.dev-hmr'].includes(row.feature),
          ),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, workerUrl, inScope },
  );
  expect(observed.controlled).toBe(false);
  for (const run of [observed.before, observed.after])
    expect(run).toMatchObject({ status: 'exited', exitCode: 0, stdout: '72\nchild 0\n' });
  expect(observed.preview).toBe('NotImplementedError sandbox.preview.service-worker-scope');
  expect(observed.features).toEqual([
    { feature: 'child_process.spawn', status: 'working' },
    {
      feature: 'toolchain.dev-hmr',
      status: 'throwing',
      error: { name: 'NotImplementedError', feature: 'sandbox.preview.service-worker-scope' },
    },
  ]);
});

test('a Worker URL outside the scope keeps the child refusal', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, workerUrl }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const warnings: string[] = [];
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        serviceWorkerScope: `/@fs${root}/tests/`,
        storage: { persistence: 'ephemeral' },
        logger: { warn: (line: string) => warnings.push(line), error: () => {} },
        toolchain: { workerUrl },
      });
      try {
        await sandbox.fs.writeFile(
          '/outside/probe.cjs',
          "try { require('node:child_process').spawn('node', ['probe.cjs']); } catch (error) { console.log(error.name, error.feature); }",
        );
        const project = sandbox.project({ root: '/outside' });
        return {
          warnings,
          child: await project.run('node probe.cjs').completion,
          ordinary: await project.run('echo usable').completion,
          spawn: sandbox.capabilityReport.features.find(
            (row: { feature: string }) => row.feature === 'child_process.spawn',
          ),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, workerUrl },
  );
  expect(observed.warnings).toEqual([
    expect.stringContaining('[rifty] no-COI children unavailable: Error: child Worker URL'),
  ]);
  expect(observed.child).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: 'NotImplementedError child_process.spawn.service-worker\n',
  });
  expect(observed.ordinary).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'usable\n' });
  expect(observed.spawn).toEqual({
    feature: 'child_process.spawn',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'child_process.spawn.service-worker' },
  });
});

test('a child the SW no longer intercepts refuses by name', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, workerUrl, inScope }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        serviceWorkerScope: inScope,
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl },
      });
      try {
        await sandbox.fs.writeFile(
          '/gone/parent.cjs',
          "const child = require('node:child_process').spawn('node', ['child.cjs']); child.stderr.on('data', (chunk) => process.stderr.write(chunk)); child.on('close', (code) => console.log('child-close', code));",
        );
        await sandbox.fs.writeFile('/gone/child.cjs', "console.log('child must not run');");
        // Host removes the registration after opening: new Workers are no longer intercepted.
        await (await navigator.serviceWorker.getRegistration(inScope))?.unregister();
        return await sandbox.project({ root: '/gone' }).run('node parent.cjs').completion;
      } finally {
        sandbox.dispose();
      }
    },
    { root, workerUrl, inScope },
  );
  expect(observed).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'child-close 1\n' });
  expect(observed.stderr).toContain('child_process.spawn.service-worker');
  expect(observed.stderr).not.toContain('child must not run');
});
