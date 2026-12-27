import { expect, test } from '@playwright/test';
import {
  COI_STDIN_LINES,
  STDIN_PROGRAM_FILES,
  STDIN_PROGRAM_LINES,
  nodeStdinProgramResults,
  stdinProgramResult,
} from '../fixtures/node-stdin-program-acceptance.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

// COI Workbench terminal: `node` with no file runs the program a pipe or `<` delivers.
test('node runs the program on stdin as Node does on a terminal line', async ({ page }) => {
  test.setTimeout(180_000);
  const lines = [...STDIN_PROGRAM_LINES, ...COI_STDIN_LINES];
  const expected = nodeStdinProgramResults({ terminal: true, lines });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'node-stdin-program',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, text] of Object.entries(STDIN_PROGRAM_FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    for (const [index, line] of lines.entries()) {
      const { exit, out } = await execLine(page, line);
      expect.soft(stdinProgramResult(line, exit, out)).toEqual(expected[index]);
    }
    // Node 24.16.0 under a PTY, one line per handled throw, then Ctrl-D.
    const tty = await execLineKeys(page, 'node recover.cjs', [
      { after: 'ready', key: 'a\r' },
      { after: 'caught', key: 'b\r' },
      { after: 'caught', key: '\x04' },
    ]);
    expect(tty.exit).toEqual({ code: 0, signal: null });
    expect(tty.out.replaceAll('\r\n', '\n')).toBe(
      'ready\na\ncaught "a\\n"\nb\ncaught "b\\n"\ndone\n',
    );
    // Its stdin is spent: a synchronous read of fd 0 is at the end.
    const read = await execLine(
      page,
      `echo 'console.log(JSON.stringify(require("fs").readFileSync(0,"utf8")))' | node`,
    );
    expect.soft(read.out.trim()).toBe('""');
    // A background job has no stdin: the empty program, as sh gives it /dev/null.
    await execLine(page, 'node &');
    await expect
      .poll(async () => (await execLine(page, 'jobs')).out, { timeout: 20_000 })
      .toContain('Done                       node');
    // On the terminal itself Node opens its REPL: refused by name, also for an inheriting child.
    for (const [line, feature] of [
      ['node', 'workbench.node.repl'],
      ['node -', 'workbench.node.repl'],
      [
        `node -e 'require("child_process").spawn("node",[],{stdio:"inherit"})'`,
        'child_process.spawn.node-repl',
      ],
    ] as const) {
      const refused = await execLineKeys(page, line, []);
      expect.soft(refused.out, line).toContain(`Not implemented: ${feature}`);
      expect.soft(refused.exit, line).toEqual({ code: 1, signal: null });
    }
  } finally {
    await closeOwner(page);
  }
});
