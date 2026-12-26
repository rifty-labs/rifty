import { test } from '@playwright/test';
import {
  bootProjectFiles,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLine,
} from './helpers/playground.ts';

test('rank repeated lines in the Workbench terminal', async ({ page }) => {
  test.setTimeout(90_000);
  await bootProjectFiles(page);
  await expectTerminalContains(page, /VITE v.*ready/u, 60_000);
  await openShellTerminal(page);
  await runTerminalLine(
    page,
    "printf 'one\\nfoo two\\nthree\\nfoobar\\na.b(c)\\nfoo two\\nlast' > notes.txt",
  );
  await runTerminalLine(page, 'sort notes.txt | uniq -c | sort -rn | head -3');
  await expectTerminalContains(page, /\n {6}2 foo two\r?\n {6}1 three\r?\n {6}1 one\r?\n>/u);
});
