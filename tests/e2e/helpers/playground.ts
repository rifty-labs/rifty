import { type Locator, type Page, expect, test } from '@playwright/test';

const ANSI_SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'gu');

function stripTerminal(text: string): string {
  return text.replace(ANSI_SGR, '');
}

export interface TerminalSessionTarget {
  readonly sessionId: string;
}

export type TerminalTarget = 'active' | number | TerminalSessionTarget;

async function waitForWorkspaceOwner(page: Page): Promise<void> {
  await expect(page.locator('.rf-app[data-workspace-owner="workspace"]')).toBeVisible({
    timeout: 90_000,
  });
}

/** App shell ready: mounted after Workbench admission and the project index loaded. */
export async function waitForProjectIndex(page: Page): Promise<void> {
  await expect(page.locator('.rf-app[data-project-index="ready"]')).toBeVisible({
    timeout: 90_000,
  });
}

/**
 * Awaits `document.fonts.ready` through a handle: Chromium 148's CDP can collect the settled promise
 * of a plain `evaluate` and Playwright reports that as a navigation (#2241). Unlike
 * `waitForFunction`, a real navigation during the wait stays an error.
 */
export async function fontsReady(page: Page): Promise<void> {
  const held = await page.evaluateHandle(() => ({ ready: document.fonts.ready.then(() => true) }));
  try {
    await held.evaluateHandle((h) => h.ready);
  } finally {
    await held.dispose();
  }
}

export async function holdPanelImport(page: Page, panel: 'chat' | 'editor'): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const module = panel === 'chat' ? 'ai/AiChatPanel' : 'components/EditorHost';
  await page.route(`**/src/${module}.tsx*`, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

export async function expectWholeTabLabels(strip: Locator, width: number) {
  const normal = await strip.screenshot();
  const unmasked = await strip.screenshot({ style: '.rf-tab__label { overflow: visible; }' });
  if (!normal.equals(unmasked)) {
    for (const [label, body] of Object.entries({ normal, unmasked }))
      await test.info().attach(`${label}-${width}`, { body, contentType: 'image/png' });
  }
  expect.soft(normal.equals(unmasked), `whole glyphs at ${width}px`).toBe(true);
}

async function terminalSlot(page: Page, slot: TerminalTarget): Promise<Locator> {
  if (slot === 'active') return page.locator('.rf-terminal-slot[data-active="true"]');
  if (typeof slot === 'number') return page.locator('.rf-terminal-slot').nth(slot);
  return page.locator(`.rf-terminal-slot[data-session-id="${slot.sessionId}"]`);
}

function terminalTab(page: Page, target: number | TerminalSessionTarget): Locator {
  const tabs = page.locator('.rf-terminal-tab__select[role="tab"][data-session-id]');
  return typeof target === 'number'
    ? tabs.nth(target)
    : page.locator(`.rf-terminal-tab__select[role="tab"][data-session-id="${target.sessionId}"]`);
}

export async function terminalBuffer(page: Page, slot: TerminalTarget = 'active'): Promise<string> {
  const locator = (await terminalSlot(page, slot)).locator('[data-testid="terminal-buffer"]');
  return stripTerminal((await locator.getAttribute('data-terminal-buffer')) ?? '');
}

export async function openShellTerminal(
  page: Page,
  options: { readonly focus?: boolean } = {},
): Promise<TerminalSessionTarget> {
  const focus = options.focus ?? true;
  if (
    await page
      .locator('[data-testid="launcher"]')
      .isVisible({ timeout: 0 })
      .catch(() => false)
  ) {
    await openActiveProjectFromLauncher(page);
  }
  await expect(page.getByRole('button', { name: 'New terminal' })).toBeVisible();
  await expect(page.locator('.rf-terminal-tab__select[role="tab"]').first()).toBeVisible();
  await expect(page.locator('.rf-terminal-slot').first()).toBeAttached();
  const terminalSlots = page.locator('.rf-terminal-slot');
  const slotCountBefore = await terminalSlots.count();
  const slotIdsBefore = await terminalSlots.evaluateAll((slots) =>
    slots.map((slot) => slot.getAttribute('data-session-id')).filter((id) => id != null),
  );
  await page.getByRole('button', { name: 'New terminal' }).click();
  await expect
    .poll(() => terminalSlots.count(), { timeout: 10_000 })
    .toBeGreaterThan(slotCountBefore);
  const newSessionId = async () =>
    terminalSlots.evaluateAll(
      (slots, before) =>
        slots
          .map((slot) => slot.getAttribute('data-session-id'))
          .find((id): id is string => id != null && !before.includes(id)) ?? '',
      slotIdsBefore,
    );
  await expect.poll(newSessionId, { timeout: 10_000 }).not.toBe('');
  const sessionId = await newSessionId();
  if (sessionId.length === 0) throw new Error('new terminal did not expose a session id');
  const tab = page.locator(`.rf-terminal-tab__select[data-session-id="${sessionId}"]`);
  await expect(tab).toBeVisible();
  if (focus) await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const slot = page.locator(`.rf-terminal-slot[data-session-id="${sessionId}"]`);
  await expect(slot).toHaveAttribute('data-active', 'true');
  const target = Object.freeze({ sessionId });
  await expect.poll(() => terminalBuffer(page, target), { timeout: 30_000 }).toMatch(/>\s*$/u);
  if (!focus) return target;
  await slot.locator('[data-testid="terminal"]').click();
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const terminal = document.querySelector('[data-testid="terminal"]');
          const active = document.activeElement;
          return terminal != null && active != null && terminal.contains(active);
        }),
      { timeout: 5_000 },
    )
    .toBe(true);
  return target;
}

/**
 * Open the launcher once the App shell is ready. The shell mounts only after
 * Workbench admission (owner Worker boot) — seconds past `load` on a cold dev
 * server — so wait for readiness, never a fixed sub-boot deadline. The cold-boot
 * chooser auto-opens in the same task that reports the index ready: no race.
 */
export async function openLauncher(page: Page): Promise<Locator> {
  const launcher = page.locator('[data-testid="launcher"]');
  await waitForProjectIndex(page);
  if (!(await launcher.isVisible())) {
    await page.locator('[data-action="open-launcher"]').click({ timeout: 10_000 });
  }
  await expect(launcher).toBeVisible({ timeout: 10_000 });
  return launcher;
}

export async function pickStarter(page: Page, id = 'project-files'): Promise<void> {
  const launcher = await openLauncher(page);
  await page.getByRole('button', { name: 'Starters', exact: true }).click();
  await page.click(`[data-preset="${id}"]`);

  const discard = page.getByRole('button', { name: 'Discard & continue', exact: true });
  if (await discard.isVisible({ timeout: 1_000 }).catch(() => false)) {
    await discard.click();
  }

  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="launcher"]') === null ||
      document.querySelector('.rf-toast[data-tone="error"]') !== null,
    undefined,
    { timeout: 90_000 },
  );
  const errorToast = page.locator('.rf-toast[data-tone="error"]');
  const transitionError = (await errorToast.count()) === 0 ? null : await errorToast.textContent();
  if (transitionError !== null) throw new Error(`Starter transition failed: ${transitionError}`);
  await expect(launcher).toHaveCount(0, { timeout: 90_000 });
  await waitForWorkspaceOwner(page);
}

/** `&lock=<preset id's gate lock>` when `RIFTY_REGISTRY=lock`, else `''` (ADR-0586). */
export function presetLockQuery(id: string): string {
  return process.env.RIFTY_REGISTRY === 'lock'
    ? `&lock=/__e2e-fixtures/preset-locks/${id}/package-lock.json`
    : '';
}

/**
 * Open from-scratch preset `id`. Lock lane (`RIFTY_REGISTRY=lock`, ADR-0586): deep
 * link on its committed gate lock (`tests/e2e/fixtures/preset-locks/<id>/`), so its
 * first install asks the registry for no packument. Live lane (nightly, default
 * e2e): the launcher click and the cold install the user gets — the one carrier of
 * a from-scratch launcher pick once the lanes are lock. Error toast → throw.
 */
export async function openPresetForLane(
  page: Page,
  id: string,
  // a hidden preset (no launcher row) is reached only by deep link
  entry: 'launcher' | 'deep-link' = 'launcher',
): Promise<void> {
  if (process.env.RIFTY_REGISTRY !== 'lock' && entry === 'launcher') {
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
      timeout: 20_000,
    });
    await pickStarter(page, id);
    return;
  }
  await page.goto(`/?preset=${id}${presetLockQuery(id)}`);
  await page.waitForFunction(
    () =>
      document.querySelector('.rf-app[data-workspace-owner="workspace"]') !== null ||
      document.querySelector('.rf-toast[data-tone="error"]') !== null,
    undefined,
    { timeout: 150_000 },
  );
  const errorToast = page.locator('.rf-toast[data-tone="error"]');
  const transitionError = (await errorToast.count()) === 0 ? null : await errorToast.textContent();
  if (transitionError !== null)
    throw new Error(`Preset ${id} from lock failed: ${transitionError}`);
  await expect(page.locator('[data-testid="launcher"]')).toHaveCount(0, { timeout: 90_000 });
  await waitForWorkspaceOwner(page);
}

export async function openActiveProjectFromLauncher(page: Page): Promise<void> {
  const launcher = page.locator('[data-testid="launcher"]');
  await expect(launcher).toBeVisible({ timeout: 5_000 });
  await waitForProjectIndex(page);
  await page.getByRole('button', { name: /^Projects/ }).click();

  const scratchOpen = launcher.locator('.rf-scratch').getByRole('button', {
    name: /^(Open|Switch to)$/,
  });
  if (await scratchOpen.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await expect(scratchOpen).toBeEnabled({ timeout: 90_000 });
    await scratchOpen.click();
    await expect(launcher).toHaveCount(0, { timeout: 90_000 });
    await waitForWorkspaceOwner(page);
    return;
  }

  const activeProject = launcher.locator('.rf-pcard[data-active="true"]').first();
  if (await activeProject.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await expect(activeProject).toHaveAttribute('role', 'button', { timeout: 90_000 });
    await activeProject.click();
    await expect(launcher).toHaveCount(0, { timeout: 90_000 });
    await waitForWorkspaceOwner(page);
    return;
  }

  await pickStarter(page, 'project-files');
}

export async function closeLauncherIfOpen(page: Page, timeout = 1_000): Promise<void> {
  const launcher = page.locator('[data-testid="launcher"]');
  if (!(await launcher.isVisible({ timeout }).catch(() => false))) return;
  await page.locator('.rf-launcher__close').click();
  await expect(launcher).toHaveCount(0, { timeout: 5_000 });
}

export async function bootStarter(page: Page, id = 'project-files'): Promise<void> {
  await page.goto('/');
  await pickStarter(page, id);
}

export async function bootProjectFiles(page: Page): Promise<void> {
  await bootStarter(page, 'project-files');
}

export async function expectFileTabClearance(tab: Locator): Promise<void> {
  const box = await tab.evaluate((node) => {
    const label = node.querySelector('.rf-tab__label')!.getBoundingClientRect();
    const close = node.querySelector('button')!.getBoundingClientRect();
    const mark = node.querySelector('button path')!.getBoundingClientRect();
    return {
      baseline: label.top + label.height / 2 - (close.top + close.height / 2),
      clearance: mark.left - label.right,
      height: close.height,
      gap: close.left - label.right,
    };
  });
  expect.soft(box.baseline).toBeCloseTo(0, 0);
  expect.soft(box.gap).toBeGreaterThanOrEqual(4);
  expect.soft(box.clearance).toBeGreaterThanOrEqual(10);
  expect.soft(box.height).toBeGreaterThanOrEqual(24);
}

export async function bootShell(page: Page): Promise<void> {
  await bootProjectFiles(page);
}

export async function resetSandboxThroughUi(page: Page): Promise<void> {
  await page.goto('/');
  const launcher = await openLauncher(page);
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await launcher.getByText('Manage browser data', { exact: true }).click();
  await launcher.getByRole('button', { name: 'Reset sandbox' }).click();
  const dialog = page.locator('.rf-dialog[role="dialog"]');
  await expect(dialog).toContainText('Reset browser sandbox?');
  await Promise.all([
    page.waitForEvent('framenavigated', {
      predicate: (frame) => frame === page.mainFrame(),
      timeout: 90_000,
    }),
    dialog.getByRole('button', { name: 'Reset sandbox' }).click(),
  ]);
}

export async function runTerminalLine(
  page: Page,
  line: string,
  targetSlot: TerminalTarget = 'active',
): Promise<void> {
  await closeLauncherIfOpen(page, 0);
  if (targetSlot !== 'active') {
    const tab = terminalTab(page, targetSlot);
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }
  const slot = await terminalSlot(page, targetSlot);
  await expect(slot).toBeVisible();
  await expect.poll(() => terminalBuffer(page, targetSlot), { timeout: 30_000 }).toMatch(/>\s*$/u);
  await slot.locator('[data-testid="terminal"]').click();
  const input = slot.locator('textarea.xterm-helper-textarea, textarea').first();
  await expect(input).toBeAttached();
  await input.focus();
  await expect
    .poll(() => input.evaluate((el) => document.activeElement === el), { timeout: 5_000 })
    .toBe(true);
  await page.keyboard.insertText(line);
  await page.keyboard.press('Enter');
}

const PROMPT_AT_END = /(?:^|\n)>\s*$/u;

/** `line` as the terminal shows it: `insertText` drops line breaks. */
function echoOf(line: string): string {
  return `> ${line.replaceAll('\n', '')}`;
}

/** Text after the last echo of `line`; null when the buffer holds none. */
export function commandOutputAfterEcho(buffer: string, line: string): string | null {
  const normalized = buffer.replaceAll('\r\n', '\n');
  const echo = echoOf(line);
  const start = normalized.lastIndexOf(echo);
  if (start < 0) return null;
  return normalized.slice(start + echo.length).replace(/^\n/u, '');
}

function echoCount(buffer: string, line: string): number {
  return buffer.replaceAll('\r\n', '\n').split(echoOf(line)).length - 1;
}

/**
 * `line` echoed since `before`, then a new prompt. Only what the command printed counts:
 * the buffer mirror lags the terminal, so an idle prompt may still be the one typed at.
 */
export function terminalLineCompleted(before: string, buffer: string, line: string): boolean {
  return (
    echoCount(buffer, line) > echoCount(before, line) &&
    PROMPT_AT_END.test(commandOutputAfterEcho(buffer, line) ?? '')
  );
}

async function activeTerminalRunning(page: Page): Promise<boolean> {
  return (
    (await page.locator('.rf-terminal-tab[data-active="true"]').getAttribute('data-running')) ===
    'true'
  );
}

export async function runTerminalLineSettled(
  page: Page,
  line: string,
  timeout = 30_000,
): Promise<void> {
  let before = '';
  await expect
    .poll(
      async () => {
        before = await terminalBuffer(page);
        return !(await activeTerminalRunning(page)) && PROMPT_AT_END.test(before);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await runTerminalLine(page, line);
  await expect
    .poll(
      async () =>
        terminalLineCompleted(before, await terminalBuffer(page), line) &&
        !(await activeTerminalRunning(page)),
      { timeout, message: `echo of the line and a new prompt after it: ${line}` },
    )
    .toBe(true);
}

const EXACT_TERMINAL_HISTORY_EXIT_CODE = /^(?:0|[1-9]\d*)$/u;

/** Decode only the terminal history's canonical nonnegative safe-integer encoding. */
export function decodeTerminalHistoryExitCode(
  raw: string | null | undefined,
  line: string,
): number {
  if (raw === null || raw === undefined || !EXACT_TERMINAL_HISTORY_EXIT_CODE.test(raw)) {
    throw new Error(`terminal history has no exact exit code for ${line}: ${String(raw)}`);
  }
  const code = Number(raw);
  if (!Number.isSafeInteger(code)) {
    throw new Error(`terminal history has no exact exit code for ${line}: ${raw}`);
  }
  return code;
}

/** Exact exit status recorded by the real terminal run, read through its history UI. */
export async function terminalHistoryExitCode(
  page: Page,
  line: string,
  targetSlot: TerminalTarget = 'active',
): Promise<number> {
  if (targetSlot !== 'active') {
    const tab = terminalTab(page, targetSlot);
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }
  const slot = await terminalSlot(page, targetSlot);
  await slot.locator('[data-testid="terminal"]').click();
  await page.keyboard.press('Control+r');
  const history = slot.locator('.rf-terminal-history');
  await expect(history).toBeVisible();
  await history.locator('.rf-terminal-history__input').fill(line);
  const items = history.locator('.rf-terminal-history__item');
  await expect(items.first()).toBeVisible();
  await expect(items.first().locator('.rf-terminal-history__cmd')).toHaveText(line);
  const raw = await items.first().getAttribute('data-exit');
  await page.keyboard.press('Escape');
  await expect(history).toHaveCount(0);
  return decodeTerminalHistoryExitCode(raw, line);
}

export interface ActiveProjectText {
  readonly exists: boolean;
  readonly text: string;
}

let activeProjectReadSequence = 0;

function shellWord(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export async function readActiveProjectText(
  page: Page,
  path: string,
  timeout = 30_000,
): Promise<ActiveProjectText> {
  const sequence = ++activeProjectReadSequence;
  const marker = `__rifty_project_read_${String(Date.now())}_${String(sequence)}__`;
  const begin = `${marker}begin`;
  const missing = `${marker}missing`;
  const end = `${marker}end`;
  await runTerminalLineSettled(
    page,
    `printf '${begin}\\n'; cat ${shellWord(path)} || printf '\\n${missing}\\n'; printf '${end}\\n'`,
    timeout,
  );
  const buffer = await terminalBuffer(page);
  const start = buffer.lastIndexOf(begin);
  const finish = start < 0 ? -1 : buffer.indexOf(end, start + begin.length);
  if (start < 0 || finish < 0) throw new Error(`Project read markers missing for ${path}`);
  const payload = buffer
    .slice(start + begin.length, finish)
    .replace(/^\r?\n/u, '')
    .replace(/\r?\n$/u, '');
  if (!payload.includes(missing)) return Object.freeze({ exists: true, text: payload });
  const diagnostic = payload.slice(0, payload.indexOf(missing)).trim();
  if (!/cat: .*: No such file or directory$/u.test(diagnostic)) {
    throw new Error(`Project read failed for ${path}: ${diagnostic || 'unknown cat error'}`);
  }
  return Object.freeze({ exists: false, text: '' });
}

function terminalPromptCount(text: string): number {
  return text.match(/(?:^|\n)> /gu)?.length ?? 0;
}

export async function insertTerminalLineSettled(
  page: Page,
  line: string,
  timeout = 30_000,
  targetSlot: TerminalTarget = 'active',
): Promise<void> {
  const before = terminalPromptCount(await terminalBuffer(page, targetSlot));
  if (targetSlot !== 'active') {
    const tab = terminalTab(page, targetSlot);
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }
  const slot = await terminalSlot(page, targetSlot);
  await expect(slot).toBeVisible();
  await expect.poll(() => terminalBuffer(page, targetSlot), { timeout: 30_000 }).toMatch(/>\s*$/u);
  await slot.locator('[data-testid="terminal"]').click();
  await page.keyboard.insertText(line);
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => terminalPromptCount(await terminalBuffer(page, targetSlot)), { timeout })
    .toBeGreaterThan(before);
}

export async function expectTerminalContains(
  page: Page,
  text: string | RegExp,
  timeout = 5_000,
): Promise<void> {
  await expect.poll(() => terminalBuffer(page), { timeout }).toMatch(terminalPattern(text));
}

// `viteDevReadyPattern` (the rifty-authored `[vite] dev server ready` marker) is
// GONE — the runtime no longer prints it (generic dev-server lifecycle); wait on
// the LIVE pill via expectViteDevServerReady instead.
export type InitialTerminalState = 'vite-booted' | 'idle-shell';

export async function waitForViteBootOrIdleShell(
  page: Page,
  opts: { readonly viteTimeout?: number; readonly promptTimeout?: number } = {},
): Promise<InitialTerminalState> {
  try {
    await expect
      .poll(() => terminalBuffer(page), { timeout: opts.viteTimeout ?? 60_000 })
      .toMatch(/\$ vite/u);
    return 'vite-booted';
  } catch {
    await expect
      .poll(() => terminalBuffer(page), { timeout: opts.promptTimeout ?? 10_000 })
      .toMatch(/>\s*$/u);
    return 'idle-shell';
  }
}

export interface CapturedPageProblems {
  readonly messages: readonly string[];
  assertNoViteImportErrors(): void;
}

export function capturePageProblems(page: Page): CapturedPageProblems {
  const messages: string[] = [];
  page.on('pageerror', (err) => {
    messages.push(`[pageerror] ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') messages.push(`[console.error] ${msg.text()}`);
  });
  return {
    messages,
    assertNoViteImportErrors(): void {
      expect(messages.join('\n')).not.toMatch(
        /(?:Pre-transform error|vite:import-analysis|Failed to resolve import)/u,
      );
    },
  };
}

function terminalPattern(text: string | RegExp): string | RegExp {
  return text;
}

export async function selectPreset(page: Page, id: string): Promise<void> {
  const launcher = await openLauncher(page);
  const row = page.locator(`[data-preset="${id}"]`);
  if (!(await row.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Starters' }).click();
  }
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(row).toBeEnabled({ timeout: 90_000 });
  await row.click();

  const discard = page.getByRole('button', { name: 'Discard & continue' });
  if (await discard.isVisible().catch(() => false)) await discard.click();

  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="launcher"]') === null ||
      document.querySelector('.rf-toast[data-tone="error"]') !== null,
    undefined,
    { timeout: 150_000 },
  );
  const errorToast = page.locator('.rf-toast[data-tone="error"]');
  const transitionError = (await errorToast.count()) === 0 ? null : await errorToast.textContent();
  if (transitionError !== null) throw new Error(`Preset transition failed: ${transitionError}`);
  await expect(launcher).toHaveCount(0);
}

/**
 * Wait until the dev server on `port` is UP per the UI — never a rifty-authored
 * terminal marker (the terminal carries only tool output; backlog:
 * playground/generic-dev-server-lifecycle). Readiness signals, any of:
 *  - the LIVE pill derived from the listening-port set (`LIVE :<port>`),
 *  - the preview switcher listing `:<port>` (a non-primary second server),
 *  - the tool's OWN output (`VITE vN ready` / `localhost:<port>`).
 */
export async function expectViteDevServerReady(
  page: Page,
  port = 5174,
  timeout = 60_000,
  slot: TerminalTarget = 'active',
): Promise<void> {
  const ready = new RegExp(
    `VITE v\\d+(?:\\.\\d+){0,2}\\s+ready|localhost:${port}|\\[status\\] UP :${port}`,
    'u',
  );
  const pill = page.locator('.rf-livepill[data-state="running"]', {
    hasText: `LIVE :${port}`,
  });
  const switcherOption = page.locator('.rf-preview__switcher option', {
    hasText: `:${port}`,
  });
  await expect
    .poll(
      async () => {
        const buffer = await terminalBuffer(page, slot);
        const live =
          (await pill.isVisible({ timeout: 250 }).catch(() => false)) ||
          (await switcherOption.count().catch(() => 0)) > 0;
        return live ? `${buffer}\n[status] UP :${port}` : buffer;
      },
      { timeout },
    )
    .toMatch(ready);
}
