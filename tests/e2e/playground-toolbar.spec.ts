import { expect, test } from '@playwright/test';
import { bootProjectFiles, openShellTerminal, runTerminalLine } from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

test('compact Split lines up two rows of file tabs with the address and preview actions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const preview = page.getByTestId('preview');
  await expect(preview.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  await page.evaluate(() => document.fonts.ready);
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  for (const width of [720, 779, 799, 800, 1024, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    const cells = await tabs.evaluateAll((items) =>
      items.map((item) => {
        const { x, y, width, height } = item.getBoundingClientRect();
        const glyph = item.querySelector('.rf-file-glyph')!.getBoundingClientRect();
        const text = item.querySelector('.rf-tab__label')!.getBoundingClientRect();
        const close = item.querySelector('button')!.getBoundingClientRect();
        return {
          x,
          y,
          width,
          height,
          icon: glyph.width,
          gap: close.left - text.right,
          edge: x + width - close.right,
        };
      }),
    );
    expect(cells).toHaveLength(4);
    expect.soft(cells[0]!.x).toEqual(cells[2]!.x);
    expect.soft(cells[1]!.x).toEqual(cells[3]!.x);
    expect.soft(cells[0]!.y + cells[0]!.height).toEqual(cells[2]!.y);
    for (const cell of cells) {
      expect.soft(cell.icon).toBeGreaterThanOrEqual(14);
      expect.soft(cell.gap).toBeGreaterThanOrEqual(6);
      expect.soft(cell.edge).toBeGreaterThanOrEqual(6);
    }
    const host = (await preview.locator('.rf-preview__host').boundingBox())!;
    expect.soft(host.y + host.height / 2).toBeCloseTo(cells[0]!.y + cells[0]!.height / 2, 0);
    await preview.getByRole('combobox', { name: 'Preview server' }).focus();
    const accent = await preview
      .locator('.rf-preview__address')
      .evaluate((el) => getComputedStyle(el).boxShadow);
    expect.soft(accent).toContain('rgb(199, 240, 90)');
    for (const [name, label] of [
      ['Reload preview', 'Reload'],
      ['Copy preview URL', 'Copy URL'],
      ['Open preview in new tab', 'New tab'],
    ] as const) {
      const action = preview.getByRole('button', { name });
      const box = (await action.boundingBox())!;
      expect.soft(await action.innerText()).toBe(label);
      expect.soft(box.y + box.height / 2).toBeCloseTo(cells[2]!.y + cells[2]!.height / 2, 0);
    }
  }
});

test('the shared toolbar keeps four files and the selected five-digit port in view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  await openShellTerminal(page);
  await runTerminalLine(
    page,
    `node -e "require('node:http').createServer((req,res)=>res.end('second')).listen(30005)"`,
  );
  const servers = page.getByRole('combobox', { name: 'Preview server' });
  await servers.selectOption('30005');
  const body = page.frameLocator('iframe[title="Preview port 30005"]').locator('body');
  await expect(body).toHaveText('second', { timeout: 30_000 });
  const last = page.getByRole('tab', { name: /^workspace\.css/ });
  const host = page.locator('.rf-preview__host');
  for (const width of [720, 755, 799, 800]) {
    await page.setViewportSize({ width, height: 760 });
    await expect.soft(last).toBeInViewport({ ratio: 0.99, timeout: 1200 });
    expect.soft(await host.innerText()).toBe('localhost:30005');
    expect.soft(await host.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    const file = (await last.boundingBox())!;
    const source = (await page.getByTestId('editor').boundingBox())!;
    expect.soft(file.x + file.width).toBeLessThanOrEqual(source.x + source.width);
    const chrome = (await page.locator('.rf-preview__chrome').boundingBox())!;
    expect.soft(chrome.x).toEqual(source.x + source.width + 1);
    expect.soft((await servers.boundingBox())!.x).toBeGreaterThanOrEqual(file.x + file.width);
    await servers.click({ trial: true });
    await page.getByRole('button', { name: 'Open preview in new tab' }).click({ trial: true });
  }
  await servers.selectOption('5174');
  await expect(
    page
      .frameLocator('iframe[title="Preview port 5174"]')
      .getByRole('heading', { name: 'Workspace anatomy' }),
  ).toBeVisible();
});

test('a two-row header groups the live project controls without moving Stop on edit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 760 });
  await bootProjectFiles(page);
  const header = page.locator('header.rf-header');
  await expect(header.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const stop = header.getByRole('button', { name: 'Stop project process' });
  const chat = header.getByRole('button', { name: '+chat' });
  const before = (await stop.boundingBox())!;
  expect.soft(await stop.innerText()).toBe('Stop project');
  expect.soft((await chat.boundingBox())!.x - before.x - before.width).toBeGreaterThanOrEqual(24);
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// updated\n');
  await expect(header.getByRole('button', { name: 'Save scratch project' })).toBeVisible();
  expect(await stop.boundingBox()).toEqual(before);
  const project = header.locator('.rf-chip__name');
  expect(await project.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await header.getByRole('button', { name: 'Maximize editor' }).click();
  await expect(header.locator('.rf-livepill__port')).toBeVisible();
  expect(await project.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await stop.boundingBox()).toEqual(before);
});

test('a laptop header keeps search in place through the first edit', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  const search = page.locator('[data-action=open-palette]');
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const before = await search.boundingBox();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// edited\n');
  await expect(page.getByRole('button', { name: 'Save scratch project' })).toBeVisible();
  expect.soft(await search.boundingBox()).toEqual(before);
  const title = page.locator('.rf-chip__name');
  expect.soft(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('the view switch pairs each label with its pane icon without wrapping Search', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const views = page.getByRole('group', { name: 'Workspace view' });
  const search = page.locator('.rf-cmdbar');
  await expect(views).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [620, 720, 800, 1280, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    const buttons = views.getByRole('button');
    await expect(buttons).toHaveCount(width < 720 ? 2 : 3);
    expect.soft(await page.locator('.rf-header .rf-wordmark').isVisible()).toBe(true);
    expect.soft(await buttons.locator('svg:visible').count()).toBe(await buttons.count());
    expect
      .soft(await search.locator('.rf-kbd').evaluate((el) => el.clientHeight))
      .toBeLessThanOrEqual(20);
    expect
      .soft(
        await search.locator('.rf-cmdbar__hint').evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBe(0);
    const box = (await search.boundingBox())!;
    expect.soft((await views.boundingBox())!.x - box.x - box.width).toBeGreaterThanOrEqual(8);
  }
});

test('desktop search keeps its position and wording when Save appears', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const search = page.locator('[data-action=open-palette]');
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  const before = await search.boundingBox();
  const label = await search.innerText();
  expect.soft(label).toContain('Search all');
  await expect(search).toHaveAccessibleName(/commands, projects, files and starters/);
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// first edit\n');
  await expect(page.getByRole('button', { name: 'Save scratch project' })).toBeVisible();
  expect.soft(await search.boundingBox()).toEqual(before);
  expect.soft(await search.innerText()).toEqual(label);
  const project = page.locator('.rf-chip__name');
  expect(await project.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('crowded Split keeps pane headings aligned in Files, Git and chat', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60000,
  });
  await page.evaluate(() => document.fonts.ready);
  const aligned = async () => {
    const edges = await page
      .locator(
        '.rf-tabsbar:visible,.rf-preview__chrome:visible,.rf-sidebar__nav:visible,.rf-ai__head:visible',
      )
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().bottom));
    expect.soft(new Set(edges).size).toBe(1);
  };
  const close = page.getByRole('button', { name: 'Close workspace.css', exact: true });
  await expect(close).toBeInViewport({ ratio: 0.99 });
  await page.mouse.move(0, 0);
  expect
    .soft(await close.evaluate((el) => Number(getComputedStyle(el).opacity)))
    .toBeGreaterThanOrEqual(0.8);
  const first = page.getByRole('tab', { name: 'main.js', exact: true });
  const last = page.getByRole('tab', { name: 'workspace.css', exact: true });
  expect.soft((await last.boundingBox())!.y).toBeGreaterThan((await first.boundingBox())!.y);
  await aligned();
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  await aligned();
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  await page.getByRole('button', { name: 'Split editor and preview', exact: true }).click();
  await expect(page.getByTestId('ai-panel')).toBeVisible();
  await aligned();
  await last.click();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await last.press('Home');
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await aligned();
});

test('the locked Export command and its explanation are visually distinct', async ({ page }) => {
  await bootProjectFiles(page);
  const action = page.getByRole('button', { name: 'Export when stopped', exact: true });
  await expect(action).toBeDisabled({ timeout: 60000 });
  const label = action.getByText('Export', { exact: true });
  await expect(label).toBeVisible({ timeout: 1200 });
  const condition = action.getByText('when stopped', { exact: true });
  const edge = (await label.boundingBox())!;
  expect((await condition.boundingBox())!.x - edge.x - edge.width).toBeGreaterThanOrEqual(4);
  await expect(label.locator('svg')).toBeVisible();
  await expect(label).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});
