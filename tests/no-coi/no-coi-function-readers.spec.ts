// ADR-0641: packages that read the global `Function` at load run as in native Node.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  FUNCTION_READERS_LOCK,
  FUNCTION_READERS_OUTPUT,
  FUNCTION_READERS_PROGRAM,
} from '../e2e/fixtures/function-readers.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const exec = promisify(execFile);
const root = process.cwd().replaceAll('\\', '/');

test('node-fetch, zx, typebox, elysia and puppeteer-core run as in native Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    'package.json': await readFile(
      join(root, 'tests/registry-locks', FUNCTION_READERS_LOCK, 'package.json'),
      'utf8',
    ),
    'use.js': FUNCTION_READERS_PROGRAM,
    ...registryLockFile('package-lock.json', FUNCTION_READERS_LOCK),
  };

  const cwd = await mkdtemp(join(tmpdir(), 'rifty-function-readers-'));
  try {
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const flags = ['--no-audit', '--no-fund', '--ignore-scripts', '--cache', join(cwd, '.npm')];
    await exec('npm', ['install', ...flags, '--registry', `${baseURL}/npm-registry/`], { cwd });
    const native = await exec(process.execPath, ['use.js'], {
      cwd,
      env: { PATH: process.env.PATH }, // without Playwright's FORCE_COLOR
    });
    expect(native).toEqual({ stdout: FUNCTION_READERS_OUTPUT, stderr: '' });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }

  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files }) => {
      const own = Function;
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
        const project = sandbox.project({ root: '/readers' });
        for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
        const install = await project.run('npm install').completion;
        const run = await project.run('node use.js').completion;
        // The embedder's page keeps the engine's constructor.
        const pageOwn = Function === own && (() => {}).constructor === own;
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
    stdout: FUNCTION_READERS_OUTPUT,
  });
  expect(observed.pageOwn).toBe(true);
});
