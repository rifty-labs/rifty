/** dotenv and mocha, installed from npm, run by no-COI project commands; what tsx and Sentry lack. */
import { readFileSync } from 'node:fs';
import { dense, importToolsFiles, importToolsRuns, toldCount } from '../fixtures/import-tools.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const runs = [...importToolsRuns].filter(([line]) => /dotenv|setup\.mjs/u.test(line));
// Not run here, by name (compat/process.md, `node --import`). drizzle-kit does not install: esbuild 0.18.
const refusals = [
  // tsx compiles by esbuild's `transformSync`, which waits for a thread.
  ['node --import tsx main.cts', 'worker_threads.Worker'],
  // Sentry's `init` reads it.
  ['node --import ./instrument.mjs server.mjs', 'process.memoryUsage'],
] as const;

test('no-COI: programs started with node --import run as in Node', async ({ page }) => {
  test.setTimeout(300_000);
  const root = process.cwd().replaceAll('\\', '/');
  const files = {
    ...importToolsFiles,
    'package.json': readFileSync(
      new URL('../registry-locks/nocoi-import-tools/package.json', import.meta.url),
      'utf8',
    ),
    ...registryLockFile('package-lock.json', 'nocoi-import-tools'),
  };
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
        const project = sandbox.project({ root: '/import-tools' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const ends: { exitCode: number | null; out: string }[] = [];
        for (const line of ['npm install', ...lines]) {
          const end = await project.run(line).completion;
          ends.push({ exitCode: end.exitCode, out: end.stdout + end.stderr });
        }
        return { coi: crossOriginIsolated, ends };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: [...runs, ...refusals].map(([line]) => line) },
  );
  expect(observed.coi).toBe(false);
  const [install, ...ends] = observed.ends;
  expect(install?.exitCode, install?.out).toBe(0);
  for (const [i, [line, [text, told]]] of runs.entries()) {
    const { exitCode, out } = ends[i] as { exitCode: number | null; out: string };
    expect.soft(exitCode, `${line}\n${out}`).toBe(0);
    expect.soft(dense(out), line).toContain(dense(text));
    expect.soft(toldCount(out), `${line}\n${out}`).toBe(told);
  }
  for (const [i, [line, feature]] of refusals.entries()) {
    // A named gap ends the command `failed`, without an exit code (`no-coi-project-command-exit.test.ts`).
    const { exitCode, out } = ends[runs.length + i] as { exitCode: number | null; out: string };
    expect.soft(exitCode, `${line}\n${out}`).toBeNull();
    expect.soft(out, line).toContain(`Not implemented: ${feature}`);
  }
});
