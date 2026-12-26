import { stripVTControlCharacters } from 'node:util';
import {
  stoppedRows,
  treeKillFiles,
  treeKillRows,
} from '../browser-unit/fixtures/tree-kill-programs.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test('no-COI: concurrently -k and tree-kill: each SIGTERM listener of the tree runs to its end', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.goto('/no-coi-harness.html');
  const files = {
    ...treeKillFiles,
    ...registryLockFile('package-lock.json', 'bu-concurrently'),
    // The command line has no `ps` here, a program's child has: every process but these two.
    'list.cjs': `const ps = require('node:child_process').execFile('ps', ['-A', '-o', 'pid', '--no-headers'], (error, out) => {
  const pids = out.trim().split('\\n').map(Number);
  if (error || !pids.includes(ps.pid)) throw new Error('no listing: ' + error + out);
  console.log(JSON.stringify(pids.filter((pid) => pid !== process.pid && pid !== ps.pid)));
});`,
  };
  const { runs, before, stopped } = await page.evaluate(
    async ({ root, files, lines, stops }) => {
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
        const project = sandbox.project({ root: '/app' });
        for (const [path, body] of Object.entries(files)) await project.fs.writeFile(path, body);
        const run = async (line: string) => {
          const done = await project.run(line).completion;
          return { exit: done.exitCode, out: done.stdout, err: done.stderr };
        };
        const install = await run('npm install');
        if (install.exit !== 0) throw new Error(install.err);
        const out = [];
        for (const line of lines) {
          await run('rm -f ready');
          out.push(await run(line));
        }
        const listed = async () => {
          const { exit, out, err } = await run('node list.cjs');
          if (exit !== 0) throw new Error(err);
          return out;
        };
        const before = await listed();
        const stopped = [];
        for (const [line, marker] of stops) {
          const started = project.run(line);
          let text = '';
          await new Promise<void>((seen, failed) => {
            started.onOutput(({ chunk }) => {
              text += chunk;
              if (text.includes(marker)) seen();
            });
            void started.completion.then(() => failed(new Error(`${line} ended: ${text}`)), failed);
          });
          await started.stop();
          stopped.push({ line, left: await listed() });
        }
        return { runs: out, before, stopped };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: treeKillRows.map(([line]) => line), stops: stoppedRows },
  );
  for (const [index, [line, out]] of treeKillRows.entries()) {
    const run = runs[index] as (typeof runs)[number];
    expect.soft({ ...run, out: stripVTControlCharacters(run.out) }, line).toEqual({
      exit: 0,
      out,
      err: '',
    });
  }
  expect(before).toBe('[]\n');
  expect(stopped).toEqual(stoppedRows.map(([line]) => ({ line, left: before })));
});
