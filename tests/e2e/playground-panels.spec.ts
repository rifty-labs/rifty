import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
} from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

test('a late Cyrillic font preserves terminal cell widths and word selection', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  await openShellTerminal(page);
  await runTerminalLineSettled(page, 'echo WWWWWWWWW');
  await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe('loaded');
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested = false;
  await page.route('**/fonts/*-cyr.woff2', async (route) => {
    requested = true;
    await gate;
    await route.continue();
  });
  const rows = page.getByTestId('terminal').locator('.xterm-rows > div');
  const word = rows.filter({ hasText: /^Кириллица$/ });
  try {
    await runTerminalLineSettled(page, 'echo Кириллица');
    await expect(word).toBeVisible();
    await expect.poll(() => requested).toBe(true);
  } finally {
    release();
  }
  await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe('loaded');
  expect(
    await word.evaluate((el) => {
      const style = getComputedStyle(el);
      return document.fonts.check(`${style.fontSize} ${style.fontFamily}`, 'Кириллица');
    }),
  ).toBe(true);
  const bounds = (el: Element) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  };
  const latin = await rows.filter({ hasText: /^WWWWWWWWW$/ }).evaluate(bounds);
  await expect.poll(async () => (await word.evaluate(bounds)).width).toBeCloseTo(latin.width, 0);
  const at = await word.evaluate(bounds);
  await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2);
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Кириллица');
});

test('a partially typed command survives the transition from desktop to a compact header', async ({
  page,
}) => {
  const unowned: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('computations created outside')) unowned.push(message.text());
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await openShellTerminal(page);
  const terminal = page.getByTestId('terminal');
  await terminal.click();
  await page.keyboard.insertText('echo before-after');
  const rows = terminal.locator('.xterm-rows > div');
  await expect(rows.filter({ hasText: 'echo before-after' })).toBeVisible();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  for (const width of [799, 760, 800, 720, 620]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(terminal).toBeInViewport();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByTestId('preview')).toBeVisible();
  }
  await page.keyboard.insertText('resize-');
  await expect(rows.filter({ hasText: '> echo before-resize-after' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(rows.filter({ hasText: /^before-resize-after$/ })).toBeVisible();
  expect(unowned).toEqual([]);
});

test('browser details refresh site usage on open and explain a missing estimate', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  const badge = page.locator('[data-storage-badge]');
  const details = page.getByRole('region', { name: 'Browser details' });
  const usage = details.locator('.rf-browser-details__usage');
  await badge.click();
  await expect(usage).toContainText(/Site storage · [1-9]/, { timeout: 3000 });
  const before = await usage.innerText();
  await page.keyboard.press('Escape');
  const file = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const name = crypto.randomUUID();
    const entry = await root.getFileHandle(name, { create: true });
    const stream = await entry.createWritable();
    await stream.write(new Uint8Array(2 * 1024 * 1024));
    await stream.close();
    return name;
  });
  try {
    await badge.click();
    await expect(usage).toContainText(/Site storage · [1-9]/);
    expect(await usage.innerText()).not.toBe(before);
  } finally {
    await page.evaluate(
      async (name) => (await navigator.storage.getDirectory()).removeEntry(name),
      file,
    );
  }
  await page.keyboard.press('Escape');
  await page.evaluate(() =>
    Object.defineProperty(navigator.storage, 'estimate', { value: undefined }),
  );
  await badge.click();
  await expect(details).toContainText('Site storage estimate unavailable');
  await expect(details.getByRole('button', { name: 'Stop project' })).toBeEnabled();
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
  for (const width of [720, 779, 799]) {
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

test('marking a file dirty never sends its neighbours to the tab picker', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  const strip = page.getByRole('tablist', { name: 'Open editors' });
  await expect(strip.getByRole('tab', { name: 'workspace.css' })).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  // The marker disappears as soon as the edit reaches the filesystem.
  const sample = await strip.evaluateHandle((el) => {
    const positions = () =>
      Array.from(el.children, (tab) => {
        const { x, y, width } = tab.getBoundingClientRect();
        return [x, y, width];
      });
    const clean = positions();
    const marked = new Promise<number[][]>((resolve) => {
      const changes = new MutationObserver(() => {
        const dot = el.querySelector('.rf-tab__dot[data-dirty="true"]');
        if (!dot?.getBoundingClientRect().width) return;
        changes.disconnect();
        resolve(positions());
      });
      changes.observe(el, { childList: true, attributes: true, subtree: true });
    });
    return { clean, marked };
  });
  await page.keyboard.insertText('// edited\n');
  const { clean, marked } = await sample.evaluate(async (s) => ({
    clean: s.clean,
    marked: await s.marked,
  }));
  await sample.dispose();
  expect(marked).toEqual(clean);
});

test('hover emphasizes the visible close button without moving the filename or its neighbours', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await bootProjectFiles(page);
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  const editors = page.getByRole('tablist', { name: 'Open editors' });
  const css = editors.getByRole('tab', { name: /^workspace\.css/ });
  const close = css.getByRole('button', { name: /^Close / });
  const labels = () =>
    editors
      .locator('.rf-tab__label')
      .evaluateAll((nodes) => nodes.map((item) => item.getBoundingClientRect().x));
  const before = await labels();
  const idle = await close.evaluate((node) => Number(getComputedStyle(node).opacity));
  expect.soft(idle).toBeGreaterThanOrEqual(0.6);
  expect.soft(idle).toBeLessThan(1);
  await css.hover();
  await expect(close).toHaveCSS('opacity', '1');
  expect(await labels()).toEqual(before);
  await close.click();
  await expect(css).toHaveCount(0);
  await expect(editors.getByRole('tab', { name: /^main\.js/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('narrow Split keeps the server, selected shell and all controls in one row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeAttached({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  const tabs = page.getByRole('tablist', { name: 'Console tabs' });
  const server = tabs.getByRole('tab', { name: 'Terminal', exact: true });
  const shell = tabs.getByRole('tab', { name: 'Shell 1', exact: true });
  await add.click();
  await expect.soft(add).toHaveText('New terminal', { useInnerText: true, timeout: 900 });
  for (let i = 0; i < 3; i++) await add.click();
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  await picker.selectOption({ label: 'Shell 1' });
  await expect.soft(picker.locator('..')).toContainText('5 terminals', {
    useInnerText: true,
    timeout: 900,
  });
  await expect(shell).toHaveAttribute('aria-selected', 'true');
  const row = page.getByTestId('terminal').locator('.xterm-rows > div').first();
  await expect(row).toBeVisible();
  expect
    .soft(await row.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize)))
    .toBeGreaterThanOrEqual(13);
  await expect.soft(server).toBeInViewport({ ratio: 0.99, timeout: 900 });
  await expect(shell).toBeInViewport({ ratio: 0.99 });
  const stopServer = server.locator('..').getByRole('button', { name: /^Close / });
  expect
    .soft(await stopServer.evaluate((node) => Number(getComputedStyle(node).opacity)))
    .toBeGreaterThanOrEqual(0.6);
  const problems = page.getByTestId('problems-tab');
  const items = (await tabs.boundingBox())!;
  expect.soft((await problems.boundingBox())!.y).toEqual(items.y);
  const create = (await add.boundingBox())!;
  expect.soft(create.y).toBeGreaterThanOrEqual(items.y);
  expect.soft(create.y + create.height).toBeLessThanOrEqual(items.y + items.height);
  expect.soft((await page.getByTestId('terminal-panel').boundingBox())!.width).toBe(720);
  await expect.soft(add).toHaveText('New terminal', { useInnerText: true, timeout: 900 });
  await problems.click();
  await expect(problems).toHaveAttribute('aria-selected', 'true');
  await shell.click();
  await expect(shell).toHaveAttribute('aria-selected', 'true');
  const help = page.locator('.rf-terminal-slot[data-active=true] summary');
  await expect(help).toHaveAccessibleName('Shell input help');
  expect.soft((await help.boundingBox())!.x - create.x - create.width).toBeGreaterThanOrEqual(16);
  await help.click();
  await expect(page.locator('.rf-terminal-modehint[open]')).toContainText('Ctrl+C');
  await page.keyboard.press('Escape');
  const handle = page.getByRole('separator', { name: /^Resize console/ });
  await handle.press('Home');
  const consolePanel = page.getByTestId('terminal-panel');
  expect((await consolePanel.locator('.rf-console__head').boundingBox())!.height).toBeLessThan(45);
  await expect(shell).toBeInViewport({ ratio: 0.99 });
  await picker.selectOption({ label: 'Terminal' });
  await expect(server).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('terminal')).toBeInViewport();
});

test('switching a single pane keeps code and the running page at the same top edge', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await bootProjectFiles(page);
  await expect(page.getByRole('button', { name: 'Open preview in new tab' })).toBeEnabled({
    timeout: 60_000,
  });
  const editor = page.getByTestId('editor');
  const preview = page.getByTestId('preview').locator('iframe');
  const top = (await editor.boundingBox())!.y;
  const link = page.getByRole('button', { name: 'Open preview in new tab' });
  expect.soft(top).toBeLessThanOrEqual(120);
  expect.soft((await link.boundingBox())!.height).toBeLessThanOrEqual(28);
  const opened = page.waitForEvent('popup');
  await link.press('Enter');
  const tab = await opened;
  try {
    await expect(
      tab.frameLocator('iframe').getByRole('heading', { name: 'Workspace anatomy' }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await tab.close();
  }
  await page.getByRole('button', { name: 'Show preview', exact: true }).click();
  await expect(preview).toBeVisible();
  expect.soft((await preview.boundingBox())!.y).toEqual(top);
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  expect((await editor.boundingBox())!.y).toEqual(top);
});

test('the first frame of a window resize already gives the editor its new column', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  await expect(page.getByTestId('preview').locator('iframe')).toBeVisible({ timeout: 60_000 });
  const editor = page.locator('.rf-editorslot');
  await expect.poll(() => editor.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(500);
  for (const width of [800, 620, 1024]) {
    const first = await editor.evaluateHandle((el) => ({
      frame: new Promise<number>((resolve) => {
        window.addEventListener(
          'resize',
          () => requestAnimationFrame(() => resolve(el.clientWidth)),
          {
            once: true,
          },
        );
      }),
    }));
    await page.setViewportSize({ width, height: 768 });
    const beforePaint = await first.evaluate((sample) => sample.frame);
    await first.dispose();
    const settled = await editor.evaluate(
      (el) =>
        new Promise<number>((resolve) => requestAnimationFrame(() => resolve(el.clientWidth))),
    );
    expect.soft(beforePaint, `${width}px`).toBe(settled);
  }
});

test('the active file always has a discoverable close button before hover', async ({ page }) => {
  await bootProjectFiles(page);
  await page.evaluate(() => document.fonts.ready);
  const active = page.locator('.rf-tab[aria-selected="true"]');
  const close = active.getByRole('button', { name: /^Close / });
  await page.mouse.move(0, 0);
  for (const width of [1024, 800, 620, 490, 390]) {
    await page.setViewportSize({ width, height: 768 });
    await expect.soft(close).toHaveCSS('opacity', '1', { timeout: 800 });
    // Read both edges together: a resize can move the entire tab between browser calls.
    const [end, start] = await close.evaluate(
      (button) =>
        [
          button.closest('[role=tab]')!.querySelector('.rf-tab__label')!.getBoundingClientRect()
            .right,
          button.getBoundingClientRect().left,
        ] as const,
    );
    expect.soft(start, `${width}px`).toBeGreaterThanOrEqual(end);
  }
  await page.setViewportSize({ width: 1024, height: 768 });
  await active.focus();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await close.press('Enter');
  await expect(page.getByRole('tab', { name: /^main\.js/ })).toHaveCount(0);
});

test('Git aligns actions across short and wrapped paths and keeps Discard separate', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  for (const file of ['main.js', 'project-summary.js']) {
    await page.getByRole('tab', { name: file }).click();
    await page.getByTestId('editor').locator('.view-line').first().click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText('// updated\n');
  }
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  await page.getByRole('button', { name: 'Stage src/main.js', exact: true }).click();
  const unstage = page.getByRole('button', { name: 'Unstage src/main.js', exact: true });
  const stage = page.getByRole('button', { name: 'Stage src/project-summary.js', exact: true });
  const discard = page.getByRole('button', { name: 'Discard src/project-summary.js' });
  await expect(unstage).toBeVisible({ timeout: 30000 });
  await expect(stage).toBeVisible({ timeout: 30000 });
  const short = page.locator('.rf-scm__path').filter({ hasText: 'src/main.js' });
  const long = page.locator('.rf-scm__path').filter({ hasText: 'src/project-summary.js' });
  for (const narrow of [false, true]) {
    if (narrow) await page.getByRole('separator', { name: 'Resize sidebar' }).press('Home');
    const file = (await short.boundingBox())!;
    const undo = (await unstage.boundingBox())!;
    const first = (await discard.boundingBox())!;
    const last = (await stage.boundingBox())!;
    if (narrow) expect.soft(undo.y).toBeGreaterThan(file.y + file.height);
    else {
      expect.soft(undo.y + undo.height / 2).toEqual(file.y + file.height / 2);
      const path = (await long.boundingBox())!;
      expect.soft(last.y + last.height / 2).toEqual(path.y + path.height / 2);
      const name = long.getByText('project-summary.js', { exact: true });
      await expect(name).toBeVisible({ timeout: 1200 });
      const title = (await name.boundingBox())!;
      const folder = (await long.getByText('src/', { exact: true }).boundingBox())!;
      expect.soft(title.height).toBeLessThanOrEqual(18);
      expect.soft(title.y + title.height).toBeLessThanOrEqual(folder.y);
      expect.soft(title.x).toBe(folder.x);
      expect.soft(first.x - title.x - title.width).toBeGreaterThanOrEqual(10);
      await expect(
        page.getByRole('button', { name: 'src/project-summary.js', exact: true }),
      ).toBeVisible();
      const staged = (await page.locator('.rf-scm__row', { has: unstage }).boundingBox())!;
      const unstaged = (await page.locator('.rf-scm__row', { has: stage }).boundingBox())!;
      expect.soft(staged.height).toBe(unstaged.height);
      expect.soft(staged.y + staged.height - undo.y).toBe(unstaged.y + unstaged.height - last.y);
      const space = await unstage.evaluate((button) => {
        const contents = document.createRange();
        contents.selectNodeContents(button);
        const outer = button.getBoundingClientRect();
        const inner = contents.getBoundingClientRect();
        return Math.min(inner.left - outer.left, outer.right - inner.right);
      });
      expect.soft(space).toBeGreaterThanOrEqual(5);
    }
    expect.soft(undo.x).toBe(last.x);
    const message = (await page.getByLabel('Commit message').boundingBox())!;
    expect.soft(undo.x + undo.width).toBe(message.x + message.width);
    expect.soft(last.x - first.x - first.width).toBeGreaterThanOrEqual(12);
    await expect.soft(discard).toBeInViewport({ ratio: 0.99 });
  }
});

test('in a compact Git panel the first file keeps its actions when another file changes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const edit = async () => {
    await page.getByTestId('editor').locator('.view-line').first().click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText('// note\n');
  };
  await edit();
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  const stage = page.getByRole('button', { name: 'Stage src/main.js', exact: true });
  await expect(stage).toBeVisible({ timeout: 30_000 });
  const discard = page.getByRole('button', { name: 'Discard src/main.js' });
  const path = page.locator('.rf-scm__path').filter({ hasText: 'src/main.js' });
  const filename = (await path.boundingBox())!;
  const first = (await discard.boundingBox())!;
  const last = (await stage.boundingBox())!;
  const row = (await page.locator('.rf-scm__row', { has: stage }).boundingBox())!;
  expect.soft(row.height).toBeLessThanOrEqual(36);
  expect.soft(first.height).toBeGreaterThanOrEqual(24);
  expect.soft(first.y + first.height / 2).toEqual(filename.y + filename.height / 2);
  expect.soft(first.x - filename.x - filename.width).toBeGreaterThanOrEqual(10);
  expect.soft(first.width).toBeGreaterThanOrEqual(56);
  expect.soft(await path.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect.soft(last.x - first.x - first.width).toBeGreaterThanOrEqual(12);
  await stage.click();
  const undo = page.getByRole('button', { name: 'Unstage src/main.js' });
  await expect(undo).toBeVisible({ timeout: 30_000 });
  const position = await undo.boundingBox();
  expect.soft(position).toEqual(last);
  await page.getByRole('tab', { name: 'project-summary.js' }).click();
  await edit();
  await expect(page.getByRole('button', { name: 'Stage src/project-summary.js' })).toBeVisible({
    timeout: 30_000,
  });
  expect.soft(await undo.boundingBox()).toEqual(position);
  await expect.soft(undo.locator('svg')).toBeVisible();
});

test('Git keeps ten short paths and history visible across both change groups', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await openShellTerminal(page);
  await runTerminalLineSettled(
    page,
    `node -e "for(let i=0;i<10;++i)require('fs').writeFileSync('src/btn'+i+'.js','export default '+i)"`,
    60_000,
  );
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  await expect(page.locator('.rf-scm__row')).toHaveCount(10, { timeout: 15_000 });
  for (const i of [0, 1, 2])
    await page.getByRole('button', { name: `Stage src/btn${i}.js`, exact: true }).click();
  await expect(page.getByRole('button', { name: /^Unstage src\// })).toHaveCount(3);
  await expect(page.getByRole('button', { name: /^Stage src\// })).toHaveCount(7);
  await expect(page.locator('.rf-scm__history')).toBeInViewport({ ratio: 0.99, timeout: 1500 });
  await expect(page.getByLabel('Commit message')).toBeInViewport({ ratio: 0.99 });
});

test('Git explains what is missing and commits only staged changes by keyboard', async ({
  page,
}) => {
  await bootProjectFiles(page);
  // Check the inline actions with space for both the full path and controls.
  await page.getByRole('separator', { name: 'Resize sidebar' }).press('End');
  const git = page.getByRole('tab', { name: 'GIT', exact: true });
  await git.click();
  const message = page.getByRole('textbox', { name: 'Commit message' });
  const commit = page.getByRole('button', { name: 'Commit', exact: true });
  await message.fill('Summarize project files');
  await expect(commit).toBeDisabled({ timeout: 1500 });
  await expect(commit).toHaveAccessibleDescription('Working tree clean');
  await message.press('Control+Enter');
  await expect(message).toHaveValue('Summarize project files');
  await expect(page.locator('.rf-toast')).toHaveCount(0);

  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// Project overview\n');
  await git.click();
  const stage = page.getByRole('button', { name: 'Stage src/main.js', exact: true });
  await expect(stage).toBeVisible({ timeout: 30000 });
  await expect(stage).toHaveText('Stage');
  const discard = page.getByRole('button', { name: 'Discard src/main.js' });
  await expect(discard).toHaveText('Discard');
  const path = page.locator('.rf-scm__path', { hasText: 'src/main.js' });
  expect(await path.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  expect((await stage.boundingBox())!.y).toBeLessThan((await path.boundingBox())!.y + 10);
  const label = (await path.boundingBox())!;
  expect.soft((await discard.boundingBox())!.x - label.x - label.width).toBeGreaterThanOrEqual(10);
  const hint = (await message.boundingBox())!;
  const action = (await stage.boundingBox())!;
  expect.soft(action.x + action.width).toBeLessThanOrEqual(hint.x + hint.width);
  expect((await stage.boundingBox())!.x - (await discard.boundingBox())!.x).toBeGreaterThanOrEqual(
    54,
  );
  await expect(commit).toHaveAccessibleDescription('Stage changes to commit');
  await stage.click();
  await expect(commit).toHaveAccessibleDescription('Enter a commit message');
  await message.fill('Summarize project files');
  await expect(commit).toBeEnabled();
  const unstage = page.getByRole('button', { name: 'Unstage src/main.js' });
  await expect(unstage).toHaveText('Unstage');
  await unstage.click();
  await expect(stage).toBeVisible();
  await expect(commit).toBeDisabled();
  await stage.click();
  await expect(commit).toBeEnabled();
  await message.press('Control+Enter');
  await expect(page.locator('.rf-scm__history')).toContainText('Summarize project files');
  await expect(message).toHaveValue('');
  await expect(commit).toBeDisabled();
  await expect(commit).toHaveAccessibleDescription('Working tree clean');
});

test('both output panes have room for content and a shared resize handle in narrow Split', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const area = (await page.locator('main.rf-editorarea').boundingBox())!;
  const content = page.getByTestId('preview').locator('iframe');
  await expect(
    content.contentFrame().getByRole('heading', { name: 'Workspace anatomy' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(content).toBeVisible({ timeout: 60_000 });
  expect((await content.boundingBox())!.height).toBeGreaterThanOrEqual(area.height * 0.55);
  const terminal = (await page.getByTestId('terminal-panel').boundingBox())!;
  expect.soft(terminal.height).toBeLessThanOrEqual(area.height * 0.28);
  const separator = page.getByRole('separator', { name: /^Resize console/ });
  await expect(separator).toBeInViewport();
  const grip = separator.locator('.rf-splitter__grip');
  const idle = await grip.evaluate((el) => getComputedStyle(el).backgroundColor);
  await separator.press('ArrowUp');
  await expect(grip).not.toHaveCSS('background-color', idle, { timeout: 1200 });
});

test('the output resize grip does not cover text in the editor', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const handle = page.getByRole('separator', { name: /^Resize console/ });
  const grip = (await handle.locator('.rf-splitter__grip').boundingBox())!;
  expect.soft(grip.width).toBe(720);
  expect.soft(grip.height).toBeGreaterThanOrEqual(4);
  const code = (await page.getByTestId('editor').boundingBox())!;
  const preview = (await page.getByTestId('preview').boundingBox())!;
  expect.soft(grip.x).toBe(code.x);
  expect.soft(grip.x + grip.width).toBe(preview.x + preview.width);
  expect.soft(grip.y).toBeGreaterThanOrEqual(code.y + code.height);
  expect.soft(grip.y).toBeGreaterThanOrEqual(preview.y + preview.height);
  const terminal = (await page.getByTestId('terminal-panel').boundingBox())!;
  expect.soft(grip.y + grip.height).toBeLessThanOrEqual(terminal.y);
  const y = grip.y + grip.height / 2;
  await page.mouse.move(610, y);
  await page.mouse.down();
  await page.mouse.move(610, y - 32);
  await page.mouse.up();
  await expect
    .poll(async () => (await page.getByTestId('terminal-panel').boundingBox())!.height)
    .toBe(terminal.height + 32);
  await handle.press('Enter');
  await expect
    .poll(async () => (await page.getByTestId('terminal-panel').boundingBox())!.height)
    .toBe(terminal.height);
});

test('manual Split shares the available height evenly between source and output on a small screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const source = page.getByTestId('editor');
  const output = page.getByTestId('preview').locator('iframe');
  await expect(
    output.contentFrame().getByRole('heading', { name: 'Workspace anatomy' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(output).toBeVisible({ timeout: 60000 });
  await expect(source).toBeVisible();
  const src = await source.boundingBox();
  const result = await output.boundingBox();
  expect(Math.abs(src!.height - result!.height)).toBeLessThanOrEqual(18);
  await expect(page.getByTestId('terminal')).toBeInViewport();
});
