// Each `project.run` has a shell of its own: its EXIT action is part of the run, as `bash -c`'s.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './fixtures/test.ts';

const LINES = [
  "trap 'echo bye' EXIT; echo hi",
  "trap 'exit 3' EXIT; true",
  "trap 'echo bye:$?' EXIT; false",
  "trap 'echo bye:$?' EXIT; echo hi; exit 4",
  "trap 'echo bye:$?; echo late > late.txt' EXIT; echo ${gone?no such name}",
  "trap 'rm lock; echo done > done.txt' EXIT; echo busy > lock; cat lock",
  "exec > log.txt; trap 'echo bye' EXIT; echo hi",
  "trap 'echo redirected' EXIT; exec > log.txt; true",
  "trap 'rm lock' EXIT; exec definitely_missing > lock",
  "echo busy > lock; trap 'rm lock' EXIT; exec ./no-such 2> /dev/null; echo after",
  "echo busy > lock; trap 'rm lock' EXIT; exec / 2> /dev/null; echo after",
  "trap 'echo bye' EXIT; exec echo replaced",
  "trap 'echo bye:$?' EXIT; node -e 'process.exit(5)'; echo $?",
  "echo > lock; (trap 'rm lock; echo clean' EXIT; kill -INT $$; exit 3); echo after:$?",
  "echo > lock; trap 'rm lock; echo bye:$?' EXIT; kill -INT $$; echo after",
  "sh -c 'kill -INT $$'; echo after:$?",
  'echo next; trap',
] as const;

interface Result {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly files: Readonly<Record<string, string>>;
}

async function onBash(line: string): Promise<Result> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-trap-'));
  try {
    const run = spawnSync('/bin/bash', ['-c', line], {
      argv0: 'bash',
      cwd,
      encoding: 'utf8',
      env: { PATH: `${join(process.execPath, '..')}:/usr/bin:/bin` },
    });
    const files: Record<string, string> = {};
    for (const name of (await readdir(cwd)).sort())
      files[name] = await readFile(join(cwd, name), 'utf8');
    const stderr = run.stderr.replace(/^bash: line \d+: /gmu, 'bash: ');
    // A run tells a signal as `$?` does.
    const exitCode = run.status ?? 128 + constants.signals[run.signal!];
    return { exitCode, stdout: run.stdout, stderr, files };
  } finally {
    await rm(cwd, { recursive: true });
  }
}

test('a no-COI project run ends with its EXIT action', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const { observed, refused, stopped, served } = await page.evaluate(
    async ({ root, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const observed: Result[] = [];
        for (const [index, line] of lines.entries()) {
          const dir = `/trap/${index}`;
          await sandbox.fs.mkdir(dir, { recursive: true });
          const { exitCode, stdout, stderr } = await sandbox.project({ root: dir }).run(line)
            .completion;
          const files: Record<string, string> = {};
          for (const { name } of await sandbox.fs.readdir(dir))
            files[name] = await sandbox.fs.readFile(`${dir}/${name}`, 'utf8');
          observed.push({ exitCode, stdout, stderr, files });
        }
        const limited = sandbox.project({ root: '/trap/0', allowedCommands: ['trap', 'echo'] });
        const { status, stdout } = await limited.run("trap 'echo bye' EXIT; ls; echo no")
          .completion;

        // Stop ends a run whatever its traps are, a program with a listener by that listener.
        const project = sandbox.project({ root: '/trap' });
        const cancel = async (line: string) => {
          const running = project.run(line);
          await new Promise<void>((resolve) =>
            running.onOutput(
              ({ chunk }: { chunk: string }) => chunk.includes('READY') && resolve(),
            ),
          );
          const { status, stdout } = await running.stop();
          return { status, stdout, next: (await project.run('echo next').completion).stdout };
        };
        await project.fs.writeFile(
          'serve.cjs',
          `const server = require('node:http').createServer((q, s) => s.end());
           process.once('SIGINT', () => server.close(() => console.log('closed')));
           server.listen(5194, () => console.log('READY'));`,
        );
        const stopped = [
          await cancel("trap 'echo exit' EXIT; trap '' INT; echo READY; sleep 30"),
          await cancel("trap 'echo exit' EXIT; trap 'echo int' INT; echo READY; sleep 30; echo no"),
          await cancel('node serve.cjs'),
          await cancel('node serve.cjs'),
        ];
        await sandbox.fs.writeFile(
          '/trap/node_modules/up/cli.js',
          "require('node:http').createServer((q, s) => s.end('up')).listen(5193);\n",
        );
        const binPath = '/trap/node_modules/.bin/up';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../up/cli.js');\n");
        const resident = await sandbox.toolchain.startBin({
          cwd: '/trap',
          binPath,
          args: [],
          port: 5193,
        });
        // The host's own server: no run starts beside it, so none can end it.
        const beside = await project.run("trap 'echo bye' EXIT; echo hi").completion;
        const body = await (await fetch(resident.previewUrl)).text();
        return {
          observed,
          refused: { status, stdout },
          stopped,
          served: { status: beside.status, stdout: beside.stdout, body },
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), lines: [...LINES] },
  );
  for (const [index, line] of LINES.entries())
    expect.soft(observed[index], line).toEqual(await onBash(line));
  expect.soft(refused).toEqual({ status: 'failed', stdout: '' });
  const cancelled = { status: 'cancelled', stdout: 'READY\n', next: 'next\n' };
  const closed = { ...cancelled, stdout: 'READY\nclosed\n' };
  expect.soft(stopped).toEqual([cancelled, cancelled, closed, closed]);
  expect.soft(served).toEqual({ status: 'failed', stdout: '', body: 'up' });
});
