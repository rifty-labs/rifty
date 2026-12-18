import { type Page, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';

// ADR-0619: real key presses in the Workbench terminal reach a Node program as
// Node under a Linux PTY delivers them (parity `process/tty-keys-*`).

const RAW_KEYS = ['a', 'Control+c', 'Control+d', 'Enter', 'ArrowUp', 'Tab'] as const;
const RAW_PROGRAM = [
  'const s=process.stdin;const tty=require("node:tty");',
  'console.log("RAW_SHAPE:"+JSON.stringify([s.isTTY,s instanceof tty.ReadStream,s.isRaw,tty.isatty(0)]));',
  'console.log("RAW_SET:"+(s.setRawMode(true)===s)+":"+s.isRaw);',
  'const got=[];',
  's.on("data",c=>{got.push(c.toString("hex"));',
  `if(got.length<${RAW_KEYS.length}){console.log("RAW_NEXT:"+got.length);return}`,
  'console.log("RAW_KEYS:"+got.join(" "));s.setRawMode(false);s.pause()});',
  'console.log("RAW_READY");',
].join('');
const COOKED_PROGRAM = [
  'const s=process.stdin;s.setEncoding("utf8");',
  's.on("data",d=>console.log("COOKED:"+JSON.stringify(d)+":"+s.isRaw));',
  's.on("end",()=>console.log("COOKED_END"));',
  'console.log("COOKED_READY");',
].join('');

const activeTab = (page: Page) => page.locator('.rf-terminal-tab[data-active="true"]');

async function focusTerminal(page: Page): Promise<void> {
  await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
}

/** A whole output line — never the echoed command line, which spells every marker. */
function line(text: string): RegExp {
  return new RegExp(
    `(?:^|\\n)${text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}[\\s·]*(?:\\n|$)`,
    'u',
  );
}

async function waitFor(page: Page, pattern: RegExp): Promise<void> {
  await expect.poll(() => terminalBuffer(page), { timeout: 60_000 }).toMatch(pattern);
}

test('raw-mode keys reach a Node program byte for byte, unechoed; cooked input echoes and ends on ^D', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(240_000);
  await bootProjectFiles(page);
  await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo '${RAW_PROGRAM}' > raw-keys.cjs`);
  await runTerminalLineSettled(page, `echo '${COOKED_PROGRAM}' > cooked-keys.cjs`);

  const rawLine = 'node raw-keys.cjs';
  await runTerminalLine(page, rawLine);
  await waitFor(page, line('RAW_READY'));
  await focusTerminal(page);
  for (const [index, key] of RAW_KEYS.entries()) {
    await page.keyboard.press(key);
    if (index < RAW_KEYS.length - 1) await waitFor(page, line(`RAW_NEXT:${index + 1}`));
  }
  await waitFor(page, line('RAW_KEYS:61 03 04 0d 1b5b41 09'));
  const raw = await terminalBuffer(page);
  expect(raw).toMatch(line('RAW_SHAPE:[true,true,false,true]'));
  expect(raw).toMatch(line('RAW_SET:true:true'));
  // Unechoed: nothing between the program's own lines.
  expect(raw).toMatch(/RAW_READY\s*\n\s*RAW_NEXT:1\s*\n\s*RAW_NEXT:2/u);
  await expect(activeTab(page)).toHaveAttribute('data-running', 'false', { timeout: 30_000 });
  expect(await terminalHistoryExitCode(page, rawLine)).toBe(0);

  const cookedLine = 'node cooked-keys.cjs';
  await runTerminalLine(page, cookedLine);
  await waitFor(page, line('COOKED_READY'));
  await focusTerminal(page);
  await page.keyboard.insertText('ab');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText('c');
  await page.keyboard.press('Enter');
  await waitFor(page, line('COOKED:"ac\\n":false'));
  await page.keyboard.press('Control+d');
  await waitFor(page, line('COOKED_END'));
  await expect(activeTab(page)).toHaveAttribute('data-running', 'false', { timeout: 30_000 });
  expect(await terminalHistoryExitCode(page, cookedLine)).toBe(0);
  // Echoed by the terminal, line by line, as on Node's PTY.
  expect(await terminalBuffer(page)).toMatch(/COOKED_READY\s*\n\s*ac\s*\n\s*COOKED:"ac\\n":false/u);
});

const STUCK_PROGRAM = [
  'const s=process.stdin;s.setRawMode(true);',
  's.on("data",c=>console.log("IGNORED:"+c.toString("hex")));',
  'console.log("STUCK_READY");',
].join('');

test('closing a busy tab hangs up a raw program that ignores ^C; a new terminal works', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(240_000);
  await bootProjectFiles(page);
  const stuck = await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo '${STUCK_PROGRAM}' > stuck.cjs`);
  const before = new Set(page.workers());
  const started = () => page.workers().filter((worker) => !before.has(worker)).length;
  await runTerminalLine(page, 'node stuck.cjs');
  await waitFor(page, line('STUCK_READY'));
  await expect.poll(started, { timeout: 30_000 }).toBeGreaterThan(0);
  await focusTerminal(page);
  await page.keyboard.press('Control+c');
  await waitFor(page, line('IGNORED:03'));
  const tab = page
    .locator('.rf-terminal-tab')
    .filter({ has: page.locator(`[data-session-id="${stuck.sessionId}"]`) });
  await expect(tab).toHaveAttribute('data-running', 'true');

  const close = tab.locator('.rf-terminal-tab__close');
  await expect(close).toHaveAttribute('aria-label', /and stop its running command$/u);
  await close.click();
  await expect(tab).toHaveCount(0);
  // The program's Worker is gone at the owner.
  await expect.poll(started, { timeout: 30_000 }).toBe(0);

  await openShellTerminal(page);
  await runTerminalLineSettled(page, 'echo AFTER_HANGUP');
  await waitFor(page, line('AFTER_HANGUP'));
});

test('closing the running project tab stops the project without an error toast', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(240_000);
  await bootProjectFiles(page);
  // Opening a shell waits until the project's own tab (first, running) is up.
  await openShellTerminal(page);
  const project = page.locator('.rf-terminal-tab').first();
  await expect(project).toHaveAttribute('data-running', 'true', { timeout: 60_000 });
  const tabs = await page.locator('.rf-terminal-tab').count();
  await project.locator('.rf-terminal-tab__close').click();
  await expect(page.locator('.rf-terminal-tab')).toHaveCount(tabs - 1);
  // A user hang-up is a stop, not a project failure: the failure toast would come with this state.
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'stopped', {
    timeout: 60_000,
  });
  await expect(page.locator('.rf-toast[data-tone="error"]')).toHaveCount(0);
  await runTerminalLineSettled(page, 'echo AFTER_PROJECT_CLOSE');
  await waitFor(page, line('AFTER_PROJECT_CLOSE'));
});
