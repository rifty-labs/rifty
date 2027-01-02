import { type Locator, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  fontsReady,
  openPresetForLane,
  terminalBuffer,
} from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

function bounds(locator: Locator) {
  return locator.evaluate((node) => {
    const { top, bottom, left, right, height, width } = node.getBoundingClientRect();
    return { top, bottom, left, right, height, width, center: top + height / 2 };
  });
}

test('the last editor stays visible when the tab font arrives after layout', async ({ page }) => {
  let release = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/fonts/inter.woff2', async (route) => {
    await ready;
    await route.continue();
  });
  await page.setViewportSize({ width: 800, height: 768 });
  try {
    await page.goto('/?preset=project-files', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
      timeout: 60000,
    });
  } finally {
    release();
  }
  await fontsReady(page);
  await expect(page.getByRole('tab', { name: /^workspace\.css/ })).toBeInViewport({ ratio: 0.99 });
});

test('compact chooser aligns the title and shows the first server starter above the footer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await page.goto('/');
  const heading = page.getByRole('heading', { name: 'Open a playground' });
  await expect(heading).toBeVisible({ timeout: 30000 });
  await fontsReady(page);
  const brand = page.locator('.rf-launcher__veil > .rf-brand');
  expect(Math.abs((await bounds(heading)).center - (await bounds(brand)).center)).toBeLessThan(3);
  const row = page.locator('[data-preset=express-sqlite]');
  await expect(row).toBeInViewport({ ratio: 0.99 });
  expect((await bounds(row)).bottom).toBeLessThanOrEqual(
    (await bounds(page.locator('.rf-launcher__footer'))).top,
  );
});

test('compact storage always states the risk and the command search stays on one line', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const badge = page.locator('[data-storage-badge]');
  await expect(badge).toBeVisible();
  const heading = page.locator('.rf-cmdbar__hint');
  for (const width of [1200, 1081, 620, 390, 320]) {
    await page.setViewportSize({ width, height: 768 });
    if (width > 1080) {
      const prompt = (await heading.isVisible()) ? heading : page.locator('.rf-cmdbar__scope');
      expect((await bounds(prompt)).height).toBeLessThan(20);
    }
    const risk = /may be cleared|persistent|unknown/i;
    await expect.soft(badge).toHaveAccessibleName(risk);
    await expect.soft(badge).toHaveText(risk, { useInnerText: true, timeout: 700 });
    await expect
      .poll(() => badge.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  }
});

test('compact pane controls mark the visible surface and keep Split in the same group', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const group = page.getByRole('group', { name: 'Workspace view', exact: true });
  const code = group.getByRole('button', { name: 'Show editor' });
  const preview = group.getByRole('button', { name: 'Show preview' });
  const split = group.getByRole('button', { name: 'Split editor and preview' });
  await expect.soft(split).toHaveAttribute('aria-pressed', 'true', { timeout: 1200 });
  await code.click();
  await expect(code).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toHaveAttribute('aria-pressed', 'false');
  await expect(split).toBeInViewport();
  await preview.click();
  await expect(code).toHaveAttribute('aria-pressed', 'false');
  await expect(preview).toHaveAttribute('aria-pressed', 'true');
  await split.click();
  await expect(page.getByTestId('editor')).toBeInViewport();
  await expect(page.getByTestId('preview')).toBeInViewport();
});

test('setup shows the key as optional in the same place as the required field labels', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const chat = page.getByTestId('ai-panel');
  await chat.getByRole('button', { name: 'Set up model' }).click();
  const key = chat.getByText('Optional', { exact: true });
  await expect(key).toBeVisible();
  expect((await bounds(key)).right).toBeCloseTo(
    (await bounds(chat.getByText('Required', { exact: true }).first())).right,
    0,
  );
  await expect(chat.getByLabel('API key (optional)', { exact: true })).toBeEditable();
});

test('shell help opens next to its trigger and leaves terminal output readable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const help = page.getByTestId('terminal-mode-hint').first();
  const summary = help.locator('summary');
  await summary.click();
  const body = help.locator('.rf-terminal-modehint__body');
  await expect(body).toBeInViewport({ ratio: 0.99 });
  expect((await bounds(body)).bottom).toBeLessThanOrEqual((await bounds(summary)).top);
  expect((await bounds(body)).right).toBeCloseTo((await bounds(summary)).right, 0);
  await summary.press('Escape');
  await expect(body).toBeHidden();
});

test('the selected port stays legible next to preview actions at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Show preview', exact: true }).click();
  const server = page.locator('.rf-preview__host');
  await expect(server).toContainText(':5174', { timeout: 60_000 });
  await expect
    .poll(() => server.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  const editor = page.getByRole('button', { name: 'Show editor', exact: true });
  await expect(editor).toBeInViewport({ ratio: 0.99 });
  await editor.click();
  const link = page.getByRole('button', { name: 'Open preview in new tab' });
  await expect(link).toHaveCount(1);
  const port = await bounds(link.locator('code'));
  const glyph = await bounds(link.locator('svg'));
  expect.soft(glyph.left - port.right).toBeGreaterThanOrEqual(4);
  expect.soft(glyph.center).toBeCloseTo(port.center, 0);
  expect
    .soft((await bounds(link)).bottom)
    .toBeLessThanOrEqual((await bounds(page.locator('header.rf-header'))).bottom);
  const popup = page.waitForEvent('popup');
  await link.click();
  const tab = await popup;
  try {
    await expect(
      tab.frameLocator('iframe').getByRole('heading', { name: 'Workspace anatomy' }),
    ).toBeVisible({ timeout: 30000 });
  } finally {
    await tab.close();
  }
});

test('Split keeps the view switch, restores the tree and leaves the running page intact', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1220, height: 800 });
  await bootProjectFiles(page);
  const heading = page.frameLocator('[data-testid=preview] iframe').getByRole('heading', {
    name: 'Workspace anatomy',
  });
  await expect(heading).toBeVisible({ timeout: 60_000 });
  const live = await heading.elementHandle();
  const tree = page.getByRole('tree', { name: 'Workspace files' });
  const group = page.getByRole('group', { name: 'Workspace view', exact: true });
  const split = group.getByRole('button', { name: 'Split editor and preview' });
  const editor = group.getByRole('button', { name: 'Show editor' });
  const preview = group.getByRole('button', { name: 'Show preview' });
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const anchor = (await bounds(group)).right;
  const switcher = await split.elementHandle();
  await split.press('Enter');
  expect(await switcher.evaluate((el) => el.isConnected)).toBe(true);
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  await expect(split).toBeFocused();
  expect((await bounds(group)).right).toBeCloseTo(anchor, 0);
  await expect(tree).toBeHidden();
  await expect(heading).toBeInViewport();
  await expect(page.getByTestId('editor')).toBeInViewport();
  await editor.press('Enter');
  await expect(editor).toBeFocused();
  await expect(tree).toBeVisible();
  await expect(page.getByTestId('preview')).toBeHidden();
  await expect(page.getByTestId('terminal')).toBeInViewport();
  await split.click();
  await preview.click();
  await expect(tree).toBeVisible();
  await expect(heading).toBeInViewport();
  await expect(page.getByTestId('editor')).toBeHidden();
  await split.click();
  await page.getByRole('button', { name: 'Show files panel' }).click();
  await expect(editor).toHaveAttribute('aria-pressed', 'true');
  await expect(tree).toBeVisible();
  expect(await live.evaluate((el) => el.isConnected)).toBe(true);
});

test('CLI shows the entire report by default and respects a manual console height', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openPresetForLane(page, 'cli-report');
  const done = '[cli] completed with exit code 0';
  await expect.poll(() => terminalBuffer(page), { timeout: 90_000 }).toContain(done);
  const projectTab = page.getByRole('tab', { name: 'Project', exact: true });
  await expect.soft(projectTab.locator('.rf-terminal-result')).toHaveText('Exit 0', {
    useInnerText: true,
    timeout: 1500,
  });
  await expect.soft(projectTab).toHaveAccessibleDescription('Project · Exit 0', { timeout: 600 });
  await expect.soft(projectTab.locator('svg')).toBeInViewport({ ratio: 0.99, timeout: 600 });
  await expect
    .soft(projectTab.locator('svg'))
    .toHaveCSS('color', 'rgb(91, 215, 155)', { timeout: 600 });
  const positions = new Map<number, { left: number; width: number }>();
  const balanced = async (width: number) => {
    const search = await bounds(page.locator('[data-action=open-palette]'));
    const completed = await bounds(page.locator('.rf-livepill'));
    const control = page.getByRole('button', { name: 'Run again', exact: true });
    await expect.soft(page.locator('header.rf-header .rf-wordmark')).toBeVisible({ timeout: 450 });
    const save = page.getByRole('button', { name: 'Save scratch project' });
    await expect(save).toBeVisible();
    const saveBox = await bounds(save);
    const projectName = await bounds(page.locator('.rf-chip'));
    expect.soft(saveBox.left, String(width)).toBeCloseTo(projectName.right, 0);
    const process = await bounds(page.locator('.rf-process'));
    expect.soft(search.left - saveBox.right, String(width)).toBeGreaterThanOrEqual(14);
    expect.soft(process.left - search.right, String(width)).toBeGreaterThanOrEqual(14);
    expect.soft(completed.left).toBeCloseTo(process.left, 0);
    expect.soft(await save.innerText()).toBe('Save');
    await expect(save.locator('svg')).toBeInViewport({ ratio: 0.99 });
    if (width >= 1024) {
      expect.soft(await control.innerText()).toBe('Run again');
      await expect.soft(control.locator('svg')).toBeInViewport({ ratio: 0.99, timeout: 700 });
      expect.soft(await page.locator('.rf-cmdbar').innerText()).toMatch(/Ctrl K|⌘ K/);
    }
    expect
      .soft(await page.locator('.rf-chip__name').evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBe(0);
    const actions = await bounds(page.locator('.rf-header__actions'));
    const run = await bounds(control);
    const group = await bounds(page.locator('.rf-header__project'));
    expect.soft(process.left).toBeGreaterThanOrEqual(actions.left);
    expect.soft(process.right).toBeCloseTo(run.right, 0);
    expect
      .soft(Math.abs(actions.left - search.right - (search.left - group.right)), String(width))
      .toBeLessThanOrEqual(2);
    expect.soft(run.left - completed.right).toBeGreaterThanOrEqual(8);
    expect.soft(run.left - completed.right).toBeLessThanOrEqual(12);
    for (const action of ['.rf-chat-toggle', '.rf-share']) {
      const label = page.locator(`.rf-header__actions ${action} span`);
      expect.soft(await label.isVisible(), String(width)).toBe(true);
    }
    expect.soft(process.left - actions.left, String(width)).toBeLessThan(20);
    if (width >= 1280)
      expect
        .soft(await page.locator('.rf-cmdbar').innerText())
        .toContain('Search commands, projects, files and starters');
    const position = { left: search.left, width: search.width };
    if (positions.has(width)) expect.soft(position).toEqual(positions.get(width));
    positions.set(width, position);
    expect.soft(search.width).toBeGreaterThanOrEqual(width < 1024 ? 190 : 238);
    expect.soft(search.right).toBeGreaterThan(width / 2);
  };
  for (const width of [941, 1184, 1024]) {
    await page.setViewportSize({ width, height: 768 });
    await balanced(width);
  }
  const rows = page.getByTestId('terminal').locator('.xterm-rows > div');
  const output = async () => (await rows.allTextContents()).join('\n').replaceAll('\u00a0', ' ');
  await expect.poll(output).toContain('[cli] package report');
  expect(await output()).toContain(done);
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// report\n');
  await expect(page.getByRole('button', { name: 'Save scratch project' })).toBeVisible();
  for (const width of [941, 1024, 1081, 1161, 1184, 1024]) {
    await page.setViewportSize({ width, height: 768 });
    await balanced(width);
  }
  const resize = page.getByRole('separator', { name: 'Resize console' });
  const height = () => bounds(page.getByTestId('terminal-panel')).then((rect) => rect.height);
  const initial = await height();
  await resize.press('Shift+ArrowDown');
  const manual = await height();
  expect(manual).toBeLessThan(initial);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(height).toBe(manual);
  await balanced(1440);
  await resize.press('Enter');
  await expect.poll(height).toBeGreaterThan(manual);
  await expect.poll(output).toContain('[cli] package report');
  expect(await output()).toContain(done);
});

test('keyboard navigation stays on the tablet view switch when the page replaces the editor', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  const group = page.getByRole('group', { name: 'Workspace view' });
  for (const label of ['Split editor and preview', 'Show preview', 'Show editor']) {
    const control = group.getByRole('button', { name: label, exact: true });
    const initial = await control.elementHandle();
    await control.press('Space');
    await expect(control).toHaveAttribute('aria-pressed', 'true');
    expect(await initial.evaluate((el) => el.isConnected && el === document.activeElement)).toBe(
      true,
    );
  }
});

test('compact status identifies the storage at risk and formats the language name', async ({
  page,
}) => {
  await bootProjectFiles(page);
  // The label names the model the editor shows (`syncActiveEditor`); Monaco mounts after the
  // workspace, ~6 s later on a slow runner. Window before it: backlog status-language-before-editor.
  await expect(page.getByTestId('editor').locator('.view-line').first()).toBeVisible({
    timeout: 60_000,
  });
  const label = page.locator('.rf-status__language');
  await expect.soft(label).toHaveText('JavaScript');
  const badge = page.locator('[data-storage-badge]');
  for (const width of [700, 620, 540, 390, 320]) {
    await page.setViewportSize({ width, height: 720 });
    const visible = await badge.innerText();
    if (width >= 600) {
      expect.soft(visible).toMatch(/Files may be cleared|Persistent storage|Storage unknown/);
      await badge.click();
      const details = page.getByRole('region', { name: 'Browser details' });
      await expect(details).toContainText(/may clear|clear its site data|could not confirm/);
      await page.keyboard.press('Escape');
    } else expect.soft(visible).toMatch(/storage.*(?:may be cleared|persistent|unknown)/i);
    expect(await badge.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(badge).toBeInViewport({ ratio: 0.99 });
  }
});

test('Split keeps the full port and all three view labels at the minimum preview width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1220, height: 800 });
  await bootProjectFiles(page);
  const host = page.locator('.rf-preview__host');
  await expect(host).toContainText(':5174', { timeout: 60_000 });
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const split = page.getByRole('button', { name: 'Split editor and preview' });
  await split.click();
  const preview = page.getByTestId('preview');
  for (const width of [1220, 1184, 1280, 1440, 1420, 1511]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(split).toHaveAttribute('aria-pressed', 'true');
    await expect(preview).toBeInViewport({ ratio: 0.99 });
    await expect
      .poll(() => host.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await expect(split.getByText('Split')).toBeVisible();
    await expect(preview.getByRole('button', { name: 'Reload preview' })).toBeInViewport({
      ratio: 0.99,
    });
  }
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  await expect(preview).toBeHidden();
  await expect(page.getByTestId('terminal')).toBeVisible();
  await page
    .getByTestId('ai-panel')
    .getByRole('button', { name: 'Close chat', exact: true })
    .click();
  await expect(preview).toBeInViewport();
});

test('the compact catalog fits two complete server starters with their descriptions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await page.goto('/');
  const gallery = page.getByTestId('gallery');
  const socket = gallery.locator('[data-preset=socket-lab]');
  await expect(socket).toBeVisible({ timeout: 30_000 });
  await fontsReady(page);
  const descriptions = gallery.locator('.rf-starters__blurb');
  const sizes = await descriptions.evaluateAll((rows) =>
    rows.map((el) => el.getBoundingClientRect().height),
  );
  expect(new Set(sizes).size).toBe(1);
  expect((await bounds(socket)).bottom).toBeLessThan(
    (await bounds(page.locator('.rf-launcher__footer'))).top,
  );
});

test('saving a scratch in place keeps the project list and toolbar steady', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const launcher = page.getByTestId('launcher');
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  const toolbar = launcher.getByText('Manage browser data', { exact: true });
  const erase = launcher.getByRole('button', { name: 'Reset sandbox', exact: true });
  await expect.soft(erase).toBeHidden({ timeout: 500 });
  await expect(toolbar).toBeVisible({ timeout: 1000 });
  const start = launcher.getByRole('button', { name: 'New from starter' });
  const search = page.locator('.rf-cmdbar');
  const searchBefore = await bounds(search);
  const before = await bounds(start);
  const tile = await bounds(launcher.locator('.rf-scratch__tile'));
  const reset = await bounds(toolbar);
  const panel = await bounds(launcher);
  const modeChanges = await launcher.evaluateHandle((el) => {
    const modes: string[] = [];
    const observer = new MutationObserver(() => modes.push(el.parentElement?.dataset.first ?? ''));
    observer.observe(el.parentElement!, { attributeFilter: ['data-first'] });
    return { modes, observer };
  });
  await launcher.getByRole('button', { name: 'Save as project' }).click();
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const saved = launcher.locator('.rf-pcard__tile');
  await expect(saved).toBeVisible({ timeout: 60_000 });
  expect(
    await modeChanges.evaluate(({ observer, modes }) => {
      observer.disconnect();
      return modes;
    }),
  ).toEqual([]);
  expect(await bounds(start)).toEqual(before);
  expect(await bounds(saved)).toEqual(tile);
  expect(await bounds(toolbar)).toEqual(reset);
  await expect(erase).toBeHidden();
  expect(await bounds(launcher)).toEqual(panel);
  await expect(launcher.locator('[data-project][data-active=true]')).toBeFocused({ timeout: 1500 });
  await page.keyboard.press('Enter');
  await expect(launcher).toBeHidden();
  await expect(page.locator('.rf-project-save')).toHaveCount(0);
  expect.soft(await bounds(search)).toEqual(searchBefore);
});

test('at 800px a named view switch opens either pane and Split restores both', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const heading = page.frameLocator('[data-testid=preview] iframe').getByRole('heading', {
    name: 'Workspace anatomy',
  });
  await expect(heading).toBeVisible({ timeout: 60_000 });
  const live = await heading.elementHandle();
  const controls = page.getByRole('group', { name: 'Workspace view' });
  const groupText = () => controls.locator('button:visible').allInnerTexts();
  await expect.poll(groupText).toEqual(['Editor', 'Split', 'Preview']);
  const split = controls.getByText('Split', { exact: true });
  await expect(split.locator('..')).toHaveAttribute('aria-pressed', 'true');
  const edge = (await bounds(controls)).right;
  const editor = page.getByTestId('editor');
  await controls.getByText('Editor', { exact: true }).click();
  await expect(page.getByTestId('preview')).toBeHidden();
  await expect(editor).toBeInViewport();
  expect((await bounds(controls)).right).toBeCloseTo(edge, 0);
  await controls.getByText('Preview', { exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(heading).toBeInViewport();
  await split.click();
  await expect(editor).toBeInViewport();
  await expect(heading).toBeInViewport();
  expect((await bounds(controls)).right).toBeCloseTo(edge, 0);
  expect(await live.evaluate((el) => el.isConnected)).toBe(true);
});

test('the compact editor fits source lines through the list markup at a readable size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  await expect(editor.locator('.view-line').first()).toBeVisible({ timeout: 60_000 });
  await fontsReady(page);
  const visible = () =>
    editor.evaluate((el) => {
      const bottom = el.getBoundingClientRect().bottom;
      return Array.from(el.querySelectorAll('.line-numbers')).filter(
        (n) => n.textContent?.trim() && n.getBoundingClientRect().bottom <= bottom,
      ).length;
    });
  await expect.poll(visible).toBeGreaterThanOrEqual(17);
  const lines = editor.locator('.view-lines').first();
  expect(
    await lines.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize)),
  ).toBeGreaterThanOrEqual(13);
  await expect.soft(lines).toHaveCSS('font-size', '14px', { timeout: 1500 });
  expect
    .soft(await lines.evaluate((el) => getComputedStyle(el).letterSpacing))
    .toMatch(/^(normal|0px)$/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(lines).toHaveCSS('font-size', '14px');
  await page.getByRole('tab', { name: 'project-summary.js' }).click();
  for (const width of [1440, 1280, 1024, 800]) {
    await page.setViewportSize({ width, height: 800 });
    const segments = editor.locator('.view-line');
    await expect(segments.filter({ hasText: 'workspace files.' })).toBeVisible();
    await expect(page.frameLocator('[data-testid=preview] iframe').locator('.lede')).toHaveText(
      'Workspace anatomy is rendered from 4 workspace files. The preview is useful here because Vite has to resolve imports from the in-browser filesystem.',
    );
    expect
      .soft((await segments.allTextContents()).some((line) => /\+\s+'\s*$/u.test(line)))
      .toBe(false);
  }
  await page.getByRole('tab', { name: 'main.js' }).click();
  await page.setViewportSize({ width: 800, height: 768 });
  await expect(lines).toHaveCSS('font-size', '14px');
  await expect.poll(visible).toBeGreaterThanOrEqual(17);
});

test('unsaved edits never push the browser warning behind the isolation indicator', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// unsaved\n');
  await expect(
    page.locator('header.rf-header').getByRole('button', { name: 'Save scratch project' }),
  ).toBeVisible();
  const badge = page.locator('[data-storage-badge]');
  for (const width of [701, 720, 740, 768, 800, 620, 590, 516, 390, 320]) {
    await page.setViewportSize({ width, height: 768 });
    const overflow = await badge.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect.soft(overflow, `storage width at ${width}px`).toBeLessThanOrEqual(1);
    await expect(badge).toBeInViewport({ ratio: 0.99 });
  }
});

test('header search stays centred between project and run controls in web and CLI projects', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const status = page.locator('.rf-livepill');
  await expect(status).toContainText('LIVE', { timeout: 60_000 });
  const positions = new Map<number, { left: number; width: number }>();
  for (const width of [1440, 1280, 1216, 1201, 1200, 1184, 1160, 1081, 1024, 941, 940, 800, 720]) {
    await page.setViewportSize({ width, height: 768 });
    const bar = await bounds(page.locator('.rf-cmdbar'));
    const project = await bounds(page.locator('.rf-header__project'));
    const controls = await bounds(page.locator('.rf-header__actions'));
    expect
      .soft(Math.abs(bar.left - project.right - (controls.left - bar.right)), String(width))
      .toBeLessThan(2);
    positions.set(width, { left: bar.left, width: bar.width });
    expect.soft(bar.width).toBeGreaterThanOrEqual(width >= 941 ? 160 : 104);
    expect((await bounds(status)).left - bar.right).toBeGreaterThanOrEqual(14);
    expect(
      (await bounds(page.locator('.rf-header__actions'))).left - bar.right,
    ).toBeGreaterThanOrEqual(6);
  }
  await openPresetForLane(page, 'cli-report');
  await expect(page.locator('header.rf-header .rf-run')).toBeVisible({ timeout: 60000 });
  await expect(status).toHaveText(/completed/i, { timeout: 60000 });
  await fontsReady(page);
  for (const [width, position] of positions) {
    await page.setViewportSize({ width, height: 768 });
    const bar = await bounds(page.locator('.rf-cmdbar'));
    expect.soft(bar.left, String(width)).toEqual(position.left);
    expect.soft(bar.width, String(width)).toBe(position.width);
    if (width >= 1280) expect.soft(bar.width).toBeGreaterThanOrEqual(412);
    if (width >= 1280 && !(await page.locator('header.rf-header a').count()))
      expect.soft(bar.left + bar.width / 2).toBeCloseTo(width / 2, 0);
    const key = page.locator('.rf-cmdbar .rf-kbd');
    if (bar.width >= 148) {
      const last = await bounds(key);
      expect.soft(last.right).toBeLessThan(bar.right);
      await expect(key).toBeVisible();
    }
    expect
      .soft(await page.locator('.rf-cmdbar').evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBe(0);
  }
});

test('a compact preview keeps Reload visible and offers both link actions from the keyboard', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const preview = page.getByTestId('preview');
  await expect(preview.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  const copy = preview.getByRole('button', { name: 'Copy preview URL' });
  const open = preview.getByRole('button', { name: 'Open preview in new tab' });
  const reload = preview.getByRole('button', { name: 'Reload preview' });
  await expect(reload).toBeInViewport();
  await expect(copy).toBeInViewport({ ratio: 0.99, timeout: 2000 });
  await expect(open).toBeInViewport({ ratio: 0.99 });
  await reload.press('Tab');
  await expect(copy).toBeFocused();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await copy.press('Enter');
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(/\/preview\/5174\//);
  await copy.press('Tab');
  await expect(open).toBeFocused();
  const popup = page.waitForEvent('popup');
  await open.click();
  const tab = await popup;
  try {
    await expect(
      tab.frameLocator('iframe').getByRole('heading', { name: 'Workspace anatomy' }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await tab.close();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(copy).toBeInViewport();
  await expect(open).toBeInViewport();
});

test('shrinking from Split keeps the last HMR result and a deliberately scrolled position', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const terminal = page.getByTestId('terminal');
  const rows = terminal.locator('.xterm-rows > div');
  const output = async () => (await rows.allTextContents()).join('\n').replaceAll('\u00a0', ' ');
  await expect.poll(output, { timeout: 60_000 }).toContain('localhost:5174');
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// local edit\n');
  await expect.poll(output, { timeout: 30_000 }).toContain('hmr update');
  await page.setViewportSize({ width: 720, height: 760 });
  await expect(page.getByTestId('preview')).toBeHidden();
  await expect.poll(output).toContain('hmr update');
  expect((await output()).trimEnd()).toMatch(/>$/);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId('preview')).toBeVisible();
  const scroll = terminal.locator('.xterm-viewport');
  await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(6);
  await scroll.evaluate((el) => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  });
  await expect.poll(output).toContain('localhost:5174');
  const history = await output();
  await page.setViewportSize({ width: 620, height: 720 });
  await expect(page.getByTestId('preview')).toBeHidden();
  await expect.poll(() => rows.count(), { timeout: 1200 }).toBeGreaterThanOrEqual(6);
  await expect.poll(output).toEqual(history);
});

test('the scratch can be saved before editing and keeps the edited file after reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const status = page.locator('.rf-statusbar');
  const header = page.locator('header.rf-header');
  const save = header.getByRole('button', { name: 'Save scratch project', exact: true });
  const editor = page.getByTestId('editor');
  await expect(header.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await fontsReady(page);
  await expect(save).toBeEnabled({ timeout: 1500 });
  const original = await bounds(save);
  const fill = () => save.evaluate((el) => getComputedStyle(el).backgroundColor);
  const quiet = await fill();
  await save.click();
  const dialog = page.getByRole('dialog', { name: 'Save as project' });
  await expect(dialog.getByLabel('Project name')).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(save).toBeFocused();
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// saved-from-header\n');
  await expect(save).toBeInViewport({ ratio: 0.99 });
  const project = header.locator('[data-action=open-launcher]');
  await expect(project).toHaveAttribute('data-dirty', 'true');
  expect(await bounds(save)).toEqual(original);
  expect(await fill()).not.toBe(quiet);
  await expect.soft(project).toHaveAccessibleName(/Scratch.*Edited/i, { timeout: 500 });
  for (const width of [320, 390, 620, 720, 800, 940, 941, 1024]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(save).toBeInViewport({ ratio: 0.99 });
    if (width >= 620) {
      await expect.soft(save.locator('span')).toBeInViewport({ ratio: 0.99, timeout: 600 });
      if (width >= 941) await expect(save.locator('svg')).toBeInViewport({ ratio: 0.99 });
      const selected = page
        .getByRole('group', { name: 'Workspace view' })
        .locator('[aria-pressed=true]');
      expect(await fill()).not.toBe(
        await selected.evaluate((el) => getComputedStyle(el).backgroundColor),
      );
      await expect(save).toHaveAttribute('title', /Save as a project/);
      expect.soft(await save.innerText(), String(width)).toBe('Save');
      expect.soft(await save.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
      if (width >= 720) {
        const caption = await bounds(save.locator(width >= 941 ? 'svg' : 'span'));
        const saved = await bounds(save);
        expect
          .soft(Math.min(caption.left - saved.left, saved.right - caption.right))
          .toBeGreaterThanOrEqual(7);
        const name = await bounds(project.locator('.rf-chip__name'));
        const chevron = await bounds(project.locator('.rf-chip__chev'));
        expect.soft(chevron.left - name.right).toBeGreaterThanOrEqual(6);
      }
    }
    const trigger = await bounds(project);
    const button = await bounds(save);
    expect(button.left).toBeGreaterThanOrEqual(trigger.right);
    expect(button.left - trigger.right).toBeLessThanOrEqual(12);
    expect(Math.abs(button.top + button.bottom - trigger.top - trigger.bottom)).toBeLessThan(2);
    if (width >= 620) expect.soft(button.bottom - button.top).toBe(trigger.bottom - trigger.top);
    expect(button.bottom).toBeLessThanOrEqual((await bounds(header)).bottom);
    expect(await status.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await save.click();
  await expect(page.getByTestId('launcher')).toBeHidden();
  await page.locator('.rf-dialog__input').fill('Header save');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  await expect(page.locator('.rf-chip__name')).toHaveText('Header save', { timeout: 60000 });
  await expect(save).toBeHidden();
  for (const width of [720, 1024, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    const arrow = await bounds(header.locator('.rf-chip__chev'));
    const state = await bounds(header.locator('.rf-livepill'));
    const search = await bounds(header.locator('.rf-cmdbar'));
    expect.soft(search.left - arrow.right, String(width)).toBeGreaterThanOrEqual(12);
    expect.soft(state.left - search.right, String(width)).toBeGreaterThanOrEqual(12);
  }
  await expect(editor.locator('.view-lines').first()).toContainText('saved-from-header');
  await page.reload();
  await expect(page.locator('.rf-chip__name')).toHaveText('Header save', { timeout: 60000 });
  await expect(editor.locator('.view-lines').first()).toContainText('saved-from-header', {
    timeout: 60000,
  });
  await page.keyboard.press('ControlOrMeta+KeyK');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('textbox').fill('Header save');
  const result = palette.getByRole('button', { name: /Header save/ });
  await expect(result).toContainText('Project files');
  await expect(result.locator('.rf-starter-mark')).toHaveText('JS');
  await expect(result.getByText('ACTIVE', { exact: true })).toBeVisible();
});

test('wrapped code keeps a continuation indent and room for two-digit line numbers', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  const lines = editor.locator('.view-line');
  await expect(lines.first()).toBeVisible({ timeout: 60000 });
  await fontsReady(page);
  await expect
    .poll(async () => {
      const text = (await lines.allTextContents()).map((line) => line.replaceAll('\u00a0', ' '));
      const continuation = text.find((line) => line.includes('project-summary.js'));
      return continuation && /^ {2}/.test(continuation);
    })
    .toBe(true);
  const left = await editor.evaluate((el) => {
    const ten = Array.from(el.querySelectorAll('.line-numbers')).find(
      (n) => n.textContent === '10',
    );
    if (!ten) throw new Error('Line 10 not shown');
    const range = document.createRange();
    range.selectNodeContents(ten);
    return range.getBoundingClientRect().left - el.getBoundingClientRect().left;
  });
  expect(left).toBeGreaterThanOrEqual(6);
});

test('a maximized editor names the port and distinguishes a new tab from Preview', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60000,
  });
  await page.getByRole('button', { name: 'Maximize editor' }).click();
  const action = page.getByRole('button', { name: 'Open preview in new tab', exact: true });
  await expect(action).toBeInViewport({ ratio: 0.99 });
  await expect(action).toHaveText(/LIVE\s*:5174/, { useInnerText: true });
  await expect(action).toHaveAttribute('title', 'Open preview in new tab');
  await expect(action.locator('svg')).toBeInViewport({ ratio: 0.99 });
  await expect(action).toHaveAccessibleName('Open preview in new tab');
  await expect(action).toHaveAccessibleDescription(/LIVE.*:5174/);
  const popup = page.waitForEvent('popup');
  await action.click();
  const tab = await popup;
  try {
    await expect(
      tab.frameLocator('iframe').getByRole('heading', { name: 'Workspace anatomy' }),
    ).toBeVisible({ timeout: 30000 });
  } finally {
    await tab.close();
  }
  await page.getByRole('button', { name: 'Restore editor layout' }).click();
  await expect(page.getByTestId('terminal')).toBeVisible();
});

test('a compact workbench keeps three complete file targets and the same type across views', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const lines = page.getByTestId('editor').locator('.view-lines').first();
  await expect(lines).toBeVisible({ timeout: 60_000 });
  await fontsReady(page);
  const metrics = () =>
    lines.evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).lineHeight]);
  const split = await metrics();
  const tabs = page.getByRole('tablist', { name: 'Open editors' });
  const complete = () =>
    tabs.evaluate((list) => {
      const strip = list.getBoundingClientRect();
      return Array.from(list.querySelectorAll('[role=tab]')).filter((tab) => {
        const box = tab.getBoundingClientRect();
        const label = tab.querySelector('.rf-tab__label');
        return (
          box.top >= strip.top &&
          box.bottom <= strip.bottom &&
          label &&
          label.scrollWidth <= label.clientWidth + 1
        );
      }).length;
    });
  await expect.configure({ soft: true }).poll(complete).toBeGreaterThanOrEqual(3);
  await page.getByRole('button', { name: 'Maximize editor' }).click();
  await expect(page.getByTestId('preview')).toBeHidden();
  await expect.configure({ soft: true }).poll(complete).toBeGreaterThanOrEqual(3);
  expect.soft(await metrics()).toEqual(split);
  await page.setViewportSize({ width: 720, height: 768 });
  await expect.poll(complete).toBeGreaterThanOrEqual(3);
});

test('a live preview can open in its own tab while chat and code stay visible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  await expect(page.getByTestId('preview')).toBeHidden();
  const external = page.getByRole('button', { name: 'Open preview in new tab', exact: true });
  await expect(external).toBeInViewport({ ratio: 0.99 });
  const opened = page.waitForEvent('popup');
  await external.click();
  const preview = await opened;
  try {
    await expect(
      preview.frameLocator('iframe').getByRole('heading', { name: 'Workspace anatomy' }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await preview.close();
  }
  await expect(page.getByTestId('editor')).toBeInViewport();
  await expect(page.getByTestId('ai-panel')).toBeInViewport();
});

test('the port follows the preview and the external action names a separate tab', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await bootProjectFiles(page);
  const header = page.locator('.rf-livepill');
  const host = page.locator('.rf-preview__host');
  await expect(host).toContainText(':5174', { timeout: 60_000 });
  await expect.soft(header).toHaveText('LIVE', { useInnerText: true });
  for (const width of [921, 944, 960]) {
    await page.setViewportSize({ width, height: 768 });
    await expect
      .poll(() => host.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  }
  await page.getByRole('button', { name: 'Maximize preview' }).click();
  await expect.soft(header).toHaveText('LIVE', { useInnerText: true });
  await page.getByRole('button', { name: 'Maximize editor' }).click();
  await expect(header).toHaveText('LIVE', { useInnerText: true, timeout: 1200 });
  const external = page.getByRole('button', { name: 'Open preview in new tab' });
  for (const width of [800, 720, 620]) {
    await page.setViewportSize({ width, height: 768 });
    await expect(external).toBeInViewport({ ratio: 0.99 });
    await expect(external).toHaveText(/LIVE\s*:5174/, { useInnerText: true });
    await expect(external).toHaveAttribute('title', 'Open preview in new tab');
    const status = await bounds(header);
    const target = await bounds(external);
    const code = await bounds(external.locator('code'));
    expect.soft(code.top).toBeGreaterThanOrEqual(status.bottom);
    expect.soft(code.left).toBeCloseTo(status.left, 0);
    expect.soft(code.bottom).toBeLessThanOrEqual(target.bottom);
    expect.soft(target.height).toBe(32);
  }
});

test('chat drafts and commit messages have the same visible outline as connection fields', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const border = (input: Locator) =>
    input.evaluate((node) => getComputedStyle(node).borderTopColor);
  const message = await border(page.locator('.rf-scm__message'));
  const draft = await border(page.locator('.rf-ai__compose'));
  await page.locator('.rf-scm__message').focus();
  const focused = await border(page.locator('.rf-scm__message'));
  await page.getByRole('textbox', { name: 'Message', exact: true }).focus();
  await expect
    .soft(page.locator('.rf-ai__compose'))
    .toHaveCSS('outline-color', focused, { timeout: 800 });
  await page.getByRole('button', { name: 'Set up model' }).click();
  const field = await border(page.getByLabel('Model', { exact: true }));
  expect([message, draft]).toEqual([field, field]);
  await page.getByLabel('Model', { exact: true }).focus();
  expect(focused).not.toBe(message);
  expect(await border(page.getByLabel('Model', { exact: true }))).toBe(focused);
});

test('a dev server clearing the terminal leaves its update at the top and input intact', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const terminal = page.getByTestId('terminal');
  const rows = terminal.locator('.xterm-rows > div');
  await expect(terminal).toContainText('localhost:5174', { timeout: 60_000 });
  await terminal.click();
  await page.keyboard.type('echo retained');
  await expect(terminal).toContainText('echo retained');
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// redraw\n');
  await expect(terminal).toContainText('hmr update', { timeout: 30_000 });
  await expect(rows.first()).toContainText('hmr update');
  await expect(rows.nth(1)).toContainText('> echo retained');
});

test('compact file extensions sit inside names and the new tab action names the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  const tabs = page.getByRole('tablist', { name: 'Open editors' });
  const entry = tabs.getByRole('tab', { name: /main\.js/ });
  await fontsReady(page);
  for (const width of [1280, 800, 720, 620]) {
    await page.setViewportSize({ width, height: 760 });
    const extension = await bounds(entry.locator('.rf-tab__extension'));
    const name = await bounds(entry.locator('.rf-tab__label'));
    expect.soft(extension.left).toBeGreaterThan(name.left);
    expect.soft(extension.right).toBeCloseTo(name.right, 0);
    expect
      .soft((await bounds(entry.locator('button'))).left - extension.right)
      .toBeGreaterThanOrEqual(4);
    if (width < 800) {
      const action = page.getByRole('button', { name: 'Open preview in new tab' });
      expect.soft(await action.innerText()).toMatch(/LIVE\s*:5174/);
      await expect(action).toHaveAttribute('title', 'Open preview in new tab');
      expect.soft(width - (await bounds(action.locator('svg'))).right).toBeGreaterThanOrEqual(10);
    }
  }
});

test('the tablet footer keeps navigation, export and storage on one line', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const bar = page.locator('.rf-statusbar');
  const storage = bar.locator('[data-storage-badge]');
  const details = bar.getByRole('region', { name: 'Browser details' });
  const archive = bar.getByRole('button', { name: 'Export', exact: true });
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// edit\n');
  await expect(page.getByRole('button', { name: 'Save scratch project' })).toBeVisible();
  for (const width of [600, 620, 720, 800, 940]) {
    await page.setViewportSize({ width, height: 760 });
    const views = bar.getByRole('group', { name: 'Workspace view' });
    const terminal = bar.getByRole('button', { name: /Toggle terminal/ });
    const verb = width >= 800 ? 'Maximize' : 'Show';
    let navWidth: number | undefined;
    for (const name of [`${verb} editor`, `${verb} preview`]) {
      await views.getByRole('button', { name, exact: true }).click({ timeout: 2500 });
      expect
        .soft(await storage.innerText(), String(width))
        .toMatch(/Files may be cleared|Persistent storage|Storage unknown/);
      const tools = bar.getByRole('navigation', { name: 'Workspace' }).getByRole('button');
      const files = await bounds(tools.first());
      const git = await bounds(tools.last());
      expect.soft(git.left - files.right).toBeGreaterThanOrEqual(8);
      expect.soft((await bounds(terminal)).left - git.right).toBeGreaterThanOrEqual(8);
      expect.soft(files.height).toBe(28);
      expect.soft(files.top - (await bounds(bar)).top).toBeGreaterThanOrEqual(6);
      if (navWidth !== undefined) expect.soft(git.right - files.left).toBe(navWidth);
      navWidth = git.right - files.left;
      for (const item of [tools.first(), tools.last(), storage])
        await expect.soft(item.locator('svg')).toBeInViewport({ ratio: 0.99, timeout: 300 });
      expect.soft(await terminal.innerText()).not.toContain('\n');
      expect.soft((await bounds(bar)).height).toBe(42);
      const rail = await bounds(views);
      expect.soft((rail.left + rail.right) / 2).toBeCloseTo(width / 2, 0);
      expect.soft(rail.left - (await bounds(terminal)).right).toBeGreaterThanOrEqual(8);
      expect.soft((await bounds(storage)).left - rail.right).toBeGreaterThanOrEqual(8);
      for (const group of [
        bar,
        bar.locator('.rf-status__tools'),
        bar.locator('.rf-status__info'),
      ]) {
        expect
          .soft(await group.evaluate((el) => el.scrollWidth - el.clientWidth))
          .toBeLessThanOrEqual(1);
      }
      await expect(storage).toBeInViewport({ ratio: 0.99 });
    }
    await expect(terminal).toHaveAccessibleName('Toggle terminal · Command running');
    expect.soft(await terminal.innerText()).toBe('Terminal');
    await expect(terminal.locator('svg')).toBeVisible();
    await expect(terminal.locator('svg')).toHaveCSS('color', 'rgb(91, 215, 155)');
    await expect.soft(archive).toBeInViewport({ ratio: 0.99, timeout: 500 });
    await expect.soft(archive).toHaveAccessibleDescription(/download/i, { timeout: 500 });
    await expect.soft(storage).toHaveAccessibleDescription(/import/i, { timeout: 500 });
    const button = await bounds(archive);
    expect.soft(await archive.innerText(), String(width)).toBe('Export');
    expect.soft(button.width).toBeGreaterThanOrEqual(44);
    expect.soft(button.height).toBeGreaterThanOrEqual(28);
    expect.soft(button.left - (await bounds(views)).right).toBeGreaterThanOrEqual(8);
    expect.soft((await bounds(storage)).left).toBeCloseTo(button.right, 0);
    expect
      .soft((await bounds(views)).left - (await bounds(terminal)).right)
      .toBeGreaterThanOrEqual(14);
    await storage.press('Enter');
    await expect(details).toBeInViewport({ ratio: 0.99 });
    await expect(details).toContainText(/Git history/);
    await expect(archive).toBeHidden();
    await expect(details.getByRole('button', { name: 'Export archive' })).toBeEnabled();
    await expect(details.getByRole('button', { name: 'Import archive' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(storage).toBeFocused();
  }
  await storage.press('Shift+Tab');
  await expect(archive).toBeFocused();
  await expect(archive).toBeEnabled({ timeout: 30000 });
  const download = page.waitForEvent('download');
  await archive.press('Enter');
  expect((await download).suggestedFilename()).toMatch(/\.rifty\.json$/);
  await expect(details).toBeHidden();
  await expect(page.locator('.rf-livepill')).toContainText('LIVE');
});

test('storage explains archive contents at every width, including beside a toast', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const bar = page.locator('.rf-statusbar');
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// edit\\n');
  await expect(
    page.locator('header.rf-header').getByRole('button', { name: 'Save scratch project' }),
  ).toBeVisible();
  const badge = bar.locator('[data-storage-badge]');
  const panel = bar.getByRole('region', { name: 'Browser details' });
  for (const width of [1440, 1024, 941, 800, 720, 620, 599, 390, 320]) {
    await page.setViewportSize({ width, height: 768 });
    const shortcut = bar.getByRole('button', { name: 'Export', exact: true });
    if (width >= 600) await expect.soft(shortcut).toBeInViewport({ ratio: 0.99, timeout: 500 });
    else await expect.soft(shortcut).toBeHidden({ timeout: 500 });
    if (width === 320) {
      await page.getByRole('button', { name: 'Share', exact: true }).click();
      await expect(page.locator('.rf-toast').filter({ hasText: /link/i })).toBeVisible();
    }
    await expect(badge).toBeInViewport({ ratio: 0.99 });
    await badge.press('Enter');
    await expect(panel).toBeInViewport({ ratio: 0.99 });
    await expect(panel).toContainText(/Git history/);
    const download = bar.getByRole('button', { name: /^Export/ });
    await expect(download).toHaveCount(1, { timeout: 700 });
    await expect(download).toBeEnabled();
    await expect(shortcut).toBeHidden();
    await expect(panel.getByRole('button', { name: 'Export archive' })).toBeInViewport({
      ratio: 0.99,
    });
    const restore = panel.getByRole('button', { name: 'Import archive', exact: true });
    await expect.soft(restore).toBeDisabled({ timeout: 500 });
    await expect
      .soft(restore)
      .toHaveAccessibleDescription('Stop project to import', { timeout: 500 });
    await expect.soft(restore).toBeInViewport({ ratio: 0.99, timeout: 500 });
    const reason = panel.getByText('Stop project to import', { exact: true });
    await expect.soft(reason).toBeVisible({ timeout: 500 });
    const target = await bounds(restore);
    const hint = await bounds(reason);
    expect.soft(Math.abs(hint.left - target.left), String(width)).toBeLessThan(1);
    expect.soft(hint.top - target.bottom).toBeGreaterThanOrEqual(3);
    expect.soft(hint.top - target.bottom).toBeLessThanOrEqual(8);
    expect.soft(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    const copy = await bounds(download);
    expect.soft(copy.top).toBe(target.top);
    expect.soft(target.left - copy.right).toBeGreaterThanOrEqual(8);
    await download.click({ trial: true });
    await page.keyboard.press('Escape');
    await expect(badge).toBeFocused();
    await expect(panel).toBeHidden();
    if (width >= 600) await download.click({ trial: true });
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test('project and command searches count matches and clear back to the focused input', async ({
  page,
}) => {
  await bootProjectFiles(page);
  for (const [opener, panel] of [
    ['open-launcher', 'launcher'],
    ['open-palette', 'command-palette'],
  ]) {
    await page.locator(`[data-action="${opener}"]`).click();
    const dialog = page.getByTestId(panel);
    const field = dialog.locator('input').first();
    await field.fill('Express');
    await expect.soft(dialog.getByText('1 result', { exact: true })).toBeVisible({ timeout: 1500 });
    await dialog.getByRole('button', { name: 'Clear search' }).click({ timeout: 2500 });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('');
    await field.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('narrow editor and page keep the view controls in the same position', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await bootProjectFiles(page);
  const group = page.getByRole('group', { name: 'Workspace view' });
  const preview = group.getByRole('button', { name: 'Show preview' });
  await expect(preview).toBeVisible();
  await fontsReady(page);
  const initial = await bounds(preview);
  await preview.click();
  await expect(preview).toHaveAttribute('aria-pressed', 'true');
  expect(await bounds(preview)).toEqual(initial);
});
