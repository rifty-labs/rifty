// Real jest 29.7 on the no-COI toolchain's `node:vm` engine (ADR-0654): one project with a node, a
// jsdom and a happy-dom test file reports what native Node's jest reports, failures included.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registryLock } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const fixtures = join(process.cwd(), 'tests/no-coi/fixtures/jest');
// `node:assert`'s own failures: jest quotes the program's line, no frame of rifty's.
const asserts = join(process.cwd(), 'tests/fixtures/assert-report/equal.test.js');
const manifest = join(process.cwd(), 'tests/registry-locks/nocoi-jest/package.json');
const commands = ['npx jest', 'npx jest --runInBand'];

interface Run {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function shell(command: string, cwd: string): Promise<Run> {
  const [file = '', ...args] = command.split(' ');
  // Playwright's and the runner's own, which colour code frames: the guest has none of them.
  const env = { ...process.env };
  for (const key of ['FORCE_COLOR', 'CI', 'GITHUB_ACTIONS']) delete env[key];
  return new Promise((resolve) => {
    execFile(file, args, { cwd, env, timeout: 180_000 }, (error, stdout, stderr) =>
      resolve({ exitCode: error ? Number(error.code) : 0, stdout, stderr }),
    );
  });
}

/** The report by test file: files finish in any order, and times differ. */
function report(stderr: string): string[] {
  return stderr
    .split('\n')
    .filter((line) => !line.startsWith('[rifty] node:vm'))
    .join('\n')
    .replace(/ \(\d+(?:\.\d+)? m?s\)/g, '')
    .replace(/^Time: .*$/m, '')
    .split(/^(?=(?:PASS|FAIL|Test Suites:) )/m)
    .map((part) => part.trim())
    .sort();
}

test('jest 29.7 reports as native Node: node, jsdom and happy-dom environments', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const lock = registryLock('nocoi-jest');
  const files: Record<string, string> = { 'package.json': await readFile(manifest, 'utf8') };
  if (lock !== undefined) files['package-lock.json'] = lock;
  for (const file of await readdir(fixtures))
    files[file] = await readFile(join(fixtures, file), 'utf8');

  files['equal.test.js'] = await readFile(asserts, 'utf8');

  const native: Run[] = [];
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-jest-'));
  try {
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const flags = `--no-audit --no-fund --registry ${baseURL}/npm-registry/ --cache ${join(cwd, '.npm-cache')}`;
    const install = await shell(`npm ${lock === undefined ? 'install' : 'ci'} ${flags}`, cwd);
    expect(install.exitCode, install.stderr).toBe(0);
    for (const command of commands) native.push(await shell(command, cwd));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  expect(native[0]?.stderr).toContain('Tests:       12 failed, 11 passed, 23 total');

  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, commands }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      try {
        const project = sandbox.project({ root: '/jest' });
        for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
        const install = await project.run('npm install').completion;
        const runs = [];
        for (const command of commands) runs.push(await project.run(command).completion);
        return { coi: crossOriginIsolated, install, runs };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, commands },
  );
  await test.info().attach('runs', {
    body: JSON.stringify({ native, observed }),
    contentType: 'application/json',
  });
  expect(observed.coi).toBe(false);
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  for (const [index, command] of commands.entries()) {
    const run = observed.runs[index];
    expect(report(run.stderr), command).toEqual(report(native[index]?.stderr ?? ''));
    expect([run.exitCode, run.stdout], command).toEqual([
      native[index]?.exitCode,
      native[index]?.stdout,
    ]);
  }
});
