import { type Page, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  openPresetForLane,
  openShellTerminal,
  pickStarter,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
  waitForProjectIndex,
} from './helpers/playground.ts';

// Closing a terminal tab hangs its session up, as closing a terminal window does:
// the program ends, the tab goes, and a hang-up is never reported as a failure.

test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'workspace owner is COI/SAB-gated — chromium only',
);

declare global {
  var __rfSeen: string[] | undefined;
  var __rfCloseNextTab: boolean | 'after-stop' | undefined;
  var __rfCloseWhenRunning: string | undefined;
}

/**
 * From document start: every error toast (a toast lives 4.2 s, a late assert misses it)
 * and pill state, in order. Armed `__rfCloseNextTab` clicks the × of the next tab in
 * the microtask it renders: before any owner reply (a later task) can reach the page.
 * `'after-stop'` first runs the palette's Stop project in that same microtask.
 * `__rfCloseWhenRunning` (a session id) clicks that tab's × in the microtask it turns busy.
 */
async function recordUi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    globalThis.__rfSeen = seen;
    const note = (entry: string) => {
      if (seen.at(-1) !== entry) seen.push(entry);
    };
    new MutationObserver((records) => {
      const armed = globalThis.__rfCloseNextTab;
      if (armed === true || armed === 'after-stop') {
        for (const node of records.flatMap((record) => [...record.addedNodes])) {
          const close =
            node instanceof Element
              ? node.querySelector<HTMLButtonElement>('.rf-terminal-tab__close')
              : null;
          if (close === null) continue;
          globalThis.__rfCloseNextTab = false;
          if (armed === 'after-stop') {
            document.querySelector<HTMLButtonElement>('[data-action="open-palette"]')?.click();
            const stop = [
              ...document.querySelectorAll<HTMLButtonElement>('.rf-palette__item'),
            ].find((item) => item.textContent?.includes('Stop project') && !item.disabled);
            note(`stopped:${String(stop !== undefined)}`);
            stop?.click();
          }
          note(`closed:${close.getAttribute('aria-label')}`);
          close.click();
          break;
        }
      }
      const busy = globalThis.__rfCloseWhenRunning;
      const tab =
        busy === undefined
          ? null
          : document.querySelector(`.rf-terminal-tab:has([data-session-id="${busy}"])`);
      if (tab?.getAttribute('data-running') === 'true') {
        globalThis.__rfCloseWhenRunning = undefined;
        note(`closed-busy:${String(busy)}`);
        tab.querySelector<HTMLButtonElement>('.rf-terminal-tab__close')?.click();
      }
      const pill = document.querySelector('.rf-livepill')?.getAttribute('data-state');
      if (pill != null) note(`pill:${pill}`);
      for (const toast of document.querySelectorAll('.rf-toast[data-tone="error"]'))
        note(`error:${toast.textContent}`);
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
}

const seen = (page: Page) => page.evaluate(() => globalThis.__rfSeen ?? []);
const errors = async (page: Page) =>
  (await seen(page)).filter((entry) => entry.startsWith('error:'));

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

/** A new terminal runs a line, also when the closed tab was the last one (no tab to wait on). */
async function newTerminalWorks(page: Page): Promise<void> {
  const before = await page.locator('.rf-terminal-tab').count();
  await page.getByRole('button', { name: 'New terminal' }).click();
  await expect(page.locator('.rf-terminal-tab')).toHaveCount(before + 1);
  await expect(page.locator('.rf-terminal-slot[data-active="true"]')).toBeVisible();
  await runTerminalLineSettled(page, 'echo AFTER_HANGUP');
  await waitFor(page, line('AFTER_HANGUP'));
}

const projectTab = (page: Page) => page.locator('.rf-terminal-tabs .rf-terminal-tab').first();
const pill = (page: Page) => page.locator('.rf-livepill');

// One row per phase a close can land in. "During prepareShell" has no Playground row:
// the Playground configures no npm image, so its owner prepares nothing (pty-server
// unit rows cover that phase through the real client and actor).
const PHASES = {
  'a new shell tab before pty:ready': async (page: Page) => {
    await bootProjectFiles(page);
    await expect(projectTab(page)).toBeVisible({ timeout: 60_000 });
    const tabs = await page.locator('.rf-terminal-tab').count();
    await page.evaluate(() => {
      globalThis.__rfCloseNextTab = true;
    });
    await page.getByRole('button', { name: 'New terminal' }).click();
    await expect.poll(() => seen(page)).toContainEqual(expect.stringMatching(/^closed:/u));
    await expect(page.locator('.rf-terminal-tab')).toHaveCount(tabs);
  },
  'the project tab at its first render, before its run is admitted': async (page: Page) => {
    await page.goto('/');
    await waitForProjectIndex(page);
    await page.evaluate(() => {
      globalThis.__rfCloseNextTab = true;
    });
    await pickStarter(page, 'project-files');
    await expect.poll(() => seen(page)).toContainEqual(expect.stringMatching(/^closed:/u));
    await expect(pill(page)).toHaveAttribute('data-state', 'stopped', { timeout: 60_000 });
  },
  'the project tab while its Stop waits for the run to be admitted': async (page: Page) => {
    await page.goto('/');
    await waitForProjectIndex(page);
    await page.evaluate(() => {
      globalThis.__rfCloseNextTab = 'after-stop';
    });
    await pickStarter(page, 'project-files');
    await expect.poll(() => seen(page)).toContainEqual(expect.stringMatching(/^closed:/u));
    expect(await seen(page)).toContain('stopped:true');
    await expect(pill(page)).toHaveAttribute('data-state', 'stopped', { timeout: 60_000 });
  },
  'the project tab while starting': async (page: Page) => {
    await bootProjectFiles(page);
    await expect(projectTab(page)).toHaveAttribute('data-running', 'true', { timeout: 60_000 });
    await expect(pill(page)).toHaveAttribute('data-state', 'starting');
    await projectTab(page).locator('.rf-terminal-tab__close').click();
    await expect(pill(page)).toHaveAttribute('data-state', 'stopped', { timeout: 60_000 });
    // The close landed in this phase: the project never ran.
    expect(await seen(page)).not.toContain('pill:running');
  },
  'the project tab while running': async (page: Page) => {
    await bootProjectFiles(page);
    await expect(pill(page)).toHaveAttribute('data-state', 'running', { timeout: 120_000 });
    await expect(projectTab(page)).toHaveAttribute('data-running', 'true');
    await projectTab(page).locator('.rf-terminal-tab__close').click();
    await expect(pill(page)).toHaveAttribute('data-state', 'stopped', { timeout: 60_000 });
  },
  'the project tab after its program exited': async (page: Page) => {
    await openPresetForLane(page, 'cli-report');
    await expect(projectTab(page)).toHaveAttribute('data-running', 'false', { timeout: 120_000 });
    const tabs = await page.locator('.rf-terminal-tab').count();
    await projectTab(page).locator('.rf-terminal-tab__close').click();
    await expect(page.locator('.rf-terminal-tab')).toHaveCount(tabs - 1);
  },
} as const;

for (const [phase, close] of Object.entries(PHASES)) {
  test(`closing ${phase} reports no failure; a new terminal works`, async ({ page }) => {
    test.setTimeout(240_000);
    await recordUi(page);
    await close(page);
    await newTerminalWorks(page);
    // Toasts outlive the close by 4.2 s; the recorder saw every one since document start.
    expect(await errors(page)).toEqual([]);
  });
}

// stdin 'end' and a timer keep it alive past EOF: only a kill ends it.
const HOLD_PROGRAM = [
  'globalThis.__rfHold=1;',
  'process.stdin.on("data",()=>{});process.stdin.on("end",()=>console.log("HOLD_EOF"));',
  'setInterval(()=>{},1e3);console.log("HOLD_READY");',
].join('');

test('closing a busy tab ends its program (its Worker terminates) and reports no failure', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await recordUi(page);
  await bootProjectFiles(page);
  const target = await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo '${HOLD_PROGRAM}' > hold.cjs`);
  await runTerminalLine(page, 'node hold.cjs');
  await waitFor(page, line('HOLD_READY'));
  // The program's own Worker: not a count of page workers (Monaco, the warm pool).
  const marked = await Promise.all(
    page
      .workers()
      .filter((worker) => worker.url().includes('kernel-worker-host'))
      .map(async (worker) => ({
        worker,
        held: await worker.evaluate(() => (globalThis as { __rfHold?: number }).__rfHold === 1),
      })),
  );
  const hosts = marked.filter(({ held }) => held).map(({ worker }) => worker);
  expect(hosts).toHaveLength(1);
  const host = hosts[0];
  if (host === undefined) throw new Error('unreachable');
  let terminated = false;
  host.on('close', () => {
    terminated = true;
  });

  const tab = page
    .locator('.rf-terminal-tab')
    .filter({ has: page.locator(`[data-session-id="${target.sessionId}"]`) });
  await expect(tab).toHaveAttribute('data-running', 'true');
  const close = tab.locator('.rf-terminal-tab__close');
  await expect(close).toHaveAttribute('aria-label', /and stop its running command$/u);
  await expect(close).toHaveAttribute('title', 'Close and stop the running command');
  await close.click();
  await expect(tab).toHaveCount(0);
  await expect.poll(() => terminated, { timeout: 30_000 }).toBe(true);
  await newTerminalWorks(page);
  // History keeps the hang-up status, as a shell reports the killed command.
  expect(await terminalHistoryExitCode(page, 'node hold.cjs')).toBe(130);
  expect(await errors(page)).toEqual([]);
});

// A child on the inherited terminal holds it raw (ADR-0619); its parent only waits.
const RAW_PARENT = [
  'globalThis.__rfHold="parent";',
  'require("child_process").spawn("node",["raw-child.cjs"],{stdio:"inherit"});',
  'setInterval(()=>{},1e3);',
].join('');
const RAW_CHILD = [
  'globalThis.__rfHold="child";process.stdin.setRawMode(true);',
  'process.stdin.on("data",(k)=>console.log("CHILD_KEY:"+k.toString("hex")));',
  'setInterval(()=>{},1e3);console.log("CHILD_RAW:"+process.stdin.isRaw);',
].join('');

test('closing a busy tab while a child holds the terminal raw ends both programs as a hang-up', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await recordUi(page);
  await bootProjectFiles(page);
  const target = await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo '${RAW_PARENT}' > raw-parent.cjs`);
  await runTerminalLineSettled(page, `echo '${RAW_CHILD}' > raw-child.cjs`);
  await runTerminalLine(page, 'node raw-parent.cjs');
  await waitFor(page, line('CHILD_RAW:true'));
  // The owner holds the terminal raw: one key, no Enter, reaches the child (`isRaw` is local).
  await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
  await page.keyboard.press('x');
  await waitFor(page, line('CHILD_KEY:78'));
  const hosts = new Map<string, boolean>();
  for (const worker of page.workers().filter((w) => w.url().includes('kernel-worker-host'))) {
    const role = await worker.evaluate(() => (globalThis as { __rfHold?: string }).__rfHold);
    if (role === undefined) continue;
    hosts.set(role, false);
    worker.on('close', () => hosts.set(role, true));
  }
  expect([...hosts.keys()].sort()).toEqual(['child', 'parent']);
  const tab = page
    .locator('.rf-terminal-tab')
    .filter({ has: page.locator(`[data-session-id="${target.sessionId}"]`) });
  await expect(tab).toHaveAttribute('data-running', 'true');
  await tab.locator('.rf-terminal-tab__close').click();
  await expect(tab).toHaveCount(0);
  await expect.poll(() => [...hosts.values()], { timeout: 30_000 }).toEqual([true, true]);
  await newTerminalWorks(page);
  expect(await terminalHistoryExitCode(page, 'node raw-parent.cjs')).toBe(130);
  expect(await errors(page)).toEqual([]);
});

test('closing a tab whose builtin blocks on stdin settles its session: the project still switches', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await recordUi(page);
  await bootProjectFiles(page);
  const target = await openShellTerminal(page);
  // `cat` is reading once the line before it printed: the close lands on a blocked reader.
  await runTerminalLine(page, 'echo CAT_READING; cat');
  await waitFor(page, line('CAT_READING'));
  const tab = page
    .locator('.rf-terminal-tab')
    .filter({ has: page.locator(`[data-session-id="${target.sessionId}"]`) });
  await expect(tab).toHaveAttribute('data-running', 'true');
  await tab.locator('.rf-terminal-tab__close').click();
  await expect(tab).toHaveCount(0);
  // A switch closes every terminal of the project: a hung session would hold it forever.
  await pickStarter(page, 'project-files');
  await newTerminalWorks(page);
  expect(await errors(page)).toEqual([]);
});

test('a line hung up before the owner runs it records no exit status in history', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await recordUi(page);
  await bootProjectFiles(page);
  const target = await openShellTerminal(page);
  await page.evaluate((sid) => {
    globalThis.__rfCloseWhenRunning = sid;
  }, target.sessionId);
  await runTerminalLine(page, 'echo HUNG_UP_LINE');
  await expect.poll(() => seen(page)).toContain(`closed-busy:${target.sessionId}`);
  await newTerminalWorks(page);
  const slot = page.locator('.rf-terminal-slot[data-active="true"]');
  await slot.locator('[data-testid="terminal"]').click();
  await page.keyboard.press('Control+r');
  const history = slot.locator('.rf-terminal-history');
  await history.locator('.rf-terminal-history__input').fill('echo HUNG_UP_LINE');
  const item = history.locator('.rf-terminal-history__item').first();
  await expect(item.locator('.rf-terminal-history__cmd')).toHaveText('echo HUNG_UP_LINE');
  // The line never ran: no status (the UI's neutral "running"), never a made-up failure.
  await expect(item).toHaveAttribute('data-exit', 'running');
  expect(await errors(page)).toEqual([]);
});
