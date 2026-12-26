import { expect, test } from '@playwright/test';
import {
  COMMAND_LINES,
  COMMAND_LINE_FILES,
  UNDELIVERED_LINES,
  splitTold,
} from '../fixtures/node-command-line-acceptance.ts';
import {
  nodeStdinProgramResults,
  stdinProgramResult,
} from '../fixtures/node-stdin-program-acceptance.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal: a project's `node <options> …` lines, and the children they start.
test('node takes its command line as Node does on a terminal line', async ({ page }) => {
  test.setTimeout(180_000);
  const expected = nodeStdinProgramResults({
    terminal: true,
    files: COMMAND_LINE_FILES,
    lines: COMMAND_LINES,
  });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'node-command-line',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, text] of Object.entries(COMMAND_LINE_FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    for (const [index, line] of COMMAND_LINES.entries()) {
      const { exit, out } = await execLine(page, line);
      const { told, out: own } = splitTold(out);
      expect.soft(stdinProgramResult(line, exit, own)).toEqual(expected[index]);
      expect.soft(told, line).toEqual(UNDELIVERED_LINES.get(line) ?? []);
    }
    // Told once a process, its Workers included.
    for (const line of ['node threads.js', 'node --enable-source-maps threads.js']) {
      const { exit, out } = await execLine(page, line);
      expect.soft(exit, out).toBe(0);
      expect
        .soft(out.match(/(?:true|false) true/gu), out)
        .toEqual(['true true', 'false true', 'false true']);
      expect.soft(out.match(/not mapped yet/gu), out).toHaveLength(1);
    }
    const refused = await execLine(page, 'node --watch app.js');
    expect.soft(refused.out).toContain('Not implemented: node.option.--watch');
    expect.soft(refused.exit).toBe(1);
  } finally {
    await closeOwner(page);
  }
});
