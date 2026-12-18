import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLineKeys, gotoHarness, writeOwnerFile } from './fixtures.ts';
import {
  TTY_INHERIT_FILES,
  TTY_INHERIT_ROWS,
  runTtyInheritOracle,
  ttyTranscript,
} from './fixtures/tty-inherit-programs.ts';

// A program on the Workbench terminal passes the terminal on (ADR-0619): a child
// and a grandchild inheriting stdio see a TTY, and their raw mode switches the
// run's one line discipline. Oracle: the same files under Node 24.16.0 in a
// script(1) PTY, keys typed after the same step markers (parity `tty-keys`).

test('a child and a grandchild on inherited stdio share the Workbench terminal as Node under a PTY', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'tty-inherit', template: 'hidden-empty' });
  try {
    for (const [name, text] of Object.entries(TTY_INHERIT_FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    for (const row of TTY_INHERIT_ROWS) {
      const oracle = await runTtyInheritOracle(row);
      expect(oracle.version).toBe('v24.16.0');
      expect(oracle.status, oracle.out).toBe(0);
      const rifty = await execLineKeys(page, `node parent.cjs ${row.argv}`, row.steps);
      expect.soft(ttyTranscript(rifty.out), `row ${row.argv}`).toBe(oracle.out);
      expect.soft(rifty.exit, `row ${row.argv}`).toEqual({ code: 0, signal: null });
    }
  } finally {
    await closeOwner(page);
  }
});
