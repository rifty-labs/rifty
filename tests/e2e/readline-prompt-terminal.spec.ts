import { type Page, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectTerminalContains,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLine,
  terminalBuffer,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

/**
 * Node's readline prompts in the Workbench terminal, typed key by key. Oracle: Node v24.16.0 on a
 * PTY (stdin a TTY there; here stdin is no TTY and stdout is, so readline runs terminal mode over
 * the raw key stream; probes in the PR). Screens are xterm's rendered buffer.
 */
const QUESTION = [
  'const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });',
  'rl.question("Name? ", (a) => { console.log("ANSWER=" + JSON.stringify(a)); rl.close(); });',
  'process.on("exit", (c) => console.log("EXIT=" + c));',
].join(' ');
// npm 11.21.3's own prompt (`libnpmexec`: "Ok to proceed?") through its `read` 5.0.1.
const READ = [
  'require("read").read({ prompt: "Ok to proceed?", default: "y" })',
  '.then((a) => console.log("READ=" + JSON.stringify(a)));',
  'process.on("exit", (c) => console.log("EXIT=" + c));',
].join(' ');

// The rendered last row, trailing blanks dropped (xterm keeps no trailing spaces).
const lastLine = async (page: Page): Promise<string | undefined> =>
  (await terminalBuffer(page)).trimEnd().split('\n').at(-1);

async function focusTerminal(page: Page): Promise<void> {
  await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
}

async function since(page: Page, marker: string): Promise<string> {
  const screen = (await terminalBuffer(page)).replaceAll('\r\n', '\n');
  return screen.slice(screen.lastIndexOf(marker));
}

test.describe('readline prompts in the Workbench terminal', () => {
  test.describe.configure({ timeout: 240_000 });

  test('rl.question: one echo per key, Backspace edits, Enter answers', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    await bootProjectFiles(page);
    await expectViteDevServerReady(page, 5174, 90_000);
    await openShellTerminal(page);
    await runTerminalLine(page, `echo '${QUESTION}' > prompt.cjs`);
    await runTerminalLine(page, 'node prompt.cjs');
    await expect.poll(() => lastLine(page), { timeout: 30_000 }).toBe('Name?');
    await focusTerminal(page);
    await page.keyboard.type('abx');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('c');
    await expect.poll(() => lastLine(page)).toBe('Name? abc');
    await page.keyboard.press('Enter');
    await expectTerminalContains(page, 'EXIT=0', 30_000);
    expect(await since(page, '> node prompt.cjs')).toMatch(
      /^> node prompt\.cjs\nName\? abc\nANSWER="abc"\nEXIT=0\n/u,
    );
  });

  // Not Node's, declared (compat modules.md, process.md): Workbench turns Ctrl+C into SIGINT before
  // input, so the process dies as on main (`^C`, no `EXIT=`, the shell is back). Node on a PTY: no
  // `'SIGINT'` listener → the Interface closes, `EXIT=0`. Closes with the TTY-stdin PR.
  test('Ctrl+C at the prompt ends the command by SIGINT, as on main', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    await bootProjectFiles(page);
    await expectViteDevServerReady(page, 5174, 90_000);
    await openShellTerminal(page);
    await runTerminalLine(page, `echo '${QUESTION}' > prompt.cjs`);
    await runTerminalLine(page, 'node prompt.cjs');
    await expect.poll(() => lastLine(page), { timeout: 30_000 }).toBe('Name?');
    await focusTerminal(page);
    await page.keyboard.type('a');
    await expect.poll(() => lastLine(page)).toBe('Name? a');
    await page.keyboard.press('Control+c');
    await expect
      .poll(() => since(page, '> node prompt.cjs'), { timeout: 30_000 })
      .toMatch(/^> node prompt\.cjs\nName\? a\^C\n> ?$/u);
    await runTerminalLine(page, 'echo after');
    await expectTerminalContains(page, /> echo after\r?\nafter/u, 30_000);
    expect(await since(page, '> node prompt.cjs')).not.toContain('EXIT=');
  });

  test("npm's read prompt: edit, default, Enter", async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    await bootProjectFiles(page);
    await expectViteDevServerReady(page, 5174, 90_000);
    await openShellTerminal(page);
    const locked = await seedRegistryScenario(page, 'e2e-read', {
      'package.json': 'package.json',
      'package-lock.json': 'package-lock.json',
    });
    await runTerminalLine(page, locked ? 'npm install' : 'npm install read@5.0.1');
    await expectTerminalContains(page, /npm: installed \d+ package\(s\)/, 150_000);
    await runTerminalLine(page, `echo '${READ}' > read.cjs`);

    await runTerminalLine(page, 'node read.cjs');
    await expect.poll(() => lastLine(page), { timeout: 30_000 }).toBe('Ok to proceed? (y)');
    await focusTerminal(page);
    await page.keyboard.type('n');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('yes');
    await expect.poll(() => lastLine(page)).toBe('Ok to proceed? (y) yes');
    await page.keyboard.press('Enter');
    await expectTerminalContains(page, 'READ="yes"', 30_000);
    await expect
      .poll(() => since(page, '> node read.cjs'))
      .toMatch(/^> node read\.cjs\nOk to proceed\? \(y\) yes\nREAD="yes"\nEXIT=0\n/u);

    await runTerminalLine(page, 'node read.cjs');
    await expect.poll(() => lastLine(page), { timeout: 30_000 }).toBe('Ok to proceed? (y)');
    await focusTerminal(page);
    await page.keyboard.press('Enter');
    await expect
      .poll(() => since(page, '> node read.cjs'), { timeout: 30_000 })
      .toMatch(/^> node read\.cjs\nOk to proceed\? \(y\) ?\nREAD="y"\nEXIT=0\n/u);
  });
});
