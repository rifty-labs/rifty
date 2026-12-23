// ADR-0638: packages that find the calling module through CallSites run as in native Node.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { CALLSITES_FILES, CALLSITES_LOCK, CALLSITES_OUTPUT } from '../e2e/fixtures/callsites.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const exec = promisify(execFile);
const root = process.cwd().replaceAll('\\', '/');

test('callsites, get-caller-file, import-fresh and depd find the calling module, jiti loads TypeScript, as native Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    'package.json': await readFile(
      join(root, 'tests/registry-locks', CALLSITES_LOCK, 'package.json'),
      'utf8',
    ),
    ...CALLSITES_FILES,
    ...registryLockFile('package-lock.json', CALLSITES_LOCK),
  };

  const cwd = await mkdtemp(join(tmpdir(), 'rifty-callsites-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, file)), { recursive: true });
      await writeFile(join(cwd, file), text);
    }
    const flags = ['--no-audit', '--no-fund', '--ignore-scripts', '--cache', join(cwd, '.npm')];
    await exec('npm', ['install', ...flags, '--registry', `${baseURL}/npm-registry/`], { cwd });
    const native = await exec(process.execPath, ['main.js'], {
      cwd,
      env: { PATH: process.env.PATH }, // without Playwright's FORCE_COLOR
    });
    expect(native).toEqual({ stdout: CALLSITES_OUTPUT, stderr: '' });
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
        const project = sandbox.project({ root: '/callsites' });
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
    stdout: CALLSITES_OUTPUT,
  });
});
