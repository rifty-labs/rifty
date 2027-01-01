// Without COI: a program's `sh -c` over `git commit`, git's pid signalled while its hook runs (A33). git is a
// process there, above the hook's program: it dies of the signal, nothing is committed, the sh goes on.
// Live (git 2.53.0, dash 0.5.12, bash 5.3.9): the row `sh over git commit, pre-commit bash exec h0, SIGINT to
// the command` of `tests/integration/fixtures/shell-command-in-child-sh.json`.
import { expect, test } from './fixtures/test.ts';

const FILES: Readonly<Record<string, string>> = {
  'h0.cjs': `process.on('SIGINT', () => { console.error('heard'); process.exit(0); });
setTimeout(() => process.exit(9), 1000);
console.error('UP', process.ppid);`,
  'run.cjs': `const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const run = require('node:util').promisify(execFile);
const git = async (line) => (await run('git', line.split(' '))).stdout.trim();
(async () => {
for (const line of ['init -q -b main', 'config user.name a', 'config user.email a@b.c']) await git(line);
fs.writeFileSync('a', 'a'); await git('add a'); await git('commit -q -m first');
fs.writeFileSync('a', 'b'); await git('add a');
fs.mkdirSync('.git/hooks', { recursive: true });
fs.writeFileSync('.git/hooks/pre-commit', '#!/bin/bash\\nexec node h0.cjs\\n', { mode: 0o755 });
const sh = spawn('sh', ['-c', 'git commit -q -m second; echo st=$?']);
let said = '';
const read = (chunk) => {
  const before = said;
  said += chunk;
  const up = /UP (\\d+)\\n/.exec(said);
  if (up && !/UP \\d+\\n/.test(before)) {
    console.log('git is the sh itself:', Number(up[1]) === sh.pid);
    process.kill(Number(up[1]), 'SIGINT');
  }
};
sh.stdout.on('data', read);
sh.stderr.on('data', read);
const [code] = await require('node:events').once(sh, 'close');
const words = said.replace(/UP \\d+/, 'UP').split('\\n').filter(Boolean).sort().join();
console.log(code, words, await git('log --format=%s'));
})();`,
};

test('no-COI: a git signalled while its hook runs dies of it and commits nothing', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.mkdir('/hook', { recursive: true });
        for (const [name, text] of Object.entries(files))
          await sandbox.fs.writeFile(`/hook/${name}`, text);
        const { exitCode, stdout, stderr } = await sandbox
          .project({ root: '/hook' })
          .run('node run.cjs').completion;
        return { exitCode, stdout, stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), files: { ...FILES } },
  );
  expect(observed).toEqual({
    exitCode: 0,
    stdout: 'git is the sh itself: false\n0 UP,st=130 first\n',
    stderr: '',
  });
});
