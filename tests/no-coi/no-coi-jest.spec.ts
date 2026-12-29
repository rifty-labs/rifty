// Real jest on the no-COI toolchain's `node:vm` engine (ADR-0654): one project reports what native
// Node's jest reports, failures included. jest 30's fake timers read the browser's `scheduler` off the
// global, so no program has one (ADR-0703).
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registryLock } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
// `node:assert`'s own failures: jest quotes the program's line, no frame of rifty's.
const asserts = join(process.cwd(), 'tests/fixtures/assert-report/equal.test.js');
const leaks = join(process.cwd(), 'tests/fixtures/expose-gc');
const projects = [
  {
    title: 'jest 29.7: node, jsdom and happy-dom environments',
    fixtures: 'tests/no-coi/fixtures/jest',
    lock: 'nocoi-jest',
    total: 'Tests:       12 failed, 13 passed, 25 total',
  },
  {
    title: 'jest 30 and ts-jest: node and jsdom environments',
    fixtures: 'tests/browser-unit/fixtures/jest-30',
    lock: 'bu-jest-30',
    total: 'Tests:       15 failed, 11 passed, 26 total',
  },
];
const commands = [
  'npx jest',
  'npx jest --runInBand',
  // One file holds on to its world: jest tells by `gc()`.
  'npx jest --detectLeaks lets-go holds-on',
  // Both run in one realm: the second has no `gc` of the first's.
  'node --expose-gc line.cjs && node line.cjs',
];

interface Run {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function shell(command: string, cwd: string): Promise<Run> {
  // Nothing of the runner's, which colours code frames and configures npm: the guest has none of it.
  const { PATH, TMPDIR } = process.env;
  const env = { PATH, TMPDIR, HOME: cwd, npm_config_update_notifier: 'false' };
  return new Promise((resolve) => {
    execFile('sh', ['-c', command], { cwd, env, timeout: 180_000 }, (error, stdout, stderr) =>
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
    .split(/^(?=(?:PASS|FAIL|Snapshot Summary|Test Suites:))/m)
    .map((part) => part.trim())
    .sort();
}

for (const { title, fixtures, lock: name, total } of projects)
  test(`reports as native Node, ${title}`, async ({ page, baseURL }) => {
    test.setTimeout(300_000);
    const lock = registryLock(name);
    const files: Record<string, string> = {
      'package.json': await readFile(`tests/registry-locks/${name}/package.json`, 'utf8'),
    };
    if (lock !== undefined) files['package-lock.json'] = lock;
    for (const file of await readdir(fixtures))
      files[file] = await readFile(join(fixtures, file), 'utf8');

    files['equal.test.js'] = await readFile(asserts, 'utf8');
    for (const file of await readdir(leaks))
      files[file] = await readFile(join(leaks, file), 'utf8');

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
    expect(native[0]?.stderr).toContain(total);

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
