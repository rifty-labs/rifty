// process.cpuUsage() without COI: a project command's, and a child's, whose files are an XHR away.
// COI, packages: tests/browser-unit/cpu-usage.spec.ts.
import { readFileSync } from 'node:fs';
import { BUSY, expectCpuUsage } from '../browser-unit/fixtures/cpu-usage.ts';
import { expect, test } from './fixtures/test.ts';

const program = readFileSync(
  new URL('../browser-unit/fixtures/cpu-usage.cjs', import.meta.url),
  'utf8',
);

test('process.cpuUsage() follows the work of a command and of its child', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const names = [...BUSY, 'server', 'idle'];
  const { runs, printed } = await page.evaluate(
    async ({ root, program, names }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        await project.fs.writeFile('cpu-usage.cjs', program);
        await project.fs.writeFile('next.cjs', 'console.log(process.cpuUsage().user / 1000)');
        await project.fs.writeFile(
          'parent.cjs',
          "require('node:child_process').spawn('node', ['cpu-usage.cjs', 'loop', 'idle', 'syncFiles'], { stdio: 'inherit' })",
        );
        const runs = [];
        for (const line of [
          `node cpu-usage.cjs ${names.join(' ')}`,
          'node next.cjs',
          'node parent.cjs',
        ]) {
          const { exitCode, stdout, stderr } = await project.run(line).completion;
          runs.push({ exitCode, stdout, stderr });
        }
        let printed = '';
        sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stdout') printed += event.chunk;
        });
        await sandbox.runtime.eval(
          'for (const end = Date.now() + 200; Date.now() < end;); console.log(`reads ${process.cpuUsage().user}`)',
        );
        return { runs, printed };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), program, names },
  );
  const [command, next, child] = runs;
  for (const run of runs) expect(run.exitCode, run.stderr).toBe(0);
  expectCpuUsage(command!.stdout, names);
  // physical: observed 200 ms, margin 2×
  expect(Number(/reads (\d+)/u.exec(printed)?.[1]), printed).toBeGreaterThanOrEqual(100_000);
  // The command before it worked over a second in the same Worker.
  expect(Number(next!.stdout), next!.stdout).toBeLessThanOrEqual(500);
  expectCpuUsage(child!.stdout, ['loop', 'idle', 'syncFiles']);
  const [, system] = (JSON.parse(child!.stdout) as Record<string, number[]>).syncFiles!;
  expect(system, child!.stdout).toBeGreaterThan(0);
});
