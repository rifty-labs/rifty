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

// A timer keeps it alive past stdin EOF: only a kill (Linux: SIGHUP's default) ends it.
const STUCK_PROGRAM = [
  'const s=process.stdin;s.setRawMode(true);setInterval(()=>{},1e3);',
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
  await runTerminalLine(page, 'node stuck.cjs');
  await waitFor(page, line('STUCK_READY'));
  await focusTerminal(page);
  await page.keyboard.press('Control+c');
  await waitFor(page, line('IGNORED:03'));
  const tab = page
    .locator('.rf-terminal-tab')
    .filter({ has: page.locator(`[data-session-id="${stuck.sessionId}"]`) });
  await expect(tab).toHaveAttribute('data-running', 'true');

  const close = tab.locator('.rf-terminal-tab__close');
  await expect(close).toHaveAttribute('aria-label', /and stop its running command$/u);
  // The program runs in a kernel Worker alive now; the hang-up terminates it. Counting
  // page workers is no oracle: editor workers load and the warm pool refills meanwhile.
  let terminated = 0;
  for (const worker of page.workers().filter((w) => w.url().includes('kernel-worker-host')))
    worker.on('close', () => terminated++);
  await close.click();
  await expect(tab).toHaveCount(0);
  await expect.poll(() => terminated, { timeout: 30_000 }).toBe(1);

  await openShellTerminal(page);
  await runTerminalLineSettled(page, 'echo AFTER_HANGUP');
  await waitFor(page, line('AFTER_HANGUP'));
});

/** Error toasts and pill states from now on: a toast lives 4.2 s, a late assert misses it. */
async function recordProjectUi(page: Page): Promise<() => Promise<readonly string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (globalThis as { __rfSeen?: string[] }).__rfSeen = seen;
    const note = (entry: string) => {
      if (seen.at(-1) !== entry) seen.push(entry);
    };
    new MutationObserver(() => {
      note(`pill:${document.querySelector('.rf-livepill')?.getAttribute('data-state')}`);
      for (const toast of document.querySelectorAll('.rf-toast[data-tone="error"]'))
        note(`error:${toast.textContent}`);
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  return () => page.evaluate(() => (globalThis as { __rfSeen?: string[] }).__rfSeen ?? []);
}

for (const phase of ['starting', 'running'] as const) {
  test(`closing the project tab while ${phase} stops the project without an error toast`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    test.setTimeout(240_000);
    await bootProjectFiles(page);
    const seen = await recordProjectUi(page);
    const pill = page.locator('.rf-livepill');
    if (phase === 'running')
      await expect(pill).toHaveAttribute('data-state', 'running', { timeout: 120_000 });
    // Opening a shell waits until the project's own tab (first session tab) is up.
    await openShellTerminal(page);
    const sessions = page.locator('.rf-terminal-tabs .rf-terminal-tab');
    const project = sessions.first();
    await expect(project).toHaveAttribute('data-running', 'true', { timeout: 60_000 });
    const tabs = await sessions.count();
    await project.locator('.rf-terminal-tab__close').click();
    await expect(sessions).toHaveCount(tabs - 1);
    await expect(pill).toHaveAttribute('data-state', 'stopped', { timeout: 60_000 });
    const states = (await seen()).filter((entry) => entry.startsWith('pill:'));
    // The close landed in the phase this row names (a vite start never ready by then = starting).
    expect(states.includes('pill:running')).toBe(phase === 'running');
    // A user hang-up is a stop, not a failure: no "Project start/process failed".
    expect((await seen()).filter((entry) => entry.startsWith('error:'))).toEqual([]);
    await runTerminalLineSettled(page, 'echo AFTER_PROJECT_CLOSE');
    await waitFor(page, line('AFTER_PROJECT_CLOSE'));
  });
}
