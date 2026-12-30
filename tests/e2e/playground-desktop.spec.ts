import { type Locator, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  openLauncher,
  openPresetForLane,
  terminalBuffer,
} from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

async function box(element: Locator) {
  return element.evaluate((node) => {
    const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  });
}

test('the terminal shares the editor column and leaves the running page full height', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await bootProjectFiles(page);
  const editor = page.locator('.rf-editorhost');
  const terminal = page.getByTestId('terminal-panel');
  const preview = page.getByTestId('preview');
  await expect(
    page
      .frameLocator('[data-testid="preview"] iframe')
      .getByRole('heading', { name: 'Workspace anatomy' }),
  ).toBeVisible({ timeout: 90_000 });
  const left = await box(editor);
  const bottom = await box(terminal);
  const rows = terminal.locator('.xterm-rows > div');
  await expect
    .configure({ soft: true })
    .poll(() => rows.count(), { timeout: 1500 })
    .toBeGreaterThanOrEqual(7);
  await expect(rows.filter({ hasText: 'localhost:5174' })).toBeInViewport({
    ratio: 0.99,
    timeout: 1500,
  });
  const right = await box(preview);
  expect(bottom.right).toBeCloseTo(left.right, 0);
  expect(right.bottom).toBeCloseTo(bottom.bottom, 0);
  expect(right.top).toBeCloseTo(left.top, 0);
  expect(right.left - left.right).toBeLessThanOrEqual(2);
  await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveCSS(
    'font-family',
    /^"?Inter/,
  );
  await expect(page.getByTestId('terminal')).toHaveCSS('font-family', /^"JetBrains Mono"/);
  await expect(editor.locator('.view-lines').first()).toHaveCSS('font-family', /^"JetBrains Mono"/);
  const splitter = page.getByRole('separator', { name: 'Resize console' });
  await splitter.press('ArrowUp');
  expect((await box(terminal)).height).toBeGreaterThan(bottom.height);
  expect(await box(preview)).toEqual(right);
  await page.getByRole('button', { name: 'Collapse panel' }).click();
  expect((await box(editor)).height).toBeGreaterThan(left.height);
  expect(await box(preview)).toEqual(right);
  await page.getByRole('button', { name: 'Expand panel' }).click();
});

test('resize, open Files/Git, focus a pane and restore without replacing the live guest', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await bootProjectFiles(page);
  const frame = page.frameLocator('[data-testid="preview"] iframe');
  const heading = frame.getByRole('heading', { name: 'Workspace anatomy' });
  await expect(heading).toBeVisible({ timeout: 90_000 });
  const original = await heading.elementHandle();
  const preview = page.getByTestId('preview');
  const editor = page.getByTestId('editor');
  const terminal = page.getByTestId('terminal');
  const separator = page.getByRole('separator', { name: 'Resize preview' });
  await separator.press('ArrowRight');
  const desktop = await box(preview);
  for (const width of [1024, 800]) {
    await page.setViewportSize({ width, height: 768 });
    await expect.poll(async () => (await box(editor)).width).toBeGreaterThanOrEqual(380);
    await expect
      .poll(async () => (await box(editor)).right - (await box(preview)).left)
      .toBeLessThanOrEqual(0);
    await expect(page.getByRole('button', { name: 'Maximize editor' })).toBeInViewport();
    await expect(terminal).toBeInViewport();
    await expect.poll(async () => (await box(preview)).width).toBeGreaterThanOrEqual(320);
    await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    const files = page.getByRole('button', { name: 'Show files panel' });
    await files.click();
    await expect(page.getByRole('tree', { name: 'Workspace files' })).toBeVisible();
    await page.getByRole('tab', { name: 'GIT', exact: true }).click();
    await expect(page.getByLabel('Git', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(files).toBeVisible();
  }
  await page.getByRole('button', { name: 'Maximize preview' }).click();
  await expect(editor).toBeHidden();
  expect((await box(preview)).width).toBeGreaterThan(700);
  await page.getByRole('button', { name: 'Restore preview layout' }).click();
  await page.getByRole('button', { name: 'Maximize terminal' }).click();
  expect((await box(terminal)).height).toBeGreaterThan(500);
  await page.getByRole('button', { name: 'Restore terminal layout' }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => box(preview)).toEqual(desktop);
  await expect(editor).toBeVisible();
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
});

test('chat and stale desktop widths leave an operable editor and terminal', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 60000 });
  await page.getByRole('separator', { name: 'Resize sidebar' }).press('End');
  await page.getByRole('separator', { name: 'Resize preview' }).press('End');
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const chat = page.getByTestId('ai-panel');
  await expect(chat).toBeVisible();
  const preview = page.getByTestId('preview');
  await expect
    .poll(async () => (await box(page.getByTestId('editor'))).width)
    .toBeGreaterThanOrEqual(380);
  expect((await box(preview)).right).toBeLessThanOrEqual((await box(chat)).left);
  expect((await box(chat)).right).toBeLessThanOrEqual(1280);
  await expect(page.getByRole('button', { name: 'New terminal' })).toBeInViewport();
});

test('the project chooser filters saved work and starters and recovers from empty search', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const launcher = await openLauncher(page);
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await launcher.getByRole('button', { name: 'Save as project' }).click();
  await page.locator('.rf-dialog__input').fill('Design notes');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const row = launcher.locator('[data-project]', { hasText: 'Design notes' });
  await expect(row).toBeVisible({ timeout: 60_000 });
  const search = launcher.getByRole('searchbox');
  await search.fill('no-such-example');
  await expect(row).toHaveCount(0);
  await expect(launcher.getByText(/no (matching |.*found)/i).first()).toBeVisible();
  await search.fill('design');
  await expect(row).toBeVisible();
  await search.fill('Express');
  await expect(launcher.locator('[data-preset="express-sqlite"]')).toBeVisible();
  await launcher.getByRole('button', { name: 'Clear search' }).click({ timeout: 2500 });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(row).toBeVisible();
});

test('a keyboard user can reach every editor tab in a narrow column, then focus just the code', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  await expect(editor).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Show files panel' }).click();
  await page.getByRole('treeitem', { name: /^README\.md/ }).click();
  await expect(page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab')).toHaveCount(5);
  const files = page.getByRole('combobox', { name: 'Switch editor' });
  await expect(files).toBeVisible();
  await expect(files.locator('..')).toHaveAttribute('title', 'All 5 tabs');
  await files.selectOption({ label: 'workspace.css' });
  const selected = page.locator('.rf-tab[aria-selected="true"]');
  await expect(selected).toContainText('workspace.css');
  await expect(selected).toBeInViewport({ ratio: 0.99 });
  const original = await box(editor);
  await page.getByRole('button', { name: 'Maximize editor' }).press('Enter');
  await expect(page.getByTestId('terminal')).toBeHidden();
  await expect(page.getByTestId('preview')).toBeHidden();
  expect((await box(editor)).height).toBeGreaterThan(original.height);
  await page.getByRole('button', { name: 'Restore editor layout' }).press('Enter');
  await expect.poll(() => box(editor)).toEqual(original);
  await expect(selected).toBeInViewport({ ratio: 0.99 });
});

test('Escape clears initial search, then dismisses a filtered launcher back to its opener', async ({
  page,
}) => {
  await page.goto('/');
  const search = page.getByRole('searchbox');
  await search.fill('express');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await page.locator('[data-preset=project-files]').click();
  const opener = page.locator('[data-action="open-launcher"]');
  await expect(page.getByTestId('launcher')).toBeHidden({ timeout: 60_000 });
  await opener.click();
  await expect(search).toBeFocused();
  await search.press('Shift+Tab');
  await expect
    .poll(() => page.getByTestId('launcher').evaluate((n) => n.contains(document.activeElement)))
    .toBe(true);
  await search.fill('express');
  await search.press('Escape');
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(search).toHaveValue('');
  await search.press('Escape');
  await expect(opener).toBeFocused();
});

test('a temporary terminal expansion preserves a deliberately collapsed panel', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const terminal = page.getByTestId('terminal');
  await expect(terminal).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Collapse panel' }).click();
  await expect(terminal).toBeHidden();
  await page.getByRole('button', { name: 'Maximize terminal' }).click();
  await expect(terminal).toBeVisible();
  await page.getByRole('button', { name: 'Restore terminal layout' }).click();
  await expect(terminal).toBeHidden();
  await expect(page.getByRole('button', { name: 'Expand panel' })).toBeInViewport();
  await page.getByRole('button', { name: 'Toggle terminal' }).click();
  await expect(terminal).toBeVisible();
});

test('single-column pane switches keep the running document and code intact', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  await expect(editor).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Show preview', exact: true }).click();
  const heading = page
    .frameLocator('[data-testid="preview"] iframe')
    .getByRole('heading', { name: 'Workspace anatomy' });
  await expect(heading).toBeVisible({ timeout: 60000 });
  const original = await heading.elementHandle();
  await expect(editor).toBeHidden();
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(page.getByTestId('terminal')).toBeInViewport();
  await page.getByRole('button', { name: 'Show preview', exact: true }).click();
  expect(await original.evaluate((el) => el.isConnected)).toBe(true);
  await expect(page.getByTestId('preview')).toBeFocused({ timeout: 1200 });
  await page.keyboard.press('Tab');
  await expect(page.getByRole('combobox', { name: 'Preview server' })).toBeFocused();
});

test('Git keeps long filenames readable above actions at minimum sidebar width', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.getByRole('tab', { name: /^project-summary\.js/ }).click();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// review\n');
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  const path = page.locator('.rf-scm__path', { hasText: 'src/project-summary.js' });
  await expect(path).toBeVisible({ timeout: 30_000 });
  const stage = page.getByRole('button', { name: 'Stage src/project-summary.js' });
  const discard = page.getByRole('button', { name: 'Discard src/project-summary.js' });
  const separator = page.getByRole('separator', { name: 'Resize sidebar' });
  for (const width of ['default', 'wide', 'minimum']) {
    if (width === 'wide') await separator.press('End');
    if (width === 'minimum') await separator.press('Home');
    expect.soft(await path.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    if (width !== 'wide') expect((await box(path)).bottom).toBeLessThan((await box(stage)).top);
    else expect((await box(stage)).left - (await box(path)).right).toBeGreaterThanOrEqual(10);
    expect.soft((await box(discard)).top).toBe((await box(stage)).top);
    expect.soft((await box(discard)).left - (await box(stage)).right).toBeGreaterThanOrEqual(12);
  }
});

test('chat leaves room for code and offers a direct path to model setup', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  await expect(editor).toBeVisible({ timeout: 60000 });
  const initial = await box(editor);
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const chat = page.getByTestId('ai-panel');
  await expect(chat).toBeVisible();
  await expect.poll(async () => (await box(editor)).width).toBeGreaterThanOrEqual(500);
  const preview = page.getByTestId('preview');
  const tree = page.getByRole('tree', { name: 'Workspace files' });
  await expect.soft(preview).toBeInViewport({ ratio: 0.99, timeout: 1600 });
  await expect(tree).toBeHidden({ timeout: 1500 });
  expect((await box(editor)).width).toBeGreaterThanOrEqual(600);
  expect((await box(preview)).width).toBeGreaterThanOrEqual(360);
  // The SW replaces the initial about:blank iframe once its route answers.
  await expect(preview.locator('[data-phase=live]')).toBeVisible({ timeout: 60_000 });
  const frame = await preview.locator('iframe').elementHandle();
  const terminal = await page.getByTestId('terminal').locator('.xterm-screen').elementHandle();
  await page.getByRole('button', { name: 'Show files panel' }).click();
  await expect(tree).toBeInViewport({ ratio: 0.99 });
  expect((await box(editor)).width).toBeGreaterThanOrEqual(500);
  expect(await frame.evaluate((el) => el.isConnected)).toBe(true);
  expect(await terminal.evaluate((el) => el.isConnected)).toBe(true);
  const file = tree
    .getByRole('treeitem', { name: /^project-summary\.js/ })
    .locator('.rf-row__name');
  expect.soft(await file.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const files = await box(page.getByRole('tab', { name: 'Files', exact: true }));
  const tools = await box(page.locator('.rf-explorer .rf-explorer__head'));
  expect.soft(tools.top).toBe(files.top);
  const resize = page.getByRole('separator', { name: 'Resize sidebar' });
  await resize.press('Home');
  const controls = await page
    .locator('.rf-sidebar__nav button, .rf-explorer .rf-explorer__head button')
    .evaluateAll((elements) =>
      elements
        .map((el) => {
          const { left, right, width } = el.getBoundingClientRect();
          return { left, right, width };
        })
        .sort((a, b) => a.left - b.left),
    );
  expect(controls).toHaveLength(6);
  for (const [i, button] of controls.entries()) {
    expect.soft(button.width).toBeGreaterThanOrEqual(24);
    if (i > 0) expect.soft(button.left).toBeGreaterThanOrEqual(controls[i - 1]!.right);
  }
  await resize.press('Enter');
  const code = await box(editor);
  const pageArea = await box(preview);
  expect.soft(pageArea.width).toBeGreaterThanOrEqual(320);
  expect.soft(pageArea.left).toBeGreaterThanOrEqual(code.right);
  expect.soft(pageArea.right).toBeLessThanOrEqual((await box(chat)).left);
  await expect(page.getByRole('tab', { name: 'workspace.css', exact: true })).toBeInViewport();
  await chat.getByRole('button', { name: 'Set up model' }).click();
  await expect(chat.getByLabel('Base URL', { exact: true })).toBeVisible();
  const limits = chat.locator('.rf-ai__limits label');
  expect.soft((await box(limits.first())).height).toEqual((await box(limits.last())).height);
  expect.soft((await box(limits.last())).height).toBeLessThan(70);
  await chat.getByRole('button', { name: 'Settings', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await chat.getByText('Attach files', { exact: true }).click();
  expect((await chooser).isMultiple()).toBe(true);
  await chat.getByRole('button', { name: 'Close chat', exact: true }).click();
  await expect.poll(() => box(editor)).toEqual(initial);
  await expect(page.getByTestId('preview')).toBeVisible();
});

test('the command palette opens on useful actions and project files, with searchable starters', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-palette]').click();
  const palette = page.getByTestId('command-palette');
  await expect(palette.getByRole('button', { name: 'New terminal', exact: true })).toBeInViewport();
  await expect(palette.getByRole('button', { name: /main\.js/ })).toBeInViewport();
  const rows = palette.locator('[data-file="true"]');
  const names = await rows.evaluateAll((nodes) =>
    nodes.slice(0, 4).map((row) => {
      const name = row.querySelector('.rf-palette__item-label')!.getBoundingClientRect();
      const path = row.querySelector('.rf-palette__item-hint')!.getBoundingClientRect();
      return [name.left, path.left];
    }),
  );
  expect(names).toHaveLength(4);
  const paths = names.map(([, left]) => left!);
  expect.soft(Math.max(...paths) - Math.min(...paths)).toBeLessThanOrEqual(1);
  for (const [name, path] of names) expect.soft(path! - name!).toBeLessThanOrEqual(300);
  const input = palette.getByRole('textbox');
  await input.fill('Express');
  await expect(palette.getByRole('button', { name: /Express \+ SQLite/ })).toBeInViewport();
  await input.press('Escape');
});

test('the running terminal has one prompt and its help lives outside the output', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const buffer = page.getByTestId('terminal-buffer').first();
  await expect(buffer).toHaveAttribute('data-terminal-buffer', /localhost:5174/, {
    timeout: 90000,
  });
  const rows = page.getByTestId('terminal').locator('.xterm-rows > div');
  const visible = (await rows.allTextContents()).map((line) => line.trim());
  expect(visible.filter((line) => line.startsWith('>'))).toEqual(['>']);
  const tab = page.getByRole('tab', { name: 'Project', exact: true });
  await expect(tab).toBeInViewport();
  const hint = page.locator('[data-testid="terminal-mode-hint"] summary').first();
  expect((await box(hint)).bottom).toBeLessThanOrEqual(
    (await box(page.getByTestId('terminal'))).top,
  );
  await hint.click();
  await expect(page.getByText(/running programs own stdin/).first()).toBeVisible();
});

test('editor tab rows expose whole targets while keyboard selection moves between rows', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  const list = page.getByRole('tablist', { name: 'Open editors' });
  const active = list.locator('[aria-selected=true]');
  await expect(active).toBeVisible({ timeout: 60000 });
  const clipped = () =>
    list.evaluate((row) => {
      const { left, right, top, bottom } = row.getBoundingClientRect();
      return Array.from(row.children)
        .filter((tab) => {
          const r = tab.getBoundingClientRect();
          const intersection =
            Math.max(0, Math.min(r.right, right) - Math.max(r.left, left)) *
            Math.max(0, Math.min(r.bottom, bottom) - Math.max(r.top, top));
          return intersection > 1 && intersection < r.width * r.height - 1;
        })
        .map((el) => el.textContent);
    });
  await expect.poll(clipped).toEqual([]);
  await active.press('End');
  await expect(active).toContainText('workspace.css');
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await active.press('ArrowRight');
  await expect(active).toContainText('main.js');
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect.poll(clipped).toEqual([]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole('combobox', { name: 'Switch editor' })).toBeHidden();
});

test('a compact editor keeps the entry and its imported module side by side', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const list = page.getByRole('tablist', { name: 'Open editors' });
  await expect(list.getByRole('tab', { name: /main\.js/ })).toBeInViewport({ ratio: 0.99 });
  await expect(list.getByRole('tab', { name: /project-summary\.js/ })).toBeInViewport({
    ratio: 0.99,
  });
});

test('More results brings the next command palette item into keyboard selection', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-palette]').click();
  const palette = page.getByTestId('command-palette');
  const first = palette.locator('[data-active="true"]');
  const initial = await first.innerText();
  await palette.getByRole('button', { name: 'More results' }).click({ timeout: 3000 });
  await expect(palette.getByRole('textbox')).toBeFocused();
  await expect(first).not.toHaveText(initial);
  await expect(first).toBeInViewport({ ratio: 0.99 });
  const selection = await first.innerText();
  await page.keyboard.press('ArrowDown');
  await expect(first).not.toHaveText(selection);
  await expect(first).toBeInViewport({ ratio: 0.99 });
});

test('a late local font never leaves wrapped imports under the Monaco scrollbar', async ({
  page,
}) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/fonts/jetbrains-mono.woff2', async (route) => {
    await gate;
    await route.continue();
  });
  await page.setViewportSize({ width: 1024, height: 768 });
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-preset=project-files]').click();
    const editor = page.getByTestId('editor');
    const lines = editor.locator('.view-lines').first();
    await expect(lines).toContainText('import project', { timeout: 60000 });
    await lines.locator('.view-line').first().click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText(
      "import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router-dom';\n",
    );
    const codeFont = '14px "JetBrains Mono"';
    expect(await page.evaluate((font) => document.fonts.check(font), codeFont)).toBe(false);
    release();
    await page.waitForFunction(
      (font) => document.fonts.status === 'loaded' && document.fonts.check(font),
      codeFont,
    );
    await expect(lines).toContainText('BrowserRouter');
    for (const width of [1024, 800, 1280]) {
      await page.setViewportSize({ width, height: 768 });
      await expect
        .poll(() =>
          editor.evaluate((el) => {
            const scrollbar = el.querySelector('.scrollbar.vertical');
            if (!scrollbar) throw new Error('No editor scrollbar');
            const edge = scrollbar.getBoundingClientRect().left;
            return Array.from(el.querySelectorAll('.view-line'))
              .filter((line) => {
                const range = document.createRange();
                range.selectNodeContents(line);
                return range.getBoundingClientRect().right > edge + 1;
              })
              .map((line) => line.textContent);
          }),
        )
        .toEqual([]);
    }
  } finally {
    release();
  }
});

test('short displays give code more space while a manual terminal height wins across resizes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  const terminal = page.getByTestId('terminal-panel');
  const editor = page.getByTestId('editor');
  await expect(editor).toBeVisible({ timeout: 60000 });
  expect((await box(terminal)).height).toBeLessThan(190);
  expect((await box(editor)).height).toBeGreaterThanOrEqual(450);
  const handle = page.getByRole('separator', { name: 'Resize console' });
  await handle.press('Shift+ArrowUp');
  const manual = (await box(terminal)).height;
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(async () => (await box(terminal)).height).toEqual(manual);
  await handle.press('Enter');
  await page.setViewportSize({ width: 800, height: 768 });
  await expect.poll(async () => (await box(terminal)).height).toBeLessThan(190);
});

test('model setup starts with the endpoint and preserves an unsent draft', async ({ page }) => {
  await bootProjectFiles(page);
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const chat = page.getByTestId('ai-panel');
  const message = chat.getByLabel('Message', { exact: true });
  const draft = chat.locator('.rf-ai__compose');
  await expect(chat.getByRole('button', { name: 'Set up model' })).toBeVisible();
  const input = await box(message);
  const attach = chat.getByText('Attach files', { exact: true });
  await expect(attach).toBeInViewport();
  const button = await box(attach);
  const form = await box(draft);
  expect.soft(form.height).toBeLessThanOrEqual(90);
  expect.soft(input.width).toBeGreaterThanOrEqual(form.width - 4);
  expect.soft(button.top - input.bottom).toBeGreaterThanOrEqual(4);
  const hint = chat.locator('#rf-send-hint');
  await expect.soft(hint).toHaveText('Connect a model to send', { timeout: 700 });
  const instruction = await box(hint);
  expect.soft(instruction.top - form.bottom).toBeGreaterThanOrEqual(4);
  expect.soft(instruction.height).toBeLessThanOrEqual(20);
  await expect(message).toBeEditable();
  const send = chat.getByRole('button', { name: 'Send', exact: true });
  await expect.soft(send).toBeInViewport({ ratio: 0.99, timeout: 700 });
  await expect.soft(send).toBeDisabled({ timeout: 600 });
  await message.fill('Show the entry point');
  await expect(send).toBeDisabled();
  await expect(send).toHaveAccessibleDescription('Connect a model to send', { timeout: 800 });
  expect.soft(await box(draft)).toEqual(form);
  expect.soft(await box(hint)).toEqual(instruction);
  expect.soft((await box(send)).left - button.right).toBeGreaterThanOrEqual(24);
  await chat.getByRole('button', { name: 'Set up model' }).click();
  await expect(chat.getByLabel('Edit model', { exact: true })).toBeHidden();
  await expect(chat.getByRole('button', { name: 'Add model' })).toBeDisabled();
  await chat.getByText('Keys and storage', { exact: true }).click();
  await expect(chat.getByText(/header values under 8 characters/)).toBeVisible();
  await chat.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(message).toHaveValue('Show the entry point');
});

test('the launcher shows when another screen of starters is available', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await page.goto('/');
  const launcher = page.getByTestId('launcher');
  const more = launcher.getByRole('button', { name: 'More starters', exact: true });
  await expect(more).toBeVisible();
  await more.click();
  await expect(launcher.locator('[data-preset=express-sqlite]')).toBeInViewport();
  await expect(launcher.getByRole('button', { name: 'Back to top' })).toBeVisible();
  await launcher.getByRole('button', { name: 'Back to top' }).click();
  await expect(launcher.locator('[data-preset=project-files]')).toBeInViewport();
});

test('a saved project offers the active workspace export and keeps reset outside the row menu', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const launcher = await openLauncher(page);
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await launcher.getByRole('button', { name: 'Save as project' }).click();
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const actions = launcher.getByRole('button', { name: 'Project actions', exact: true });
  await expect(actions).toBeVisible({ timeout: 60_000 });
  const manage = launcher.getByText('Manage browser data', { exact: true });
  await expect(launcher.getByRole('button', { name: 'Reset sandbox' })).toBeHidden({
    timeout: 700,
  });
  await manage.click({ timeout: 1200 });
  await actions.click();
  const archive = launcher.getByRole('button', { name: 'Export archive', exact: true });
  await expect(archive).toBeEnabled();
  await expect(archive).toHaveAttribute('title', /Download/);
  const menu = launcher.locator('.rf-projects__rowmenu');
  const replace = menu.getByRole('button', { name: 'Reset to starter…' });
  const remove = menu.getByRole('button', { name: 'Delete', exact: true });
  // Compare adjacent edges after the menu has finished moving into place.
  await menu.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((animation) => animation.finished));
  });
  const rule = menu.locator('.rf-rowmenu__divider');
  expect.soft((await box(archive)).bottom).toBeLessThan((await box(rule)).top);
  expect.soft((await box(replace)).top).toBeGreaterThan((await box(rule)).bottom);
  expect.soft((await box(replace)).bottom).toBeLessThanOrEqual((await box(remove)).top);
  await expect.soft(replace).toHaveCSS('color', 'rgb(255, 206, 132)', { timeout: 600 });
  await expect.soft(remove).not.toHaveCSS('color', 'rgb(255, 206, 132)', { timeout: 600 });
  const reset = launcher.getByRole('button', { name: 'Reset sandbox', exact: true });
  expect((await box(reset)).right).toBeLessThan((await box(menu)).left);
  const liveDownload = page.waitForEvent('download');
  await archive.click();
  expect((await liveDownload).suggestedFilename()).toMatch(/\.rifty\.json$/);
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'running', {
    timeout: 60_000,
  });
  await expect(actions).toBeFocused();
  await page.keyboard.press('Escape');
  await page.locator('[data-action=open-palette]').click();
  await page.getByRole('button', { name: 'Stop project', exact: true }).click();
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'stopped');
  await openLauncher(page);
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await actions.click();
  await expect(archive).toBeEnabled();
  const download = page.waitForEvent('download');
  await archive.click();
  expect((await download).suggestedFilename()).toMatch(/\.rifty\.json$/);
});

test('Enter from an empty starter search opens the visibly selected first project', async ({
  page,
}) => {
  await page.goto('/');
  const launcher = page.getByTestId('launcher');
  const search = launcher.getByRole('searchbox');
  const first = launcher.locator('[data-preset=project-files]');
  await expect(first).toBeEnabled({ timeout: 60_000 });
  await expect(search).toBeFocused();
  await expect(first).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await search.press('Enter');
  await expect(page.locator('.rf-chip__name')).toHaveText('Project files scratch', {
    timeout: 60_000,
  });
  await expect(launcher).toBeHidden();
});

test('returning to the active scratch leaves its document running and the menu clears its trigger', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const heading = page
    .frameLocator('[data-testid="preview"] iframe')
    .getByRole('heading', { name: 'Workspace anatomy' });
  const original = await heading.elementHandle();
  const launcher = await openLauncher(page);
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await launcher
    .getByRole('button', { name: 'Return to editor', exact: true })
    .click({ timeout: 3000 });
  await expect(launcher).toBeHidden();
  expect(await original.evaluate((el) => el.isConnected)).toBe(true);
  await openLauncher(page);
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await launcher.getByRole('button', { name: 'Save as project' }).click();
  await page.locator('.rf-dialog__input').fill('Layout notes');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const trigger = launcher.getByRole('button', { name: 'Project actions' });
  await trigger.click();
  const menu = launcher.locator('.rf-rowmenu');
  await expect(menu).toBeVisible();
  await expect
    .poll(async () => (await box(menu)).top - (await box(trigger)).bottom)
    .toBeGreaterThanOrEqual(3);
});

test('workspace actions are searchable and preview and chat open from the palette', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  const palette = page.getByTestId('command-palette');
  await page.keyboard.press('Control+k');
  await expect(palette.getByRole('button', { name: /Share link/ })).toBeInViewport();
  const archiveJump = palette.getByRole('button', { name: 'Import & export' });
  await expect(archiveJump).toBeInViewport({ ratio: 0.99, timeout: 900 });
  await archiveJump.click();
  const exportItem = palette.getByRole('button', { name: 'Export archive', exact: true });
  await expect(palette.locator('.rf-palette__item')).toHaveCount(2, { timeout: 1200 });
  await expect.soft(palette.getByRole('textbox')).toHaveValue('Import & export', { timeout: 800 });
  await expect(exportItem).toBeInViewport({ ratio: 0.99 });
  await expect(exportItem).toHaveAttribute('data-active', 'true');
  await expect
    .soft(palette.getByRole('button', { name: 'Import workspace archive', exact: true }))
    .toHaveAccessibleDescription('Stop project to import', { timeout: 700 });
  const unavailable = palette.getByRole('button', { name: 'Import workspace archive' });
  await expect(unavailable).toBeInViewport({ ratio: 0.99 });
  await expect(unavailable).toBeDisabled();
  const hint = await unavailable.evaluate((el) => {
    const style = getComputedStyle(el, '::after');
    return {
      color: style.color,
      title: getComputedStyle(el).color,
      column: style.gridColumnStart,
      label: el.querySelector('.rf-palette__item-label')!.getBoundingClientRect().top,
      bottom: el.getBoundingClientRect().bottom,
      line: Number.parseFloat(style.lineHeight),
    };
  });
  expect.soft(hint.title).toBe('rgb(178, 185, 200)');
  expect.soft(hint.color).toBe('rgb(139, 146, 161)');
  expect.soft(hint.column).toBe('2');
  expect.soft(hint.bottom - hint.label).toBeGreaterThanOrEqual(19 + hint.line);
  await expect(palette.getByRole('textbox')).toHaveCSS('color', 'rgb(237, 238, 242)');
  await expect(palette.getByRole('textbox')).toBeFocused();
  await palette.getByRole('textbox').fill('download');
  await expect
    .soft(exportItem)
    .toHaveAccessibleDescription('Download this workspace', { timeout: 700 });
  expect
    .soft(await exportItem.evaluate((el) => getComputedStyle(el, '::after').content))
    .toContain('Download this workspace');
  await expect(exportItem).toHaveAttribute('data-active', 'true');
  await palette.getByRole('textbox').fill('archive');
  await expect(palette.locator('.rf-palette__item')).toHaveCount(2);
  await expect(exportItem).toHaveAttribute('data-active', 'true');
  await palette.getByRole('textbox').fill('export');
  await expect(palette.locator('footer')).toContainText('Export archive');
  await expect(palette).toContainText('.rifty.json');
  await expect(exportItem).toBeEnabled();
  await expect(exportItem).toHaveAttribute('data-active', 'true');
  const download = page.waitForEvent('download');
  await exportItem.click();
  expect((await download).suggestedFilename()).toMatch(/\.rifty\.json$/);
  await expect(palette).toBeHidden();
  await expect(page.locator('.rf-livepill')).toContainText('LIVE');
  await page.keyboard.press('Control+k');
  await palette.getByRole('textbox').fill('preview');
  await palette.getByRole('button', { name: 'Maximize preview', exact: true }).click();
  await expect(page.getByTestId('editor')).toBeHidden();
  await page.keyboard.press('Control+k');
  await palette.getByRole('button', { name: 'Restore layout', exact: true }).click();
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.keyboard.press('Control+k');
  await palette.getByRole('button', { name: 'Open chat', exact: true }).click();
  await expect(page.getByTestId('ai-panel')).toBeVisible();
});

test('the status bar explains storage and live export, including narrow screens', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  const bar = page.locator('.rf-statusbar');
  await expect
    .soft(bar.getByRole('button', { name: 'Export', exact: true }))
    .toHaveAttribute('title', /Download/, { timeout: 700 });
  await bar.locator('[data-storage-badge]').click();
  await expect(bar.getByRole('button', { name: /^Export/ })).toHaveCount(1, { timeout: 700 });
  await expect(bar.getByRole('button', { name: 'Export archive', exact: true })).toBeEnabled();
  await expect(bar.getByRole('button', { name: 'Stop project' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(bar.locator('[data-storage-badge]')).toContainText(
    /Browser storage|Stored in browser/,
  );
  await expect(bar.locator('[data-coi]')).toHaveText('Isolated');
  for (const width of [800, 620, 390]) {
    await page.setViewportSize({ width, height: 768 });
    await expect
      .poll(() => bar.evaluate((n) => n.scrollWidth - n.clientWidth))
      .toBeLessThanOrEqual(1);
  }
});

test('first model setup explains the address example and the initial action', async ({ page }) => {
  await bootProjectFiles(page);
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const panel = page.getByTestId('ai-panel');
  await panel.getByRole('button', { name: 'Set up model' }).click();
  await expect(panel.getByLabel('Base URL', { exact: true })).toHaveAttribute(
    'placeholder',
    /^e\.g\./,
  );
  const apply = panel.locator('button[type=submit]:visible');
  await expect(apply).toHaveText('Apply');
  await expect(apply).toBeDisabled();
  await panel.getByLabel('Base URL', { exact: true }).fill('/playground-proxy/v1');
  await panel.getByLabel('Model', { exact: true }).fill('local');
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(panel.getByLabel('Chat model', { exact: true })).toHaveValue('local');
});

test('Run again executes current CLI code in its own terminal, preserving the editor', async ({
  page,
}) => {
  await openPresetForLane(page, 'cli-report');
  const done = '[cli] completed with exit code 0';
  await expect.poll(() => terminalBuffer(page), { timeout: 90_000 }).toContain(done);
  const terminals = page.locator('[role=tab][data-session-id]');
  const initial = await terminals.elementHandle();
  const run = page.getByRole('button', { name: 'Run again', exact: true });
  await expect(run).toBeEnabled();
  await expect(page.locator('.rf-livepill')).toHaveText(/completed/i);
  const editor = page.getByTestId('editor');
  const line = editor.locator('.view-line').first();
  await line.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText("console.log('rerun-from-editor');\n");
  await run.click();
  await expect.poll(() => terminalBuffer(page), { timeout: 30_000 }).toContain('rerun-from-editor');
  await expect.poll(async () => (await terminalBuffer(page)).split(done).length).toBe(3);
  await expect(editor.locator('.view-lines').first()).toContainText('rerun-from-editor');
  await expect(terminals).toHaveCount(1);
  expect(await initial.evaluate((el) => el.isConnected)).toBe(true);
  await expect(run).toBeEnabled();
});

test('the storage warning fits alongside an edited project on a phone-sized screen', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const badge = page.locator('[data-storage-badge]');
  const line = page.getByTestId('editor').locator('.view-line').first();
  await line.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// scratch\n');
  await expect(
    page.locator('header.rf-header').getByRole('button', { name: 'Save scratch project' }),
  ).toBeVisible();
  for (const width of [390, 375, 320]) {
    await page.setViewportSize({ width, height: 750 });
    await expect
      .poll(() => badge.evaluate((n) => n.scrollWidth - n.clientWidth))
      .toBeLessThanOrEqual(1);
    await expect(badge).toBeInViewport({ ratio: 0.99 });
  }
});

test('a live project can be stopped for export and started again without losing edits', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const heading = page
    .frameLocator('[data-testid="preview"] iframe')
    .getByRole('heading', { name: 'Workspace anatomy' });
  await expect(heading).toBeVisible({ timeout: 60_000 });
  const terminal = page.locator('[role=tab][data-session-id]');
  const original = await terminal.elementHandle();
  const stop = page
    .locator('header.rf-header')
    .getByRole('button', { name: 'Stop project process', exact: true });
  await stop.click({ timeout: 3000 });
  const run = page.getByRole('button', { name: 'Run again', exact: true });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await expect(
    page.locator('.rf-statusbar').getByRole('button', { name: 'Export', exact: true }),
  ).toBeEnabled();
  const editor = page.getByTestId('editor');
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText("\ndocument.querySelector('h1').textContent='Restarted';\n");
  await run.click();
  await expect(
    page.frameLocator('[data-testid="preview"] iframe').getByRole('heading', { name: 'Restarted' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(stop).toBeEnabled();
  await expect(terminal).toHaveCount(1);
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
});

test('the palette finds saved projects, with the same storage indication in the chooser', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByTestId('command-palette');
  const first = palette.locator('button[data-active=true]');
  await expect(first).toContainText('Open project');
  await palette.getByRole('textbox').press('Enter');
  const launcher = page.getByTestId('launcher');
  await launcher.getByRole('button', { name: 'Save as project' }).click();
  await page.locator('.rf-dialog__input').fill('Saved notes');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const card = launcher.locator('[data-project]', { hasText: 'Saved notes' });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card).toContainText('This browser');
  const edited = await box(card.locator('.rf-pcard__edited svg'));
  const storage = await box(card.locator('.rf-pcard__store svg'));
  expect.soft(edited.left).toBe(storage.left);
  const badge = page.locator('[data-storage-badge] svg');
  await expect(card.locator('.rf-pcard__store svg')).toHaveCSS(
    'color',
    await badge.evaluate((el) => getComputedStyle(el).color),
  );
  const y = async (l: Locator) => {
    const b = await box(l);
    return b.top + b.height / 2;
  };
  await expect
    .poll(async () =>
      Math.abs((await y(card)) - (await y(card.getByRole('button', { name: 'Project actions' })))),
    )
    .toBeLessThanOrEqual(1);
  await launcher.getByRole('button', { name: 'Close', exact: true }).click();
  await page.keyboard.press('Control+k');
  const query = palette.getByRole('textbox');
  await query.fill('Saved notes');
  await expect(first).toContainText('Saved notes');
  await query.press('Enter');
  await expect(palette).toBeHidden();
  await expect(page.locator('.rf-chip__name')).toHaveText('Saved notes');
});

test('the Files rail creates a file in one step and keeps typing in the name field', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  await expect(page.getByTestId('ai-panel').getByLabel('Message', { exact: true })).toBeVisible({
    timeout: 30000,
  });
  const rail = page.getByRole('navigation', { name: 'Workspace' });
  const tree = page.getByRole('tree', { name: 'Workspace files' });
  const add = rail.getByRole('button', { name: 'New file', exact: true });
  const field = page.getByLabel('File name', { exact: true });
  await expect(tree).toBeHidden();
  await expect(add).toBeInViewport({ ratio: 0.99, timeout: 1500 });
  await expect(add).toHaveAttribute('title', 'New file');
  await expect(add.locator('svg')).toBeInViewport({ ratio: 0.99 });
  await expect.soft(add).toHaveText('New file', { useInnerText: true, timeout: 750 });
  const label = await box(add.locator('span'));
  expect.soft(label.height).toBeLessThanOrEqual(14);
  const sidebar = await box(rail);
  expect
    .soft(Math.min(label.left - sidebar.left, sidebar.right - label.right))
    .toBeGreaterThanOrEqual(5);
  await page.setViewportSize({ width: 1136, height: 800 });
  await expect(page.getByTestId('preview')).toBeInViewport({ ratio: 0.99, timeout: 1500 });
  expect((await box(page.getByTestId('editor'))).width).toBeGreaterThanOrEqual(500);
  await page.setViewportSize({ width: 1280, height: 800 });
  await add.press('Enter');
  await expect(field).toBeFocused();
  await page.keyboard.insertText('not-yet.js');
  await expect(tree).toBeVisible();
  await expect(field).toHaveValue('not-yet.js');
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(tree.getByRole('treeitem', { name: /not-yet\.js/ })).toHaveCount(0);
  await page.getByTestId('ai-panel').getByRole('button', { name: 'Close chat' }).click();
  await page.setViewportSize({ width: 1024, height: 768 });
  await add.click();
  await expect(field).toBeFocused();
  await field.fill('from-rail.js');
  await field.press('Enter');
  await expect(page.getByRole('tab', { name: 'from-rail.js', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(tree.getByRole('treeitem', { name: /from-rail\.js/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New file', exact: true })).toHaveCount(1);
});

test('chat can make room to split code and preview using one visible action', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const frame = page.frameLocator('[data-testid="preview"] iframe');
  const heading = frame.getByRole('heading', { name: 'Workspace anatomy' });
  await expect(heading).toBeVisible({ timeout: 60_000 });
  const live = await heading.elementHandle();
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  await expect.soft(heading).toBeInViewport({ timeout: 1200 });
  const files = page.getByRole('button', { name: 'Show files panel' });
  const tree = page.getByRole('tree', { name: 'Workspace files' });
  const split = page.getByRole('button', { name: 'Split editor and preview', exact: true });
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  await split.click();
  await page.setViewportSize({ width: 1184, height: 800 });
  await expect(split).toHaveAttribute('aria-pressed', 'true', { timeout: 1500 });
  await expect(heading).toBeInViewport();
  await expect(files).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 800 });
  if (await files.isVisible()) await files.click();
  await page.getByRole('button', { name: 'Hide files panel' }).click();
  await page.setViewportSize({ width: 1220, height: 800 });
  await files.click();
  await expect(tree).toBeInViewport({ ratio: 0.99, timeout: 1500 });
  await expect(page.getByTestId('preview')).toBeHidden();
  await expect(split).toBeVisible();
  await page.getByRole('button', { name: 'Show preview', exact: true }).click();
  await split.click();
  await expect(page.getByTestId('editor')).toBeInViewport();
  await expect(heading).toBeInViewport();
  await expect(page.getByTestId('ai-panel')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Show files panel' })).toBeInViewport();
  expect(await live.evaluate((n) => n.isConnected)).toBe(true);
  await page.setViewportSize({ width: 880, height: 740 });
  await expect(split).toBeHidden();
});

test('model setup applies all catalog drafts and limits from the end of the form', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const panel = page.getByTestId('ai-panel');
  await panel.getByRole('button', { name: 'Set up model' }).click();
  await expect(panel.getByText(/OpenAI-compatible provider/)).toBeVisible();
  await expect(panel.getByText('Required', { exact: true })).toHaveCount(2);
  const apply = panel.locator('button[type=submit]:visible');
  const add = panel.getByRole('button', { name: 'Add model', exact: true });
  const limits = panel.getByRole('heading', { name: 'Run limits' });
  expect.soft((await box(limits)).bottom).toBeLessThan((await box(apply)).top);
  expect.soft((await box(limits)).top - (await box(add)).bottom).toBeGreaterThanOrEqual(24);
  await expect
    .soft(panel.locator('#rf-add-hint'))
    .toHaveText('Complete the connection to add another.', { timeout: 600 });
  await expect.soft(add).toBeInViewport({ ratio: 0.99, timeout: 750 });
  const catalog = panel.getByRole('heading', { name: 'Model catalog', exact: true });
  await expect.soft(catalog).toBeInViewport({ ratio: 0.99, timeout: 750 });
  expect
    .soft(
      (await box(apply)).top - (await box(panel.getByLabel('Tool limit', { exact: true }))).bottom,
    )
    .toBeGreaterThanOrEqual(24);
  await expect(apply).toHaveAccessibleDescription('Enter a base URL and model ID to apply.');
  await expect(add).toBeDisabled();
  await expect.soft(add).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)', { timeout: 750 });
  await expect(add).toHaveAccessibleDescription(/base URL and model ID/i, { timeout: 1000 });
  const surface = () => add.evaluate((el) => getComputedStyle(el).backgroundColor);
  const disabled = await surface();
  await panel.getByLabel('Base URL', { exact: true }).fill('/v1');
  await panel.getByLabel('Model', { exact: true }).fill('local');
  await expect(apply).toBeEnabled();
  await expect
    .soft(apply)
    .toHaveAccessibleDescription('Starts a new chat with local.', { timeout: 800 });
  await expect.soft(add).toHaveText('Add model', { useInnerText: true, timeout: 700 });
  await expect
    .soft(add)
    .toHaveAccessibleDescription('Add creates a draft. Apply saves all models.', { timeout: 600 });
  await expect
    .soft(panel.getByText('Add creates a draft. Apply saves all models.'))
    .toBeInViewport({ ratio: 0.99, timeout: 700 });
  const field = await box(panel.getByLabel('Model', { exact: true }));
  expect.soft((await box(apply)).left).toBe(field.left);
  expect.soft((await box(apply)).right).toBe(field.right);
  expect.soft((await box(add)).right).toBe(field.right);
  expect.soft((await box(add)).width).toBeLessThan(field.width / 2);
  expect.soft((await box(catalog)).left).toBe(field.left);
  expect.soft((await box(add)).left - (await box(catalog)).right).toBeGreaterThanOrEqual(8);
  const advanced = panel.getByText('Advanced catalog', { exact: true });
  await expect.soft(advanced).toBeInViewport({ ratio: 0.99, timeout: 700 });
  const settings = panel.locator('form.rf-ai__settings');
  const fields = settings.locator('fieldset');
  for (const height of [800, 768, 720]) {
    await page.setViewportSize({ width: 1280, height });
    for (const control of [advanced, apply, panel.locator('#rf-apply-hint')]) {
      await expect.soft(control).toBeInViewport({ ratio: 0.99, timeout: 600 });
    }
    for (const group of [fields, settings]) {
      expect
        .soft(await group.evaluate((el) => el.scrollHeight - el.clientHeight), String(height))
        .toBe(0);
    }
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.soft(apply).toBeInViewport({ ratio: 0.99, timeout: 600 });
  await advanced.click();
  const json = panel.getByLabel('Model catalog (JSON)', { exact: true });
  await json.focus();
  await expect(json).toBeInViewport({ ratio: 0.99 });
  await expect.soft(apply).toBeInViewport({ ratio: 0.99, timeout: 600 });
  expect.soft((await box(json)).bottom).toBeLessThan((await box(apply)).top);
  await advanced.click();
  await panel.getByLabel('Base URL', { exact: true }).focus();
  const idField = panel.getByLabel('Model', { exact: true });
  const longID = `provider/${'m'.repeat(1000)}`;
  await idField.fill(longID);
  await expect.soft(idField).toBeInViewport({ ratio: 0.99, timeout: 900 });
  await expect.soft(apply).toHaveAccessibleDescription(`Starts a new chat with ${longID}.`);
  await expect.soft(panel.locator('#rf-apply-hint')).toBeInViewport({ ratio: 0.99, timeout: 600 });
  expect.soft((await box(panel.locator('#rf-apply-hint'))).height).toBeLessThanOrEqual(34);
  await idField.fill('local');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(panel.getByLabel('Time limit (seconds)', { exact: true })).toHaveValue('600');
  const limitsRow = panel.locator('.rf-ai__limits label');
  expect.soft((await box(limitsRow.first())).width).toEqual((await box(limitsRow.last())).width);
  await expect.poll(surface, { timeout: 1200 }).not.toBe(disabled);
  await add.click();
  const selected = panel.getByLabel('Edit model', { exact: true });
  await expect(selected).toBeVisible();
  await expect(selected).toHaveValue('model-2');
  await expect
    .soft(panel.getByRole('heading', { name: 'Connection' }))
    .toBeInViewport({ ratio: 0.99, timeout: 750 });
  expect.soft(await settings.evaluate((el) => el.scrollTop)).toBe(0);
  expect.soft(await fields.evaluate((el) => el.scrollTop)).toBe(0);
  await expect.soft(advanced).toBeInViewport({ ratio: 0.99, timeout: 750 });
  await page.setViewportSize({ width: 620, height: 720 });
  await expect(advanced).toBeInViewport({ ratio: 0.99, timeout: 750 });
  expect.soft(await settings.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  expect.soft(await fields.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  const model = panel.getByLabel('Model', { exact: true });
  await expect(model).toBeFocused({ timeout: 1200 });
  await expect(model).toBeInViewport({ ratio: 0.99 });
  expect(
    await model.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
    ),
  ).toBe('model-2');
  await expect
    .soft(apply)
    .toHaveAccessibleDescription('Starts a new chat with model-2.', { timeout: 800 });
  await selected.selectOption('local');
  await expect
    .soft(apply)
    .toHaveAccessibleDescription('Starts a new chat with local.', { timeout: 800 });
});

test('typing a longer model ID keeps editing the new row when it shares a prefix', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const panel = page.getByTestId('ai-panel');
  await panel.getByRole('button', { name: 'Set up model' }).click();
  const url = panel.getByLabel('Base URL', { exact: true });
  const id = panel.getByLabel('Model', { exact: true });
  // Model editing must work at the ES2022 browser floor (ADR-0469).
  expect(await page.evaluate(() => Reflect.deleteProperty(Array.prototype, 'with'))).toBe(true);
  await url.fill('/first');
  await id.fill('local');
  const add = panel.getByRole('button', { name: 'Add model', exact: true });
  await expect(add).toBeEnabled();
  await add.click();
  await url.fill('/second');
  await id.fill('local');
  await expect.soft(url).toHaveValue('/second', { timeout: 500 });
  const select = panel.getByLabel('Edit model', { exact: true });
  expect.soft(await select.evaluate((el: HTMLSelectElement) => el.selectedIndex)).toBe(1);
  await id.press('End');
  await id.pressSequentially('-large');
  await expect(id).toHaveValue('local-large');
  await expect.soft(select).toHaveValue('local-large', { timeout: 550 });
  await expect(panel.locator('button[type=submit]:visible')).toBeInViewport({ ratio: 0.99 });
  await panel.getByText('Advanced catalog', { exact: true }).click();
  const catalog = JSON.parse(
    await panel.getByLabel('Model catalog (JSON)', { exact: true }).inputValue(),
  );
  expect(catalog).toMatchObject([
    { id: 'local', baseUrl: '/first' },
    { id: 'local-large', baseUrl: '/second' },
  ]);
  await panel.getByRole('button', { name: 'Apply and reset chat', exact: true }).click();
  await expect(panel.getByLabel('Chat model', { exact: true })).toHaveValue('local-large');
});
test('terminal help has a visible label separate from window controls', async ({ page }) => {
  await bootProjectFiles(page);
  const summary = page.getByTestId('terminal-mode-hint').locator('summary').first();
  await expect(summary).toHaveText('Help');
  for (const width of [1280, 1024, 800]) {
    await page.setViewportSize({ width, height: 768 });
    const collapse = page.getByRole('button', { name: 'Collapse panel' });
    await expect
      .poll(async () => (await box(collapse)).left - (await box(summary)).right)
      .toBeGreaterThanOrEqual(8);
    await expect(page.getByRole('button', { name: 'New terminal' })).toBeInViewport();
  }
});
