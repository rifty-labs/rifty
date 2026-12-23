import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { childProgramEntries, childProgramFiles } from './fixtures/child-programs.ts';

test('forks, their channels and process.getBuiltinModule print what Node prints in the terminal', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-programs-'));
  for (const [path, body] of Object.entries(childProgramFiles))
    writeFileSync(join(cwd, path), body);
  // Playwright's own FORCE_COLOR would colour it.
  const env = { PATH: process.env.PATH };
  const oracle = Promise.all(
    childProgramEntries.map(async (entry) => {
      return (await promisify(execFile)(process.execPath, [entry], { cwd, env })).stdout;
    }),
  );
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'child-programs',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(childProgramFiles)) {
      await writeOwnerFile(page, `/scratch/${path}`, body);
    }
    const expected = await oracle;
    for (const [index, entry] of childProgramEntries.entries()) {
      const run = await execLine(page, `node ${entry} | cat`);
      const actual = [run.exit, run.out.replaceAll('\r\n', '\n')];
      expect.soft(actual, entry).toEqual([0, expected[index]]);
    }
  } finally {
    await closeOwner(page);
    rmSync(cwd, { recursive: true, force: true });
  }
});
