import { expect, test } from '@playwright/test';
import {
  COMMAND_LINES,
  COMMAND_LINE_FILES,
  UNDELIVERED_LINES,
  splitTold,
} from '../fixtures/node-command-line-acceptance.ts';
import {
  NO_COI_STDIN_LINES,
  STDIN_PROGRAM_FILES,
  STDIN_PROGRAM_LINES,
  nodeStdinProgramResults,
  stdinProgramResult,
} from '../fixtures/node-stdin-program-acceptance.ts';

// No-COI project command: the program runs in the toolchain Worker (`parent.cjs`'s child in its own).
for (const { title, files, lines } of [
  {
    title: 'node runs the program on stdin as Node does',
    files: STDIN_PROGRAM_FILES,
    lines: [...STDIN_PROGRAM_LINES, ...NO_COI_STDIN_LINES],
  },
  {
    title: 'node takes its command line as Node does',
    files: COMMAND_LINE_FILES,
    lines: COMMAND_LINES,
  },
]) {
  test(`no-COI: ${title}`, async ({ page }) => {
    test.setTimeout(180_000);
    const expected = nodeStdinProgramResults({ files, lines });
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
        const base = '/stdin-program';
        try {
          await sandbox.fs.mkdir(base, { recursive: true });
          for (const [name, body] of Object.entries(files))
            await sandbox.fs.writeFile(`${base}/${name}`, body);
          const project = sandbox.project({ root: base });
          const out: { code: number | null; out: string; status: string }[] = [];
          for (const line of lines) {
            const end = await project.run(line).completion;
            out.push({ code: end.exitCode, out: end.stdout + end.stderr, status: end.status });
          }
          return out;
        } finally {
          sandbox.dispose();
        }
      },
      { root, files, lines },
    );
    for (const [index, line] of lines.entries()) {
      const { code, out, status } = observed[index] as (typeof observed)[number];
      expect.soft(status, line).toBe('exited');
      const { told, out: own } = splitTold(out);
      expect.soft(stdinProgramResult(line, code, own)).toEqual(expected[index]);
      expect.soft(told, line).toEqual(UNDELIVERED_LINES.get(line) ?? []);
    }
  });
}
