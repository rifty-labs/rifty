/**
 * Whose command the quick-fix button of the Playground's terminal panel names while a job's `EADDRINUSE` comes beside a
 * running line, and what a press does; then the same of a line with no job. The Playground itself, keys typed. From the
 * repository root: HOST=app npx playwright test -c <this dir>/playwright.config.ts quick-fix
 */
import { type Page, test } from '@playwright/test';
import {
  bootProjectFiles,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
} from '../../../../../tests/e2e/helpers/playground.ts';

const press = async (page: Page) => {
  const button = page.locator('.rf-terminal-slot[data-active="true"] .rf-terminal-quickfix');
  const shown = await button.waitFor({ state: 'visible', timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  if (!shown) return 'no button';
  const label = await button.innerText();
  await button.click();
  await page.waitForTimeout(3000);
  return label;
};

test('the quick-fix button beside a job', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 66)));
  await bootProjectFiles(page);
  await openShellTerminal(page);
  const server = "require('http').createServer().listen(4700, () => console.log('up'))";
  await runTerminalLineSettled(page, `echo "setTimeout(() => ${server}, 2000)" > server.cjs`);
  await runTerminalLineSettled(page, 'node server.cjs > up.log 2>&1 &');
  await runTerminalLineSettled(page, 'sleep 4; cat up.log');
  const rows = async (row: RegExp) =>
    (await terminalBuffer(page)).split('\n').filter((line) => row.test(line)).length;

  await runTerminalLineSettled(page, 'node server.cjs &');
  await runTerminalLine(page, 'sleep 15; echo ENDED');
  const job = await press(page);
  await page.waitForTimeout(15_000);
  const ended = await rows(/^ENDED/u);
  console.log(
    `job beside \`sleep 15; echo ENDED\`: ${job}; ENDED shown ${ended}; ${errors.splice(0)}`,
  );

  await runTerminalLine(page, 'node server.cjs');
  const own = await press(page);
  const typed = await rows(/^> node server\.cjs[\s·]*$/u);
  console.log(`\`node server.cjs\`, no job: ${own}; on the screen ${typed}; ${errors.splice(0)}`);
});
