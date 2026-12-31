import { expect, test } from '@playwright/test';
import { rawTcp } from '../fixtures/raw-tcp.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// The browser users have: a worker's first lock request waits for its thread here, not in the headless shell.
test.use({ channel: 'chromium' });

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-raw-tcp.spec.ts.
test('programs speak any protocol over a port as in Node', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'raw-tcp',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(rawTcp.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const [line, output] of Object.entries({ ...rawTcp.commands, ...rawTcp.coi })) {
      // mysql2 warns of the order of its own server's packets, in Node too.
      // One that hangs is red by its own name, and the next ones still run: its status (124 from
      // `timeout`) is a line of the output, the pipeline's own is `cat`'s.
      const run = await execLine(page, `{ timeout 60 ${line} 2>/dev/null; echo "exit $?"; } | cat`);
      expect.soft(run.out, line).toBe(`${output}exit 0\n`);
      expect.soft(run.exit, line).toBe(0);
    }
  } finally {
    await closeOwner(page);
  }
});
