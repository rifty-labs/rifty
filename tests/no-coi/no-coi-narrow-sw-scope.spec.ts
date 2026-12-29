import { type Page, expect, test } from './fixtures/test.ts';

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
          .startBin({
            cwd: '/narrow',
            binPath: '/narrow/parent.cjs',
            args: [],
            port: 4173,
          })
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
    expect(run).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stdout: '72\nchild 0\n',
    });
  expect(observed.preview).toBe('NotImplementedError sandbox.preview.service-worker-scope');
  expect(observed.features).toEqual([
    { feature: 'child_process.spawn', status: 'working' },
    {
      feature: 'toolchain.dev-hmr',
      status: 'throwing',
      error: {
        name: 'NotImplementedError',
        feature: 'sandbox.preview.service-worker-scope',
      },
    },
  ]);
});

// Preview needs both inside the scope: the page (READY goes to its controller) and `/preview/`.
for (const { scope, controlled } of [
  { scope: '/no-coi-harness', controlled: true },
  { scope: '/preview/', controlled: false },
])
  test(`preview refuses when the scope holds only ${controlled ? 'the page' : '/preview/'}`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, workerUrl, scope }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          serviceWorkerScope: scope,
          storage: { persistence: 'ephemeral' },
          logger: { warn: () => {}, error: () => {} },
          toolchain: { workerUrl },
        });
        try {
          await sandbox.fs.writeFile(
            '/inside/node_modules/server/cli.js',
            "require('node:http').createServer((req, res) => res.end('resident')).listen(4174);",
          );
          const binPath = '/inside/node_modules/.bin/server';
          await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../server/cli.js');\n");
          const preview = await sandbox.toolchain
            .startBin({ cwd: '/inside', binPath, args: [], port: 4174 })
            .then(
              async (resident: { previewUrl: string }) => {
                // Preview is a navigation: matched by its own URL, not served by the page's controller.
                const frame = document.createElement('iframe');
                const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
                frame.src = resident.previewUrl;
                document.body.append(frame);
                await loaded;
                return `resolved: ${frame.contentDocument?.body.textContent?.slice(0, 40)}`;
              },
              (error: { name: string; feature?: string }) => `${error.name} ${error.feature}`,
            );
          return {
            controlled: navigator.serviceWorker.controller !== null,
            preview,
            hmr: sandbox.capabilityReport.features.find(
              (row: { feature: string }) => row.feature === 'toolchain.dev-hmr',
            ),
          };
        } finally {
          sandbox.dispose();
        }
      },
      { root, workerUrl, scope },
    );
    expect(observed.controlled).toBe(controlled);
    expect(observed.preview).toBe('NotImplementedError sandbox.preview.service-worker-scope');
    expect(observed.hmr).toEqual({
      feature: 'toolchain.dev-hmr',
      status: 'throwing',
      error: {
        name: 'NotImplementedError',
        feature: 'sandbox.preview.service-worker-scope',
      },
    });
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
        logger: {
          warn: (line: string) => warnings.push(line),
          error: () => {},
        },
        toolchain: { workerUrl },
      });
      try {
        await sandbox.fs.writeFile(
          '/outside/probe.cjs',
          "require('node:child_process').spawn('node', ['probe.cjs']).on('error', error => console.log(error.name, error.feature));",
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
  expect(observed.ordinary).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: 'usable\n',
  });
  expect(observed.spawn).toEqual({
    feature: 'child_process.spawn',
    status: 'throwing',
    error: {
      name: 'NotImplementedError',
      feature: 'child_process.spawn.service-worker',
    },
  });
});

// What answers a child request the SW no longer intercepts: the host's server or proxy (#914).
const hostAnswers: {
  name: string;
  answer?: { status: number; contentType: string; body: Buffer };
}[] = [
  { name: 'the dev server' },
  ...[400, 502, 503, 504].map((status) => ({
    name: `a host ${status}`,
    answer: { status, contentType: 'text/plain', body: Buffer.from('host') },
  })),
  {
    name: 'a host 200 with a binary body',
    answer: {
      status: 200,
      contentType: 'application/octet-stream',
      body: Buffer.from([0x42]),
    },
  },
  {
    name: 'a host page fallback',
    answer: {
      status: 200,
      contentType: 'text/html',
      body: Buffer.from('<!doctype html>'),
    },
  },
];
// Its answers come through the Service Worker only where its browser has no file for them (ADR-0737 §6).
const fixtures = `/@fs${root}/tests/no-coi/fixtures/`;
const throughServiceWorker = {
  workerUrl: `${fixtures}no-coi-toolchain-worker-without-unsafe-handles.ts`,
  scope: fixtures,
};
/** Its child, started after the host removed the registration: new Workers are no longer intercepted. */
const afterUnregister = (page: Page, given: { workerUrl: string; scope: string }) =>
  page.evaluate(
    async ({ root, workerUrl, scope }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        serviceWorkerScope: scope,
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl },
      });
      try {
        await sandbox.fs.writeFile(
          '/gone/parent.cjs',
          "const child = require('node:child_process').spawn('node', ['child.cjs']); child.stdout.on('data', (chunk) => process.stdout.write(chunk)); child.stderr.on('data', (chunk) => process.stderr.write(chunk)); child.on('close', (code) => console.log('child-close', code));",
        );
        await sandbox.fs.writeFile('/gone/child.cjs', "console.log('child ran');");
        await (await navigator.serviceWorker.getRegistration(scope))?.unregister();
        const run = await sandbox.project({ root: '/gone' }).run('node parent.cjs').completion;
        return { controlled: navigator.serviceWorker.controller !== null, run };
      } finally {
        sandbox.dispose();
      }
    },
    { root, ...given },
  );

test('a child the SW no longer intercepts runs where its answers come by a file', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'only Chromium has such handles');
  let asked = 0;
  await page.route('**/__rifty_sync_fs/**', (route) => {
    asked += 1;
    return route.fulfill({ status: 404 });
  });
  await page.goto('/no-coi-harness.html');
  const observed = await afterUnregister(page, { workerUrl, scope: inScope });
  expect(observed.controlled).toBe(false);
  expect(asked).toBe(0);
  expect(observed.run).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: 'child ran\nchild-close 0\n',
    stderr: '',
  });
});

for (const { name, answer } of hostAnswers)
  test(`a child the SW no longer intercepts refuses by name (${name})`, async ({ page }) => {
    let answered = 0;
    if (answer !== undefined)
      await page.route('**/__rifty_sync_fs/**', (route) => {
        answered += 1;
        return route.fulfill(answer);
      });
    await page.goto('/no-coi-harness.html');
    const observed = await afterUnregister(page, throughServiceWorker);
    expect(observed.controlled).toBe(false);
    // The host's answer, not the dev server's, reached the child.
    if (answer !== undefined) expect(answered).toBeGreaterThan(0);
    expect(observed.run).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stdout: 'child-close 1\n',
    });
    // Not "child filesystem transport failed"; WebKit's stack omits the `NotImplementedError:` head.
    expect(observed.run.stderr).toContain(
      'Not implemented: child_process.spawn.service-worker (the rifty Service Worker did not intercept',
    );
    expect(observed.run.stderr).not.toContain('child ran');
  });
