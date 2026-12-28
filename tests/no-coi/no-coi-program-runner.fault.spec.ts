import type { Route } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// ADR-0620: the owner fetches what runs a program beside opening; ready never waits for it.
/** `packages/runtime-js/src/internal/worker-startup-options.ts`: the documented default. */
const DEFAULT_STARTUP_TIMEOUT_MS = 10_000;
const root = process.cwd().replaceAll('\\', '/');
const ROUTE_ONLY_CHROMIUM = 'Playwright does not route Worker module requests in Firefox';
// `?source`: the Worker from sources, where what runs a program is a file of this name.
const PROGRAM = '**/workers/no-coi-owner-program.ts*';
const BIN = '/program-runner/node_modules/.bin/tool';
// The linker's launcher shim: runs its import() target, resolved from the shim.
const SHIM = "import('../../tool.cjs');\n";

/** Opens a sandbox and calls every program entry while the runner is held from it. */
function failedCalls(page: Page) {
  return page.evaluate(
    async ({ root, bin, shim, deadlineMs, packageLock }) => {
      const { createSandbox, sandboxErrorKind } = await import(
        `/@fs${root}/packages/rifty/src/index.ts`
      );
      const opening = performance.now();
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
        },
      });
      // A deadline counted from the opening's end would come after this.
      let pastOpeningDeadline = false;
      setTimeout(() => {
        pastOpeningDeadline = true;
      }, deadlineMs);
      Object.assign(globalThis, { runnerSandbox: sandbox });
      await sandbox.fs.writeFile('/program-runner/tool.cjs', 'console.log("ran");\n');
      await sandbox.fs.writeFile(bin, shim);
      const runBin = await sandbox.toolchain
        .runBin({ cwd: '/program-runner', binPath: bin, args: [] })
        .then(
          () => null,
          (error: Error) => ({
            name: error.name,
            message: error.message,
            kind: sandboxErrorKind(error),
          }),
        );
      const failedAfterMs = performance.now() - opening;
      const beforeOpeningDeadline = !pastOpeningDeadline;
      // A resident start that fails to load keeps the Worker: nothing ran.
      const startBin = await sandbox.toolchain
        .startBin({ cwd: '/program-runner', binPath: bin, args: [], port: 5174 })
        .then(
          () => null,
          (error: Error) => ({ name: error.name, message: error.message }),
        );
      const run = await sandbox.project({ root: '/program-runner' }).run('node -e 1').completion;
      const evaluated = await sandbox.runtime.eval('1 + 1');
      await sandbox.fs.writeFile('/program-runner/still.txt', 'fs works');
      // Install needs none of it: it runs in the realm Node's globals never reached.
      await sandbox.fs.writeFile(
        '/program-runner/package.json',
        JSON.stringify({ name: 'program-runner', dependencies: { nanoid: '3.3.18' } }),
      );
      if (packageLock !== undefined)
        await sandbox.fs.writeFile('/program-runner/package-lock.json', packageLock);
      const install = await sandbox.toolchain
        .install({ cwd: '/program-runner', registryUrl: '/npm-registry' })
        .then(
          async () =>
            JSON.parse(
              new TextDecoder().decode(
                await sandbox.fs.readFile('/program-runner/node_modules/nanoid/package.json'),
              ),
            ).version,
          (error: Error) => `${error.name}: ${error.message}`,
        );
      return {
        beforeOpeningDeadline,
        failedAfterMs,
        calls: {
          runBin,
          startBin,
          run: { status: run.status, name: run.error?.name, message: run.error?.message },
          eval: {
            ok: evaluated.ok,
            name: evaluated.error?.name,
            message: evaluated.error?.message,
          },
          read: new TextDecoder().decode(await sandbox.fs.readFile('/program-runner/still.txt')),
          install,
        },
      };
    },
    {
      root,
      bin: BIN,
      shim: SHIM,
      deadlineMs: DEFAULT_STARTUP_TIMEOUT_MS,
      packageLock: registryLock('nocoi-nanoid'),
    },
  );
}

function expectNamed(calls: unknown, reason: string): void {
  const named = {
    name: 'SandboxProgramLoadError',
    message: expect.stringMatching(new RegExp(`${reason}.*sandbox\\.restart\\(\\)`, 'u')),
  };
  expect(calls).toEqual({
    runBin: { ...named, kind: 'program-load' },
    startBin: named,
    run: { status: 'failed', ...named },
    eval: { ok: false, ...named },
    read: 'fs works',
    install: '3.3.18',
  });
}

/** With the runner reachable again, a restarted sandbox runs the bin. */
function restartAndRun(page: Page) {
  return page.evaluate(async (bin) => {
    const { runnerSandbox: sandbox } = globalThis as unknown as {
      runnerSandbox: {
        runtime: { on(listener: (event: { type: string; chunk?: string }) => void): void };
        restart(options: { preview: { src: string } }): Promise<unknown>;
        toolchain: {
          runBin(input: { cwd: string; binPath: string; args: string[] }): Promise<{
            exitCode: number;
          }>;
        };
        dispose(): void;
      };
    };
    let stdout = '';
    sandbox.runtime.on((event) => {
      if (event.type === 'stdout') stdout += event.chunk ?? '';
    });
    try {
      await sandbox.restart({ preview: { src: '' } });
      const { exitCode } = await sandbox.toolchain.runBin({
        cwd: '/program-runner',
        binPath: bin,
        args: [],
      });
      return { exitCode, stdout };
    } finally {
      sandbox.dispose();
    }
  }, BIN);
}

test('what runs a program fails to load: the program fails, fs works, restart recovers', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
  test.setTimeout(120_000);
  // An offline host: the opening's files came, this one does not.
  await page.route(PROGRAM, (route) => route.abort('internetdisconnected'));
  await page.goto('/no-coi-harness.html');
  expectNamed((await failedCalls(page)).calls, 'Failed to fetch dynamically imported module');
  await page.unroute(PROGRAM);
  expect(await restartAndRun(page)).toEqual({ exitCode: 0, stdout: 'ran\n' });
});

test('what runs a program never answers: the program fails at the startup deadline, not later', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
  test.setTimeout(120_000);
  // Accepted, never answered. On main, ready waited for it: the opening failed at this deadline.
  await page.route(PROGRAM, () => {});
  await page.goto('/no-coi-harness.html');
  const { beforeOpeningDeadline, failedAfterMs, calls } = await failedCalls(page);
  expectNamed(calls, 'startupTimeoutMs');
  // The deadline counts from the Worker's start: after `createSandbox` was called, not from the
  // opening's end.
  expect(failedAfterMs).toBeGreaterThanOrEqual(DEFAULT_STARTUP_TIMEOUT_MS);
  expect(beforeOpeningDeadline).toBe(true);
  await page.unroute(PROGRAM);
  expect(await restartAndRun(page)).toEqual({ exitCode: 0, stdout: 'ran\n' });
});

test('what reaches the owner before its program runner keeps its order', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
  test.setTimeout(120_000);
  let ask!: (route: Route) => void;
  const asked = new Promise<Route>((resolve) => {
    ask = resolve;
  });
  // Held until every message below has reached the owner.
  await page.route(PROGRAM, (route) => ask(route));
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, bin, shim }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
        },
      });
      let stdout = '';
      sandbox.runtime.on((event) => {
        if (event.type === 'stdout') stdout += event.chunk;
      });
      await sandbox.fs.writeFile(
        '/program-runner/tool.cjs',
        "process.stdin.once('data', (d) => { console.log('stdin', String(d).trim(), globalThis.order); process.exit(0); });\n",
      );
      await sandbox.fs.writeFile(bin, shim);
      const evaluated = sandbox.runtime.eval(
        "require('node:fs').writeFileSync('/program-runner/order.txt', 'eval-wrote'); globalThis.order = 'eval-first'; void 0",
      );
      // An fs request after the eval waits for it, not only for the runner.
      const read = sandbox.fs.readFile('/program-runner/order.txt');
      sandbox.runtime.writeStdin('sent-before\n');
      const ran = sandbox.toolchain.runBin({ cwd: '/program-runner', binPath: bin, args: [] });
      Object.assign(globalThis, {
        settled: Promise.all([evaluated, read, ran]).then(([evaluation, bytes, run]) => {
          sandbox.dispose();
          return {
            eval: evaluation.ok,
            read: new TextDecoder().decode(bytes),
            exitCode: run.exitCode,
            stdout,
          };
        }),
      });
    },
    { root, bin: BIN, shim: SHIM },
  );
  await (await asked).continue();
  const settled = await page.evaluate(
    () => (globalThis as unknown as { settled: Promise<unknown> }).settled,
  );
  // The program reads the stdin sent before it, after the eval.
  expect(settled).toEqual({
    eval: true,
    read: 'eval-wrote',
    exitCode: 0,
    stdout: 'stdin sent-before eval-first\n',
  });
});

test('a program waiting for its runner holds nothing that came before it', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
  test.setTimeout(120_000);
  let ask!: (route: Route) => void;
  const asked = new Promise<Route>((resolve) => {
    ask = resolve;
  });
  await page.route(PROGRAM, (route) => ask(route));
  await page.goto('/no-coi-harness.html');
  const held = await page.evaluate(
    async ({ root }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
        },
        // Held until both writes settle: one that waited for it would settle only at this
        // deadline, and the program after it would fail.
        startupTimeoutMs: 30_000,
      });
      const settled = (call: Promise<unknown>) =>
        call.then(
          () => 'settled',
          (error: Error) => error.name,
        );
      const project = sandbox.project({ root: '/program-runner' });
      // fs never waits for it, a project's neither.
      const projectFs = await settled(project.fs.writeFile('/program-runner/project.txt', 'p'));
      // A command waiting for it does not own the realm yet: fs and a later eval are not refused.
      const run = project.run('node -e 0').completion;
      const fs = await settled(sandbox.fs.writeFile('/program-runner/root.txt', 'r'));
      const evaluated = sandbox.runtime.eval('1 + 1');
      Object.assign(globalThis, {
        settled: Promise.all([run, evaluated]).then(([done, evaluation]) => {
          sandbox.dispose();
          return {
            run: { status: done.status, exitCode: done.exitCode },
            eval: evaluation.ok ? 'ok' : evaluation.error?.name,
          };
        }),
      });
      return { projectFs, fs };
    },
    { root },
  );
  expect(held).toEqual({ projectFs: 'settled', fs: 'settled' });
  await (await asked).continue();
  expect(
    await page.evaluate(() => (globalThis as unknown as { settled: Promise<unknown> }).settled),
  ).toEqual({ run: { status: 'exited', exitCode: 0 }, eval: 'ok' });
});
