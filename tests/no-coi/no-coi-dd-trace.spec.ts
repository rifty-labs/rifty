// dd-trace starts with a program and reads the client's address as in native Node.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DD_TRACE_FILES, DD_TRACE_LOCK, DD_TRACE_RUNS } from '../e2e/fixtures/dd-trace.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test('dd-trace starts and tells a client from its proxies as in native Node; `net` alone loads no file', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    ...DD_TRACE_FILES,
    'package.json': await readFile(
      join(root, 'tests/registry-locks', DD_TRACE_LOCK, 'package.json'),
      'utf8',
    ),
    ...registryLockFile('package-lock.json', DD_TRACE_LOCK),
  };
  const lines = DD_TRACE_RUNS.map(([line]) => line);

  const cwd = await mkdtemp(join(tmpdir(), 'rifty-dd-trace-'));
  try {
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const native = (line: string) =>
      spawnSync(line, {
        cwd,
        encoding: 'utf8',
        shell: true,
        timeout: 120_000,
        // Without Playwright's FORCE_COLOR.
        env: { PATH: process.env.PATH, npm_config_update_notifier: 'false' } as NodeJS.ProcessEnv,
      });
    const flags = `--no-audit --no-fund --ignore-scripts --cache "${join(cwd, '.npm')}"`;
    const install = native(`npm install ${flags} --registry ${baseURL}/npm-registry/`);
    expect(install.status, install.stderr).toBe(0);
    for (const [line, output] of DD_TRACE_RUNS)
      expect([line, native(line)]).toMatchObject([line, { status: 0, stdout: output, stderr: '' }]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }

  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().endsWith('/node-sockets.js')) requests.push(request.url());
  });
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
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
      const project = sandbox.project({ root: '/site' });
      Reflect.set(globalThis, 'ddProject', project);
      for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
    },
    { root, files },
  );
  const run = (line: string) =>
    page.evaluate((line) => Reflect.get(globalThis, 'ddProject').run(line).completion, line);
  const install = await run('npm install');
  expect(install, install.stderr).toMatchObject({ exitCode: 0 });
  for (const [i, line] of lines.entries()) {
    expect([line, await run(line)]).toMatchObject([
      line,
      { exitCode: 0, stdout: DD_TRACE_RUNS[i]?.[1], stderr: '' },
    ]);
    // `import.mjs`, the first, uses `net` alone; a later program may run in a realm that has the file.
    // Playwright shows a worker's requests on Chromium only.
    if (browserName === 'chromium') expect([line, requests.length > 0]).toEqual([line, i > 0]);
  }
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
});
