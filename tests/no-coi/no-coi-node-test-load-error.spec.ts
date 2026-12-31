// A test file whose load ends the process after its tests were registered, a test that writes a
// project file: on no-COI, where every command shares one realm, the file stays as in native Node.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

const WRITES = "test('writes', () => fs.writeFileSync('data.txt', 'changed'));";
const CJS = `const test = require('node:test');\nconst fs = require('node:fs');\n${WRITES}`;
const ESM = `import test from 'node:test';\nimport fs from 'node:fs';\n${WRITES}`;
const FILES: Record<string, string> = {
  'throws.js': `${CJS}\nthrow new Error('at load');\n`,
  'absent.js': `${CJS}\nrequire('./absent-module');\n`,
  'broken.js': `${CJS}\nrequire('./broken-dep.js');\n`,
  'broken-dep.js': 'module.exports = ;\n',
  'exits.js': `${CJS}\nprocess.exit(3);\n`,
  'module.mjs': `${ESM}\nthrow new Error('at load of a module');\n`,
  // A rejected top-level await ends no process: the test runs. Last: the programs before it end no later one.
  'rejected.mjs': `${ESM}\nawait Promise.reject(new Error('rejected at load'));\n`,
};
const RUNS = ['throws.js', 'absent.js', 'broken.js', 'exits.js', 'module.mjs', 'rejected.mjs'];

interface Run {
  readonly exit: number | null;
  readonly data: string;
}

async function nativeRuns(): Promise<Run[]> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-node-test-load-error-'));
  try {
    for (const [path, text] of Object.entries(FILES)) await writeFile(join(cwd, path), text);
    const runs: Run[] = [];
    for (const file of RUNS) {
      await writeFile(join(cwd, 'data.txt'), 'original');
      const { status } = spawnSync(process.execPath, [file], {
        cwd,
        env: { PATH: process.env.PATH },
      });
      runs.push({ exit: status, data: await readFile(join(cwd, 'data.txt'), 'utf8') });
    }
    return runs;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

test('a test file that fails to load writes no project file (no-COI)', async ({ page }) => {
  test.setTimeout(180_000);
  const native = await nativeRuns();
  // Node v24.16.0: exit 7 (3 for `exit(3)`) and 'original' each; the rejected await: exit 1, 'changed'.
  expect(native.at(-1)).toEqual({ exit: 1, data: 'changed' });
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, runs }) => {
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
        const project = sandbox.project({ root: '/load-error' });
        for (const [path, text] of Object.entries(files)) await project.fs.writeFile(path, text);
        const observed = [];
        for (const file of runs) {
          await project.fs.writeFile('data.txt', 'original');
          const { exitCode } = await project.run(`node ${file}`).completion;
          observed.push({ exit: exitCode, data: await project.fs.readFile('data.txt', 'utf8') });
        }
        return observed;
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: FILES, runs: RUNS },
  );
  for (const [index, file] of RUNS.entries())
    expect.soft(observed[index], `node ${file}`).toEqual(native[index]);
});
