// Vite 8 without cross-origin isolation: it installs, and its Rolldown, which works in threads, ends the
// command by name with exit code 1. What needs no Rolldown runs: lightningcss, as in Node.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runsInNode, toFiles } from '../browser-unit/native-project.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const lock = 'nocoi-vite-8-vitest-5';
const REFUSED = ['npm run build', 'npx vite --port 5181', 'npm test'];

test('Vite 8 and Vitest on it end by name, lightningcss answers as in Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const fixtures = join(root, 'tests/no-coi/fixtures/vite-8');
  const files: Record<string, string> = {
    ...registryLockFile('package-lock.json', lock),
    'package.json': await readFile(
      join(root, 'tests/registry-locks', lock, 'package.json'),
      'utf8',
    ),
  };
  for (const name of await readdir(fixtures))
    files[name] = await readFile(join(fixtures, name), 'utf8');
  const inNode = runsInNode(files, ['node css.cjs'], baseURL);

  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, refused, line }) => {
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
        const project = sandbox.project({ root: '/eight' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const install = await project.run('npm install').completion;
        const runs = [];
        for (const line of refused) runs.push(await project.run(line).completion);
        const css = await project.run(line).completion;
        return { install, runs, css: [css.exitCode, await project.fs.readFile('out.txt', 'utf8')] };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, refused: REFUSED, line: toFiles('node css.cjs') },
  );
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  for (const [i, run] of observed.runs.entries()) {
    expect.soft(run.exitCode, REFUSED[i]).toBe(1);
    expect
      .soft(run.stderr, REFUSED[i])
      .toMatch(
        /Not implemented: worker_threads\.Worker\.shared-memory \(@rolldown\/binding-wasm32-wasi@\S+ shares memory with its threads/,
      );
  }
  const [native] = await inNode;
  expect(native?.out).toContain('1.33.0 ');
  expect(observed.css).toEqual([native?.exit, native?.out]);
});
