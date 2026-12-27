import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { type Page, type Route, expect, test } from '@playwright/test';
import { agentModelServer } from '../e2e/fixtures/agent-model-server.ts';
import {
  pickStarter,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
  waitForProjectIndex,
} from '../e2e/helpers/playground.ts';

const renderer = new Set<string>();
let panelChunk: string;

test.beforeAll(async () => {
  const assets = join(process.cwd(), 'apps/playground/dist/assets');
  for (const name of await readdir(assets)) {
    if (!name.endsWith('.js.map')) continue;
    const { sources } = JSON.parse(await readFile(join(assets, name), 'utf8')) as {
      sources: string[];
    };
    const path = `/assets/${name.slice(0, -4)}`;
    if (sources.some((source) => source.endsWith('src/components/TerminalPanel.tsx'))) {
      panelChunk = path;
    }
    if (sources.some((source) => source.includes('/@xterm/'))) renderer.add(path);
  }
  expect(renderer.size).toBeGreaterThan(0);
  expect(panelChunk).toBeDefined();
  renderer.add(panelChunk);
});

test('the idle chooser fetches no terminal renderer JS, opening a starter mounts it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const fetched = new Set<string>();
  page.context().on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (renderer.has(path)) fetched.add(path);
  });
  await page.goto('/');
  await waitForProjectIndex(page);
  await expect(page.getByTestId('launcher')).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect([...fetched]).toEqual([]);
  await pickStarter(page);
  await expect(page.getByTestId('terminal').locator('.xterm-helper-textarea')).toBeAttached();
  expect(fetched.has(panelChunk)).toBe(true);
  await expect.poll(() => terminalBuffer(page), { timeout: 60_000 }).toMatch(/VITE v.*ready/u);
});

async function holdPanel(page: Page) {
  let release!: (route: Route) => void;
  const request = new Promise<Route>((resolve) => {
    release = resolve;
  });
  await page.route((url) => url.pathname === panelChunk, release);
  return async () => (await request).continue();
}

test('a slow renderer mounts only current tabs, drains first stdout and honors new shell focus', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const release = await holdPanel(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await pickStarter(page);
  const panel = page.getByTestId('terminal-panel');
  await expect(panel.getByText('Loading terminal…')).toBeVisible();
  await expect(page.getByText(/LIVE :/)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'New terminal' }).click();
  await pickStarter(page, 'node-worker');
  await expect(page.getByText(/LIVE :/)).toBeVisible({ timeout: 60_000 });
  await expect(panel.locator('.rf-terminal-slot')).toHaveCount(1);
  await page.getByTestId('problems-tab').click();
  await page.getByRole('button', { name: 'New terminal' }).click();
  await expect(panel.getByText('Loading terminal…').filter({ visible: true })).toBeVisible();
  await expect(panel.locator('.xterm')).toHaveCount(0);
  await release();
  await expect(panel.locator('.xterm')).toHaveCount(2);
  await expect(page.getByTestId('terminal').locator('.xterm-helper-textarea')).toBeFocused();
  await expect.poll(() => terminalBuffer(page, 0)).toMatch(/VITE v.*ready/u);
  expect((await terminalBuffer(page, 0)).match(/VITE v.*ready/gu)).toHaveLength(1);
  const command = 'cat scripts/inspect-workspace.mjs';
  await runTerminalLineSettled(page, command);
  expect(await terminalHistoryExitCode(page, command)).toBe(0);
  await page.getByTestId('problems-tab').click();
  await panel.getByRole('tab', { name: 'Terminal 1' }).click();
  expect(await terminalBuffer(page)).toContain(command);
  expect(errors).toEqual([]);
});

test('a focus move after mount wins over the next frame', async ({ page }) => {
  const release = await holdPanel(page);
  await page.goto('/?preset=project-files');
  await page.locator('[role="tab"][data-session-id]').first().waitFor();
  await page.getByRole('button', { name: 'New terminal' }).click();
  const target = page.getByRole('button', { name: 'New file', exact: true });
  await target.evaluate((button) => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.xterm-helper-textarea')) return;
      observer.disconnect();
      button.focus();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await release();
  await expect.poll(() => terminalBuffer(page)).toMatch(/>\s*$/u);
  await expect(target).toBeFocused();
});

async function openAgent(page: Page, baseUrl: string) {
  await page.goto('/?preset=project-files');
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const panel = page.getByTestId('ai-panel');
  await panel.getByRole('button', { name: 'Settings', exact: true }).click();
  await panel.getByLabel('Base URL', { exact: true }).fill(baseUrl);
  await panel.getByLabel('Model', { exact: true }).fill('scripted');
  await panel.getByRole('button', { name: 'Apply and reset chat', exact: true }).click();
  async function requestShell(message: string) {
    await page.getByTestId('problems-tab').click();
    await panel.getByLabel('Message', { exact: true }).fill(message);
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    // Only showTerminal reveals the tab from Problems.
    await expect(page.getByRole('tab', { name: 'Agent', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  }
  return { panel, requestShell };
}

test('delayed agent presentation leaves a file name edit in progress', async ({ page }) => {
  test.setTimeout(120_000);
  const release = await holdPanel(page);
  const model = await agentModelServer([
    [{ name: 'shell', args: { command: 'echo STILL_EDITING' } }],
    'Done.',
  ]);
  try {
    const { panel, requestShell } = await openAgent(page, model.baseUrl);
    await requestShell('Run a command.');
    await page.getByRole('button', { name: 'New file', exact: true }).click();
    const name = page.getByLabel('File name', { exact: true });
    await name.fill('unfinished-filename');
    await release();
    await expect
      .poll(() => terminalBuffer(page))
      .toMatch(/> echo STILL_EDITING\s+STILL_EDITING\s+>/u);
    await expect(panel).toHaveAttribute('data-status', 'done');
    // Blur submits the name, even if focus is immediately restored.
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('unfinished-filename');
    await page.keyboard.press('Escape');
    await expect(name).toHaveCount(0);
    await expect(page.getByRole('treeitem', { name: /unfinished-filename/ })).toHaveCount(0);
    const check = 'test ! -e unfinished-filename';
    await runTerminalLineSettled(page, check);
    expect(await terminalHistoryExitCode(page, check)).toBe(0);
  } finally {
    await model.close();
  }
});

test('agent shell waits for presentation on a deep-linked project', async ({ page }) => {
  test.setTimeout(120_000);
  const release = await holdPanel(page);
  const model = await agentModelServer([
    [{ name: 'shell', args: { command: 'echo CANCELLED_BEFORE_MOUNT' } }],
    [{ name: 'shell', args: { command: 'echo PANEL_READY' } }],
    'Done.',
  ]);
  try {
    const { panel, requestShell } = await openAgent(page, model.baseUrl);
    await requestShell('Cancel before the terminal loads.');
    await panel.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(panel).toHaveAttribute('data-status', 'aborted');
    await requestShell('Run a command.');
    await page.keyboard.press('Control+k');
    const search = page.getByTestId('command-palette').locator('input');
    await expect(search).toBeFocused();
    await release();
    await expect.poll(() => terminalBuffer(page)).toMatch(/> echo PANEL_READY\s+PANEL_READY\s+>/u);
    expect(await terminalBuffer(page)).not.toContain('CANCELLED_BEFORE_MOUNT');
    await expect(panel).toHaveAttribute('data-status', 'done');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    const input = page.getByTestId('terminal').locator('.xterm-helper-textarea');
    await page.locator('[role="tab"][data-session-id]').first().click();
    await expect(input).toBeFocused();
    await page.getByRole('tab', { name: 'Agent', exact: true }).click();
    await expect(input).toBeFocused();
    await page.keyboard.insertText('echo BACK_AT_PROMPT');
    await page.keyboard.press('Enter');
    await expect
      .poll(() => terminalBuffer(page))
      .toMatch(/> echo BACK_AT_PROMPT\s+BACK_AT_PROMPT\s+>/u);
  } finally {
    await model.close();
  }
});

test('a failed renderer is explicit and a reload restores a working terminal', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(
    (url) => url.pathname === panelChunk,
    (route) => route.abort(),
    { times: 1 },
  );
  await page.goto('/');
  await pickStarter(page);
  const panel = page.getByTestId('terminal-panel');
  await expect(panel.getByRole('alert')).toContainText('Terminal failed to load');
  await expect(panel.getByRole('alert')).toContainText('unsaved or in-memory');
  await expect(panel.locator('.xterm')).toHaveCount(0);
  await expect(page.getByText(/LIVE :/)).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect.poll(() => terminalBuffer(page), { timeout: 60_000 }).toMatch(/VITE v.*ready/u);
  expect(errors).toEqual([]);
});
