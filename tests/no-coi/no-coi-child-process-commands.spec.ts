import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { GIT_PROGRAM, GIT_PROGRAM_OUTPUT } from '../fixtures/git-program.ts';
import {
  SCRIPT_RUNNER_FILES,
  nodeScriptRunnerOutput,
} from '../fixtures/script-runner-acceptance.ts';

// No-COI project command: the same script-runner guest; `sh` is the toolchain Worker's
// shell, `node` children are no-COI child Workers over the SW (ADR-0595). The run passes
// no env: the guest gets the login env (its PATH), as the Node oracle's has one.
test('no-COI: a script runner guest runs sh -c with PATH bins as Node does', async ({ page }) => {
  test.setTimeout(120_000);
  const expected = nodeScriptRunnerOutput();
  const root = process.cwd().replaceAll('\\', '/');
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
      const base = '/script-runner';
      try {
        for (const [path, body] of Object.entries(files)) {
          const dir = `${base}/${path}`.slice(0, `${base}/${path}`.lastIndexOf('/'));
          await sandbox.fs.mkdir(dir, { recursive: true });
          await sandbox.fs.writeFile(`${base}/${path}`, body);
        }
        const outcome = await sandbox.project({ root: base }).run('node runner.cjs').completion;
        return {
          status: outcome.status,
          exitCode: outcome.exitCode,
          stdout: outcome.stdout,
          error: outcome.error?.message ?? null,
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: SCRIPT_RUNNER_FILES },
  );
  expect(observed).toEqual({ status: 'exited', exitCode: 0, stdout: expected, error: null });
});

// No Worker takes a sh file here: the shell of the starting realm runs it, its programs its children.
const SH_FILES: Readonly<Record<string, string>> = {
  'tool.sh': `#!/bin/sh -e
name() { basename "$0"; }
for a in "$@"; do echo "$(name) $a"; done
cd /
exec node "$OLDPWD/end.cjs" "$#"
`,
  'count.sh': `while read -r line; do n=$((n + 1)); echo "$n $line"; done
node -e 'process.exit(5)' || echo "status $?"
sh ./tool.sh from sh
`,
  'end.cjs': 'console.log("end", process.argv.slice(2), process.cwd()); process.exitCode = 3;\n',
  'main.cjs': `const cp = require('node:child_process');
const run = (file, args, input) => new Promise((resolve) => {
  const child = cp.spawn(file, args);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code, signal) => resolve([code, signal, out]));
  child.stdin.end(input);
});
(async () => {
  console.log(JSON.stringify(await run('./tool.sh', ['a', 'b c'])));
  console.log(JSON.stringify(await run('sh', ['count.sh'], 'x\\ny z\\n')));
  console.log(JSON.stringify(await run('sh', ['missing.sh'])));
})();
`,
};
const SH_LINES = ['./tool.sh a "b c"', 'printf "x\\ny\\n" | sh count.sh', 'node main.cjs'];

test('no-COI: sh files run typed and from a program as under dash', async ({ page }) => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-sh-'));
  let expected: unknown[];
  try {
    for (const [name, text] of Object.entries(SH_FILES)) writeFileSync(join(dir, name), text);
    chmodSync(join(dir, 'tool.sh'), 0o755);
    const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir };
    expected = SH_LINES.map((line) => {
      const ran = spawnSync('/bin/sh', ['-c', line], { cwd: dir, env, encoding: 'utf8' });
      return [ran.status, ran.stdout, ran.stderr];
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const base = '/sh-files';
      try {
        await sandbox.fs.mkdir(base, { recursive: true });
        for (const [name, text] of Object.entries(files))
          await sandbox.fs.writeFile(`${base}/${name}`, text);
        const seen: unknown[] = [];
        for (const line of lines) {
          const ran = await sandbox.project({ root: base }).run(line).completion;
          seen.push([ran.exitCode, ran.stdout, ran.error?.message ?? ran.stderr]);
        }
        return seen;
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: SH_FILES, lines: SH_LINES },
  );
  expect(observed).toEqual(expected);
});

test('no-COI: a program runs git and cat as programs, as Node does', async ({ page }) => {
  test.setTimeout(120_000);
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, program }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.mkdir('/git-program', { recursive: true });
        await sandbox.fs.writeFile('/git-program/note one.txt', 'note\n');
        await sandbox.fs.writeFile('/git-program/program.cjs', program);
        const { status, exitCode, stdout, stderr } = await sandbox
          .project({ root: '/git-program' })
          .run('node program.cjs').completion;
        return { status, exitCode, stdout, stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root, program: GIT_PROGRAM },
  );
  expect(observed).toEqual({
    status: 'exited',
    exitCode: 0,
    stdout: GIT_PROGRAM_OUTPUT,
    stderr: '',
  });
});
