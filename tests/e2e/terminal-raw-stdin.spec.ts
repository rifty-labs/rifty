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

async function focusTerminal(page: Page): Promise<void> {
  await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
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
  await waitFor(page, /RAW_READY/u);
  await focusTerminal(page);
  for (const [index, key] of RAW_KEYS.entries()) {
    await page.keyboard.press(key);
    if (index < RAW_KEYS.length - 1) await waitFor(page, new RegExp(`RAW_NEXT:${index + 1}\\b`, 'u'));
  }
  await waitFor(page, /RAW_KEYS:/u);
  const raw = await terminalBuffer(page);
  expect(raw).toContain('RAW_SHAPE:[true,true,false,true]');
  expect(raw).toContain('RAW_SET:true:true');
  expect(raw).toContain('RAW_KEYS:61 03 04 0d 1b5b41 09');
  // Unechoed: nothing between the program's own lines.
  expect(raw).toMatch(/RAW_READY\s*\n\s*RAW_NEXT:1\s*\n\s*RAW_NEXT:2/u);
  await expect.poll(() => terminalHistoryExitCode(page, rawLine).catch(() => -1)).toBe(0);

  const cookedLine = 'node cooked-keys.cjs';
  await runTerminalLine(page, cookedLine);
  await waitFor(page, /COOKED_READY/u);
  await focusTerminal(page);
  await page.keyboard.insertText('ab');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText('c');
  await page.keyboard.press('Enter');
  await waitFor(page, /COOKED:"ac\\n":false/u);
  await page.keyboard.press('Control+d');
  await waitFor(page, /COOKED_END/u);
  await expect.poll(() => terminalHistoryExitCode(page, cookedLine).catch(() => -1)).toBe(0);
  // Echoed by the terminal, line by line, as on Node's PTY.
  expect(await terminalBuffer(page)).toMatch(/COOKED_READY\s*\n\s*ac\s*\n\s*COOKED:"ac\\n":false/u);
});
