import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const ROUTE_ONLY_CHROMIUM = 'Playwright does not route Worker module requests in Firefox';

test('the toolchain Worker boots on a page no Service Worker controls yet; its children still run', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    let controlledAtStart: boolean | undefined;
    const toolchainReady = new Promise<void>((resolve) => {
      globalThis.Worker = new Proxy(Worker, {
        construct(target, args: ConstructorParameters<typeof Worker>) {
          controlledAtStart ??= navigator.serviceWorker.controller !== null;
          const worker = Reflect.construct(target, args) as Worker;
          worker.addEventListener('message', ({ data }) => {
            if (data.type === 'toolchain-ready') resolve();
          });
          return worker;
        },
      });
    });
    // The browser's registration, held until the Worker has finished its whole boot.
    const container = navigator.serviceWorker;
    const register = container.register.bind(container);
    container.register = async (...args) => {
      await toolchainReady;
      return register(...args);
    };
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    try {
      await sandbox.fs.writeFile('/order/child.cjs', "console.log('child ran');");
      await sandbox.fs.writeFile(
        '/order/parent.cjs',
        "require('node:child_process').spawn('node', ['child.cjs'], { stdio: 'inherit' });",
      );
      const done = await sandbox.project({ root: '/order' }).run('node parent.cjs').completion;
      return { controlledAtStart, swError: sandbox.swError, stdout: done.stdout };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(observed).toEqual({ controlledAtStart: false, stdout: 'child ran\n' });
});

test('a blob: wrapper Worker runs child processes on a first visit', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const entry = `${location.origin}/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`;
    const wrapper = new Blob([`import ${JSON.stringify(entry)};`], { type: 'text/javascript' });
    const controlled = navigator.serviceWorker.controller !== null;
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      toolchain: { workerUrl: URL.createObjectURL(wrapper) },
    });
    try {
      await sandbox.fs.writeFile('/order/child.cjs', "console.log('child ran');");
      await sandbox.fs.writeFile(
        '/order/parent.cjs',
        "require('node:child_process').spawn('node', ['child.cjs'], { stdio: 'inherit' });",
      );
      const done = await sandbox.project({ root: '/order' }).run('node parent.cjs').completion;
      return { controlled, stdout: done.stdout };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(observed).toEqual({ controlled: false, stdout: 'child ran\n' });
});

// `?source` below: from sources a part of the owner is a file a test can watch or withhold.
test('the owner fetches the child module itself, before any child starts', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
  await page.goto('/no-coi-harness.html');
  const fetched = page.waitForRequest(/no-coi-child-entry\.ts/, { timeout: 30_000 });
  await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
      },
    });
    Object.assign(globalThis, { openSandbox: sandbox });
  }, root);
  await fetched;
});

for (const fault of ['is not served', 'throws'] as const) {
  test(`an owner module that ${fault} rejects the opening with its reason, not the deadline`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
    await page.route('**/no-coi-recovery-tree.ts*', (route) =>
      fault === 'throws'
        ? route.fulfill({
            contentType: 'text/javascript',
            body: "export const applyRecoveryLinksAndModes = 0, applyRecoveryTimes = 0, readRecoveryTree = 0; throw new Error('owner graph fault');",
          })
        : route.abort(),
    );
    await page.goto('/no-coi-harness.html');
    const message = await page.evaluate(async (root) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      return await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
        },
      }).then(
        () => 'opened',
        (error: Error) => error.message,
      );
    }, root);
    expect(message).toContain('toolchain Worker crashed during handshake');
    expect(message).toMatch(fault === 'throws' ? /owner graph fault/ : /no-coi-toolchain-owner/);
  });
}

test('a child whose module is not served fails its own process and leaves the owner usable', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
  await page.route('**/no-coi-child-entry.ts*', (route) => route.abort());
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
      },
    });
    try {
      await sandbox.fs.writeFile('/fault/child.cjs', "console.log('child must not run');");
      await sandbox.fs.writeFile(
        '/fault/parent.cjs',
        `
const child = require('node:child_process').spawn('node', ['child.cjs']);
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', code => console.log('child-close', code));
`,
      );
      const project = sandbox.project({ root: '/fault' });
      return {
        failed: await project.run('node parent.cjs').completion,
        next: await project.run('echo still-usable').completion,
      };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(observed.failed).toMatchObject({ exitCode: 0, stdout: 'child-close 1\n' });
  expect(observed.failed.stderr).toContain('no-coi-child-entry');
  expect(observed.next).toMatchObject({ exitCode: 0, stdout: 'still-usable\n' });
});
