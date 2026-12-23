import { type Page, expect, test } from '@playwright/test';
import {
  bootShell,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';

/**
 * A `zlib.wasm` that does not come (ADR-0640) fails the call that compresses, by name, and nothing
 * else: git, which runs in the Workbench's owner, deflates by itself, and projects open.
 */
const FILE = '**/zlib.wasm';
const GZIP = `node -p "require('zlib').gzipSync('a').length"`;

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(240_000);
});

async function run(page: Page, line: string): Promise<string | null> {
  await runTerminalLineSettled(page, line, 60_000);
  return terminalHistoryExitCode(page, line).then(String);
}

async function gitWorksAndGzipNamesTheFile(page: Page): Promise<void> {
  await openShellTerminal(page);
  for (const line of ['echo one > a.txt', 'git add a.txt', 'git commit -m one', 'git log'])
    expect([line, await run(page, line)]).toEqual([line, '0']);
  expect(await run(page, GZIP)).toBe('1');
  const text = (await terminalBuffer(page)).replaceAll(/\s+/gu, '');
  expect(text).toMatch(/node:zlibcouldnotloadzlib\.wasm\(http:[^)]+\/zlib\.wasm\)/u);
  expect(text).toContain('Serve@riftydev/runtime-js/zlib.wasmthere');
  expect(await run(page, 'echo alive')).toBe('0');
  await page.context().unroute(FILE);
  expect(await run(page, GZIP)).toBe('0');
}

test('a host that forgot the file: a new project opens, git commits, gzip fails by name until the file is there', async ({
  page,
}) => {
  await page.context().route(FILE, (route) => route.fulfill({ status: 404, body: 'none' }));
  await bootShell(page);
  await gitWorksAndGzipNamesTheFile(page);
});

test('the network goes before a saved project is opened again: the same', async ({ page }) => {
  await bootShell(page);
  await page.context().route(FILE, (route) => route.abort());
  await page.reload();
  await expect(page.locator('.rf-app[data-workspace-owner="workspace"]')).toBeVisible({
    timeout: 90_000,
  });
  await gitWorksAndGzipNamesTheFile(page);
});
