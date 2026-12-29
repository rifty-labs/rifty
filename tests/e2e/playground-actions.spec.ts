import { expect, test } from '@playwright/test';
import { bootProjectFiles, openShellTerminal, runTerminalLine } from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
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
  expect.soft(await header.innerText()).toContain(':4305');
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

test('the compact port and isolation label remain legible alongside the same preview action', async ({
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
    const port = page.locator('.rf-livepill__port');
    expect
      .soft(await port.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize)))
      .toBeGreaterThanOrEqual(12);
    const open = page.getByRole('button', { name: 'Open preview in new tab' });
    expect.soft(await open.innerText()).toMatch(/preview in new tab/i);
    expect.soft(await page.locator('.rf-statusbar').innerText()).toMatch(/Cross-origin isolated/i);
  }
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

test('view modes stay in the header, separate from files and external links', async ({ page }) => {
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
    expect.soft(await views.evaluate((el) => !!el.closest('header'))).toBe(true);
    expect.soft(await previewLink.locator('svg').isVisible()).toBe(true);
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
      .toBeLessThanOrEqual(await header.evaluate((el) => el.getBoundingClientRect().bottom));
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
    const stop = page.getByRole('button', { name: 'Stop server' });
    expect.soft(await stop.innerText()).toContain('Stop');
    await expect(picker).toBeInViewport();
    expect.soft(await picker.locator('[aria-hidden=true]').first().innerText()).toContain('4 tabs');
  }
});

test('footer hints fit when starting or searching on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  const footer = page.getByTestId('launcher').locator('footer');
  await expect(footer).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  const overflow = (section: typeof footer) =>
    section.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect.soft(await overflow(footer)).toBeLessThanOrEqual(1);
  await page.locator('[data-preset=project-files]').click();
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press('ControlOrMeta+KeyK');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('textbox').fill('Express');
  expect.soft(await overflow(palette.locator('footer'))).toBeLessThanOrEqual(1);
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
