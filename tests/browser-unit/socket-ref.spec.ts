import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

const PROGRAM = fileURLToPath(new URL('../fixtures/socket-ref.cjs', import.meta.url));

test("socket.unref() lets a program end before another process's server answers", async ({
  page,
}) => {
  const node = execFileSync(process.execPath, [PROGRAM], { encoding: 'utf8', env: {} });
  expect(node).toContain('\nunref: 0 true exit |');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-socket-ref',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/socket-ref.cjs', readFileSync(PROGRAM, 'utf8'));
    expect(await execLine(page, 'node socket-ref.cjs')).toEqual({ exit: 0, out: node });
  } finally {
    await closeOwner(page);
  }
});
