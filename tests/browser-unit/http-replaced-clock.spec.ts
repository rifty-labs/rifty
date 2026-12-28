import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { childServerFiles } from '../no-coi/fixtures/child-server-programs.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

const programs = ['clock.cjs', 'server.js'] as const;

/** Live Node beside it: the same files, the same line. */
function onNode(): string {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-replaced-clock-'));
  try {
    for (const name of programs) writeFileSync(join(cwd, name), childServerFiles[name] as string);
    return execFileSync(process.execPath, ['clock.cjs'], {
      cwd,
      timeout: 30_000,
      encoding: 'utf8',
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('a program with a fake clock reaches a server of another process, as in Node', async ({
  page,
}) => {
  const node = onNode();
  expect(node).toContain('200 from /a 200 from /b');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'http-replaced-clock',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    // The template's own says `"type": "module"`.
    await writeOwnerFile(page, '/scratch/package.json', '{}');
    for (const name of programs)
      await writeOwnerFile(page, `/scratch/${name}`, childServerFiles[name] as string);
    const run = await execLine(page, 'node clock.cjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(node);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
