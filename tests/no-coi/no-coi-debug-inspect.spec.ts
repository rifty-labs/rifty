// ADR-0663: `util.inspect` through `debug` and `console.log` prints native Node's bytes.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  DEBUG_INSPECT_LOCK,
  DEBUG_INSPECT_MAIN,
  DEBUG_INSPECT_OUTPUT,
} from '../e2e/fixtures/debug-inspect.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const exec = promisify(execFile);
const root = process.cwd().replaceAll('\\', '/');

test('an order printed by debug and console.log reads as in native Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    'package.json': await readFile(
      join(root, 'tests/registry-locks', DEBUG_INSPECT_LOCK, 'package.json'),
      'utf8',
    ),
    'main.js': DEBUG_INSPECT_MAIN,
    ...registryLockFile('package-lock.json', DEBUG_INSPECT_LOCK),
  };

  const cwd = await mkdtemp(join(tmpdir(), 'rifty-debug-inspect-'));
  try {
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const flags = ['--no-audit', '--no-fund', '--ignore-scripts', '--cache', join(cwd, '.npm')];
    await exec('npm', ['install', ...flags, '--registry', `${baseURL}/npm-registry/`], { cwd });
    const native = await exec(process.execPath, ['main.js'], {
      cwd,
      env: { PATH: process.env.PATH }, // without Playwright's FORCE_COLOR
    });
    expect(native).toEqual({ stdout: DEBUG_INSPECT_OUTPUT, stderr: '' });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }

  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files }) => {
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
        const project = sandbox.project({ root: '/debug-inspect' });
        for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
        const install = await project.run('npm install').completion;
        const run = await project.run('node main.js').completion;
        return { coi: crossOriginIsolated, install, run };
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
    stdout: DEBUG_INSPECT_OUTPUT,
  });
});
