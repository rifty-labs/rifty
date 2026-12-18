import type { Route } from '@playwright/test';
import { expect, test } from './fixtures/test.ts';

// ADR-0620: the owner fetches what runs a program right after ready.
const root = process.cwd().replaceAll('\\', '/');
const ROUTE_ONLY_CHROMIUM = 'Playwright does not route Worker module requests in Firefox';
const PROGRAM = '**/workers/no-coi-owner-program.ts*';
const BIN = '/after-ready/node_modules/.bin/tool';
// The linker's launcher shim: runs its import() target, resolved from the shim.
const SHIM = "import('../../tool.cjs');\n";

test('what runs a program fails to load after ready: the program fails, fs works, restart recovers', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
  test.setTimeout(120_000);
  // An offline host: the opening's files came, this one does not.
  await page.route(PROGRAM, (route) => route.abort('internetdisconnected'));
  await page.goto('/no-coi-harness.html');
  const failed = await page.evaluate(
    async ({ root, bin, shim }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      Object.assign(globalThis, { afterReady: sandbox });
      await sandbox.fs.writeFile('/after-ready/tool.cjs', 'console.log("ran");\n');
      await sandbox.fs.writeFile(bin, shim);
      const runBin = await sandbox.toolchain
        .runBin({ cwd: '/after-ready', binPath: bin, args: [] })
        .then(
          () => null,
          (error: Error) => ({ name: error.name, message: error.message }),
        );
      // A resident start that fails to load keeps the Worker: nothing ran.
      const startBin = await sandbox.toolchain
        .startBin({ cwd: '/after-ready', binPath: bin, args: [], port: 5174 })
        .then(
          () => null,
          (error: Error) => ({ name: error.name, message: error.message }),
        );
      const run = await sandbox.project({ root: '/after-ready' }).run('node -e 1').completion;
      const evaluated = await sandbox.runtime.eval('1 + 1');
      await sandbox.fs.writeFile('/after-ready/still.txt', 'fs works');
      return {
        runBin,
        startBin,
        run: { status: run.status, name: run.error?.name, message: run.error?.message },
        eval: { ok: evaluated.ok, name: evaluated.error?.name, message: evaluated.error?.message },
        read: new TextDecoder().decode(await sandbox.fs.readFile('/after-ready/still.txt')),
      };
    },
    { root, bin: BIN, shim: SHIM },
  );
  const named = {
    name: 'SandboxProgramLoadError',
    message: expect.stringContaining('sandbox.restart()'),
  };
  expect(failed).toEqual({
    runBin: named,
    startBin: named,
    run: { status: 'failed', ...named },
    eval: { ok: false, ...named },
    read: 'fs works',
  });

  await page.unroute(PROGRAM);
  const recovered = await page.evaluate(async (bin) => {
    const { afterReady: sandbox } = globalThis as unknown as {
      afterReady: {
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
        cwd: '/after-ready',
        binPath: bin,
        args: [],
      });
      return { exitCode, stdout };
    } finally {
      sandbox.dispose();
    }
  }, BIN);
  expect(recovered).toEqual({ exitCode: 0, stdout: 'ran\n' });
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
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      let stdout = '';
      sandbox.runtime.on((event) => {
        if (event.type === 'stdout') stdout += event.chunk;
      });
      await sandbox.fs.writeFile(
        '/after-ready/tool.cjs',
        "process.stdin.once('data', (d) => { console.log('stdin', String(d).trim(), globalThis.order); process.exit(0); });\n",
      );
      await sandbox.fs.writeFile(bin, shim);
      const evaluated = sandbox.runtime.eval(
        "require('node:fs').writeFileSync('/after-ready/order.txt', 'eval-wrote'); globalThis.order = 'eval-first'; void 0",
      );
      // An fs request after the eval waits for it, not only for the runner.
      const read = sandbox.fs.readFile('/after-ready/order.txt');
      sandbox.runtime.writeStdin('sent-before\n');
      const ran = sandbox.toolchain.runBin({ cwd: '/after-ready', binPath: bin, args: [] });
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
