import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  holdPanelImport,
  openShellTerminal,
  runTerminalLine,
} from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

test('Export leaves a separate shell server running until its owner stops it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await openShellTerminal(page);
  await runTerminalLine(
    page,
    "node -e \"require('node:http').createServer((req,res)=>res.end('still running')).listen(4405)\"",
  );
  const servers = page.getByRole('combobox', { name: 'Preview server' });
  await servers.selectOption('4405', { timeout: 30000 });
  const body = page.frameLocator('iframe[title="Preview port 4405"]').locator('body');
  await expect(body).toHaveText('still running', { timeout: 30000 });
  const archive = page.locator('footer').getByRole('button', { name: 'Export', exact: true });
  await page.getByRole('button', { name: 'Stop project process', exact: true }).click();
  await expect(archive).toBeDisabled({ timeout: 30000 });
  await expect(archive).toHaveAttribute('title', /Terminal/);
  await page.locator('[data-storage-badge]').click();
  const panel = page.getByRole('region', { name: 'Browser details' });
  await expect(archive).toBeHidden();
  const blockedExport = panel.getByRole('button', { name: 'Export archive' });
  await expect(blockedExport).toBeDisabled();
  await expect(blockedExport).toHaveAccessibleDescription('Stop the server in Terminal');
  const blocked = panel.getByRole('button', { name: 'Import archive' });
  await expect.soft(blocked).toBeDisabled({ timeout: 800 });
  await expect
    .soft(blocked)
    .toHaveAccessibleDescription('Stop the server in Terminal', { timeout: 800 });
  await expect(panel).toContainText(/Terminal/);
  await page.keyboard.press('Escape');
  await expect(body).toHaveText('still running');
  const palette = page.getByTestId('command-palette');
  await page.keyboard.press('Control+k');
  await palette.getByRole('textbox').fill('archive');
  for (const row of ['Export archive', 'Import workspace archive']) {
    const item = palette.getByRole('button', { name: row, exact: true });
    await expect(item).toBeDisabled();
    await expect
      .soft(item)
      .toHaveAccessibleDescription('Stop the server in Terminal', { timeout: 800 });
  }
  await page.keyboard.press('Escape');
  await page.getByTestId('terminal').click();
  await page.keyboard.press('Control+c');
  await expect(archive).toBeEnabled({ timeout: 30000 });
  await expect(archive).toHaveAttribute('title', /Download/);
});

test('a file chooser cannot replace a workspace that started running in the meantime', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const live = page.locator('.rf-livepill');
  await expect(live).toContainText('LIVE', { timeout: 60000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const archive = await (await download).path();
  await page.getByRole('button', { name: 'Stop project process' }).click();
  await expect(live).toHaveAttribute('data-state', 'stopped', { timeout: 30000 });
  await page.keyboard.press('Control+k');
  const palette = page.getByTestId('command-palette');
  const file = page.waitForEvent('filechooser');
  await palette.getByRole('button', { name: 'Import workspace archive', exact: true }).click();
  const picker = await file;
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  const names = await tabs.allInnerTexts();
  expect(names.length).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Run again' }).click();
  await expect(live).toContainText('LIVE', { timeout: 60000 });
  await picker.setFiles(archive);
  await expect(page.locator('.rf-toast').filter({ hasText: /archive import/i })).toContainText(
    /workspace changed/i,
    { timeout: 5000 },
  );
  await expect(live).toContainText('LIVE');
  expect(await tabs.allInnerTexts()).toEqual(names);
});

test('the header and detached preview follow the selected server with multiple live ports', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  await openShellTerminal(page);
  await runTerminalLine(
    page,
    `node -e "require('node:http').createServer((req,res)=>res.end('second page')).listen(4305)"`,
  );
  const server = page.getByRole('combobox', { name: 'Preview server' });
  await server.selectOption('4305', { timeout: 30_000 });
  await expect(page.frameLocator('iframe[title="Preview port 4305"]').locator('body')).toHaveText(
    'second page',
    { timeout: 30_000 },
  );
  await page.getByRole('button', { name: 'Maximize editor' }).click();
  const header = page.locator('.rf-livepill');
  expect.soft(await header.innerText()).toBe('LIVE');
  await expect
    .soft(page.locator('.rf-tab-action__port'))
    .toHaveText(':4305', { useInnerText: true, timeout: 1000 });
  const live = (await header.boundingBox())!;
  const port = (await page.locator('.rf-tab-action__port').boundingBox())!;
  expect.soft(port.x - live.x - live.width).toBeGreaterThanOrEqual(4);
  expect.soft(port.y + port.height / 2).toBeCloseTo(live.y + live.height / 2, 0);
  expect.soft(await header.getAttribute('title')).toContain('4305');
  const opened = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Open preview in new tab' }).click();
  const popup = await opened;
  try {
    await expect(popup.frameLocator('iframe').locator('body')).toHaveText('second page');
  } finally {
    await popup.close();
  }
});

test('the compact port and preview link stay legible with browser details a keypress away', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: 'Maximize editor' }).click();
  for (const width of [800, 720, 620]) {
    await page.setViewportSize({ width, height: 768 });
    const port = page.locator('.rf-tab-action__port');
    await expect(port).toBeInViewport({ ratio: 0.99, timeout: 1500 });
    await expect(port).toHaveText(':5174');
    expect
      .soft(await port.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize)))
      .toBeGreaterThanOrEqual(12);
    const open = page.getByRole('button', { name: 'Open preview in new tab' });
    expect.soft(await open.innerText()).toMatch(/LIVE\s*:5174/);
    await expect(open).toHaveAttribute('title', 'Open preview in new tab');
    const link = (await open.boundingBox())!;
    const state = (await open.locator('.rf-livepill').boundingBox())!;
    const address = (await port.boundingBox())!;
    expect.soft(state.y - link.y).toBeGreaterThanOrEqual(2);
    expect.soft(link.y + link.height - address.y - address.height).toBeGreaterThanOrEqual(2);
    await expect(open.locator('svg')).toBeInViewport({ ratio: 0.99 });
    await expect.soft(open).not.toHaveCSS('box-shadow', 'none', { timeout: 500 });
    await expect.soft(port).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)', { timeout: 500 });
    const storage = page.locator('[data-storage-badge]');
    await storage.press('Enter');
    const info = page.getByRole('region', { name: 'Browser details' });
    await expect(info).toBeInViewport({ ratio: 0.99, timeout: 2000 });
    const more = info.getByText('Browser capabilities', { exact: true });
    await expect.soft(more).toBeVisible({ timeout: 500 });
    await more.click({ timeout: 1000 });
    await expect(info).toContainText(/cross-origin isolated/i, { useInnerText: true });
    await expect(info).toContainText(/shared memory/i, { useInnerText: true });
    await more.press('Space');
    await expect(info.locator('[data-coi]')).toBeHidden();
    await expect(info).toContainText(/origin private file system/i);
    await page.keyboard.press('Escape');
    await expect(info).toBeHidden();
    await expect(storage).toBeFocused();
  }
  await page.setViewportSize({ width: 320, height: 680 });
  await page.locator('[data-storage-badge]').click();
  const panel = page.getByRole('region', { name: 'Browser details' });
  await expect(panel).toBeInViewport({ ratio: 0.99 });
  await expect.soft(panel).toContainText(/Site storage · [1-9]/i, { timeout: 2000 });
  const download = panel.getByRole('button', { name: 'Export archive' });
  await expect(download).toBeEnabled();
  await expect(download).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(page.getByTestId('command-palette').getByRole('textbox')).toBeFocused();
  await expect(panel).toBeHidden({ timeout: 1500 });
});

test('catalog and command search show the same starter details and a close button', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const catalog = page.getByRole('dialog', { name: 'Project launcher' });
  await catalog.getByRole('button', { name: /^Projects/ }).click();
  expect.soft(await catalog.innerText()).toContain('Navigate');
  await catalog.getByRole('searchbox').fill('Express');
  const starter = catalog.getByRole('button', { name: /Express \+ SQLite/ });
  const warning = starter.getByText('Replaces scratch');
  await expect(warning).toBeVisible({ timeout: 1500 });
  await expect
    .soft(warning)
    .not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)', { timeout: 700 });
  const badge = (await warning.boundingBox())!;
  expect.soft(badge.height).toBeLessThanOrEqual(20);
  const expected = await starter.innerText();
  const runtime = await catalog.getByText(/Node \d+ runtime/).innerText();
  await catalog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+KeyK');
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  await dialog.getByRole('textbox').fill('Express');
  expect.soft(await dialog.innerText()).toContain(runtime);
  expect(await dialog.getByRole('button', { name: /Express \+ SQLite/ }).innerText()).toBe(
    expected,
  );
  await dialog.getByRole('button', { name: 'Close', exact: true }).click({ timeout: 3000 });
  await expect(dialog).toBeHidden();
});

test('view modes stay in the workspace controls, separate from files and external links', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  const views = page.getByRole('group', { name: 'Workspace view' });
  const previewLink = page.getByRole('button', { name: 'Open preview in new tab' });
  await views.getByRole('button', { name: 'Maximize editor' }).click();
  for (const width of [1440, 1280, 1081, 1024, 800, 720, 620]) {
    await page.setViewportSize({ width, height: 768 });
    expect.soft(await views.evaluate((el) => el.closest('header, footer')?.tagName)).toBe('FOOTER');
    expect.soft(await previewLink.locator('svg').isVisible()).toBe(true);
    await expect(
      page.locator('.rf-process').getByRole('button', { name: 'Open preview in new tab' }),
    ).toBeVisible({ timeout: 1000 });
    await expect(views).toBeInViewport({ ratio: 0.99 });
    await expect(previewLink).toBeInViewport({ ratio: 0.99 });
  }
});

test('search shows what Enter will do for a scratch and a matching starter', async ({ page }) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const launcher = page.getByTestId('launcher');
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  expect.soft(await launcher.locator('footer').innerText()).toContain('Return to editor');
  await launcher.getByRole('searchbox').fill('Express');
  expect.soft(await launcher.locator('footer').innerText()).toMatch(/new scratch/i);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+KeyK');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('textbox').fill('Express');
  expect.soft(await palette.locator('footer').innerText()).toMatch(/new scratch/i);
});

test('the project name stays readable above file tabs on small screens', async ({ page }) => {
  await bootProjectFiles(page);
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// narrow\n');
  await expect(
    page.locator('header.rf-header').getByRole('button', { name: 'Save scratch project' }),
  ).toBeVisible();
  for (const width of [320, 390, 450, 480, 560, 581, 620, 720, 761, 780, 800, 851, 961]) {
    await page.setViewportSize({ width, height: 740 });
    const header = page.locator('header.rf-header');
    const name = header.locator('.rf-chip__name');
    expect.soft(await name.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(96);
    expect
      .soft(await header.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    expect
      .soft(
        await page.locator('.rf-statusbar').evaluate((el) => el.scrollWidth - el.clientWidth),
        `footer at ${width}px`,
      )
      .toBeLessThanOrEqual(1);
    const views = page.getByRole('group', { name: 'Workspace view' });
    await expect(views).toBeInViewport({ ratio: 0.99 });
    expect
      .soft(await views.evaluate((el) => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(
        await page
          .locator(width >= 600 ? '.rf-statusbar' : 'header.rf-header')
          .evaluate((el) => el.getBoundingClientRect().bottom),
      );
  }
});

test('Enter after choosing a launcher tab follows its hint and preserves the active scratch', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const opener = page.locator('[data-action=open-launcher]');
  await opener.click();
  const chooser = page.getByTestId('launcher');
  await chooser.getByRole('button', { name: /^Projects/ }).click();
  await expect(chooser.locator('footer')).toContainText('Return to editor');
  await page.keyboard.press('Enter');
  await expect(chooser).toBeHidden({ timeout: 2500 });
  await expect(opener).toBeFocused();
  await expect(page.getByTestId('editor')).toBeInViewport();
});

test('arrow navigation from a focused command runs the highlighted action on Enter', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.keyboard.press('ControlOrMeta+KeyK');
  const palette = page.getByTestId('command-palette');
  const input = palette.getByRole('textbox');
  await input.press('Tab');
  await expect(palette.locator('button[data-active=true]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(palette.locator('button[data-active=true]')).toHaveText('Hide files panel');
  await page.keyboard.press('ArrowDown');
  await expect(palette.locator('button[data-active=true]')).toHaveText('New terminal');
  const tabs = page.locator('.rf-terminal-tab__select[data-session-id]');
  const count = await tabs.count();
  await page.keyboard.press('Enter');
  await expect(tabs).toHaveCount(count + 1, { timeout: 4000 });
  await expect(page.getByTestId('launcher')).toBeHidden();
});

test('compact overflow names the total tab count and Stop stays labeled', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const tabs = page.getByRole('tablist', { name: 'Open editors' });
  await expect(tabs.locator('[role=tab]')).toHaveCount(4);
  const picker = page.getByRole('combobox', { name: 'Switch editor' }).locator('..');
  for (const width of [800, 720, 620]) {
    await page.setViewportSize({ width, height: 768 });
    const stop = page.getByRole('button', { name: 'Stop project' });
    expect.soft(await stop.innerText()).toContain('Stop');
    await expect.soft(stop.locator('svg')).toBeVisible({ timeout: 500 });
    await expect.soft(picker).toBeHidden({ timeout: 1000 });
    await expect
      .soft(tabs.getByRole('tab', { name: /workspace\.css/ }))
      .toBeInViewport({ ratio: 0.99, timeout: 1000 });
    const third = tabs.getByRole('tab', { name: /project\.json/ });
    await expect.soft(third).toBeInViewport({ ratio: 0.99, timeout: 1500 });
    const label = third.locator('.rf-tab__label');
    expect.soft(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect.soft(label).toHaveCSS('font-size', '13px', { timeout: 600 });
  }
  // A real overflow: three direct choices, the fourth in the list.
  await page.setViewportSize({ width: 490, height: 768 });
  await expect(picker).toBeInViewport();
  await expect(tabs.getByRole('tab', { name: /workspace\.css/ })).not.toBeInViewport();
  await expect(picker).toHaveAttribute('title', 'All 4 tabs');
  expect.soft(await picker.locator('[aria-hidden="true"]').first().innerText()).toBe('4 tabs');
  await expect(picker.locator('svg')).toBeVisible();
  const second = tabs.getByRole('tab', { name: /^project-summary/ });
  const text = await second.locator('.rf-tab__label').boundingBox();
  expect.soft(text!.x - (await second.boundingBox())!.x).toBeGreaterThanOrEqual(7);
  for (const name of [/^main\.js/, /^project-summary\.js/, /^project\.json/]) {
    const tab = tabs.getByRole('tab', { name });
    await expect(tab).toBeInViewport({ ratio: 0.99 });
    await tab.click();
    await expect.soft(tab.locator('.rf-tab__extension')).toBeVisible({ timeout: 500 });
    const label = tab.locator('.rf-tab__label');
    expect(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect.soft(label).toHaveCSS('font-size', '13px', { timeout: 600 });
  }
  await picker.getByRole('combobox').selectOption({ label: 'workspace.css' });
  await expect(tabs.getByRole('tab', { name: /workspace\.css/ })).toBeInViewport({ ratio: 0.99 });
});

test('Files reveals the active editor on demand and respects manual folder collapse', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const src = page.getByRole('treeitem', { name: /^src\b/ });
  await expect(src).toHaveAttribute('aria-expanded', 'true', { timeout: 3000 });
  await expect(page.getByRole('treeitem', { name: /^main\.js/ })).toHaveAttribute(
    'data-active',
    'true',
  );
  await src.click();
  await expect(src).toHaveAttribute('aria-expanded', 'false', { timeout: 3000 });
  const reveal = page.getByRole('button', { name: 'Reveal src/main.js in Files' });
  await expect(reveal).toContainText('src/main.js', { timeout: 1500 });
  await expect(src.getByRole('button', { name: 'Reveal src/main.js in Files' })).toBeVisible({
    timeout: 1000,
  });
  await expect(src).toHaveAccessibleName('src');
  await expect.soft(reveal.getByText('Reveal', { exact: true })).toBeVisible({ timeout: 1000 });
  await expect.soft(reveal.locator('.rf-file-glyph')).toHaveText('JS', { timeout: 1000 });
  await expect(reveal.getByText('main.js', { exact: true })).toBeVisible();
  expect((await reveal.boundingBox())!.height).toBeLessThanOrEqual(40);
  await expect(src).toHaveAccessibleDescription('src/main.js');
  await reveal.press('Enter');
  const main = page.getByRole('treeitem', { name: /^main\.js\b/ });
  await expect(main).toHaveAttribute('data-active', 'true');
  await expect(main).toBeFocused();
  const accent = await main.evaluate((row) => getComputedStyle(row).boxShadow);
  await expect(reveal).toBeHidden();
  await src.click();
  await page.getByRole('tab', { name: /^project\.json/ }).click();
  await expect(src).toHaveAttribute('aria-expanded', 'false');
  const json = page.getByRole('button', { name: 'Reveal src/project.json in Files' });
  await expect(json).toBeVisible();
  await expect(src).toHaveAccessibleDescription('src/project.json');
  expect.soft(await src.evaluate((row) => getComputedStyle(row).boxShadow)).toEqual(accent);
  await src.hover();
  await expect(src.getByRole('button', { name: 'New file in src' })).toBeVisible();
  await src.click();
  await expect(json).toBeHidden();
  await expect(page.getByRole('treeitem', { name: /^project\.json/ })).toHaveAttribute(
    'data-active',
    'true',
  );
  await src.click();
  await page.getByRole('treeitem', { name: /^README\.md/ }).click();
  await expect(json).toBeHidden();
  await expect(src).not.toHaveAttribute('aria-describedby');
});

test('folder actions leave the current file readable and return keyboard focus on Escape', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const folder = page.getByRole('treeitem', { name: 'src', exact: true });
  await folder.click();
  const more = folder.getByRole('button', { name: 'More actions for src' });
  const path = folder.locator('#rf-active-path');
  await folder.hover();
  await expect(more).toBeVisible({ timeout: 1500 });
  await expect(folder.getByRole('button', { name: 'Delete src' })).toBeHidden();
  expect(await path.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('separator', { name: 'Resize sidebar' }).press('Home');
  await folder.focus();
  await expect(more).toBeInViewport();
  expect(await path.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await more.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'New File' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'New Folder' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect(page.getByRole('menu')).toBeHidden();
  await more.click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await expect(folder.getByRole('textbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
});

test('right-click names the target of file actions and Escape dismisses just the menu', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await page.getByRole('treeitem', { name: 'src', exact: true }).click();
  const file = page.getByRole('button', { name: 'Reveal src/main.js in Files' });
  await file.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toHaveAccessibleName('Actions for src');
  await expect.soft(menu.getByText('src', { exact: true })).toBeVisible({ timeout: 1000 });
  const readme = page.getByRole('treeitem', { name: /README\.md/ });
  await readme.click({ button: 'right', position: { x: 42, y: 12 } });
  await expect(menu).toHaveAccessibleName('Actions for README.md');
  await expect.soft(menu.getByText('README.md', { exact: true })).toBeVisible({ timeout: 1000 });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden({ timeout: 1000 });
  await expect(readme).toBeFocused();
});

test('footer hints fit when starting or searching on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  const footer = page.getByTestId('launcher').locator('footer');
  await expect(footer).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  const overflow = (section: typeof footer) =>
    section.evaluate((el) => el.scrollWidth - el.clientWidth);
  const placeholderRoom = (field: typeof footer) =>
    field.evaluate((el) => {
      const input = el as HTMLInputElement;
      const font = getComputedStyle(el, '::placeholder');
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = [font.fontWeight, font.fontSize, font.fontFamily].join(' ');
      return input.clientWidth - context.measureText(input.placeholder).width;
    });
  expect.soft(await placeholderRoom(page.getByRole('searchbox'))).toBeGreaterThanOrEqual(3);
  expect.soft(await overflow(footer)).toBeLessThanOrEqual(1);
  await page.locator('[data-preset=project-files]').click();
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press('ControlOrMeta+KeyK');
  const palette = page.getByTestId('command-palette');
  const search = palette.getByRole('textbox');
  await expect(search).toHaveAccessibleName('Search commands, projects, files and starters');
  for (const width of [320, 390, 416, 480, 599, 600]) {
    await page.setViewportSize({ width, height: 740 });
    expect.soft(await placeholderRoom(search), String(width)).toBeGreaterThanOrEqual(3);
    for (const selector of ['.rf-palette__item-label > span', '.rf-palette__item-hint']) {
      const label = palette.locator(selector).first();
      await expect(label).toBeVisible();
      expect.soft(await overflow(label), String(width)).toBe(0);
    }
  }
  await page.setViewportSize({ width: 320, height: 740 });
  await search.fill('project-summary');
  const result = palette.locator('[data-file=true]').first();
  await expect(result).toBeVisible();
  expect.soft(await overflow(result.locator('.rf-palette__item-label > span'))).toBe(0);
  expect.soft(await overflow(result.locator('.rf-palette__item-hint'))).toBe(0);
  await search.fill('Express');
  expect.soft(await overflow(palette.locator('footer'))).toBeLessThanOrEqual(1);
  await search.press('Escape');
  await page.locator('[data-action=open-launcher]').click();
  const chooser = page.getByTestId('launcher').getByRole('searchbox');
  await expect(chooser).toBeFocused();
  expect.soft(await placeholderRoom(chooser)).toBeGreaterThanOrEqual(3);
});

test('the 620px file strip still has three named tabs and terminal Help fits without scrolling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await bootProjectFiles(page);
  await expect(page.getByRole('button', { name: 'Open preview in new tab' })).toBeVisible({
    timeout: 60_000,
  });
  await page.evaluate(() => document.fonts.ready);
  const tabs = page.getByRole('tablist', { name: 'Open editors' });
  await expect
    .soft(tabs.getByRole('tab', { name: /project\.json/ }))
    .toBeInViewport({ ratio: 0.99, timeout: 2000 });
  await page.getByTestId('terminal-mode-hint').locator('summary').click();
  const help = page.locator('.rf-terminal-modehint__body');
  await expect(help).toContainText('Ctrl+C');
  expect(await help.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
});

test('the tablet workspace groups navigation at the bottom and offers Split by choice at 720px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const preview = page.getByTestId('preview');
  await expect(preview.locator('.rf-preview__status[data-phase=live]')).toBeAttached({
    timeout: 60000,
  });
  await expect(preview).toBeHidden();
  const header = page.locator('header.rf-header');
  const bar = page.locator('.rf-statusbar');
  const files = bar.getByRole('button', { name: 'Show files panel' });
  await expect(files).toBeInViewport({ timeout: 1500 });
  const search = header.locator('.rf-cmdbar');
  const searchBox = (await search.boundingBox())!;
  const view = bar.getByRole('group', { name: 'Workspace view' });
  const original = await view.boundingBox();
  const git = bar.getByRole('button', { name: 'Show Git panel' });
  const terminal = bar.getByRole('button', { name: /Toggle terminal/ });
  const share = header.getByRole('button', { name: 'Share', exact: true });
  const chat = header.getByRole('button', { name: '+chat', exact: true });
  const stop = header.getByRole('button', { name: 'Stop project process' });
  const stopBox = (await stop.boundingBox())!;
  const bottom = (await bar.boundingBox())!;
  expect(bottom.y + bottom.height).toBe(760);
  expect(bottom.height).toBeLessThanOrEqual(44);
  expect.soft(stopBox.x - searchBox.x - searchBox.width).toBeGreaterThanOrEqual(8);
  expect.soft((await header.boundingBox())!.height).toBeLessThanOrEqual(48);
  for (const item of [stop, files, git, search, terminal, view, chat, share]) {
    const box = (await item.boundingBox())!;
    const row = [stop, chat, share, search].includes(item) ? stopBox : bottom;
    expect.soft(box.y + box.height / 2).toBeCloseTo(row.y + row.height / 2, 0);
    expect.soft(box.width).toBeGreaterThanOrEqual(28);
    await expect(item).toBeInViewport({ ratio: 0.99 });
  }
  const searchIcon = search.locator('svg');
  await expect(searchIcon).toBeInViewport({ ratio: 0.99 });
  expect.soft((await searchIcon.boundingBox())!.x - searchBox.x).toBeGreaterThanOrEqual(8);
  const hint = (await search.locator('.rf-cmdbar__hint').boundingBox())!;
  expect.soft(searchBox.x + searchBox.width - hint.x - hint.width).toBeGreaterThanOrEqual(8);
  await expect(search).toHaveAttribute('title', /\S/);
  for (const [item, text] of [
    [files, 'Files'],
    [git, 'Git'],
  ] as const) {
    expect.soft(await item.innerText()).toBe(text);
    await expect.soft(item.locator('svg')).toBeInViewport({ ratio: 0.99, timeout: 500 });
    await expect(item).toHaveAttribute('title', /\S/);
  }
  for (const item of [chat, share]) {
    await expect(item).toHaveAttribute('title', /\S/);
    await expect(item.locator('span')).toHaveText(item === chat ? 'Chat' : 'Share');
    await expect.soft(item.locator('span')).toBeInViewport({ ratio: 0.99, timeout: 500 });
    const button = (await item.boundingBox())!;
    expect.soft(button.width).toBeGreaterThanOrEqual(32);
    expect.soft(button.height).toBeGreaterThanOrEqual(32);
  }
  const weight = (el: Element) => getComputedStyle(el).boxShadow;
  expect.soft(await share.evaluate(weight)).toBe('none');
  const save = header.getByRole('button', { name: 'Save scratch project' });
  expect.soft(await save.evaluate(weight)).toBe('none');
  await save.focus();
  await page.keyboard.press('Tab');
  await expect(search).toBeFocused();
  await page.keyboard.press('Tab');
  const newTab = header.getByRole('button', { name: 'Open preview in new tab' });
  await expect(newTab).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(stop).toBeFocused();
  await page.keyboard.press('Tab');
  if (await header.getByRole('link').count()) await page.keyboard.press('Tab');
  await expect(chat).toBeFocused();
  await files.focus();
  for (const next of [git, terminal, view.getByRole('button').first()]) {
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused({ timeout: 1500 });
  }
  const editor = page.getByTestId('editor');
  expect(await editor.evaluate((el) => el.clientWidth)).toBe(720);
  await expect(newTab).toBeInViewport();
  await expect(page.locator('.rf-tabsbar .rf-tab-action')).toHaveCount(0);
  await files.click();
  await expect(page.getByRole('tree')).toBeVisible();
  const tabs = page.getByRole('tablist', { name: 'Sidebar views' });
  const filesTab = tabs.getByRole('tab', { name: 'Files' });
  const gitTab = tabs.getByRole('tab', { name: 'GIT', exact: true });
  await expect(filesTab).toHaveAttribute('aria-selected', 'true');
  await expect(filesTab).toBeFocused();
  await expect(bar.locator('.rf-sidebar-recovery')).toHaveAttribute('aria-expanded', 'true');
  await expect(bar.locator('.rf-git-recovery')).toHaveAttribute('aria-expanded', 'false');
  await expect(files).toBeInViewport({ ratio: 0.99 });
  await expect(git).toBeInViewport({ ratio: 0.99 });
  await expect(git).toHaveAttribute('title', /main/);
  const dismiss = tabs.getByRole('button', { name: 'Hide files panel' });
  await expect(dismiss.locator('svg')).toBeInViewport({ ratio: 0.99 });
  const dismissal = (await dismiss.boundingBox())!;
  const strip = (await tabs.boundingBox())!;
  expect.soft(dismissal.y).toBeGreaterThanOrEqual(strip.y);
  expect.soft(dismissal.y + dismissal.height).toBeLessThanOrEqual(strip.y + strip.height);
  await dismiss.click({ trial: true });
  expect.soft(await view.boundingBox()).toEqual(original);
  expect.soft(await search.boundingBox()).toEqual(searchBox);
  await gitTab.click();
  await expect(gitTab).toHaveAttribute('aria-selected', 'true');
  await expect(filesTab).toHaveAttribute('aria-selected', 'false');
  await expect(gitTab).toBeFocused();
  expect.soft(await search.boundingBox()).toEqual(searchBox);
  await page.keyboard.press('Escape');
  await expect(git).toBeFocused();
  await git.click();
  await expect(gitTab).toHaveAttribute('aria-selected', 'true');
  await filesTab.click();
  await expect(filesTab).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(files).toBeFocused();
  await expect(files).toHaveAttribute('aria-expanded', 'false');
  await files.click();
  await dismiss.click();
  await expect(files).toBeFocused();
  await files.click();
  await expect(page.getByRole('tree')).toBeVisible();
  await view.getByRole('button', { name: 'Show editor' }).click();
  await expect(page.getByRole('tree')).toBeHidden({ timeout: 1000 });
  await git.click();
  await expect(gitTab).toHaveAttribute('aria-selected', 'true');
  await terminal.click();
  await expect(gitTab).toBeHidden({ timeout: 1000 });
  await terminal.click();
  const split = bar.getByRole('button', { name: 'Split editor and preview' });
  const position = await split.boundingBox();
  const stripHeight = () => page.locator('.rf-tabsbar').evaluate((el) => el.clientHeight);
  const heightBefore = await stripHeight();
  await split.click();
  expect(await stripHeight()).toBe(heightBefore);
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  expect(await split.boundingBox()).toEqual(position);
  expect(await stop.boundingBox()).toEqual(stopBox);
  expect(await search.boundingBox()).toEqual(searchBox);
  await expect(newTab).toBeHidden();
  await expect(editor).toBeInViewport();
  await expect(preview).toBeInViewport();
  const heading = page
    .frameLocator('[data-testid=preview] iframe')
    .getByRole('heading', { name: 'Workspace anatomy' });
  const initial = await heading.elementHandle();
  for (const width of [720, 740, 800, 880, 940]) {
    await page.setViewportSize({ width, height: 768 });
    for (const control of [files, git]) {
      await expect(control.locator('span').first()).toBeInViewport({ ratio: 0.99, timeout: 1200 });
    }
    for (const control of [chat, share]) {
      await expect(control.locator('span')).toBeInViewport({ ratio: 0.99, timeout: 1200 });
      if (width >= 800) await expect(control.locator('svg')).toBeInViewport({ ratio: 0.99 });
    }
    expect.soft((await header.boundingBox())!.height).toBeLessThanOrEqual(48);
    await expect(preview).toBeInViewport({ ratio: 0.99 });
    await expect.poll(() => editor.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(479);
    const viewport = await heading.evaluate((el) => el.ownerDocument.defaultView!.innerWidth);
    expect(viewport).toBeGreaterThanOrEqual(Math.min(width - 480, 320));
    expect(await preview.evaluate((el) => el.clientWidth)).toBe(viewport);
  }
  expect(await initial.evaluate((el) => el.isConnected)).toBe(true);
});

test('the active saved row has the same direct return action as its scratch', async ({ page }) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const picker = page.getByTestId('launcher');
  await picker.getByRole('button', { name: /^Projects/ }).click();
  const originalReturn = picker.getByRole('button', { name: 'Return to editor' });
  await expect(originalReturn).toBeVisible();
  const paint = (el: Element) => getComputedStyle(el).backgroundColor;
  const primary = await originalReturn.evaluate(paint);
  expect.soft(primary).toBe('rgb(199, 240, 90)');
  await expect
    .soft(picker.locator('.rf-scratch__sub'))
    .toContainText('Replaced when you choose another starter.', { timeout: 600 });
  const font = (el: Element) => getComputedStyle(el).fontFamily;
  const projectFace = await page.locator('.rf-chip__name').evaluate(font);
  expect.soft(await picker.locator('.rf-scratch__title').evaluate(font)).toBe(projectFace);
  const save = picker.getByRole('button', { name: 'Save as project' });
  await expect.soft(originalReturn.locator('svg')).toBeInViewport({ timeout: 750 });
  await expect(picker.locator('footer')).toContainText('Return to editor');
  expect.soft(await save.evaluate(paint)).toBe('rgba(0, 0, 0, 0)');
  expect.soft(primary).not.toBe(await save.evaluate(paint));
  await save.focus();
  await expect(picker.locator('footer')).toContainText('Save as project');
  await save.press('Tab');
  await expect.soft(originalReturn).toBeFocused({ timeout: 700 });
  await expect.soft(picker.locator('footer')).toContainText('Return to editor', { timeout: 700 });
  const input = picker.getByRole('searchbox');
  await input.press('ArrowDown');
  await expect(originalReturn).toBeFocused();
  await originalReturn.press('ArrowUp');
  await expect(input).toBeFocused();
  await input.press('Enter');
  await expect(picker).toBeHidden();
  await page.locator('[data-action=open-launcher]').click();
  await picker.getByRole('button', { name: /^Projects/ }).click();
  for (const width of [1280, 800, 760, 761, 720, 651, 510, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    const left = (await save.boundingBox())!;
    const right = (await originalReturn.boundingBox())!;
    if (width >= 510) {
      const detail = (await picker.locator('.rf-scratch__sub').boundingBox())!;
      expect.soft(detail.height, String(width)).toBeLessThanOrEqual(20);
    }
    expect.soft(left.height, String(width)).toBe(right.height);
    expect.soft(right.height, String(width)).toBeLessThanOrEqual(34);
    expect.soft(right.y, String(width)).toBe(left.y);
    expect.soft(right.x - left.x - left.width).toBeGreaterThanOrEqual(8);
  }
  await save.click();
  await page.locator('.rf-dialog__input').fill('Shared notes');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const saved = picker.locator('[data-project][data-active=true]');
  await expect(saved).toBeVisible({ timeout: 60000 });
  const back = saved.getByText('Return to editor', { exact: true });
  await expect(back).toBeInViewport({ timeout: 1500 });
  expect.soft(await back.evaluate(paint)).toBe(primary);
  await expect.soft(back.locator('svg')).toBeInViewport({ timeout: 750 });
  await page.setViewportSize({ width: 320, height: 740 });
  const edited = saved.locator('time');
  await expect(edited).toBeVisible();
  expect.soft((await edited.boundingBox())!.height).toBeLessThanOrEqual(19);
  expect.soft(await saved.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.setViewportSize({ width: 651, height: 740 });
  const name = saved.getByText('Shared notes', { exact: true });
  expect.soft(await name.evaluate(font)).toBe(projectFace);
  expect(await name.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const port = saved.getByText(/Project files · Port 5174/);
  expect(await port.evaluate((node) => node.offsetHeight)).toBeLessThanOrEqual(20);
  await expect(back).toBeInViewport();
  const editor = page.getByTestId('editor');
  const original = await editor.elementHandle();
  await back.click();
  await expect(picker).toBeHidden();
  await expect(editor).toBeInViewport();
  expect(await original.evaluate((el) => el.isConnected)).toBe(true);
});

test('browser details explain the archive contents and still offer a download after Stop', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60000,
  });
  const badge = page.locator('[data-storage-badge]');
  const panel = page.getByRole('region', { name: 'Browser details' });
  const exportCopy = panel.getByRole('button', { name: 'Export archive', exact: true });
  await badge.click();
  await expect(exportCopy).toBeEnabled({ timeout: 1500 });
  await expect(panel).toContainText('.rifty.json');
  expect.soft((await exportCopy.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await expect(panel).toContainText(/Git history/);
  await expect(panel).toContainText(/node_modules/);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Stop project' }).click();
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'stopped');
  await badge.click();
  await expect(exportCopy).toBeEnabled();
  await badge.press('Tab');
  await expect(exportCopy).toBeFocused();
  const download = page.waitForEvent('download');
  await exportCopy.press('Enter');
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(/\.rifty\.json$/);
  await expect(panel).toBeHidden();
  await page.setViewportSize({ width: 620, height: 760 });
  await badge.press('Enter');
  const restore = panel.getByRole('button', { name: 'Import archive' });
  await expect(restore).toBeEnabled({ timeout: 1000 });
  await expect(restore).toHaveAccessibleDescription(/replaces workspace files/i);
  await badge.press('Tab');
  await expect(exportCopy).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(restore).toBeFocused();
  const file = page.waitForEvent('filechooser');
  await restore.press('Enter');
  await expect(panel).toBeHidden();
  await (await file).setFiles(await saved.path());
  await expect(
    page.locator('.rf-toast').filter({ hasText: 'Workspace archive imported' }),
  ).toBeVisible({ timeout: 30000 });
});

for (const scale of [1, 1.5, 2]) {
  test.describe(`Screen density ${scale}`, () => {
    test.use({ deviceScaleFactor: scale });
    test('Split keeps the whole server update above the prompt after a screen clear', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 720, height: 760 });
      await bootProjectFiles(page);
      await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeAttached({
        timeout: 60000,
      });
      const rows = page.getByTestId('terminal').locator('.xterm-rows > div');
      for (const name of ['Split editor and preview', 'Show editor']) {
        await page.getByRole('button', { name, exact: true }).click();
        const first = rows.filter({ hasText: /VITE.*ready in/ });
        await expect.soft(first).toBeInViewport({ ratio: 0.99, timeout: 1300 });
        const rowHeight = (await first.boundingBox())!.height;
        expect.soft(rowHeight).toBeGreaterThanOrEqual(17);
        expect.soft(rowHeight).toBeLessThanOrEqual(19);
        expect
          .soft((await page.getByTestId('terminal-panel').boundingBox())!.height)
          .toBeLessThanOrEqual(152);
        expect
          .soft((await page.getByTestId('editor').boundingBox())!.height)
          .toBeGreaterThanOrEqual(466);
        await expect(rows.filter({ hasText: /Local:.*localhost/ })).toBeInViewport({ ratio: 0.99 });
        await expect(rows.filter({ hasText: /Network:.*host/ })).toBeInViewport({ ratio: 0.99 });
      }
      await page.getByTestId('editor').locator('.view-line').first().click();
      await page.keyboard.press('Control+Home');
      await page.keyboard.insertText('// reflow\n');
      const update = /hmr update \/src\/main\.js\s*>/;
      const output = async () => (await rows.allTextContents()).join('');
      await expect.poll(output, { timeout: 30000 }).toMatch(update);
      const term = page.getByTestId('terminal');
      const shortcut = term.locator('.rf-terminal__prompt-hint kbd');
      await expect.soft(shortcut).toBeHidden({ timeout: 600 });
      await term.hover();
      await expect(shortcut).toBeVisible();
      const editorKey = (await page
        .locator('.rf-terminal__prompt-hint kbd')
        .first()
        .boundingBox())!;
      expect
        .soft(
          (await page.locator('.rf-statusbar').boundingBox())!.y - editorKey.y - editorKey.height,
        )
        .toBeGreaterThanOrEqual(5);
      await page.getByRole('button', { name: 'Split editor and preview' }).click();
      await expect(page.getByTestId('preview')).toBeInViewport();
      await expect(rows.first()).toContainText('hmr update /src/main.js');
      await term.hover();
      await expect(shortcut).toBeVisible();
      const key = (await page
        .getByTestId('terminal')
        .locator('.rf-terminal__prompt-hint kbd')
        .boundingBox())!;
      const bar = (await page.locator('.rf-statusbar').boundingBox())!;
      expect.soft(bar.y - key.y - key.height).toBeGreaterThanOrEqual(5);
      const head = (await page.locator('.rf-console__head').boundingBox())!;
      expect
        .soft((await rows.first().boundingBox())!.y - head.y - head.height)
        .toBeGreaterThanOrEqual(2);
      await expect.poll(output, { timeout: 2500 }).toMatch(update);
      await page.getByRole('button', { name: 'Show editor', exact: true }).click();
      await expect.poll(output).toMatch(update);
      await page.setViewportSize({ width: 390, height: 760 });
      await expect(rows.first()).not.toContainText('main.js');
      await expect.poll(output, { timeout: 2500 }).toMatch(update);
      await page.setViewportSize({ width: 720, height: 760 });
      await expect(rows.first()).toContainText('hmr update /src/main.js');
    });
  });
}

test('copy feedback leaves the port and all preview controls exposed', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await bootProjectFiles(page);
  const toolbar = page.locator('.rf-preview__chrome');
  await toolbar.getByRole('button', { name: 'Copy preview URL' }).click({ timeout: 60000 });
  const feedback = page.getByText(/preview url copied/i);
  await expect(feedback).toBeVisible();
  const toolbarBottom = await toolbar.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(await feedback.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    toolbarBottom,
  );
  const open = toolbar.getByRole('button', { name: 'Open preview in new tab' });
  await open.click({ trial: true, timeout: 1200 });
});

test('a running project can be exported from browser details without stopping', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60000,
  });
  await page.setViewportSize({ width: 390, height: 720 });
  await page.locator('[data-storage-badge]').click();
  const panel = page.getByRole('region', { name: 'Browser details' });
  await expect(panel.getByRole('button', { name: 'Stop project' })).toHaveCount(0);
  const archive = panel.getByRole('button', { name: 'Export archive' });
  await expect(archive).toBeEnabled({ timeout: 30000 });
  const file = page.waitForEvent('download');
  await archive.click();
  expect((await file).suggestedFilename()).toMatch(/\.rifty\.json$/);
  await expect(panel).toBeHidden();
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'running');
});

test('the full-width editor at 720px keeps file paths and member names together when wrapping source', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.getByTestId('preview')).toBeHidden();
  const lines = page.getByTestId('editor').locator('.view-line');
  await expect(lines.first()).toBeVisible({ timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(
      async () =>
        (await lines.allTextContents()).some((text) =>
          text.includes('formatFileList(project.files)'),
        ),
      { timeout: 2000 },
    )
    .toBe(true);
  expect(
    (await lines.allTextContents()).some((text) => text.includes('./project-summary.js')),
  ).toBe(true);
  expect(
    (await lines.allTextContents()).some((text) =>
      text.replaceAll('\u00a0', ' ').includes('Missing #app root'),
    ),
  ).toBe(true);
  const rows = (await lines.allTextContents()).map((line) => line.replaceAll('\u00a0', ' '));
  const map = rows.findIndex((row) => row.includes('.map('));
  const join = rows.findIndex((row) => row.includes('.join('));
  expect(map).toBeGreaterThan(0);
  expect(join - map).toBeGreaterThan(0);
  expect.soft(join - map).toBeLessThanOrEqual(2);
  expect.soft(rows.some((line) => line.includes('describeProject(project)'))).toBe(true);
  expect.soft(rows.some((line) => line.includes('<main class="workspace-shell">'))).toBe(true);
});

test('the save dialog isolates its controls and returns focus to the projects list on cancel', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const chooser = page.getByTestId('launcher');
  await chooser.getByRole('button', { name: /^Projects/ }).click();
  const save = chooser.getByRole('button', { name: 'Save as project' });
  await save.click();
  await expect(page.getByRole('textbox', { name: 'Project name' })).toBeFocused();
  await expect(chooser).toBeHidden({ timeout: 1500 });
  await page.keyboard.press('Escape');
  await expect(save).toBeFocused();
});

test('search keeps a useful prompt at each width and opens the palette from the toolbar', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const search = page.locator('[data-action=open-palette]');
  await expect(search).toHaveAccessibleName('Search commands, projects, files and starters');
  await expect(search).toHaveAttribute('title', 'Search commands, projects, files and starters');
  for (const width of [
    1440, 1280, 1184, 1081, 1080, 1060, 1024, 949, 948, 941, 940, 800, 760, 720, 670, 668, 620,
  ]) {
    await page.setViewportSize({ width, height: 768 });
    if (width >= 620 && width <= 940) {
      await expect(search.locator('svg')).toBeInViewport({ ratio: 0.99 });
      await expect(search).toHaveAccessibleName(/Search commands/);
      await search.press('Enter');
      await expect(page.getByTestId('command-palette').getByRole('textbox')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect
        .soft(search)
        .toHaveAttribute('aria-keyshortcuts', /Control\+k/i, { timeout: 500 });
      if (width >= 720 && !(await page.locator('header.rf-header a').count()))
        expect.soft(await search.innerText()).toMatch(/Ctrl K|⌘ K/);
    }
    if (width >= 720 || !(await page.locator('header.rf-header a').count()))
      expect.soft(await search.innerText(), String(width)).toMatch(/Search/);
    const hint = search.locator('.rf-cmdbar__hint');
    if (width >= 1280) {
      await expect(search.locator('.rf-cmdbar__scope')).toBeVisible({ timeout: 750 });
      expect
        .soft(await search.innerText())
        .toContain('Search commands, projects, files and starters');
    } else if (width >= 720) {
      const label = await search.innerText();
      expect.soft(label, String(width)).toMatch(/Search (all|.*projects)/);
      if (width >= 1024) expect.soft(label).toMatch(/projects.*files/);
    }
    const clipped = await hint.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width - el.getBoundingClientRect().width;
    });
    expect.soft(clipped, String(width)).toBeLessThanOrEqual(0);
    expect.soft(await hint.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(search).toBeInViewport({ ratio: 0.99 });
  }
});

test('word matches follow editor focus without losing the caret position', async ({ page }) => {
  await bootProjectFiles(page);
  await page.getByRole('treeitem', { name: /README\.md/ }).click();
  await expect(page.getByRole('tab', { name: /README\.md/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const editor = page.getByTestId('editor');
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('Textual word: editor\nEditor choices: editor\n');
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('End');
  const matches = editor.locator('.wordHighlightText:visible');
  await expect(matches).toHaveCount(2);
  await page.getByRole('tab', { name: 'Files', exact: true }).focus();
  await expect(matches).toHaveCount(0, { timeout: 1000 });
  await editor.locator('textarea.inputarea').first().focus();
  await expect(matches).toHaveCount(2);
});

test('the focus accent follows the keyboard between editor, terminal and files', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  const terminal = page.getByTestId('terminal');
  const files = page.getByRole('tab', { name: 'Files', exact: true });
  const tabs = [
    page.locator('.rf-tab[data-active=true]'),
    page.locator('.rf-terminal-tab[data-active=true]'),
    files,
  ];
  const focusLine = 'rgb(104, 118, 140)';
  const accented = () =>
    Promise.all(
      ['.rf-tabsbar', '.rf-console__head', '.rf-sidebar__nav'].map((selector) =>
        page
          .locator(selector)
          .evaluate((el, line) => getComputedStyle(el).borderBottomColor === line, focusLine),
      ),
    );
  const fill = (tab: (typeof tabs)[number]) =>
    tab.evaluate((node) => getComputedStyle(node).backgroundColor);
  const bottomInset = (tab: (typeof tabs)[number]) =>
    tab.evaluate((node) => {
      const bar = node.closest('.rf-tabsbar, .rf-console__head, .rf-sidebar__nav, .rf-ai__head');
      if (!bar) throw new Error('Missing pane header');
      return bar.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom;
    });
  const idleFiles = await fill(files);
  const markerStyle = (el: Element) => getComputedStyle(el).boxShadow;
  const panelMarker = await files.evaluate(markerStyle);
  expect.soft(panelMarker).toContain('0px -2px');
  expect.soft(panelMarker).toContain('rgb(199, 240, 90)');
  // Compare the last row's baseline with the adjacent panes, including wrapped tabs.
  await page.getByRole('tab', { name: 'workspace.css', exact: true }).click();
  await editor.locator('.view-line').first().click();
  await expect.poll(accented).toEqual([true, false, false]);
  const focused = await fill(tabs[0]!);
  const documentMarker = await tabs[0]!.evaluate(markerStyle);
  expect.soft(documentMarker).toContain('rgb(199, 240, 90)');
  expect.soft(documentMarker).toBe(panelMarker);
  const marker = await page
    .locator('.rf-tabsbar')
    .evaluate((el) => [
      getComputedStyle(el).borderBottomWidth,
      getComputedStyle(el, '::after').content,
    ]);
  expect.soft(marker).toEqual(['1px', 'none']);
  const inset = await bottomInset(tabs[0]!);
  expect.soft(focused).not.toBe(idleFiles);
  expect.soft(idleFiles).not.toBe('rgba(0, 0, 0, 0)');
  const currentFile = await fill(page.locator('.rf-row[data-active=true]'));
  expect.soft(currentFile).toContain('199, 240, 90');
  expect.soft(currentFile).not.toBe(focused);
  expect.soft(focused).not.toBe('rgba(0, 0, 0, 0)');
  await terminal.click();
  await expect.poll(accented).toEqual([false, true, false]);
  expect.soft(await fill(tabs[1]!)).toBe(idleFiles);
  expect.soft(await tabs[1]!.evaluate(markerStyle)).toBe(panelMarker);
  expect.soft(await tabs[0]!.evaluate(markerStyle)).toBe(documentMarker);
  expect.soft(await bottomInset(tabs[1]!)).toBe(inset);
  expect.soft(await fill(tabs[0]!)).toBe(focused);
  await files.focus();
  await expect.poll(accented).toEqual([false, false, false]);
  expect.soft(await fill(files)).toBe(idleFiles);
  expect.soft(await bottomInset(files)).toBe(inset);
  const git = page.getByRole('tab', { name: 'GIT', exact: true });
  await git.click();
  await page.getByRole('textbox', { name: 'Commit message' }).focus();
  await expect.poll(accented).toEqual([false, false, true]);
  expect.soft(await fill(git)).toBe(idleFiles);
  expect.soft(await git.evaluate(markerStyle)).toBe(panelMarker);
  await files.click();
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  await expect(files).toBeHidden();
  await page.getByRole('button', { name: 'Show files panel' }).click();
  await expect(files).toBeInViewport();
  await page.getByRole('textbox', { name: 'Message', exact: true }).focus();
  expect(await accented()).toEqual([false, false, false]);
  const mode = page.locator('.rf-views [aria-pressed=true]');
  const selectedMode = await fill(mode);
  expect.soft(await fill(page.locator('.rf-chat-toggle'))).toBe(selectedMode);
  expect.soft(selectedMode).not.toBe(focused);
  expect.soft(await mode.evaluate(markerStyle)).not.toBe(panelMarker);
  const chatTitle = page.locator('.rf-ai__head strong');
  const titleInk = () => chatTitle.evaluate((el) => getComputedStyle(el).color);
  const activeInk = await titleInk();
  const chatBar = page.locator('.rf-ai__head');
  await expect.soft(chatBar).toHaveCSS('border-bottom-color', focusLine, { timeout: 500 });
  await editor.locator('.view-line').first().click();
  expect.soft(await titleInk()).toBe(activeInk);
  await expect.soft(chatBar).not.toHaveCSS('border-bottom-color', focusLine, { timeout: 500 });
  await page.getByRole('textbox', { name: 'Message', exact: true }).focus();
  expect(await titleInk()).toBe(activeInk);
  await expect.soft(chatTitle).toHaveCSS('box-shadow', 'none', { timeout: 650 });
  expect.soft(await fill(chatTitle)).toBe('rgba(0, 0, 0, 0)');
  await expect(page.locator('.rf-ai__compose')).toHaveCSS('outline-style', 'solid');
  await expect.soft(page.locator('.rf-ai__head')).toHaveCSS('box-shadow', 'none', { timeout: 500 });
  expect.soft(await bottomInset(page.locator('.rf-ai__head strong'))).toBe(inset);
  await page.locator('[data-action=open-launcher]').click();
  const chooser = page.getByTestId('launcher');
  for (const name of [/^Projects/, /^Starters/]) {
    const section = chooser.getByRole('button', { name });
    await section.click();
    expect.soft(await section.evaluate(markerStyle)).toBe(panelMarker);
  }
});

test('opening chat focuses setup until a model is ready and restores an existing draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const input = page.getByTestId('editor').locator('textarea.inputarea').first();
  await expect(input).toBeAttached({ timeout: 60_000 });
  await expect.soft(input).toBeFocused({ timeout: 1500 });
  await page.getByRole('button', { name: 'Maximize editor' }).click();
  await expect.soft(input).toBeFocused({ timeout: 1500 });
  await page.getByRole('button', { name: 'Restore editor layout' }).click();
  await expect.soft(input).toBeFocused({ timeout: 1500 });
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const panel = page.getByTestId('ai-panel');
  const draft = panel.getByLabel('Message', { exact: true });
  await expect(draft).toBeVisible({ timeout: 30_000 });
  const setup = panel.getByRole('button', { name: 'Set up model' });
  await expect.soft(setup).toBeFocused({ timeout: 1000 });
  await expect
    .soft(panel.locator('.rf-ai__compose'))
    .toHaveCSS('outline-style', 'none', { timeout: 600 });
  await setup.press('Enter');
  await expect(panel.getByLabel('Base URL', { exact: true })).toBeFocused();
  await panel.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect.soft(setup).toBeFocused({ timeout: 650 });
  await draft.fill('Summarize this project');
  await panel.getByRole('button', { name: 'Set up model' }).click();
  await expect.soft(panel.getByLabel('Base URL', { exact: true })).toBeFocused({ timeout: 1500 });
  await panel.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect.soft(draft).toBeFocused({ timeout: 1500 });
  await expect(draft).toHaveValue('Summarize this project');
  await panel.getByRole('button', { name: 'Close chat' }).click();
  const chat = page.getByRole('button', { name: '+chat', exact: true });
  await expect(chat).toBeFocused();
  await expect.soft(chat).toHaveCSS('outline-style', 'solid', { timeout: 600 });
});

test('hiding the desktop sidebar returns focus to the matching visible control', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  for (const section of ['files', 'Git']) {
    if (section === 'Git') await page.getByRole('tab', { name: 'GIT', exact: true }).click();
    const hide = page.getByRole('button', {
      name: ['Hide', section, 'panel'].join(' '),
      exact: true,
    });
    await hide.click();
    const reopen = page.getByRole('button', {
      name: ['Show', section, 'panel'].join(' '),
      exact: true,
    });
    await expect.soft(reopen).toBeFocused({ timeout: 1000 });
    await expect.soft(reopen).toHaveCSS('outline-style', 'solid', { timeout: 500 });
    await reopen.press('Enter');
    await expect(hide).toBeVisible();
  }
});

test('chat with a saved model immediately accepts typing', async ({ page }) => {
  await bootProjectFiles(page);
  const open = page.getByRole('button', { name: '+chat', exact: true });
  const panel = page.getByTestId('ai-panel');
  await open.click();
  await panel.getByRole('button', { name: 'Set up model' }).click();
  await panel.getByLabel('Base URL', { exact: true }).fill('/playground-proxy/v1');
  await panel.getByLabel('Model', { exact: true }).fill('local');
  await panel.getByRole('button', { name: 'Apply and reset chat', exact: true }).click();
  await expect(panel.getByLabel('Chat model', { exact: true })).toHaveValue('local');
  await panel.getByRole('button', { name: 'Close chat' }).click();
  await open.click();
  const message = panel.getByLabel('Message', { exact: true });
  await expect(message).toBeFocused();
  await page.keyboard.insertText('Show the project');
  await expect(message).toHaveValue('Show the project');
});

test('a delayed chat import leaves focus with a user who moved back to code', async ({ page }) => {
  const release = await holdPanelImport(page, 'chat');
  try {
    await bootProjectFiles(page);
    await page.getByRole('button', { name: '+chat', exact: true }).click();
    await expect(page.getByTestId('ai-panel')).toHaveAttribute('data-status', 'loading');
    const editor = page.getByTestId('editor');
    await editor.locator('.view-line').first().click();
    release();
    await expect(page.getByLabel('Message', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(editor.locator('textarea.inputarea').first()).toBeFocused();
  } finally {
    release();
  }
});
