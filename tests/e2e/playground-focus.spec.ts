import { readFile } from 'node:fs/promises';
import { type Locator, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectFileTabClearance,
  expectWholeTabLabels,
  openPresetForLane,
  openShellTerminal,
  runTerminalLineSettled,
} from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

test('the active file is distinct from its parent, which keeps keyboard control after toggling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const folder = page.getByRole('treeitem', { name: /^src\b/ });
  await folder.click();
  const reveal = folder.getByRole('button', { name: 'Reveal src/main.js in Files' });
  const box = (row: Locator) => row.evaluate((el) => el.getBoundingClientRect().left);
  const fill = (row: Locator) => row.evaluate((el) => getComputedStyle(el).backgroundColor);
  const selected = await fill(reveal);
  expect.soft(selected).not.toBe('rgba(0, 0, 0, 0)');
  expect.soft(await fill(folder)).not.toBe(selected);
  const glyph = await box(reveal.locator('.rf-file-glyph'));
  await folder.locator('.rf-row__name').click();
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  const child = page.getByRole('treeitem', { name: /^main\.js/ });
  expect.soft(await box(child.locator('.rf-file-glyph'))).toBeCloseTo(glyph, 0);
  expect.soft(await fill(child)).not.toBe(selected);
  expect.soft(await fill(child)).not.toBe('rgba(0, 0, 0, 0)');
  await expect(folder).toBeFocused({ timeout: 1500 });
  await page.keyboard.press('Enter');
  await expect(reveal).toBeVisible();
  await expect(folder).toBeFocused();
  await reveal.press('Enter');
  await expect(child).toBeFocused();
});

test('search exposes its keyboard shortcut on a laptop with room beside the name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  const search = page.locator('[data-action=open-palette]');
  await expect(search.locator('.rf-kbd')).toBeVisible({ timeout: 1200 });
  await expect(search).toContainText(/Ctrl K|⌘ K/);
});

test('the Projects search marks what Enter will open and separates it from saved state', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const picker = page.getByTestId('launcher');
  await picker.getByRole('button', { name: /^Projects/ }).click();
  await expect(picker.getByRole('searchbox')).toBeFocused();
  const scratch = picker.locator('.rf-scratch');
  await expect.soft(scratch).toContainText('another starter', { timeout: 700 });
  const marked = await scratch.evaluate((row) => getComputedStyle(row).backgroundColor);
  const mark = () => scratch.evaluate((row) => getComputedStyle(row).boxShadow);
  expect.soft(await mark()).toContain('rgb(199, 240, 90)');
  await picker.getByRole('button', { name: 'Save as project' }).focus();
  expect(await mark()).not.toContain('rgb(199, 240, 90)');
  expect
    .soft(await scratch.evaluate((row) => getComputedStyle(row).backgroundColor))
    .toEqual(marked);
});

test('all four files stay reachable with normal type when entering and leaving Split at 720px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  const lines = editor.locator('.view-lines').first();
  await expect(lines).toBeVisible({ timeout: 60000 });
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeAttached({
    timeout: 60000,
  });
  expect(await page.evaluate(async () => (await document.fonts.ready).status)).toBe('loaded');
  await expect.soft(lines).toHaveCSS('font-size', '14px', { timeout: 1500 });
  const strip = page.getByRole('tablist', { name: 'Open editors' });
  const tabs = strip.getByRole('tab');
  const within = () =>
    tabs.evaluateAll((elements) =>
      elements.every((tab) => {
        const text = tab.querySelector('.rf-tab__label');
        const row = tab.getBoundingClientRect();
        const region = tab.parentElement!.getBoundingClientRect();
        return (
          text &&
          text.scrollWidth <= text.clientWidth + 1 &&
          row.top >= region.top &&
          row.bottom <= region.bottom + 1
        );
      }),
    );
  await expect(tabs).toHaveCount(4);
  await expect.poll(within, { timeout: 1500 }).toBe(true);
  for (const tab of await tabs.all()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect.poll(within).toBe(true);
  }
  const picker = page.getByRole('combobox', { name: 'Switch editor' });
  await expect(picker).toBeHidden();
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  await expect(lines).toHaveCSS('font-size', '14px');
  await expect.soft(picker).toBeHidden({ timeout: 1500 });
  await expect.configure({ soft: true }).poll(within, { timeout: 1500 }).toBe(true);
  await page.mouse.move(0, 0);
  const first = tabs.first();
  const close = first.getByRole('button', { name: 'Close main.js' });
  const before = await first.boundingBox();
  for (const button of await tabs.locator('.rf-tab__close').all()) {
    const box = (await button.boundingBox())!;
    expect.soft(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
    // A fine pointer reveals the close target as soon as it enters the tab.
    await button.locator('..').hover();
    await expect.soft(button).toHaveCSS('opacity', '1', { timeout: 600 });
    await button.click({ trial: true });
  }
  await first.hover();
  await expect(close).toHaveCSS('opacity', '1');
  await page.mouse.move(0, 0);
  await close.focus();
  await expect(close).toHaveCSS('opacity', '1');
  expect(await first.boundingBox()).toEqual(before);
  for (const name of ['workspace.css', 'project.json', 'project-summary.js', 'main.js']) {
    const selected = tabs.filter({ hasText: name });
    await expect(selected).toBeInViewport({ ratio: 0.99 });
    await selected.click();
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    await expect(selected.locator('.rf-tab__label')).toHaveText(name);
  }
  for (const tab of await tabs.all()) {
    await expect.soft(tab).toBeInViewport({ ratio: 0.99, timeout: 1200 });
    const label = tab.locator('.rf-tab__label');
    const title = (await label.boundingBox())!;
    expect.soft(title.x - (await tab.boundingBox())!.x).toBeGreaterThanOrEqual(6);
    await expectFileTabClearance(tab);
    expect.soft(await label.innerText()).toMatch(/\.(js|css|json)$/);
    expect.soft(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await expect(page.getByTestId('preview')).toBeInViewport();
  await expect(page.getByTestId('terminal')).toBeInViewport();
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  await expect.poll(within).toBe(true);
  await expect(picker).toBeHidden();
});

test('opening a file does not preselect all textual matches before the first cursor move', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  const input = editor.locator('textarea.inputarea').first();
  await page.getByRole('treeitem', { name: /README\.md/ }).click();
  const readme = page.getByRole('tab', { name: /README\.md/ });
  await expect(readme).toHaveAttribute('aria-selected', 'true');
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('Sample text\nSample text\n');
  await page.keyboard.press('Control+Home');
  const matches = editor.locator('.wordHighlightText');
  await expect(matches.first()).toBeVisible();
  await page.getByRole('tab', { name: /^main\.js/ }).click();
  await readme.click();
  await input.focus();
  await expect(matches.first()).toBeAttached();
  await expect(matches.first()).toBeHidden({ timeout: 1200 });
  await page.keyboard.press('ArrowRight');
  await expect(matches.first()).toBeVisible();
});

test('search shows literal matches in the launcher and the command palette', async ({ page }) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const launcher = page.getByTestId('launcher');
  const search = launcher.getByRole('searchbox');
  await search.fill('  eXpReSs  ');
  const item = launcher.locator('[data-preset=express-sqlite]');
  await expect(item).toBeVisible();
  await expect.soft(item.locator('mark')).toHaveText(['Express', 'Express'], { timeout: 1200 });
  await search.fill('+ SQLite');
  await expect.soft(item.locator('mark')).toHaveText('+ SQLite', { timeout: 1200 });
  await search.fill('');
  await expect(item.locator('mark')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  const palette = page.getByTestId('command-palette');
  const cmd = palette.getByRole('textbox');
  await cmd.fill('ExPrEsS');
  await expect.soft(palette.locator('mark')).toHaveText(['Express', 'Express'], { timeout: 1200 });
  await cmd.fill('main.js');
  const file = palette.getByRole('button', { name: /main\.js/ }).first();
  await expect.soft(file.locator('mark')).toHaveText(['main.js', 'main.js'], { timeout: 1200 });
  await cmd.fill('[');
  await expect(palette.locator('mark')).toHaveCount(0);
});

test('a clicked folder has a focus outline distinct from the current file', async ({ page }) => {
  await bootProjectFiles(page);
  const src = page.getByRole('treeitem', { name: /^src\b/ });
  await src.click();
  await src.locator('.rf-row__name').click();
  await expect(src).toBeFocused();
  await expect(src).toHaveCSS('outline-style', 'solid', { timeout: 1200 });
  await expect(page.getByRole('treeitem', { name: /^main\.js/ })).toHaveCSS(
    'outline-style',
    'none',
  );
});

test('a laptop header uses spare width to explain the search scope', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  const search = page.locator('[data-action=open-palette]');
  expect(await search.innerText()).toMatch(/Search .*projects.*files/);
  await expect(search).toHaveAccessibleName(/commands, projects, files and starters/);
  expect(await search.innerText()).toMatch(/Ctrl K|⌘ K/);
  const name = page.locator('.rf-chip__name');
  expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('the compact editor leaves a full row for the tabs and indents wrapped imports', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const lines = page.getByTestId('editor').locator('.view-line');
  await expect(lines.first()).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId('preview')).toBeHidden();
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  await expect(tabs).toHaveCount(4);
  await expect
    .configure({ soft: true })
    .poll(
      () =>
        tabs.evaluateAll(
          (rows) => new Set(rows.map((row) => row.getBoundingClientRect().top)).size,
        ),
      { timeout: 1500 },
    )
    .toBe(1);
  const path = lines.filter({ hasText: './project-summary.js' });
  await expect
    .soft(path)
    .toHaveText("import { describeProject, formatFileList } from './project-summary.js';", {
      timeout: 1500,
    });
  // Exercise continuation indent with an import longer than the full window.
  await lines.first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText(
    "import { describeProject as describeSecondProject, formatFileList as formatSecondFileList } from './project-summary.js';\n",
  );
  await expect(path).toHaveCount(2);
  // Monaco reuses nodes. The topmost import need not be the first DOM child.
  const continuation = path.filter({ hasText: 'formatSecondFileList' });
  await expect(continuation).toHaveText(
    /^\s+formatSecondFileList\s+}\s+from\s+'\.\/project-summary\.js';$/,
  );
  const first = (await lines.filter({ hasText: 'describeSecondProject' }).boundingBox())!;
  const second = (await continuation.boundingBox())!;
  expect(second.y).toBeCloseTo(first.y + first.height, 0);
});

test('the narrow tab list stays with the files and leaves each preview tool reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const preview = page.getByTestId('preview');
  await expect(preview.locator('[data-phase=live]')).toBeVisible({ timeout: 60_000 });
  const list = page.getByRole('tablist', { name: 'Open editors' });
  const switcher = page.getByRole('combobox', { name: 'Switch editor' });
  const code = page.getByTestId('editor').locator('.view-lines').first();
  await expect(code).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect.soft(code).toHaveCSS('font-family', /^"JetBrains Mono"/, { timeout: 1500 });
  await expect.soft(code).toHaveCSS('letter-spacing', '-0.25px', { timeout: 1500 });
  const editor = page.getByTestId('editor');
  const terminal = page.getByTestId('terminal-panel');
  const frame = await preview.locator('iframe').elementHandle();
  for (const file of ['README.md', 'package.json', 'index.html', 'package-lock.json']) {
    await page.getByRole('button', { name: 'Show files panel' }).click();
    await page.getByRole('treeitem', { name: file }).first().click();
    await expect(list.getByRole('tab', { name: file })).toHaveAttribute('aria-selected', 'true');
  }
  await expect(switcher).toBeInViewport();
  await expect(switcher.getByRole('option')).toHaveCount(8);
  for (const name of await list.locator('.rf-tab__label').all()) {
    expect.soft(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  for (const label of ['workspace.css', 'project.json', 'project-summary.js', 'main.js']) {
    await switcher.selectOption({ label });
    const selected = list.getByRole('tab', { name: label, exact: true });
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    await expect(selected).toBeInViewport({ ratio: 0.99 });
  }
  await expect(list.getByRole('tab', { name: /^main\.js/ })).toBeInViewport({ ratio: 0.99 });
  for (const width of [720, 760, 799]) {
    await page.setViewportSize({ width, height: 760 });
    await expect
      .poll(() => terminal.evaluate((node) => node.clientWidth), { timeout: 1500 })
      .toBe(479);
    const source = (await editor.boundingBox())!;
    const output = (await terminal.boundingBox())!;
    const result = (await preview.boundingBox())!;
    expect(source.y + source.height).toBeLessThanOrEqual(output.y);
    expect(result.y).toEqual((await list.boundingBox())!.y);
    expect(result.y + result.height).toBe(output.y + output.height);
    expect(output.x).toBe(source.x);
    expect(output.width).toBe(source.width);
    expect(result.x).toBeGreaterThanOrEqual(source.x + source.width);
    expect(result.width).toBe(width - 480);
    expect(await frame.evaluate((el) => el.clientWidth)).toBe(result.width);
    expect(await frame.evaluate((el) => getComputedStyle(el).zoom)).toBe('1');
    expect(source.width).toBe(479);
    const tabs = (await list.boundingBox())!;
    const picker = (await switcher.boundingBox())!;
    expect.soft(picker.x + picker.width).toBeLessThanOrEqual(source.x + source.width);
    expect.soft((await preview.locator('.rf-preview__chrome').boundingBox())!.x).toBe(result.x);
    expect.soft(picker.y).toBeGreaterThanOrEqual(tabs.y);
    expect.soft(picker.y + picker.height).toBeLessThanOrEqual(tabs.y + tabs.height);
    expect.soft(picker.x).toBeGreaterThanOrEqual(tabs.x + tabs.width);
    const host = preview.locator('.rf-preview__host');
    expect(await host.innerText()).toContain('localhost:5174');
    expect(await host.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    for (const name of ['Reload preview', 'Copy preview URL', 'Open preview in new tab']) {
      await preview.getByRole('button', { name }).click({ trial: true });
    }
  }
  const resize = page.getByRole('separator', { name: /^Resize console/ });
  const initial = (await preview.boundingBox())!;
  const before = (await editor.boundingBox())!;
  const outputHeight = (await terminal.boundingBox())!.height;
  await resize.press('ArrowUp');
  await expect.poll(async () => (await terminal.boundingBox())!.height).toBe(outputHeight + 16);
  // The divider moves in pixels. Monaco shows whole 18px lines.
  expect((await editor.boundingBox())!.height).toBe(before.height - 18);
  expect(await preview.boundingBox()).toEqual(initial);
  await resize.press('Enter');
  await page.getByRole('button', { name: 'Collapse panel' }).click();
  await expect
    .poll(async () => (await editor.boundingBox())!.height)
    .toBeGreaterThan(before.height);
  expect(await preview.boundingBox()).toEqual(initial);
  await page.getByRole('button', { name: 'Expand panel' }).click();
  await expect.poll(() => preview.boundingBox()).toEqual(initial);
  await page.setViewportSize({ width: 800, height: 760 });
  await expect(code).toHaveCSS('letter-spacing', /^(normal|0px)$/);
  await expect
    .poll(async () => (await preview.boundingBox())!.y)
    .toBe((await list.boundingBox())!.y);
  expect(await frame.evaluate((node) => node.isConnected)).toBe(true);
});

test('a single pane keeps the project search directly available beside Stop', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 760 });
  await bootProjectFiles(page);
  const search = page.locator('.rf-cmdbar');
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await expect(search.locator('svg')).toBeInViewport({ ratio: 0.99 });
  if (!(await page.locator('header.rf-header a').count()))
    expect(await search.innerText()).toContain('Search');
  await expect(search).toHaveAttribute('title', /commands, projects, files and starters/);
  await search.click();
  await expect(page.getByTestId('command-palette').getByRole('textbox')).toBeFocused();
});

test('a folded path identifies the open document separately from the folder contents', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const directory = page.getByRole('treeitem', { name: 'src', exact: true });
  await directory.click();
  const current = directory.getByRole('button', { name: 'Reveal src/main.js in Files' });
  const name = directory.locator('.rf-row__name');
  await expect(current).toBeVisible();
  const sidebar = (await page.locator('.rf-sidebar').boundingBox())!;
  const pinned = (await current.boundingBox())!;
  expect.soft(pinned.width).toBe(sidebar.width);
  expect.soft((await current.boundingBox())!.y).toBeLessThan((await name.boundingBox())!.y);
  await expect.soft(current.getByText('Open', { exact: true })).toBeVisible({ timeout: 1200 });
  await name.click();
  await expect(current).toBeHidden();
  await expect(page.getByRole('treeitem', { name: /^main\.js/ })).toBeVisible();
});

test('the palette footer leaves the last visible result uncovered', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByTestId('command-palette');
  const next = palette.getByRole('button', { name: 'More results' });
  await expect(next).toBeVisible();
  const header = (await page.locator('header.rf-header').boundingBox())!;
  await expect
    .configure({ soft: true })
    .poll(async () => (await page.locator('.rf-palette__panel').boundingBox())!.y - header.height, {
      timeout: 1100,
    })
    .toBeGreaterThanOrEqual(8);
  const footer = palette.locator('footer');
  const covered = await footer.evaluate((el) => {
    const overlay = getComputedStyle(el, '::before');
    return overlay.backgroundImage !== 'none' && Number.parseFloat(overlay.top) < 0;
  });
  expect.soft(covered).toBe(false);
  await next.click();
  await expect(palette.locator('.rf-palette__item[data-active=true]')).toBeInViewport();
});

test('archive navigation and paging leave room for the longest palette action', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByTestId('command-palette');
  const input = palette.getByRole('textbox');
  const jump = palette.getByRole('button', { name: 'Import & export' });
  await page.evaluate(() => document.fonts.ready);
  for (let i = 0; i < 36; i++) {
    if (await palette.locator('[data-active=true].rf-starters__card').count()) break;
    await input.press('ArrowDown');
  }
  await expect(palette.locator('[data-active=true].rf-starters__card')).toBeInViewport();
  await expect(palette.locator('footer')).toContainText('Replace with new scratch');
  for (const width of [511, 620, 641, 651, 720, 760, 800, 1280]) {
    await page.setViewportSize({ width, height: 730 });
    const edge = await palette.locator('footer>span:visible').last().boundingBox();
    await expect(jump).toBeInViewport({ ratio: 0.99 });
    expect.soft((await jump.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    expect
      .soft((await jump.boundingBox())!.x - (edge!.x + edge!.width), String(width))
      .toBeGreaterThanOrEqual(8);
  }
  await jump.press('Enter');
  await expect(palette.locator('[data-active=true]')).toHaveText('Export archive');
  await expect(palette.locator('.rf-starters__card')).toHaveCount(0);
  await expect(input).toBeFocused();
});

test('terminal keyboard focus clears tab captions, icons and the pane focus line', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  const project = page.getByRole('tab', { name: 'Project', exact: true });
  const problems = page.getByTestId('problems-tab');
  await problems.focus();
  await page.keyboard.press('Tab');
  await expect(project).toBeFocused();
  await page.keyboard.press('Control+k');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('textbox').fill('export');
  const download = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  await download;
  await expect(project).toBeFocused();
  for (const width of [1440, 1280, 1024, 800, 720, 620]) {
    await page.setViewportSize({ width, height: 760 });
    const session = project.locator('..');
    for (const tab of [project, problems]) {
      await tab.focus();
      const ring = tab === project ? session : tab;
      if (tab === project)
        await expect.soft(tab).toHaveCSS('outline-style', 'none', { timeout: 400 });
      const margins = await ring.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const bounds = Array.from(
          el.querySelectorAll('svg path,.rf-terminal-tab__label,.rf-terminal-status'),
        )
          .map((node) => node.getBoundingClientRect())
          .filter((b) => b.width);
        return [
          Math.min(...bounds.map((b) => b.left)) - box.left,
          box.right - Math.max(...bounds.map((b) => b.right)),
          Math.min(...bounds.map((b) => b.top)) - box.top,
          box.bottom - Math.max(...bounds.map((b) => b.bottom)),
        ];
      });
      await expect.soft(ring).toHaveCSS('outline-style', 'solid', { timeout: 400 });
      await expect.soft(ring).toHaveCSS('outline-width', '2px', { timeout: 400 });
      await expect.soft(ring).toHaveCSS('outline-color', 'rgb(164, 182, 210)', { timeout: 400 });
      expect.soft(Math.min(...margins), String(width)).toBeGreaterThanOrEqual(4);
      await expect
        .soft(page.locator('.rf-console__head'))
        .toHaveCSS('border-bottom-color', 'rgb(52, 57, 68)', { timeout: 400 });
    }
    await project.focus();
    await page.keyboard.press('Tab');
    const close = session.getByRole('button', { name: /^Close/ });
    await expect(close).toBeFocused();
    await expect(close).toHaveCSS('outline-width', '2px');
    await expect(session).toHaveCSS('outline-style', 'none');
  }
});

test('moving through editor tabs leaves every click target in place', async ({ page }) => {
  await bootProjectFiles(page);
  await expect(page.getByTestId('editor').locator('.view-line').first()).toBeVisible({
    timeout: 60_000,
  });
  await page.evaluate(() => document.fonts.ready);
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  const widths = () =>
    tabs.evaluateAll((rows) =>
      rows.map((row) => {
        const box = row.getBoundingClientRect();
        return [box.left, box.right];
      }),
    );
  for (const width of [1440, 1280, 1024, 800, 720, 620]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(tabs.last()).toBeInViewport({ ratio: 0.99 });
    const before = await widths();
    for (const tab of await tabs.all()) {
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      expect.soft(await widths(), String(width)).toEqual(before);
    }
  }
});

test('a collapsed path stays above the whole tree when another folder sorts first', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPresetForLane(page, 'cli-report');
  const first = page.getByRole('treeitem', { name: /^data\b/ });
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('treeitem', { name: /^cli\.js/ })).toHaveAttribute(
    'data-active',
    'true',
    { timeout: 3000 },
  );
  await page.getByRole('treeitem', { name: 'src', exact: true }).click();
  const active = page.getByRole('button', { name: 'Reveal src/cli.js in Files' });
  await expect(active).toBeVisible();
  const bottom = async () => {
    const box = (await active.boundingBox())!;
    return box.y + box.height;
  };
  expect.soft(await bottom()).toBeLessThanOrEqual((await first.boundingBox())!.y);
  await first.locator('.rf-row__name').click();
  expect.soft(await bottom()).toBeLessThanOrEqual((await first.boundingBox())!.y);
  await active.click();
  await expect(page.getByRole('treeitem', { name: /^cli\.js/ })).toBeFocused();
});

test('the starter list ends between rows on a compact laptop', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await page.goto('/');
  const choices = page.getByTestId('gallery');
  await expect(choices.locator('[data-preset=socket-lab]')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  const clipped = await choices.evaluate((el) => {
    const edge = el.closest('.rf-launcher__content')!.getBoundingClientRect().bottom;
    return Array.from(
      el.querySelectorAll('.rf-starters__label,.rf-starters__blurb,.rf-starters__tile'),
    )
      .filter((item) => {
        const r = item.getBoundingClientRect();
        return r.top < edge && r.bottom > edge;
      })
      .map((item) => item.textContent);
  });
  expect(clipped).toEqual([]);
});

test('the desktop launcher keeps the following starter icon clear of the footer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const gallery = page.getByTestId('gallery');
  const socket = gallery.locator('[data-preset=socket-lab] .rf-starters__tile');
  await expect(socket).toBeAttached({ timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  const bottom = (await page.locator('.rf-launcher__footer').boundingBox())!.y;
  expect((await socket.boundingBox())!.y).toBeGreaterThanOrEqual(bottom);
  await page.getByRole('button', { name: 'More starters', exact: true }).click();
  await expect(socket).toBeInViewport({ ratio: 0.99 });
});

test('narrow Split keeps one readable session and restores adjacent tabs when the panel grows', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeAttached({
    timeout: 60000,
  });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const tabs = page.getByRole('tablist', { name: 'Console tabs' });
  const sessions = tabs.getByRole('tab');
  const add = page.getByRole('button', { name: 'New terminal' });
  await add.click();
  await expect(sessions).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  await expect(picker).toBeInViewport({ ratio: 0.99, timeout: 1200 });
  await expect(picker.getByRole('option')).toHaveCount(2);
  await expect(sessions.first()).not.toBeInViewport();
  for (const session of await sessions.all()) {
    await picker.selectOption({ label: (await session.getAttribute('aria-label'))! });
    await expect.soft(session).toBeInViewport({ ratio: 0.99, timeout: 800 });
    const text = session.locator('.rf-terminal-tab__label');
    expect.soft(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect
      .soft(session.locator('..').getByRole('button', { name: /^Close / }))
      .toBeInViewport({ ratio: 0.99, timeout: 800 });
  }
  const shell = sessions.last();
  await expect(shell).toHaveAttribute('aria-selected', 'true');
  await expect(shell).toHaveText(/1$/);
  await page.getByRole('button', { name: 'Maximize terminal' }).click();
  await expect(picker).toBeHidden();
  await sessions.first().click();
  await expect(sessions.first()).toHaveAttribute('aria-selected', 'true');
  await shell.click();
  await page.getByRole('button', { name: 'Restore terminal layout' }).click();
  for (const width of [800, 896, 897, 941, 948, 990, 1024, 1039, 1040, 1280, 1680, 720]) {
    await page.setViewportSize({ width, height: 760 });
    // The resize event updates the pane widths before the next paint.
    const room = await page
      .getByTestId('terminal-panel')
      .evaluate(
        (panel) =>
          new Promise<number>((resolve) => requestAnimationFrame(() => resolve(panel.clientWidth))),
      );
    if (width === 948) expect(room).toBe(576);
    if (width === 990) expect(room).toBe(600);
    if (room >= 600) {
      await expect.soft(sessions.first()).toBeInViewport({ ratio: 0.99, timeout: 800 });
      await expect.soft(picker).toBeHidden({ timeout: 800 });
    } else {
      await expect.soft(picker).toBeInViewport({ ratio: 0.99, timeout: 800 });
      await expect.soft(sessions.first()).not.toBeInViewport({ timeout: 800 });
    }
    await expect.soft(shell).toBeInViewport({ ratio: 0.99, timeout: 800 });
    const last = (await shell.locator('..').boundingBox())!;
    const create = (await add.boundingBox())!;
    expect.soft(create.x - last.x - last.width, String(width)).toBeGreaterThanOrEqual(0);
  }
  await add.click();
  await expect(sessions).toHaveCount(3);
  const current = tabs.locator('[data-active=true]');
  await expect(current).toContainText(/2$/);
  const close = current.getByRole('button', { name: /^Close / });
  await expect.soft(close).toBeInViewport({ ratio: 0.99, timeout: 800 });
  await close.click();
  await expect(sessions).toHaveCount(2);
  await expect(shell).toHaveAttribute('aria-selected', 'true');
});

test('Tab stays with the selected shell and arrow keys reveal each session', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  const tabs = page.getByRole('tablist', { name: 'Console tabs' }).getByRole('tab');
  for (let count = 1; count <= 4; count++) await add.click();
  await picker.selectOption({ index: 3 });
  for (const width of [720, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.getByTestId('problems-tab').press('Tab');
    const selected = tabs.nth(3);
    await expect(selected).toBeFocused({ timeout: 1000 });
    for (const [key, index] of [
      ['End', 4],
      ['ArrowRight', 0],
      ['ArrowLeft', 4],
      ['Home', 0],
      ['ArrowLeft', 4],
      ['ArrowLeft', 3],
    ] as const) {
      await page.keyboard.press(key);
      await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true', { timeout: 800 });
      await expect(tabs.nth(index)).toBeFocused();
      await expect(tabs.nth(index)).toBeInViewport({ ratio: 0.99 });
    }
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Close Terminal 3', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(picker).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(add).toBeFocused();
    await expect(selected).toBeInViewport({ ratio: 0.99 });
  }
});

test('the terminal picker reaches hidden shells without scrolling the active one out of view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const sessions = page.getByRole('tablist', { name: 'Console tabs' }).getByRole('tab');
  const add = page.getByRole('button', { name: 'New terminal' });
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  await add.click();
  await expect(picker).toBeInViewport({ ratio: 0.99, timeout: 1200 });
  await expect(picker.getByRole('option').first()).toHaveAttribute('title', 'Running');
  for (let i = 0; i < 3; i++) await add.click();
  await expect(picker).toBeInViewport({ timeout: 1200 });
  await expect(picker.getByRole('option')).toHaveCount(5);
  await expect(picker.locator('..')).toHaveAttribute('title', 'All 5 terminals');
  const count = picker.locator('..').getByText('5', { exact: true });
  const ids = await sessions.evaluateAll((items) => items.map((el) => el.dataset.sessionId!));
  for (const width of [720, 390, 320, 800]) {
    await page.setViewportSize({ width, height: 760 });
    await expect.soft(count).toBeInViewport({ ratio: 0.99, timeout: 500 });
    for (const i of [0, 2, 4]) {
      await picker.selectOption(ids[i]!);
      const tab = sessions.nth(i);
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(tab.locator('..')).toBeInViewport({ ratio: 0.99 });
      const name = tab.locator('.rf-terminal-tab__label');
      expect
        .soft(await name.evaluate((el) => el.scrollWidth - el.clientWidth), String(width))
        .toBe(0);
    }
    await expect(page.getByTestId('problems-tab')).toHaveAccessibleName('Problems');
  }
  await page.setViewportSize({ width: 1760, height: 880 });
  await page.getByRole('button', { name: 'Maximize terminal' }).click();
  await expect(picker).toBeHidden();
  for (const tab of await sessions.all()) await expect(tab).toBeInViewport({ ratio: 0.99 });
});

test('compact tabs retain file types and space on either side of the filename', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await expect(page.getByTestId('editor').locator('.view-line').first()).toBeVisible({
    timeout: 60_000,
  });
  await page.evaluate(() => document.fonts.ready);
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  for (const width of [1280, 1024, 800, 620]) {
    await page.setViewportSize({ width, height: 768 });
    await expect(tabs.last()).toBeInViewport({ ratio: 0.99 });
    await tabs.first().focus();
    await page.evaluate(() => document.fonts.ready);
    // A glyph can overhang its advance even when scrollWidth equals clientWidth.
    const strip = page.getByRole('tablist', { name: 'Open editors' });
    await expectWholeTabLabels(strip, width);
    for (const tab of await tabs.all()) {
      const name = tab.locator('.rf-tab__label');
      const extension = tab.locator('.rf-tab__extension');
      await expect(extension).toBeVisible({ timeout: 500 });
      expect
        .soft(await extension.innerText())
        .toBe((await name.innerText()).slice((await name.innerText()).lastIndexOf('.')));
      expect
        .soft(await extension.evaluate((n) => getComputedStyle(n).color))
        .not.toBe(await name.evaluate((n) => getComputedStyle(n).color));
      expect
        .soft((await name.boundingBox())!.x - (await tab.boundingBox())!.x, String(width))
        .toBeGreaterThanOrEqual(6);
      await tab.hover();
      await expect(tab.locator('button')).toHaveCSS('opacity', '1');
      await expectFileTabClearance(tab);
    }
  }
});

test('an editor at the top of its file ends on a complete line after a resize', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  const lines = editor.locator('.view-line');
  await expect(lines.first()).toBeVisible({ timeout: 60000 });
  await lines.first().click();
  await page.keyboard.press('Control+a');
  const start = lines.filter({ hasText: 'First source line' });
  const end = lines.filter({ hasText: 'Last source line' });
  await page.keyboard.insertText(
    `// First source line\n${'// resize\n'.repeat(60)}// Last source line`,
  );
  await expect(end).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press('Control+Home');
  await expect(start).toBeInViewport({ ratio: 0.99 });
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1024, 1280, 800, 720]) {
    await page.setViewportSize({ width, height: 768 });
    if (width === 720) {
      await page.getByRole('button', { name: 'Split editor and preview' }).click();
      await page.getByRole('separator', { name: /^Resize console/ }).press('Shift+ArrowUp');
    }
    await expect
      .configure({ soft: true })
      .poll(
        () =>
          editor.evaluate((el) => {
            const bottom = el.getBoundingClientRect().bottom;
            return [...el.querySelectorAll('.view-line')].some((line) => {
              const r = line.getBoundingClientRect();
              return r.top < bottom && r.bottom > bottom;
            });
          }),
        { timeout: 1200, message: String(width) },
      )
      .toBe(false);
  }
  await editor.locator('textarea.inputarea').first().focus();
  await page.keyboard.press('Control+End');
  await expect(end).toBeInViewport({ ratio: 0.99 });
});

test('starting the server reserves the preview action without moving file tabs on publication', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 740 });
  await bootProjectFiles(page);
  const link = page.locator('.rf-process').getByRole('button', { name: 'Open preview in new tab' });
  await expect(link).toBeEnabled({ timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Stop project' }).click();
  await expect(link).toBeHidden();
  const readings = await page.evaluateHandle(() => {
    const samples: { width: number; disabled: boolean }[] = [];
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.rf-livepill[data-state=starting]')) return;
      const tabs = document.querySelector('.rf-tabs')!;
      const action = document.querySelector<HTMLButtonElement>('.rf-process .rf-tab-action');
      samples.push({ width: tabs.clientWidth, disabled: action?.disabled === true });
    });
    observer.observe(document.querySelector('.rf-app')!, {
      attributes: true,
      subtree: true,
      attributeFilter: ['data-state', 'disabled'],
      childList: true,
    });
    return { samples, observer };
  });
  await page.getByRole('button', { name: 'Run again' }).click();
  await expect(link).toBeEnabled({ timeout: 60000 });
  const started = await readings.evaluate(({ samples, observer }) => {
    observer.disconnect();
    return samples;
  });
  const width = await page.locator('.rf-tabs').evaluate((el) => el.clientWidth);
  expect(started.length).toBeGreaterThan(0);
  expect(started.every((s) => s.width === width && s.disabled)).toBe(true);
});

test('a build keeps sizes, paths and the same type under the page and on expand', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeAttached({
    timeout: 60000,
  });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const handle = page.getByRole('separator', { name: /^Resize console/ });
  await handle.press('Shift+ArrowUp');
  await handle.press('Shift+ArrowUp');
  await openShellTerminal(page);
  await page.evaluate(() => document.fonts.ready);
  await runTerminalLineSettled(page, 'vite build', 60000);
  const close = page.getByRole('button', {
    name: 'Close Project and stop its running command',
    exact: true,
  });
  const completedTab = page.getByRole('tab', { name: 'Terminal 1', exact: true });
  const done = completedTab.locator('.rf-terminal-result');
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  await expect(picker).toBeInViewport({ ratio: 0.99, timeout: 1200 });
  await expect(picker.getByRole('option').first()).toHaveAttribute('title', 'Running');
  await expect(picker.getByRole('option').last()).toHaveAttribute('title', 'vite · Exit 0');
  await expect.soft(close).not.toBeInViewport({ timeout: 650 });
  expect
    .soft((await page.locator('.rf-console__head').boundingBox())!.height)
    .toBeLessThanOrEqual(44);
  const tab = (await completedTab.locator('..').boundingBox())!;
  const add = (await page
    .getByRole('button', { name: 'New terminal', exact: true })
    .boundingBox())!;
  expect.soft(add.x - tab.x - tab.width).toBeGreaterThanOrEqual(6);
  const label = (await completedTab.locator('.rf-terminal-tab__label').boundingBox())!;
  const outcome = (await done.boundingBox())!;
  expect.soft(outcome.y + outcome.height / 2).toBeCloseTo(label.y + label.height / 2, 0);
  expect.soft(outcome.x - label.x - label.width).toBeGreaterThanOrEqual(6);
  expect.soft(tab.y + tab.height - outcome.y - outcome.height).toBeGreaterThanOrEqual(7);
  const project = (await close.locator('..').boundingBox())!;
  // The slot stays fixed. Only sessions with a result need space for its text.
  expect.soft(project.x).toBe(tab.x);
  expect.soft(project.width).toBeLessThanOrEqual(118);
  expect.soft(tab.width).toBeGreaterThanOrEqual(156);
  const switcher = (await picker.boundingBox())!;
  expect.soft(switcher.x - tab.x - tab.width).toBeGreaterThanOrEqual(8);
  expect.soft(await done.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect.soft(done).toHaveCSS('font-size', '12.5px', { timeout: 700 });
  await expect.soft(done).toHaveText('Exit 0', { useInnerText: true, timeout: 800 });
  await expect.soft(done).toBeInViewport({ ratio: 0.99, timeout: 800 });
  const help = page.locator('.rf-terminal-slot[data-active=true] [data-testid=terminal-mode-hint]');
  await help.locator('summary').click();
  const visibleAction = await page
    .getByRole('button', { name: 'New terminal', exact: true })
    .innerText();
  expect.soft(visibleAction).toBe('New');
  await expect.soft(help).toContainText(`Choose ${visibleAction} to open another shell`, {
    useInnerText: true,
    timeout: 800,
  });
  await page.keyboard.press('Escape');
  await expect.soft(completedTab).toBeInViewport({ ratio: 0.99 });
  expect
    .soft((await done.boundingBox({ timeout: 900 }))?.x)
    .toBeGreaterThanOrEqual((await completedTab.boundingBox())!.x);
  const rows = page.getByTestId('terminal').locator('.xterm-rows > div');
  await expect.soft(rows.first()).toHaveCSS('letter-spacing', /^(normal|0px)$/, { timeout: 1000 });
  await expect.soft(rows.first()).toHaveCSS('font-size', '13px', { timeout: 1000 });
  await expect.soft(rows.first()).toHaveCSS('font-family', /^"JetBrains Mono"/, { timeout: 1000 });
  const head = (await page.locator('.rf-console__head').boundingBox())!;
  expect
    .soft((await rows.first().boundingBox())!.y - head.y - head.height)
    .toBeGreaterThanOrEqual(6);
  const markWidth = await rows.first().evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    const style = getComputedStyle(el);
    ctx.font = `${style.fontSize} ${style.fontFamily}`;
    return ctx.measureText('✓').width / ctx.measureText('0').width;
  });
  expect.soft(markWidth).toBeLessThanOrEqual(1);
  const complete = async () =>
    (await rows.allTextContents()).filter((row) => /^dist\/.*gzip:\s*\d+\.\d+ kB\s*$/.test(row))
      .length;
  await expect.configure({ soft: true }).poll(complete, { timeout: 2000 }).toBe(3);
  await expect
    .soft(rows.filter({ hasText: 'building client environment' }))
    .toContainText('production...', { timeout: 1200 });
  await page.getByRole('button', { name: 'Maximize terminal' }).click();
  await expect(close.locator('svg')).toBeInViewport({ ratio: 0.99 });
  await expect(picker).toBeHidden();
  expect.soft((await close.locator('..').boundingBox())!.width).toBe(project.width);
  expect
    .soft((await close.boundingBox())!.y)
    .toBeLessThan(
      (await completedTab.boundingBox())!.y + (await completedTab.boundingBox())!.height,
    );
  await expect.poll(complete).toBe(3);
  await expect(rows.first()).toHaveCSS('font-size', '13px');
  await expect(rows.first()).toHaveCSS('font-family', /^"JetBrains Mono"/);
  await runTerminalLineSettled(page, 'echo still-working');
  await expect(rows.filter({ hasText: /^still-working\s*$/ })).toBeInViewport();
  await page.getByRole('button', { name: 'Restore terminal layout' }).click();
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  await runTerminalLineSettled(page, 'node -e "process.exit(7)"', 15000);
  await expect(done).toBeInViewport({ ratio: 0.99 });
  await expect.soft(done).toHaveText('Exit 7', { useInnerText: true, timeout: 1200 });
  await expect(done).toHaveAttribute('data-ok', 'false');
  await picker.selectOption({ label: 'Project' });
  await expect(close).toBeInViewport({ ratio: 0.99 });
  expect.soft(await picker.boundingBox()).toEqual(switcher);
  expect.soft((await close.locator('..').boundingBox())!.width).toBe(project.width);
  await expect(completedTab).toHaveAttribute('aria-selected', 'false');
  await expect(picker.getByRole('option').last()).toHaveAttribute('title', 'node · Exit 7');
  await page.getByRole('button', { name: 'Maximize terminal' }).click();
  await expect(done).toHaveText('Exit 7', { useInnerText: true });
  await expect(done).toBeInViewport({ ratio: 0.99 });
});

test('project actions and the tablet view switch frame the content', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// edited\n');
  const save = page.getByRole('button', { name: 'Save scratch project' });
  await expect(save).toBeVisible();
  for (const width of [620, 720, 800]) {
    await page.setViewportSize({ width, height: 760 });
    const view = (await page.getByRole('group', { name: 'Workspace view' }).boundingBox())!;
    const action = (await save.boundingBox())!;
    const work = (await page.locator('.rf-shell').boundingBox())!;
    expect.soft(action.y + action.height).toBeLessThanOrEqual(work.y);
    expect.soft(view.y).toBeGreaterThanOrEqual(work.y + work.height);
    const live = (await page.locator('.rf-livepill').boundingBox())!;
    expect.soft(live.x - action.x - action.width).toBeGreaterThanOrEqual(12);
  }
});

test('the compact preview link and laptop layout leave space for the editor tabs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await bootProjectFiles(page);
  const tabs = page.getByRole('tablist', { name: 'Open editors' });
  const link = page.locator('.rf-process').getByRole('button', { name: 'Open preview in new tab' });
  await expect(link).toBeEnabled({ timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  const last = tabs.getByRole('tab').last();
  await expect(last).toBeInViewport({ ratio: 0.99 });
  const tab = (await last.boundingBox())!;
  const button = (await link.boundingBox())!;
  await expect.soft(link).toHaveCSS('font-size', '12.5px', { timeout: 1000 });
  expect.soft(620 - button.x - button.width).toBeGreaterThanOrEqual(10);
  const bar = (await page.locator('.rf-tabsbar').boundingBox())!;
  expect.soft(bar.x + bar.width - tab.x - tab.width).toBeGreaterThanOrEqual(8);
  expect.soft(button.y).toBeGreaterThanOrEqual(6);
  expect.soft(bar.y - button.y - button.height).toBeGreaterThanOrEqual(6);
  expect.soft((await tabs.boundingBox())!.width).toBe(bar.width);
  for (const label of await tabs.locator('.rf-tab__label').all()) {
    await expect.soft(label).toBeInViewport({ ratio: 0.99 });
    expect.soft(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  for (const width of [650, 941, 1024, 1280]) {
    await page.setViewportSize({ width, height: 768 });
    await expect.soft(tabs).toBeInViewport({ ratio: 0.99 });
    await expect
      .configure({ soft: true })
      .poll(() => tabs.evaluate((el) => el.clientWidth), { timeout: 1000, message: String(width) })
      .toBeGreaterThanOrEqual(500);
    await expect.soft(last).toBeInViewport({ ratio: 0.99, timeout: 1000 });
  }
});

test('Stop during startup cancels the project without reporting a failed start', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const live = page.locator('.rf-preview__status[data-phase=live]');
  await expect(live).toBeAttached({ timeout: 60000 });
  await page.getByRole('button', { name: 'Stop project process' }).click();
  const run = page.getByRole('button', { name: 'Run again', exact: true });
  await expect(run).toBeEnabled();
  // Take the first starting frame, even if the server is ready by the next paint.
  const stopped = await run.evaluate(
    (button) =>
      new Promise<boolean>((resolve) => {
        const observer = new MutationObserver(() => {
          if (!document.querySelector('.rf-livepill[data-state="starting"]')) return;
          observer.disconnect();
          const stop = document.querySelector<HTMLButtonElement>('.rf-header .rf-stop');
          stop?.click();
          resolve(!!stop && !stop.disabled);
        });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true });
        (button as HTMLButtonElement).click();
      }),
  );
  expect(stopped).toBe(true);
  await expect(run).toBeEnabled({ timeout: 30000 });
  await expect(page.locator('.rf-toast[data-tone=error]')).toHaveCount(0, { timeout: 500 });
  await run.click();
  await expect(live).toBeAttached({ timeout: 60000 });
  await expect(page.getByRole('tab', { name: 'Project', exact: true })).toHaveCount(1);
});

test('resizing during a project stop leaves the terminal ready for another run', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const live = page.locator('.rf-preview__status[data-phase=live]');
  await expect(live).toBeVisible({ timeout: 60000 });
  const stop = page.getByRole('button', { name: 'Stop project process', exact: true });
  // The preview disappearing can resize the terminal while SIGTERM is in flight.
  await stop.evaluate((button) => (button as HTMLButtonElement).click());
  await page.setViewportSize({ width: 1130, height: 722 });
  await page.getByRole('button', { name: 'Run again', exact: true }).click();
  await expect(live).toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('tab', { name: 'Project', exact: true })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('live export includes the latest edit and leaves the same preview and project running', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const heading = page
    .frameLocator('[data-testid=preview] iframe')
    .getByRole('heading', { name: 'Workspace anatomy' });
  await expect(heading).toBeVisible({ timeout: 60_000 });
  const terminal = page.getByRole('tab', { name: 'Project', exact: true });
  const session = await terminal.elementHandle();
  const panel = page.locator('.rf-terminal-tab[data-running=true]');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const live = page.locator('.rf-livepill');
  const archive = page.locator('footer').getByRole('button', { name: 'Export', exact: true });
  const file = async () => {
    const event = page.waitForEvent('download', { timeout: 8000 });
    await archive.press('Enter');
    const result = await event;
    await expect(page.locator('.rf-toast[data-tone=success]')).toHaveText(
      `Archive ready · ${result.suggestedFilename()}`,
      { timeout: 800 },
    );
    expect(result.suggestedFilename()).toMatch(/\.rifty\.json$/);
    const data = JSON.parse(await readFile(await result.path(), 'utf8')) as {
      files: { path: string; content: string }[];
    };
    expect(data.files.some((entry) => entry.path === '.git/HEAD')).toBe(true);
    expect(data.files.some((entry) => entry.path.startsWith('node_modules/'))).toBe(false);
    const main = data.files.find((entry) => entry.path === 'src/main.js');
    return Buffer.from(main!.content, 'base64').toString('utf8');
  };
  const document = await heading.elementHandle();
  const before = await file();
  expect(await document.evaluate((el) => el.isConnected)).toBe(true);
  await expect(archive).toBeFocused();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// live export\n');
  const after = await file();
  expect(after).toBe(`// live export\n${before}`);
  await expect(live).toHaveAttribute('data-state', 'running');
  await expect(heading).toBeVisible({ timeout: 30_000 });
  expect(await session.evaluate((el) => el.isConnected)).toBe(true);
  await expect(panel.getByRole('tab', { name: 'Project' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const palette = page.getByTestId('command-palette');
  await expect(
    palette.getByRole('button', { name: 'Import workspace archive', exact: true }),
  ).toBeDisabled();
  expect(errors).toEqual([]);
});

test('export and storage are keyboard accessible while running and after stop', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const footer = page.locator('.rf-statusbar');
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  const archive = footer.getByRole('button', { name: 'Export', exact: true });
  const badge = footer.locator('[data-storage-badge]');
  await expect(archive).toHaveAttribute('title', /Download/, { timeout: 1000 });
  await expect(badge).toContainText(/persistent|may be cleared|unknown/i);
  await expect.soft(badge).toHaveAccessibleDescription(/import/i, { timeout: 500 });
  await footer.getByRole('button', { name: /Toggle terminal/ }).focus();
  const viewButtons = footer.getByRole('group', { name: 'Workspace view' }).getByRole('button');
  await expect(viewButtons).toHaveCount(3, { timeout: 1000 });
  for (const item of [...(await viewButtons.all()), archive]) {
    await page.keyboard.press('Tab');
    await expect(item).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect.soft(badge).toBeFocused({ timeout: 500 });
  await badge.press('Enter');
  await page.keyboard.press('Tab');
  const menuExport = footer.getByRole('button', { name: 'Export archive', exact: true });
  await expect(menuExport).toBeFocused();
  await expect(menuExport).toBeEnabled();
  await expect(archive).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(footer.getByText('Browser capabilities', { exact: true })).toBeFocused();
  await expect(footer.getByRole('button', { name: 'Import archive' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(badge).toBeFocused();
  await expect(page.locator('.rf-livepill')).toContainText('LIVE');
  await page.getByRole('button', { name: 'Stop project' }).click();
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'stopped', {
    timeout: 30000,
  });
  await expect(archive).toBeEnabled({ timeout: 30000 });
  await expect(archive).toHaveAttribute('title', /Download/);
  await badge.press('Shift+Tab');
  await expect(archive).toBeFocused();
  const download = page.waitForEvent('download');
  await archive.press('Enter');
  expect((await download).suggestedFilename()).toMatch(/\.rifty\.json$/);
});

test('the global reset stays with its warning and outside the active project menu', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const launcher = page.getByTestId('launcher');
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await launcher.getByRole('button', { name: 'Save as project' }).click();
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const settings = launcher.getByText('Manage browser data', { exact: true });
  const reset = launcher.getByRole('button', { name: 'Reset sandbox', exact: true });
  await expect(page.getByRole('dialog', { name: 'Save as project' })).toBeHidden({
    timeout: 60000,
  });
  await expect.soft(reset).toBeHidden({ timeout: 700 });
  await expect(settings).toBeVisible({ timeout: 1200 });
  await settings.press('Tab');
  await expect(launcher.getByRole('searchbox')).toBeFocused();
  await settings.press('Enter');
  await expect(reset).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press('Tab');
  await expect(reset).toBeFocused();
  await reset.press('Enter');
  const dialog = page.locator('.rf-dialog[role="dialog"]');
  await expect(dialog).toContainText('Reset browser sandbox?');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(reset).toBeFocused();
  await settings.press('Space');
  await expect(reset).toBeHidden();
  await settings.press('Space');
  await launcher
    .getByRole('button', { name: 'Project actions', exact: true })
    .click({ timeout: 60000 });
  const effect = launcher.getByText('Deletes all projects and packages in this browser.');
  const menu = launcher.locator('.rf-projects__rowmenu');
  await expect
    .soft(reset)
    .toHaveAccessibleDescription('Deletes all projects and packages in this browser.', {
      timeout: 1000,
    });
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(menu).toBeInViewport({ ratio: 0.99, timeout: 1200 });
    const text = (await effect.boundingBox())!;
    const button = (await reset.boundingBox())!;
    expect.soft(Math.abs(text.y + text.height / 2 - button.y - button.height / 2)).toBeLessThan(1);
    expect.soft(text.x).toBeGreaterThan(button.x + button.width);
    expect.soft(text.x + text.width).toBeLessThan((await menu.boundingBox())!.x);
  }
});

test('a compact chat yields to the page and terminal without losing its draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  const open = page.getByRole('button', { name: '+chat', exact: true });
  const panel = page.getByTestId('ai-panel');
  const message = panel.getByLabel('Message', { exact: true });
  const views = page.getByRole('group', { name: 'Workspace view' });
  const terminal = page.getByRole('button', { name: /Toggle terminal/ });
  await open.click();
  await message.fill('Explain this file');
  await expect.soft(views.locator('[aria-pressed=true]')).toHaveCount(0, { timeout: 600 });
  await expect.soft(terminal).toHaveAttribute('aria-pressed', 'false', { timeout: 600 });
  await page
    .getByTestId('editor')
    .locator('textarea.inputarea')
    .first()
    .evaluate((el) => el.focus());
  await expect.soft(message).toBeFocused({ timeout: 700 });
  await views.getByRole('button', { name: 'Show preview', exact: true }).click();
  await expect(panel).toBeHidden({ timeout: 1000 });
  const heading = page
    .frameLocator('[data-testid=preview] iframe')
    .getByRole('heading', { name: 'Workspace anatomy' });
  await expect(heading).toBeInViewport();
  const live = await heading.elementHandle();
  await open.click();
  await expect(message).toBeFocused();
  await expect(message).toHaveValue('Explain this file');
  await terminal.click();
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('terminal')).toBeVisible();
  await open.click();
  await views.getByRole('button', { name: 'Show editor', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('editor')).toBeVisible();
  await open.click();
  await expect(message).toHaveValue('Explain this file');
  await page.setViewportSize({ width: 800, height: 760 });
  await expect(message).toBeInViewport();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await expect(page.getByTestId('editor').locator('textarea.inputarea').first()).toBeFocused();
  expect(await live.evaluate((el) => el.isConnected)).toBe(true);
  await panel.getByRole('button', { name: 'Close chat' }).click();
  await expect(panel).toHaveCount(0);
});

test('the Files drawer keeps focus on row actions and lets Escape close one layer at a time', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const files = page.getByRole('button', { name: 'Show files panel' });
  const first = page.getByRole('tab', { name: 'Files', exact: true });
  const last = page.getByRole('treeitem').last();
  const more = last.getByRole('button', { name: /^More actions for / });
  await files.click();
  await expect(first).toBeFocused();
  await last.focus();
  await more.press('Tab');
  await expect.soft(first).toBeFocused({ timeout: 1000 });
  await first.press('Shift+Tab');
  await expect(last).toBeFocused();
  await more.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect.soft(first).toBeFocused({ timeout: 1000 });
  await last.focus();
  await more.press('Enter');
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(files).toBeFocused({ timeout: 1000 });
  await expect(first).toBeHidden();
  await files.click();
  await last.press('F2');
  const input = page.getByRole('textbox', { name: 'File name' });
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(input).toBeHidden();
  await expect(last).toBeFocused();
  await page.getByRole('button', { name: 'New file', exact: true }).click();
  await input.press('Escape');
  await expect(page.getByRole('tree', { name: 'Workspace files' })).toBeFocused();
  await page.getByRole('treeitem', { name: 'src', exact: true }).click();
  await page.getByRole('button', { name: 'Reveal src/main.js in Files' }).press('Escape');
  await expect(files).toBeFocused();
});

for (const width of [720, 1220]) {
  test(`restoring the terminal preserves an explicit Split at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await bootProjectFiles(page);
    if (width === 1220) {
      await page.getByRole('button', { name: '+chat', exact: true }).click();
      await expect(page.getByTestId('ai-panel')).toBeInViewport();
    }
    const split = page.getByRole('button', { name: 'Split editor and preview' });
    await split.click();
    const heading = page.frameLocator('[data-testid=preview] iframe').getByRole('heading', {
      name: 'Workspace anatomy',
    });
    await expect(heading).toBeInViewport({ timeout: 60_000 });
    const live = await heading.elementHandle();
    for (const name of ['Restore terminal layout', 'Toggle terminal']) {
      await page.getByRole('button', { name: 'Maximize terminal' }).click();
      await expect(page.getByTestId('preview')).toBeHidden();
      await expect(page.getByTestId('editor')).toBeHidden();
      await page.getByRole('button', { name }).click();
      await expect(split).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
      await expect(page.getByTestId('editor')).toBeInViewport();
      await expect(heading).toBeInViewport();
      expect(await live.evaluate((el) => el.isConnected)).toBe(true);
    }
  });
}

test('Toggle terminal returns from Problems to the same session, including from Preview', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  const { sessionId } = await openShellTerminal(page);
  const shell = page.getByTestId('terminal').locator('.xterm-screen');
  const screen = await shell.elementHandle();
  const toggle = page.getByRole('button', { name: 'Toggle terminal' });
  const problems = page.getByTestId('problems-tab');
  const session = page.locator(`[role=tab][data-session-id="${sessionId}"]`);
  for (const viaPreview of [true, false]) {
    await problems.click();
    await expect(problems).toHaveAttribute('aria-selected', 'true');
    await expect.soft(toggle).toHaveAttribute('aria-pressed', 'false', { timeout: 700 });
    if (viaPreview) await page.getByRole('button', { name: 'Show preview', exact: true }).click();
    await toggle.press('Enter');
    await expect(session).toHaveAttribute('aria-selected', 'true', { timeout: 1000 });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(shell).toBeInViewport();
    expect(await screen.evaluate((el) => el.isConnected)).toBe(true);
  }
  await toggle.click();
  await expect(shell).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

test('the Files and Git drawers keep keyboard control when an action removes its target', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const files = page.getByRole('button', { name: 'Show files panel' });
  const git = page.getByRole('button', { name: 'Show Git panel' });
  const focusInside = () =>
    page.locator('.rf-sidebar').evaluate((el) => el.contains(document.activeElement));
  await files.click();
  const row = page.getByRole('treeitem', { name: /^README\.md/ });
  await row.focus();
  await row.getByRole('button', { name: 'More actions for README.md' }).press('Enter');
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).press('Enter');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect.poll(focusInside, { timeout: 1200 }).toBe(true);
  await page.keyboard.press('Tab');
  expect(await focusInside()).toBe(true);
  await page.keyboard.press('Escape');
  await expect(files).toBeFocused();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// stage me\n');
  await git.click();
  const stage = page.getByRole('button', { name: 'Stage src/main.js', exact: true });
  await stage.press('Enter');
  const unstage = page.getByRole('button', { name: 'Unstage src/main.js', exact: true });
  await expect(unstage).toBeVisible();
  await expect.poll(focusInside).toBe(true);
  await unstage.press('Enter');
  await expect(stage).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(git).toBeFocused();
});

test('an explicit tablet Split survives both wider and narrower windows', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const split = page.getByRole('button', { name: 'Split editor and preview' });
  const preview = page.getByTestId('preview');
  await expect(preview).toBeHidden();
  await split.click();
  await expect(preview).toBeInViewport();
  for (const width of [800, 719]) {
    await page.setViewportSize({ width, height: 760 });
    if (width === 800)
      await expect(page.getByRole('button', { name: 'Maximize preview' })).toBeVisible();
    else await expect(preview).toBeHidden();
    await page.setViewportSize({ width: 720, height: 760 });
    await expect(split).toHaveAttribute('aria-pressed', 'true', { timeout: 1200 });
    await expect(preview).toBeInViewport();
    await expect(page.getByTestId('editor')).toBeInViewport();
  }
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  await expect(preview).toBeHidden();
});

test('storage and both exports work without the Popover API', async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ['popover', 'showPopover', 'hidePopover', 'togglePopover']) {
      Reflect.deleteProperty(HTMLElement.prototype, name);
    }
  });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  const bar = page.locator('footer.rf-statusbar');
  const badge = bar.locator('[data-storage-badge]');
  const details = bar.getByRole('region', { name: 'Browser details' });
  const shortcut = bar.getByRole('button', { name: 'Export', exact: true });
  await expect(details).toBeHidden();
  const direct = page.waitForEvent('download', { timeout: 10_000 });
  await shortcut.click();
  expect((await direct).suggestedFilename()).toMatch(/\.rifty\.json$/);
  await badge.press('Enter');
  await expect(details).toBeInViewport({ ratio: 0.99 });
  await expect(shortcut).toBeHidden();
  await page.keyboard.press('Tab');
  const archive = details.getByRole('button', { name: 'Export archive' });
  await expect(archive).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(badge).toBeFocused();
  await badge.click();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await expect(details).toBeHidden();
  await page.setViewportSize({ width: 390, height: 760 });
  await badge.click();
  await expect(details).toBeInViewport({ ratio: 0.99 });
  const fromPanel = page.waitForEvent('download');
  await archive.click();
  expect((await fromPanel).suggestedFilename()).toMatch(/\.rifty\.json$/);
  await expect(details).toBeHidden();
});

test('clearing a first-run search from a result restores the search keyboard controls', async ({
  page,
}) => {
  await page.goto('/');
  const launcher = page.getByTestId('launcher');
  const search = launcher.getByRole('searchbox');
  await search.fill('express');
  await search.press('ArrowDown');
  await expect(launcher.locator('[data-preset]:focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused({ timeout: 1200 });
  await page.keyboard.press('ArrowDown');
  await expect(launcher.locator('[data-preset]:focus')).toHaveCount(1);
});

test('Undo stays in the project chooser keyboard order after deleting a project', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const launcher = page.getByTestId('launcher');
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await launcher.getByRole('button', { name: 'Save as project' }).click();
  await page.getByLabel('Project name', { exact: true }).fill('Keyboard undo');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const card = launcher.getByRole('button', { name: 'Keyboard undo', exact: true });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.getByRole('button', { name: 'Project actions' }).press('Enter');
  await launcher.getByRole('button', { name: 'Delete', exact: true }).press('Enter');
  await page
    .getByRole('dialog', { name: 'Delete project' })
    .getByRole('button', { name: 'Delete', exact: true })
    .press('Enter');
  await expect(card).toBeHidden();
  const undo = launcher.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeFocused({ timeout: 1200 });
  await page.keyboard.press('Tab');
  const search = launcher.getByRole('searchbox');
  await expect(search).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card).toBeVisible();
  await expect(search).toBeFocused();
  await expect(card).toHaveAttribute('data-active', 'true');
});

test('the terminal picker follows the active session when an earlier shell closes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  for (let index = 0; index < 3; index++) await add.click();
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  const active = page.getByRole('tab', { name: 'Terminal 2', exact: true });
  await picker.selectOption({ label: 'Terminal 2' });
  await expect(active).toHaveAttribute('aria-selected', 'true');
  const session = await picker.inputValue();
  await page.getByRole('button', { name: 'Close Terminal 1', exact: true }).press('Enter');
  await expect(picker.locator('option')).toHaveCount(3);
  await expect(active).toHaveAttribute('aria-selected', 'true');
  await expect(picker).toHaveValue(session, { timeout: 1200 });
  await expect(picker.locator('option:checked')).toHaveText('Terminal 2');
  await picker.selectOption({ label: 'Terminal 3' });
  await expect(page.getByRole('tab', { name: 'Terminal 3', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('the editor picker still points to the edited file after a tab is marked dirty', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  await page.getByRole('button', { name: 'Show files panel' }).click();
  await page.getByRole('treeitem', { name: /^README\.md/ }).click();
  const picker = page.getByRole('combobox', { name: 'Switch editor' });
  await picker.selectOption({ label: 'workspace.css' });
  const tab = page.getByRole('tab', { name: 'workspace.css', exact: true });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('/* change */\n');
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(picker.locator('option:checked')).toHaveText('workspace.css', { timeout: 1200 });
  await picker.selectOption({ label: 'main.js' });
  await expect(page.getByRole('tab', { name: 'main.js', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('Back dismisses a new connection row without applying it or losing the chat draft', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await bootProjectFiles(page);
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const chat = page.getByTestId('ai-panel');
  const message = chat.getByLabel('Message', { exact: true });
  await message.fill('Keep this draft');
  await chat.getByRole('button', { name: 'Set up model' }).click();
  const endpoint = chat.getByLabel('Base URL', { exact: true });
  const model = chat.getByLabel('Model', { exact: true });
  await endpoint.fill('/draft');
  await model.fill('one');
  await chat.getByRole('button', { name: 'Add model' }).click();
  await expect(model).toHaveValue('model-2');
  const settings = chat.getByRole('button', { name: 'Settings', exact: true });
  await settings.click();
  await expect.soft(settings).toHaveAttribute('aria-expanded', 'false', { timeout: 1000 });
  expect(errors).toEqual([]);
  await expect(message).toHaveValue('Keep this draft');
  await settings.click();
  await expect(chat.getByLabel('Edit model', { exact: true })).toBeHidden();
  await expect(endpoint).toHaveValue('');
  await expect(model).toHaveValue('');
});

test('Tab in a project dialog stays there after clicking its title', async ({ page }) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const launcher = page.getByTestId('launcher');
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  const save = launcher.getByRole('button', { name: 'Save as project' });
  await save.click();
  const dialog = page.getByRole('dialog', { name: 'Save as project' });
  const title = dialog.getByRole('heading');
  const name = dialog.getByRole('textbox');
  await expect(name).toBeFocused();
  await title.click();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Save project', exact: true })).toBeFocused({
    timeout: 1200,
  });
  await title.click();
  await page.keyboard.press('Tab');
  await expect(name).toBeFocused();
  await name.fill('No background action');
  await page.keyboard.press('Escape');
  await expect(save).toBeFocused();
  await expect(launcher.getByRole('searchbox')).toHaveValue('');
});

test('compact terminal menus keep the keyboard choice visible at default and minimum height', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await openShellTerminal(page);
  for (const command of ['echo one', 'echo two', 'echo three'])
    await runTerminalLineSettled(page, command);
  const terminal = page.getByTestId('terminal');
  const resize = page.getByRole('separator', { name: 'Resize console' });
  for (const minimum of [false, true]) {
    if (minimum) await resize.press('Home');
    for (const [keys, menu] of [
      ['Control+r', 'history'],
      ['Control+Shift+p', 'palette'],
    ] as const) {
      await terminal.click();
      await page.mouse.move(0, 0);
      await page.keyboard.press(keys);
      const list = page.locator(`.rf-terminal-${menu}`);
      const input = list.locator('input');
      await expect(input).toBeFocused();
      const choices = list.getByRole('button');
      const active = choices.nth(2);
      await input.press('ArrowDown');
      await input.press('ArrowDown');
      await expect(active).toHaveAttribute('data-active', 'true');
      await expect.soft(active).toBeInViewport({ ratio: 0.99, timeout: 700 });
      await input.press('ArrowUp');
      await input.press('ArrowUp');
      await expect(choices.first()).toHaveAttribute('data-active', 'true');
      await expect.soft(choices.first()).toBeInViewport({ ratio: 0.99, timeout: 700 });
      await input.press('Escape');
      await expect(input).toBeHidden();
    }
  }
});

test('the compact terminal keeps the selected completion inside the console', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await openShellTerminal(page);
  await page.mouse.move(0, 0);
  await page.keyboard.type('cat ');
  await page.keyboard.press('Tab');
  const list = page.locator('.rf-terminal-autocomplete');
  const choices = list.getByRole('button');
  await expect(choices.first()).toHaveAttribute('data-active', 'true');
  const body = page.locator('.rf-console__body');
  expect.soft((await list.boundingBox())!.y).toBeGreaterThanOrEqual((await body.boundingBox())!.y);
  const count = await choices.count();
  expect(count).toBeGreaterThan(3);
  // Scrolling rows under a stationary pointer must not undo an arrow press.
  await choices.first().hover();
  for (let i = 1; i < count; i++) {
    await page.keyboard.press('ArrowDown');
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await expect(choices.nth(i)).toHaveAttribute('data-active', 'true', { timeout: 500 });
  }
  await expect(choices.last()).toHaveAttribute('data-active', 'true');
  await expect(choices.last()).toBeInViewport({ ratio: 0.99, timeout: 1000 });
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
});
