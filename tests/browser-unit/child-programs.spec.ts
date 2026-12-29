import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { childProgramEntries, childProgramFiles } from './fixtures/child-programs.ts';

// One row a program: each starts tens of processes, all nine took over half of one row's time.
for (const entry of childProgramEntries) {
  test(`${entry} prints in the terminal what Node prints`, async ({ page }) => {
    test.setTimeout(120_000);
    const cwd = mkdtempSync(join(tmpdir(), 'rifty-programs-'));
    try {
      for (const [path, body] of Object.entries(childProgramFiles))
        writeFileSync(join(cwd, path), body);
      // Playwright's own FORCE_COLOR would colour it.
      const env = { PATH: process.env.PATH };
      const oracle = await promisify(execFile)(process.execPath, [entry], { cwd, env });
      // They run in Workers: what runs a child in its parent's thread is not asked for (ADR-0640).
      const asked: string[] = [];
      page.context().on('request', (request) => {
        if (request.url().includes('/child_process-exec.ts')) asked.push(request.url());
      });
      await gotoHarness(page);
      await bootOwner(page, {
        workspaceId: 'child-programs',
        template: 'hidden-empty',
        persistence: 'ephemeral',
      });
      try {
        for (const [path, body] of Object.entries(childProgramFiles))
          await writeOwnerFile(page, `/scratch/${path}`, body);
        const run = await execLine(page, `node ${entry} | cat`);
        expect([run.exit, run.out.replaceAll('\r\n', '\n')]).toEqual([0, oracle.stdout]);
        expect(asked).toEqual([]);
      } finally {
        await closeOwner(page);
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
