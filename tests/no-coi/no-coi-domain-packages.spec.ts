// Packages that need `node:domain` (gulp 5, hapi 16, raven 2) run as in native Node.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DOMAIN_FILES,
  DOMAIN_LOCK,
  DOMAIN_RUNS,
  plainOutput,
} from '../e2e/fixtures/domain-packages.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test('gulp 5, hapi 16 and raven 2 answer an error of any callback as in native Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    ...DOMAIN_FILES,
    'package.json': await readFile(
      join(root, 'tests/registry-locks', DOMAIN_LOCK, 'package.json'),
      'utf8',
    ),
    ...registryLockFile('package-lock.json', DOMAIN_LOCK),
  };
  const lines = DOMAIN_RUNS.map(([line]) => line);

  const cwd = await mkdtemp(join(tmpdir(), 'rifty-domain-packages-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, file)), { recursive: true });
      await writeFile(join(cwd, file), text);
    }
    const native = (line: string) =>
      spawnSync(line, {
        cwd,
        encoding: 'utf8',
        shell: true,
        // Without Playwright's FORCE_COLOR.
        env: { PATH: process.env.PATH, npm_config_update_notifier: 'false' } as NodeJS.ProcessEnv,
      });
    const flags = `--no-audit --no-fund --ignore-scripts --cache "${join(cwd, '.npm')}"`;
    const install = native(`npm install ${flags} --registry ${baseURL}/npm-registry/`);
    expect(install.status, install.stderr).toBe(0);
    const runs = lines.map((line) => {
      const { status, stdout, stderr } = native(line);
      return [line, status, plainOutput(stdout + stderr, cwd)];
    });
    expect(runs).toEqual(DOMAIN_RUNS);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }

  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, lines }) => {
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
        const project = sandbox.project({ root: '/site' });
        for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
        const install = await project.run('npm install').completion;
        // Backlog kernel/machine-system-directories: no `/tmp` here, where gulp's `v8flags` caches.
        await project.run('mkdir /tmp').completion;
        const runs = [];
        for (const line of lines) runs.push(await project.run(line).completion);
        return { coi: crossOriginIsolated, install, runs };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines },
  );
  expect(observed.coi).toBe(false);
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  expect(
    observed.runs.map(({ exitCode, stdout, stderr }, i) => [
      lines[i],
      exitCode,
      plainOutput(stdout + stderr, '/site'),
    ]),
  ).toEqual(DOMAIN_RUNS);
});
