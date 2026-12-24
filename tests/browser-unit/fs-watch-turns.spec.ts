import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import listenerTurns from '../../tools/node-parity-runner/cases/fs/watch-listener-turns.case.ts';
import throwingListener from '../../tools/node-parity-runner/cases/fs/watch-throwing-listener.case.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

function onNode(code: string): string {
  const cwd = mkdtempSync(join(tmpdir(), 'fs-watch-turns-'));
  try {
    writeFileSync(join(cwd, 'main.cjs'), code);
    return execFileSync(process.execPath, ['main.cjs'], { cwd, encoding: 'utf8' });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// The parity runner has Node's own immediates; a browser may run a timer between two tasks.
test('fs.watch listeners of one write take turns as on Node', async ({ page }) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-fs-watch-turns',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, { code }] of Object.entries({ listenerTurns, throwingListener })) {
      await writeOwnerFile(page, `/scratch/${name}.cjs`, code);
      const { out } = await execLine(page, `node ${name}.cjs`);
      expect.soft(out.replaceAll('\r\n', '\n'), name).toBe(onNode(code));
    }
  } finally {
    await closeOwner(page);
  }
});
