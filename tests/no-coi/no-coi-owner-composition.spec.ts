import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Route } from '@playwright/test';
import type { bakeApplicationPackage } from '../browser-unit/fixtures/snapshot-application-package.ts';
import { type Page, expect, test } from './fixtures/test.ts';

/**
 * ADR-0622: the no-COI owner runs with the composition its entry hands it. A composition without
 * the npm installer and the project command (fixture) refuses their ops by name, as the page sees
 * them; every base op works.
 */
const root = process.cwd().replaceAll('\\', '/');
const WORKER = `/@fs${root}/tests/no-coi/fixtures/no-coi-base-composition-worker.ts`;
const refusal = (feature: string, what: string, capability: string) =>
  `Not implemented: ${feature} (${what} is not in this sandbox: add the '${capability}' capability)`;
const NO_INSTALL = refusal('sandbox.toolchain.install', 'npm install', 'npm-install');
const NO_SHELL = refusal('sandbox.project.run', 'the shell', 'shell');
/** The parts this composition lacks: what the core would ask for if it named them itself. */
const UNCOMPOSED = /\/workers\/no-coi-(?:toolchain-install|install-claims|project-command)\.ts/u;

let baked: Awaited<ReturnType<typeof bakeApplicationPackage>>;
test.beforeAll(() => {
  baked = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(
          new URL('../browser-unit/fixtures/snapshot-application-package.ts', import.meta.url),
        ),
      ],
      { encoding: 'utf8', timeout: 30_000 },
    ),
  );
});

async function serveSnapshot(page: Page) {
  await page.route('**/composition-snapshot.tar.gz', (route) =>
    route.fulfill({ contentType: 'application/gzip', body: Buffer.from(baked.archive) }),
  );
}

test('a composition without the installer and the project command refuses them by name; base ops work', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await serveSnapshot(page);
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, worker, snapshotId, manifestText }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: worker },
      });
      const failure = (error: Error) => ({ name: error.name, message: error.message });
      const cwd = '/app';
      const bin = `${cwd}/node_modules/.bin/two-days`;
      try {
        await sandbox.fs.writeFile(`${cwd}/package.json`, manifestText);
        const install = await sandbox.toolchain
          .install({ cwd, registryUrl: 'http://127.0.0.1:1/npm-registry' })
          .then(() => 'installed', failure);
        const run = await sandbox.project({ root: cwd }).run('node -e 1').completion;
        await sandbox.toolchain.applySnapshot({
          cwd,
          snapshot: { assetUrl: '/composition-snapshot.tar.gz', snapshotId, templateId: 'opfs-ms' },
        });
        await sandbox.fs.writeFile(
          `${cwd}/two-days.cjs`,
          "require('node:fs').writeFileSync(process.argv[2], String(require('ms')('2 days')));\n",
        );
        // The linker's launcher shim: runs its import() target, resolved from the shim.
        await sandbox.fs.writeFile(bin, "import('../../two-days.cjs');\n");
        const text = (path: string) =>
          sandbox.fs.readFile(path).then((bytes: Uint8Array) => new TextDecoder().decode(bytes));
        const ran = await sandbox.toolchain.runBin({ cwd, binPath: bin, args: [`${cwd}/a.txt`] });
        await sandbox.toolchain.open({ cwd });
        const evaluation = await sandbox.runtime.eval(
          "require('node:fs').writeFileSync('/app/eval.txt', String(1 + 1))",
        );
        const evaluated = { ok: evaluation.ok, value: await text(`${cwd}/eval.txt`) };
        // Memory storage: the restart's Worker gets the files back through `restore`.
        await sandbox.restart({ preview: { src: '' } });
        const restored = await sandbox.toolchain.runBin({
          cwd,
          binPath: bin,
          args: [`${cwd}/b.txt`],
        });
        return {
          coi: crossOriginIsolated,
          install,
          run: { status: run.status, exitCode: run.exitCode, error: run.error },
          ran,
          a: await text(`${cwd}/a.txt`),
          evaluated,
          restored,
          b: await text(`${cwd}/b.txt`),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, worker: WORKER, snapshotId: baked.snapshotId, manifestText: baked.manifestText },
  );
  expect(result.coi).toBe(false);
  expect(result.install).toEqual({ name: 'NotImplementedError', message: NO_INSTALL });
  expect(result.run).toMatchObject({
    status: 'failed',
    exitCode: null,
    error: { name: 'NotImplementedError', message: NO_SHELL },
  });
  expect(result).toMatchObject({
    ran: { exitCode: 0 },
    a: '172800000',
    evaluated: { ok: true, value: '2' },
    restored: { exitCode: 0 },
    b: '172800000',
  });
  // The owner's requests are seen here, and none is a part the composition lacks.
  expect(asked.some((url) => url.includes('/workers/no-coi-owner-core.ts'))).toBe(true);
  expect(asked.filter((url) => UNCOMPOSED.test(url))).toEqual([]);
});

test('an absent part refuses while the program is still held', async ({ page, browserName }) => {
  test.skip(
    browserName !== 'chromium',
    'Playwright does not route Worker module requests in Firefox',
  );
  // An op that waited for what runs a program hangs here: the deadline is past this test's timeout.
  test.setTimeout(60_000);
  const held: Route[] = [];
  await page.route('**/workers/no-coi-owner-program.ts*', (route) => {
    held.push(route);
  });
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, worker }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        startupTimeoutMs: 600_000,
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: worker },
      });
      try {
        await sandbox.fs.writeFile('/app/package.json', '{"name":"app","version":"1.0.0"}\n');
        const install = await sandbox.toolchain
          .install({ cwd: '/app', registryUrl: 'http://127.0.0.1:1/npm-registry' })
          .then(
            () => 'installed',
            (error: Error) => ({ name: error.name, message: error.message }),
          );
        const run = await sandbox.project({ root: '/app' }).run('node -e 1').completion;
        return { install, run: { status: run.status, error: run.error } };
      } finally {
        sandbox.dispose();
      }
    },
    { root, worker: WORKER },
  );
  // Asked beside opening, never answered while both refused.
  expect(held.length).toBe(1);
  expect(result.install).toEqual({ name: 'NotImplementedError', message: NO_INSTALL });
  expect(result.run).toMatchObject({
    status: 'failed',
    error: { name: 'NotImplementedError', message: NO_SHELL },
  });
});

test('npm install in a project command without the installer exits 1 naming it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, worker }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: `${worker}?command` },
      });
      try {
        await sandbox.fs.writeFile('/app/package.json', '{"name":"app","version":"1.0.0"}\n');
        const echoed = await sandbox.project({ root: '/app' }).run('echo composed').completion;
        const npm = await sandbox.project({ root: '/app' }).run('npm install').completion;
        return {
          echoed: { status: echoed.status, stdout: echoed.stdout },
          npm: { status: npm.status, exitCode: npm.exitCode, stderr: npm.stderr, error: npm.error },
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, worker: WORKER },
  );
  expect(result.echoed).toEqual({ status: 'exited', stdout: 'composed\n' });
  // A shell command's throw: its stderr and exit 1, as any failed command in the shell.
  expect(result.npm).toEqual({ status: 'exited', exitCode: 1, stderr: `npm: ${NO_INSTALL}\n` });
});
