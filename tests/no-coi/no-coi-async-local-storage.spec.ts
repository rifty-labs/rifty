// ADR-0636: packages that keep an `AsyncLocalStorage` store across await run as in native Node.
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  ASYNC_LOCAL_STORAGE_LOCK,
  ASYNC_LOCAL_STORAGE_OUTPUT,
  ASYNC_LOCAL_STORAGE_PROGRAM,
} from '../e2e/fixtures/async-local-storage.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const exec = promisify(execFile);
const root = process.cwd().replaceAll('\\', '/');

test('Inquirer, OpenTelemetry and a request store in Express run as in native Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    'package.json': await readFile(
      join(root, 'tests/registry-locks', ASYNC_LOCAL_STORAGE_LOCK, 'package.json'),
      'utf8',
    ),
    'use.js': ASYNC_LOCAL_STORAGE_PROGRAM,
    ...registryLockFile('package-lock.json', ASYNC_LOCAL_STORAGE_LOCK),
  };

  const cwd = await mkdtemp(join(tmpdir(), 'rifty-async-local-storage-'));
  try {
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const flags = ['--no-audit', '--no-fund', '--ignore-scripts', '--cache', join(cwd, '.npm')];
    await exec('npm', ['install', ...flags, '--registry', `${baseURL}/npm-registry/`], { cwd });
    const native = await exec(process.execPath, ['use.js'], {
      cwd,
      env: { PATH: process.env.PATH }, // without Playwright's FORCE_COLOR
    });
    expect(native).toEqual({ stdout: ASYNC_LOCAL_STORAGE_OUTPUT, stderr: '' });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }

  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files }) => {
      const own = Promise.prototype.then;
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
        const project = sandbox.project({ root: '/als' });
        for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
        const install = await project.run('npm install').completion;
        const run = await project.run('node use.js').completion;
        // The embedder's page keeps the engine's promises.
        const pageOwn = Promise.prototype.then === own;
        return { coi: crossOriginIsolated, install, run, pageOwn };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files },
  );
  expect(observed.coi).toBe(false);
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  expect(observed.run, observed.run.stderr).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: ASYNC_LOCAL_STORAGE_OUTPUT,
  });
  expect(observed.pageOwn).toBe(true);
});

/** Reads the store after an `await`, in a reaction and in a microtask. */
const READS = `const seen = [];
  await null;
  seen.push(als.getStore());
  await Promise.resolve().then(() => seen.push(als.getStore()));
  await new Promise((done) => queueMicrotask(() => { seen.push(als.getStore()); done(); }));
  process.stdout.write(seen.join() + '\\n');`;
const KEEPS = `const { AsyncLocalStorage } = require('node:async_hooks');
const als = new AsyncLocalStorage();
als.run('kept', async () => { ${READS} });`;

test('an AsyncLocalStorage keeps its store in runtime.eval without a toolchain and beside one without net, in its programs too', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, source }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const out: Record<string, unknown> = {};
      for (const toolchain of [
        undefined,
        { workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-without-net-worker.ts` },
      ]) {
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { persistence: 'ephemeral' },
          ...(toolchain
            ? { toolchain }
            : { workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts` }),
        });
        try {
          const written = new Promise((resolve) =>
            sandbox.runtime.on((event: { type: string; chunk?: string }) => {
              if (event.type === 'stdout') resolve(event.chunk?.trim());
            }),
          );
          await sandbox.fs.writeFile('/als/keeps.cjs', source);
          if (toolchain) {
            const project = sandbox.project({ root: '/als' });
            out.program = (await project.run('node keeps.cjs').completion).stdout.trim();
          }
          const result = await sandbox.runtime.eval("require('/als/keeps.cjs'); undefined");
          out[toolchain ? 'beside' : 'alone'] = result.ok ? await written : result.error.message;
        } finally {
          sandbox.dispose();
        }
      }
      return out;
    },
    { root, source: KEEPS },
  );
  const kept = 'kept,kept,kept';
  expect(observed).toEqual({ alone: kept, program: kept, beside: kept });
});

for (const way of ['runBin', 'project.run'] as const) {
  // The realm runs one program at a time; an eval's code alone runs beside one.
  test(`a program of ${way} that ends takes no store from an eval's code beside it`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, way, beside }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          let resets = 0;
          let wrote = (_chunk: string | undefined): void => {};
          const written = new Promise((resolve) => {
            wrote = resolve;
          });
          sandbox.runtime.on((event: { type: string; chunk?: string; reason?: string }) => {
            if (event.type === 'stdout' && event.chunk?.includes(',')) wrote(event.chunk.trim());
            if (event.type === 'exit' && event.reason === 'reset') resets++;
          });
          await sandbox.fs.writeFile(
            '/als/node_modules/.bin/first',
            "#!/usr/bin/env node\nimport('../../first.cjs');\n",
          );
          await sandbox.fs.writeFile(
            '/als/first.cjs',
            `require('node:async_hooks').AsyncLocalStorage;
turns.first.resolve();
turns.entered.promise.then(() => { process.exitCode = 7; });`,
          );
          await sandbox.fs.writeFile('/als/beside.cjs', beside);
          const evaluated = [await sandbox.runtime.eval("require('/als/beside.cjs'); undefined")];
          const { exitCode } =
            way === 'runBin'
              ? await sandbox.toolchain.runBin({
                  cwd: '/als',
                  binPath: '/als/node_modules/.bin/first',
                  args: [],
                })
              : await sandbox.project({ root: '/als' }).run('node first.cjs').completion;
          evaluated.push(await sandbox.runtime.eval('turns.ended.resolve()'));
          return {
            evaluated: evaluated.map((result) => result.ok || result.error.message),
            exitCode,
            resets,
            store: await written,
          };
        } finally {
          sandbox.dispose();
        }
      },
      {
        root,
        way,
        beside: `globalThis.turns = {};
for (const name of ['first', 'entered', 'ended']) turns[name] = Promise.withResolvers();
turns.first.promise.then(() => {
  const { AsyncLocalStorage } = require('node:async_hooks');
  const als = new AsyncLocalStorage();
  als.run('kept', async () => {
    turns.entered.resolve();
    await turns.ended.promise;
    ${READS}
  });
});`,
      },
    );
    expect(observed).toEqual({
      evaluated: [true, true],
      exitCode: 7,
      resets: 0,
      store: 'kept,kept,kept',
    });
  });
}

/** A store around the page's server and around the eval's own `await`: read after an `await`, in a timer. */
const PAGE_SERVER = (port: number) => `const { AsyncLocalStorage } = require('node:async_hooks');
const als = new AsyncLocalStorage();
als.run('eval', async () => { await null; globalThis.read = String(als.getStore()); });
als.run('page', () => require('node:http').createServer(async (q, s) => {
  await null;
  setTimeout(() => s.end(String(als.getStore()) + ' ' + globalThis.read), 1);
}).listen(${port}, function () { console.log(String(this.address().port)); }));`;

test("the page's AsyncLocalStorage keeps its store after an await in runtime.eval's text and in its server's handler", async ({
  page,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-page-store-'));
  let native: string;
  try {
    await writeFile(join(cwd, 'page.cjs'), PAGE_SERVER(0));
    const server = spawn(process.execPath, ['page.cjs'], {
      cwd,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      const port = await new Promise<number>((done) =>
        server.stdout.once('data', (d) => done(Number(d))),
      );
      native = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    } finally {
      server.kill('SIGKILL');
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  expect(native).toBe('page eval');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, source }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const told = new Promise<string>((resolve) =>
          sandbox.runtime.on(
            (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
              for (const open of event.ports ?? [])
                if (open.port === 4589) resolve(open.previewUrl);
            },
          ),
        );
        const evaluated = await sandbox.runtime.eval(`${source}; void 0`);
        if (!evaluated.ok) return evaluated.error.message;
        return await (await fetch(await told)).text();
      } finally {
        sandbox.dispose();
      }
    },
    { root, source: PAGE_SERVER(4589) },
  );
  expect(observed).toBe(native);
});
