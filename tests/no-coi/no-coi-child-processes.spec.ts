import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { childProgramEntries, childProgramFiles } from '../browser-unit/fixtures/child-programs.ts';
import { childProcessFiles } from './fixtures/child-process-programs.ts';
import { expect, test } from './fixtures/test.ts';

const exec = promisify(execFile);
const shared = Object.keys(childProgramFiles).filter((path) => path in childProcessFiles);
if (shared.length > 0) throw new Error(`two child programs share a file name: ${shared.join(' ')}`);
const root = process.cwd().replaceAll('\\', '/');
const coiPort = Number(process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412);
const archive = join(
  root,
  'tests/integration/fixtures/registry/rollup-companions/packages/esbuild-wasm-0.28.0.tgz',
);
const upstreamFiles = [
  'package.json',
  'lib/main.js',
  'bin/esbuild',
  'wasm_exec_node.js',
  'wasm_exec.js',
  'esbuild.wasm',
];

/** They start no child. */
const CHILDLESS = new Set(['auto-select-family.cjs', 'tls-classes.cjs', 'dns-resolve-failure.cjs']);
const cases: {
  entry: string;
  persistence: 'preferred' | 'ephemeral';
  relative?: boolean;
  coi?: boolean;
  wrapper?: boolean;
  narrow?: boolean;
  guarded?: boolean;
  published?: boolean;
  serviceWorker?: boolean;
}[] = [
  ...[
    'parent.cjs',
    'esbuild.cjs',
    'errors.cjs',
    'fatal.cjs',
    'fs-signal.cjs',
    'kill.cjs',
    'nested.cjs',
    'fork.cjs',
    'disconnect.cjs',
    'send-disconnect.cjs',
    'signal.cjs',
    'process-kill.cjs',
    'close-authority.cjs',
    'snapshot.cjs',
    'unref-pipes.cjs',
    'open-file.cjs',
    'open-races.cjs',
    'tick-owner.cjs',
    'deep-signal.cjs',
    'ended-parent.cjs',
    'killed-writer.cjs',
  ].map((entry) => ({ entry, persistence: 'preferred' as const })),
  // ADR-0673: a child realm that constructs a Worker throws, so these trees fail unless the owner does.
  ...['nested.cjs', 'deep-signal.cjs', 'ended-parent.cjs', 'killed-writer.cjs'].map((entry) => ({
    entry,
    persistence: 'ephemeral' as const,
    guarded: true,
  })),
  ...['parent.cjs', 'esbuild.cjs', ...childProgramEntries].map((entry) => ({
    entry,
    persistence: 'ephemeral' as const,
  })),
  { entry: 'parent.cjs', persistence: 'ephemeral', relative: true },
  { entry: 'parent.cjs', persistence: 'ephemeral', coi: true },
  { entry: 'parent.cjs', persistence: 'ephemeral', wrapper: true },
  { entry: 'send-disconnect.cjs', persistence: 'ephemeral', wrapper: true },
  // #914: the page is outside the SW scope; only the Worker URL is inside it.
  ...['parent.cjs', 'esbuild.cjs', 'nested.cjs'].map((entry) => ({
    entry,
    persistence: 'ephemeral' as const,
    narrow: true,
  })),
  // Without `readwrite-unsafe` handles: the answers come through the Service Worker (ADR-0737 §6).
  ...[
    'parent.cjs',
    'esbuild.cjs',
    'errors.cjs',
    'fs-signal.cjs',
    'kill.cjs',
    'nested.cjs',
    'ended-parent.cjs',
    'killed-writer.cjs',
    'open-file.cjs',
    'open-races.cjs',
  ].map((entry) => ({ entry, persistence: 'ephemeral' as const, serviceWorker: true })),
];
for (const {
  entry,
  persistence,
  relative = false,
  coi = false,
  wrapper = false,
  narrow = false,
  guarded = false,
  serviceWorker = false,
} of cases) {
  test(`no-COI child processes match Node: ${entry} (${persistence}${relative ? ', relative URL' : ''}${coi ? ', COI host' : ''}${wrapper ? ', dynamic wrapper' : ''}${narrow ? ', narrow SW scope' : ''}${guarded ? ', no Worker from a guest realm' : ''}${serviceWorker ? ', answers by the Service Worker' : ''})`, async ({
    page,
    browserName,
  }) => {
    test.setTimeout(120_000);
    const directory = await mkdtemp(join(tmpdir(), 'rifty-no-coi-child-'));
    try {
      const files: Record<string, string> = {};
      for (const [path, source] of Object.entries({ ...childProcessFiles, ...childProgramFiles })) {
        await mkdir(dirname(join(directory, path)), { recursive: true });
        await writeFile(join(directory, path), source);
        files[path] = Buffer.from(source).toString('base64');
      }
      if (entry === 'esbuild.cjs') {
        const target = join(directory, 'node_modules/esbuild-wasm');
        await mkdir(target, { recursive: true });
        await exec('tar', ['-xzf', archive, '-C', target, '--strip-components=1']);
        for (const path of upstreamFiles) {
          files[`node_modules/esbuild-wasm/${path}`] = (
            await readFile(join(target, path))
          ).toString('base64');
        }
      }
      const oracle = await exec(process.execPath, [entry], {
        cwd: directory,
        timeout: 20_000,
        env: { NO_COLOR: '1', PATH: dirname(process.execPath) },
      });
      await test.info().attach('node-oracle', {
        body: JSON.stringify({ version: process.version, entry, ...oracle }),
        contentType: 'application/json',
      });
      await page.goto(
        coi ? `http://localhost:${coiPort}/unit-harness.html` : '/no-coi-harness.html',
      );
      const observed = await page.evaluate(
        async ({
          root,
          files,
          entry,
          persistence,
          relative,
          wrapper,
          narrow,
          guarded,
          serviceWorker,
        }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            ...(narrow
              ? { serviceWorkerScope: `/@fs${root}/packages/workbench/src/workers/` }
              : {}),
            storage: { persistence },
            toolchain: {
              workerUrl: wrapper
                ? `/@fs${root}/tests/no-coi/fixtures/no-coi-toolchain-memory-worker.ts`
                : guarded
                  ? `/@fs${root}/tests/no-coi/fixtures/no-coi-guest-worker-guard.ts`
                  : serviceWorker
                    ? `/@fs${root}/tests/no-coi/fixtures/no-coi-toolchain-worker-without-unsafe-handles.ts`
                    : `${relative ? '.' : ''}/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          Reflect.set(globalThis, 'noCoiChildSandbox', sandbox);
          try {
            for (const [path, base64] of Object.entries(files)) {
              await sandbox.fs.writeFile(
                `/children/${path}`,
                Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
              );
            }
            const result = await Promise.race([
              sandbox.project({ root: '/children' }).run(`node ${entry}`).completion,
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('child acceptance timed out')), 30_000),
              ),
            ]);
            return {
              controlled: navigator.serviceWorker.controller !== null,
              coi: crossOriginIsolated,
              sab: typeof SharedArrayBuffer,
              backend: sandbox.vfs.backend,
              result,
            };
          } catch (error) {
            sandbox.dispose();
            throw error;
          }
        },
        {
          root,
          files,
          entry,
          persistence,
          relative,
          wrapper,
          narrow,
          guarded,
          serviceWorker,
        },
      );
      if (narrow) expect(observed.controlled).toBe(false);
      expect(observed.coi).toBe(coi);
      expect(observed.sab).toBe(coi ? 'function' : 'undefined');
      if (persistence === 'ephemeral') expect(observed.backend).toBe('memory');
      expect(observed.result, JSON.stringify(observed.result)).toMatchObject({
        status: 'exited',
        exitCode: 0,
        stdout: oracle.stdout,
        stderr: oracle.stderr,
      });
      // The way the answers came (ADR-0737): `wrapper` refuses the storage to the owner.
      const byFile = await page.evaluate(async () => {
        const top = (await navigator.storage.getDirectory()) as unknown as {
          keys(): AsyncIterable<string>;
        };
        for await (const name of top.keys()) if (name === '.rifty-child-replies') return true;
        return false;
      });
      expect(byFile).toBe(
        browserName === 'chromium' && !serviceWorker && !wrapper && !CHILDLESS.has(entry),
      );
      await expect
        .poll(() => page.workers().length, {
          message: 'only the SDK owner remains after process completion',
        })
        .toBe(1);
    } finally {
      await page.evaluate(() => Reflect.get(globalThis, 'noCoiChildSandbox')?.dispose());
      await rm(directory, { recursive: true, force: true });
    }
  });
}

for (const coi of [false, true]) {
  test(`a blocking call in a child names its own gap${coi ? ', COI host' : ''}`, async ({
    page,
  }) => {
    await page.goto(coi ? `http://localhost:${coiPort}/unit-harness.html` : '/no-coi-harness.html');
    const stdout = await page.evaluate(async (root) => {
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
        await sandbox.fs.writeFile(
          '/children/parent.cjs',
          "require('node:child_process').fork('./child.cjs');",
        );
        await sandbox.fs.writeFile(
          '/children/child.cjs',
          `const { execSync, spawnSync } = require('node:child_process');
for (const call of [() => execSync('node x.cjs'), () => spawnSync('node', ['x.cjs'], { stdio: 'inherit' }), () => spawnSync(process.execPath, ['x.cjs'])])
  try { call(); } catch (error) { console.log(error.name, error.feature, error.message.includes('kernelWorkers')); }`,
        );
        const run = sandbox.project({ root: '/children' }).run('node parent.cjs');
        return (await run.completion).stdout;
      } finally {
        await sandbox.dispose();
      }
    }, root);
    expect(stdout).toBe(
      ['execSync', 'spawnSync', 'spawnSync']
        .map((form) => `NotImplementedError child_process.${form} false\n`)
        .join(''),
    );
  });
}

test('a WebSocket client names the gap to a server of another process, and refuses where none is', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const stdout = await page.evaluate(async (root) => {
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
      await sandbox.fs.writeFile(
        '/children/parent.cjs',
        `const server = require('node:http').createServer().on('upgrade', () => console.log('upgrade'));
server.listen(4512, () => require('node:child_process').fork('./child.cjs').on('exit', () => server.close()));`,
      );
      await sandbox.fs.writeFile(
        '/children/child.cjs',
        `const headers = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'AQIDBAUGBwgJCgsMDQ4PEA==' };
const createConnection = require('node:net').connect; // As \`ws\` dials: no agent holds the process.
const dial = (port, next) => require('node:http').request({ port, headers, createConnection })
  .on('error', error => { console.log(error.name, error.feature ?? error.code); next?.(); }).end();
dial(4512, () => dial(4513));`,
      );
      const run = sandbox.project({ root: '/children' }).run('node parent.cjs');
      return (await run.completion).stdout;
    } finally {
      await sandbox.dispose();
    }
  }, root);
  expect(stdout).toBe('NotImplementedError http.ClientRequest.upgrade\nError ECONNREFUSED\n');
});

test('no SW refuses children while ordinary SDK functions remain usable', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    try {
      await sandbox.fs.writeFile('/without-sw/child.cjs', "console.log('child must not run');");
      await sandbox.fs.writeFile(
        '/without-sw/probe.cjs',
        `
require('node:child_process').spawn('node', ['child.cjs'])
  .on('error', error => console.log(error.name, error.feature));
`,
      );
      const project = sandbox.project({ root: '/without-sw' });
      return {
        child: await project.run('node probe.cjs').completion,
        ordinary: await project.run('echo usable').completion,
        file: await project.fs.readFile('child.cjs', 'utf8'),
      };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(observed.ordinary).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'usable\n' });
  expect(observed.file).toBe("console.log('child must not run');");
  expect(observed.child).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: 'NotImplementedError child_process.spawn.service-worker\n',
  });
});

test('native child startup error settles and leaves the SDK owner usable', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      toolchain: {
        workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-child-startup-fault-worker.ts`,
      },
    });
    Reflect.set(globalThis, 'noCoiChildSandbox', sandbox);
    await sandbox.fs.writeFile(
      '/startup/parent.cjs',
      `
const child = require('node:child_process').spawn('node', ['child.cjs']);
child.stderr.on('data', chunk=>process.stderr.write(chunk));
child.on('close', code=>console.log('child-close',code));
`,
    );
    const project = sandbox.project({ root: '/startup' });
    return {
      failed: await project.run('node parent.cjs').completion,
      next: await project.run('echo still-usable').completion,
    };
  }, root);
  try {
    expect(observed.failed).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stdout: 'child-close 1\n',
    });
    expect(observed.failed.stderr).toContain('child-startup-failure');
    expect(observed.next).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stdout: 'still-usable\n',
    });
    await expect.poll(() => page.workers().length).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.evaluate(() => Reflect.get(globalThis, 'noCoiChildSandbox')?.dispose());
  }
});
