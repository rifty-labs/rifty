import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectFileTabClearance,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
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
  await expect(details.getByRole('button', { name: 'Export archive' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeHidden();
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

test('hover reveals Close without moving the extension or neighbouring filenames', async ({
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
  const extension = css.locator('.rf-tab__extension');
  await expect(extension).toHaveText('.css', { timeout: 750 });
  await expect.soft(close).toHaveCSS('opacity', '0', { timeout: 750 });
  const position = await close.boundingBox();
  const type = await extension.boundingBox();
  await css.hover();
  await expect(close).toHaveCSS('opacity', '1');
  await expect(extension).toBeVisible();
  expect.soft(await close.boundingBox()).toEqual(position);
  expect.soft(await extension.boundingBox()).toEqual(type);
  expect(await labels()).toEqual(before);
  await close.click();
  await expect(css).toHaveCount(0);
  await expect(editors.getByRole('tab', { name: /^main\.js/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('the first shell leaves New terminal reachable after closing the original server', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await openShellTerminal(page);
  const tabs = page.getByRole('tablist', { name: 'Console tabs' });
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  await expect(picker).toBeInViewport({ ratio: 0.99, timeout: 1200 });
  await picker.selectOption({ label: 'Project' });
  await tabs.getByRole('button', { name: 'Close Project and stop its running command' }).click();
  const first = tabs.getByRole('tab', { name: 'Terminal 1', exact: true });
  await first.click();
  await runTerminalLine(
    page,
    "node -e \"require('node:http').createServer((req,res)=>res.end('ok')).listen(30005)\"",
  );
  await expect(page.frameLocator('iframe[title="Preview port 30005"]').locator('body')).toHaveText(
    'ok',
    { timeout: 45000 },
  );
  const divider = page.getByRole('separator', { name: 'Resize console' });
  await divider.press('Shift+ArrowUp');
  await divider.press('Shift+ArrowUp');
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  const close = first.locator('..').getByRole('button', { name: /Close Terminal 1 and stop/ });
  for (let count = 1; count <= 5; count++) {
    if (count > 1) {
      await add.click();
      await expect(picker.getByRole('option').first()).toHaveAttribute('title', /node · Running/);
      await picker.selectOption({ label: 'Terminal 1' });
    }
    await expect.soft(first).toHaveAccessibleDescription(/node · Running/i);
    await expect.soft(first).toHaveText(/node.*Terminal 1/, { timeout: 700 });
    const caption = first.locator('.rf-terminal-tab__label');
    expect.soft(await caption.innerText()).toBe('Terminal 1');
    expect.soft(await caption.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    const box = (await close.boundingBox())!;
    expect.soft((await add.boundingBox())!.x - box.x - box.width).toBeGreaterThanOrEqual(4);
    await expect(first).toBeInViewport({ ratio: 0.99 });
    await expect(close).toBeInViewport({ ratio: 0.99 });
    await add.locator('svg').click({ trial: true, timeout: 1200 });
  }
  await first.click();
  await page.keyboard.press('Control+c');
  await expect(page.locator('.rf-livepill')).not.toHaveAttribute('data-state', 'running', {
    timeout: 15000,
  });
});

test('narrow Split keeps one session and fixed controls, then pins the project when expanded', async ({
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
  const server = tabs.getByRole('tab', { name: 'Project', exact: true });
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  const shell = tabs.getByRole('tab', { name: 'Terminal 1', exact: true });
  await page.evaluate(() => document.fonts.ready);
  const problems = page.getByTestId('problems-tab');
  const plus = add.locator('svg');
  const initial = (await plus.boundingBox())!;
  await expect.soft(add).toHaveText('New', { useInnerText: true, timeout: 600 });
  const positions = async () =>
    page.locator('.rf-console__head').evaluate((head) => {
      const box = head.getBoundingClientRect();
      return [
        box.height,
        ...Array.from(
          head.querySelectorAll(
            'button[data-testid=problems-tab],button.rf-terminal-action,button.rf-console__toggle,button.rf-pane-toggle',
          ),
          (el) => {
            // Creating more sessions must leave the plus under the pointer.
            const anchor = el.matches('.rf-terminal-action') ? el.querySelector('svg')! : el;
            const r = anchor.getBoundingClientRect();
            return [anchor.textContent, r.left - box.left, r.width, r.top - box.top, r.height];
          },
        ),
      ];
    });
  const controls = await positions();
  expect.soft(controls[0]).toBeLessThanOrEqual(44);
  const closeProject = server.locator('..').getByRole('button', { name: /^Close / });
  const projectAction = async () => {
    await expect.soft(server.locator('svg')).toBeInViewport({ ratio: 0.99, timeout: 600 });
    expect.soft(await closeProject.innerText()).toBe('');
    await expect.soft(closeProject.locator('svg')).toBeInViewport({ ratio: 0.99, timeout: 600 });
    expect
      .soft(await closeProject.locator('svg path').getAttribute('d'))
      .not.toBe(await page.locator('.rf-tab__close svg path').first().getAttribute('d'));
    await expect.soft(server.locator('.rf-terminal-tab__label')).toHaveText('Project');
    await expect.soft(server).toHaveText('Project', { useInnerText: true, timeout: 600 });
    await expect.soft(server).toHaveAccessibleDescription(/Project · Running/i, { timeout: 650 });
    const mark = (await server.locator('svg').boundingBox())!;
    const name = (await server.locator('.rf-terminal-tab__label').boundingBox())!;
    expect.soft(mark.y + mark.height / 2).toBeCloseTo(name.y + name.height / 2, 0);
    expect.soft(name.x - mark.x - mark.width).toBeGreaterThanOrEqual(5);
    const status = server.locator('.rf-terminal-status');
    expect.soft(await status.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    const tab = (await server.locator('..').boundingBox())!;
    const button = (await closeProject.boundingBox())!;
    const label = (await server.locator('.rf-terminal-tab__label').boundingBox())!;
    expect.soft(button.width).toBeGreaterThanOrEqual(24);
    expect.soft(button.width).toBeLessThanOrEqual(30);
    expect
      .soft(await closeProject.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    expect.soft(button.x - label.x - label.width).toBeGreaterThanOrEqual(6);
    expect.soft(tab.x + tab.width - button.x - button.width).toBeGreaterThanOrEqual(6);
    await expect.soft(closeProject).toHaveAttribute('title', 'Close and stop the running command');
  };
  await projectAction();
  await page.mouse.move(0, 0);
  await expect.soft(closeProject).toHaveCSS('opacity', '0', { timeout: 600 });
  const first = (await server.locator('..').boundingBox())!;
  const problemsText = (await problems.locator('.rf-terminal-tab__label').boundingBox())!;
  expect.soft(first.width).toBeLessThanOrEqual(118);
  expect.soft(first.x - problemsText.x - problemsText.width).toBeGreaterThanOrEqual(10);
  await server.hover();
  await expect.soft(closeProject).toHaveCSS('opacity', '1', { timeout: 600 });
  expect.soft(await server.locator('..').boundingBox()).toEqual(first);
  await page.mouse.move(0, 0);
  await server.focus();
  await expect.soft(closeProject).toHaveCSS('opacity', '1', { timeout: 600 });
  await page.keyboard.press('Tab');
  await expect(closeProject).toBeFocused();
  const tip = page.locator('.rf-terminal-close-hint');
  await expect.soft(tip).toBeInViewport({ ratio: 0.99, timeout: 700 });
  await expect.soft(tip).toContainText('Close terminal and stop command');
  await expect.soft(tip).toContainText('Stop project', { useInnerText: true, timeout: 550 });
  await expect.soft(tip).toContainText('keeps the terminal open');
  const warning = (await tip.boundingBox())!;
  expect.soft(warning.y + warning.height).toBeLessThan((await tabs.boundingBox())!.y);
  await page.keyboard.press('Escape');
  await expect.soft(tip).toBeHidden({ timeout: 700 });
  await expect.soft(server).toBeFocused({ timeout: 700 });
  const problemsLabel = page.getByTestId('problems-tab').getByText('Problems', { exact: true });
  await expect.soft(problemsLabel).toBeVisible({ timeout: 700 });
  expect.soft((await tabs.boundingBox())!.height).toBeGreaterThanOrEqual(29);
  for (let i = 0; i < 4; i++) {
    await add.click();
    await expect(add.locator('svg')).toBeInViewport({ ratio: 0.99 });
    expect.soft(await plus.boundingBox()).toEqual(initial);
    expect.soft((await add.boundingBox())!.width).toBeGreaterThanOrEqual(28);
    expect.soft(await positions()).toEqual(controls);
    await expect(picker).toBeInViewport({ ratio: 0.99, timeout: 1200 });
    await expect(picker.getByRole('option')).toHaveCount(i + 2);
    await expect(picker.getByRole('option').first()).toHaveAttribute('title', 'Running');
    await expect.soft(server).not.toBeInViewport({ timeout: 600 });
    if (i === 0) {
      await expect(page.getByTestId('problems-tab')).toBeInViewport({ ratio: 0.99 });
      await expect(page.getByTestId('problems-tab')).toHaveAccessibleName('Problems');
      await picker.selectOption({ label: 'Project' });
      await projectAction();
      await closeProject.hover();
      await expect.soft(tip).toBeInViewport({ ratio: 0.99, timeout: 700 });
      await server.hover();
      await expect(tip).toBeHidden();
      await picker.selectOption({ label: 'Terminal 1' });
      await expect
        .soft(shell.locator('.rf-terminal-tab__label'))
        .toHaveText('Terminal 1', { useInnerText: true, timeout: 650 });
      await expect.soft(shell).toHaveAccessibleDescription('Terminal 1 · Idle', { timeout: 700 });
      await expect.soft(shell.locator('svg')).toBeInViewport({ ratio: 0.99 });
      await expect(shell).toBeInViewport({ ratio: 0.99 });
    }
  }
  await picker.selectOption({ label: 'Project' });
  await projectAction();
  await picker.selectOption({ label: 'Terminal 1' });
  const caption = picker.locator('..').locator(':scope > span');
  await expect(picker.getByRole('option')).toHaveCount(5);
  await expect.soft(caption).toHaveText('All 5', {
    useInnerText: true,
    timeout: 900,
  });
  await expect(shell).toHaveAttribute('aria-selected', 'true');
  const row = page.getByTestId('terminal').locator('.xterm-rows > div').first();
  await expect(row).toBeVisible();
  expect
    .soft(await row.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize)))
    .toBeGreaterThanOrEqual(13);
  await expect(shell).toBeInViewport({ ratio: 0.99 });
  const closeShell = shell.locator('..').getByRole('button', { name: /^Close / });
  await expect(closeProject).toHaveAccessibleName(/stop its running command/);
  await expect(closeShell.locator('svg')).toBeInViewport({ ratio: 0.99 });
  await expect.soft(picker.locator('..')).not.toHaveCSS('box-shadow', 'none', { timeout: 700 });
  await expect.soft(picker).toHaveAccessibleDescription(/1 running/, { timeout: 600 });
  expect
    .soft(await caption.evaluate((el) => getComputedStyle(el, '::before').backgroundColor))
    .toBe('rgb(91, 215, 155)');
  await expect.soft(closeProject).not.toBeInViewport({ timeout: 600 });
  await expect.soft(closeShell).toHaveCSS('opacity', '1', { timeout: 600 });
  const items = (await tabs.boundingBox())!;
  expect.soft((await problems.boundingBox())!.y).toEqual(items.y);
  const create = (await add.boundingBox())!;
  const menu = (await picker.boundingBox())!;
  const active = (await shell.locator('..').boundingBox())!;
  expect.soft(menu.x - active.x - active.width).toBeGreaterThanOrEqual(8);
  expect.soft(menu.width).toBeGreaterThanOrEqual(50);
  expect.soft(create.x).toBeGreaterThanOrEqual(menu.x + menu.width + 8);
  expect.soft(initial.x - create.x).toBeGreaterThanOrEqual(7);
  expect.soft(create.width).toBeGreaterThanOrEqual(56);
  await expect.soft(add).toHaveText('New', { useInnerText: true, timeout: 500 });
  await picker.press('Tab');
  await expect.soft(add).toBeFocused({ timeout: 600 });
  expect.soft(create.y).toBeGreaterThanOrEqual(items.y);
  expect.soft(create.y + create.height).toBeLessThanOrEqual(items.y + items.height);
  expect.soft((await page.getByTestId('terminal-panel').boundingBox())!.width).toBe(479);
  await expect(add).toHaveAttribute('title', 'New terminal');
  expect.soft(Math.min(create.width, create.height)).toBeGreaterThanOrEqual(24);
  await expect(add.locator('svg')).toBeInViewport({ ratio: 0.99 });
  await problems.click();
  await expect(problems).toHaveAttribute('aria-selected', 'true');
  await shell.click();
  await expect(shell).toHaveAttribute('aria-selected', 'true');
  const help = page.locator('.rf-terminal-slot[data-active=true] summary');
  await expect(help).toHaveAccessibleName('Shell input help');
  expect
    .soft(
      (await help.locator('svg').boundingBox())!.x -
        (await add.locator('svg').boundingBox())!.x -
        (await add.locator('svg').boundingBox())!.width,
    )
    .toBeGreaterThanOrEqual(12);
  await help.click();
  await expect(page.locator('.rf-terminal-modehint[open]')).toContainText('Ctrl+C');
  await page.keyboard.press('Escape');
  const handle = page.getByRole('separator', { name: /^Resize console/ });
  await handle.press('Shift+ArrowUp');
  await handle.press('Shift+ArrowUp');
  const expanded = (await add.boundingBox())!;
  const busy = tabs.locator('.rf-terminal-tab[data-running=true]');
  const strip = (await tabs.boundingBox())!;
  await expect(picker).toBeInViewport({ ratio: 0.99, timeout: 1100 });
  expect.soft(await positions()).toEqual(controls);
  expect.soft(expanded.x).toBe(create.x);
  expect.soft((await plus.boundingBox())!.x).toBe(initial.x);
  expect.soft(expanded.y).toBeGreaterThanOrEqual(strip.y);
  expect.soft(expanded.y + expanded.height).toBeLessThanOrEqual(strip.y + strip.height);
  expect.soft(strip.height).toBeGreaterThanOrEqual(30);
  await expect.soft(problemsLabel).toBeVisible({ timeout: 700 });
  await picker.selectOption({ label: 'Project' });
  await projectAction();
  await expect
    .soft(server.locator('..'))
    .not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)', { timeout: 700 });
  const slot = (await server.boundingBox())!;
  expect.soft((await server.locator('..').boundingBox())!.width).toBe(first.width);
  expect.soft(slot.y).toBe((await problems.boundingBox())!.y);
  await picker.selectOption({ label: 'Terminal 1' });
  expect.soft(slot.y).toBe((await shell.boundingBox())!.y);
  const result = tabs.locator('[aria-selected=true] .rf-terminal-result');
  await expect(busy).toHaveCount(1);
  await expect(busy.getByRole('tab')).toHaveAccessibleName('Project');
  await expect.soft(server).toHaveAccessibleDescription(/running/i, { timeout: 700 });
  await problems.click();
  await expect(problems).toHaveAttribute('aria-selected', 'true');
  await expect(shell).toBeInViewport({ ratio: 0.99, timeout: 900 });
  await shell.click();
  await expect(shell).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('terminal')).toBeInViewport();
  for (const session of await tabs.getByRole('tab').all()) {
    await picker.selectOption({ label: (await session.getAttribute('aria-label'))! });
    await expect(session).toHaveAttribute('aria-selected', 'true');
    await expect.soft(session).toBeInViewport({ ratio: 0.99, timeout: 700 });
    if ((await session.getAttribute('aria-label')) !== 'Project')
      await expect.soft(server).not.toBeInViewport({ timeout: 700 });
    expect.soft(await positions()).toEqual(controls);
    const text = session.locator('.rf-terminal-tab__label');
    const name = (await session.getAttribute('aria-label'))!;
    expect.soft(name).toMatch(/^(Project|Terminal [1-4])$/);
    expect.soft(await text.innerText()).toBe(name);
    expect.soft((await session.boundingBox())!.y).toBe(slot.y);
    expect.soft((await session.boundingBox())!.height).toBe(slot.height);
    expect.soft(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect
      .soft(session.locator('..').getByRole('button', { name: /^Close / }))
      .toBeInViewport({ ratio: 0.99, timeout: 700 });
  }
  const edges = () =>
    tabs.evaluate((node) => Array.from(node.children, (tab) => tab.getBoundingClientRect().right));
  const empty = await edges();
  const last = tabs.getByRole('tab', { name: 'Terminal 4', exact: true });
  await last.click();
  await runTerminalLine(page, 'node -e "setInterval(()=>{}, 1000)"');
  await expect(busy).toHaveCount(2);
  await expect.soft(last).toHaveAccessibleDescription(/running/i, { timeout: 750 });
  await expect.soft(server).not.toBeInViewport({ timeout: 900 });
  await expect.soft(picker.getByRole('option').last()).toHaveAttribute('title', 'node · Running');
  await expect(last).toBeInViewport({ ratio: 0.99 });
  const end = last.locator('..').getByRole('button', { name: /^Close / });
  await expect(end.locator('svg')).toBeInViewport({ ratio: 0.99 });
  await expect(end).toHaveAccessibleName(/stop its running command/);
  expect((await end.boundingBox())!.width).toBeGreaterThanOrEqual(24);
  await expect.soft(last).toHaveText(/Terminal 4/, { useInnerText: true, timeout: 700 });
  expect.soft((await last.innerText()).match(/Terminal 4/g)).toHaveLength(1);
  await expect.soft(result).not.toContainText('Terminal 4', { useInnerText: true, timeout: 700 });
  await expect.soft(result).toContainText('node', { useInnerText: true, timeout: 700 });
  await expect.soft(result).not.toContainText('Interval');
  await expect.soft(result).toBeInViewport({ ratio: 0.99, timeout: 600 });
  expect.soft(await edges()).toEqual(empty);
  await page.keyboard.press('Control+c');
  await expect(busy).toHaveCount(1, { timeout: 15000 });
  await expect(busy.getByRole('tab')).toHaveAccessibleName('Project');
  expect.soft(await positions()).toEqual(controls);
  await expect(picker.getByRole('option').first()).toHaveAttribute('title', 'Running');
  await expect(last).toBeInViewport({ ratio: 0.99 });
  await expect.soft(result).toContainText(/Exit \d+/, { useInnerText: true, timeout: 700 });
  expect.soft(await result.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await expect
    .soft(last)
    .toHaveAttribute('title', /^Terminal 4 · node · Exit \d+$/, { timeout: 700 });
  expect.soft(await edges()).toEqual(empty);
  for (const item of [
    shell,
    tabs.getByRole('tab', { name: 'Terminal 2' }),
    tabs.getByRole('tab', { name: 'Terminal 3' }),
  ]) {
    await picker.selectOption({ label: (await item.getAttribute('aria-label'))! });
    await item.click();
    await runTerminalLineSettled(page, 'node -p "1+2"', 15000);
    await expect
      .soft(item)
      .toHaveAttribute('title', /^Terminal [123] · node · Exit 0$/u, { timeout: 700 });
    await expect.soft(item).toHaveAccessibleDescription(/node · Exit 0/, { timeout: 700 });
    await expect(item).toHaveAttribute('aria-selected', 'true');
    const mark = item.locator('svg');
    await expect.soft(mark).toBeInViewport({ ratio: 0.99, timeout: 650 });
    const summary = (await result.boundingBox())!;
    const label = (await item.locator('.rf-terminal-tab__label').boundingBox())!;
    expect.soft(summary.y + summary.height / 2).toBeCloseTo(label.y + label.height / 2, 0);
    expect.soft(strip.y + strip.height - summary.y - summary.height).toBeGreaterThanOrEqual(7);
    expect
      .soft(summary.x + summary.width)
      .toBeLessThanOrEqual((await item.locator('..').getByRole('button').boundingBox())!.x);
    const glyph = await mark.boundingBox();
    expect.soft(glyph?.y).toBeGreaterThanOrEqual(summary.y);
    expect
      .soft((glyph?.y ?? 0) + (glyph?.height ?? 0))
      .toBeLessThanOrEqual(summary.y + summary.height);

    await expect.soft(result).toContainText('Exit 0', { timeout: 700 });
    expect
      .soft(await item.locator('svg path').getAttribute('d'))
      .not.toBe(await server.locator('svg path').getAttribute('d'));
    expect.soft(await edges()).toEqual(empty);
  }
  await picker.selectOption({ label: 'Terminal 1' });
  const completed = await shell.locator('svg path').getAttribute('d');
  // The very next key can arrive before the next animation frame.
  const focusedSession = await shell.evaluate((trigger) => {
    if (!(trigger instanceof HTMLButtonElement)) throw new Error('Expected a terminal button');
    trigger.focus();
    trigger.click();
    return document.activeElement?.closest('.rf-terminal-slot')?.getAttribute('data-session-id');
  });
  expect.soft(focusedSession).toBe(await shell.getAttribute('data-session-id'));
  await shell.click();
  await runTerminalLineSettled(page, 'node -e "process.exit(7)"', 15000);
  await expect.soft(shell).toHaveAccessibleDescription(/node · Exit 7$/, { timeout: 700 });
  await expect.soft(result).toContainText('Exit 7', { timeout: 700 });
  expect.soft(await shell.locator('svg path').getAttribute('d')).not.toEqual(completed);
  await expect.soft(shell.locator('svg')).toHaveCSS('fill', 'none', { timeout: 500 });
  await expect.soft(shell.locator('svg')).not.toHaveCSS('stroke', 'none', { timeout: 500 });
  expect.soft(await edges()).toEqual(empty);
  await expect(picker).toBeInViewport({ ratio: 0.99, timeout: 600 });
  await expect(busy.getByRole('tab')).toHaveAccessibleName('Project');
  for (const session of await tabs.getByRole('tab').all()) {
    await picker.selectOption({ label: (await session.getAttribute('aria-label'))! });
    await expect(session).toBeInViewport({ ratio: 0.99 });
    expect
      .soft(await session.locator('.rf-terminal-tab__label').innerText())
      .toBe(await session.getAttribute('aria-label'));
  }
  await add.click();
  await expect(picker).toBeInViewport({ ratio: 0.99 });
  await expect(picker.getByRole('option')).toHaveCount(6);
  await page.setViewportSize({ width: 920, height: 760 });
  await page.getByRole('button', { name: 'Maximize terminal' }).click();
  await expect(server).toBeInViewport({ ratio: 0.99 });
  const pinned = (await server.boundingBox())!;
  await picker.selectOption({ label: 'Project' });
  await server.press('Tab');
  await expect(closeProject).toBeFocused();
  await expect(tip).toBeInViewport({ ratio: 0.99 });
  expect.soft((await tip.boundingBox())!.y).toBeGreaterThan(pinned.y + pinned.height);
  await page.keyboard.press('Escape');
  for (const label of ['Terminal 5', 'Project', 'Terminal 1']) {
    await picker.selectOption({ label });
    await expect(tabs.getByRole('tab', { name: label, exact: true })).toBeInViewport({
      ratio: 0.99,
    });
    await projectAction();
    expect.soft(await server.boundingBox()).toEqual(pinned);
  }
  await expect(shell).toHaveAttribute('aria-selected', 'true');
  expect
    .soft((await shell.locator('..').boundingBox())!.x)
    .toBeGreaterThan(
      (await closeProject.boundingBox())!.x + (await closeProject.boundingBox())!.width,
    );
  await page.getByRole('button', { name: 'Restore terminal layout' }).click();
  await page.setViewportSize({ width: 720, height: 760 });
  await handle.press('Home');
  const consolePanel = page.getByTestId('terminal-panel');
  expect((await consolePanel.locator('.rf-console__head').boundingBox())!.height).toBeLessThan(45);
  await expect(shell).toBeInViewport({ ratio: 0.99 });
  await picker.selectOption({ label: 'Project' });
  await expect(server).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('terminal')).toBeInViewport();
});

test('double-digit terminal names stay whole after their command finishes', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const grow = page.getByRole('separator', { name: 'Resize console' });
  await grow.press('Shift+ArrowUp');
  await grow.press('Shift+ArrowUp');
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  const tabs = page.getByRole('tablist', { name: 'Console tabs' });
  for (let i = 1; i <= 13; i++) {
    await add.click();
    if (i < 10)
      await tabs.getByRole('button', { name: `Close Terminal ${i}`, exact: true }).click();
  }
  await expect(page.getByRole('combobox', { name: 'Switch terminal' })).toBeVisible({
    timeout: 1200,
  });
  for (let i = 10; i <= 13; i++) {
    await page
      .getByRole('combobox', { name: 'Switch terminal' })
      .selectOption({ label: `Terminal ${i}` });
    const tab = tabs.getByRole('tab', { name: `Terminal ${i}`, exact: true });
    await tab.click();
    await runTerminalLineSettled(page, 'echo ready', 15000);
    await expect(tab).toHaveAttribute('title', /echo · Exit 0/);
    const name = tab.locator('.rf-terminal-tab__label');
    expect.soft(await name.evaluate((el) => el.scrollWidth - el.clientWidth), String(i)).toBe(0);
    await expect.soft(name).toHaveText(`Terminal ${i}`, { useInnerText: true, timeout: 450 });
    await expect.soft(tab).toBeInViewport({ ratio: 0.99 });
    await expect
      .soft(tab.locator('.rf-terminal-result'))
      .toContainText('Exit 0', { useInnerText: true, timeout: 450 });
    const text = await tab.innerText();
    expect.soft(text.split(await name.innerText())).toHaveLength(2);
    await expect.soft(tabs.locator('[aria-selected=true] .rf-terminal-result')).toHaveCount(1);
    const close = (await tab.locator('..').getByRole('button').boundingBox())!;
    const result = (await tab.locator('.rf-terminal-result').boundingBox())!;
    expect.soft(result.x + result.width).toBeLessThanOrEqual(close.x);
    expect
      .soft(
        await tab.locator('.rf-terminal-result').evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBe(0);
  }
  const last = tabs.getByRole('tab', { name: 'Terminal 13', exact: true });
  await runTerminalLineSettled(page, 'node -e "process.exit(130)"', 15000);
  await expect(last).toHaveAccessibleDescription(/node · Exit 130$/);
  for (const width of [720, 620, 1024, 1440, 320]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(last).toBeInViewport({ ratio: 0.99 });
    const label = last.locator('.rf-terminal-tab__label');
    const code = last.locator('.rf-terminal-result');
    expect
      .soft(await label.evaluate((el) => el.scrollWidth - el.clientWidth), String(width))
      .toBe(0);
    if (width !== 320) {
      await expect.soft(code).toHaveText('Exit 130', { useInnerText: true, timeout: 700 });
      expect
        .soft(await code.evaluate((el) => el.scrollWidth - el.clientWidth), String(width))
        .toBe(0);
    }
  }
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
  expect.soft((await link.boundingBox())!.height).toBe(32);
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
    await expectFileTabClearance(active);
  }
  await page.setViewportSize({ width: 1024, height: 768 });
  await active.focus();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await close.press('Enter');
  await expect(page.getByRole('tab', { name: /^main\.js/ })).toHaveCount(0);
});

test('the project prompt explains how to enter commands without changing terminal output', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const term = page.getByTestId('terminal');
  const note = term.locator('.rf-terminal__prompt-hint');
  await expect(term).toContainText('localhost:5174', { timeout: 60000 });
  await page.mouse.move(0, 0);
  await expect(note).toBeVisible();
  await expect.soft(note.locator('kbd')).toBeHidden({ timeout: 800 });
  const aligned = async () => {
    await term.hover();
    await expect(note.locator('kbd')).toBeVisible();
    await expect(note).toBeInViewport({ ratio: 0.99, timeout: 1800 });
    const prompt = (await term
      .locator('.xterm-rows > div')
      .filter({ hasText: /^>\s*$/u })
      .last()
      .boundingBox())!;
    const last = (await term.locator('.xterm-rows > div').last().boundingBox())!;
    const box = (await note.boundingBox())!;
    expect(Math.abs(prompt.y - box.y)).toBeLessThan(2);
    expect(Math.abs(last.y + last.height - box.y - box.height)).toBeLessThan(2);
    expect.soft(box.x).toBeCloseTo(prompt.x, 0);
    const surface = await note.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect.soft(surface).toBe('rgb(23, 26, 33)');
    expect(box.x + box.width).toBeLessThanOrEqual(prompt.x + prompt.width);
    const key = (await note.locator('kbd').boundingBox())!;
    expect(Math.abs(last.y + last.height / 2 - key.y - key.height / 2)).toBeLessThan(2);
    expect.soft(key.x - prompt.x).toBeGreaterThan(prompt.width / 2);
    expect.soft(await note.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none');
    expect.soft(box.x + box.width - key.x).toBeLessThan(130);
    expect(await terminalBuffer(page)).not.toContain('Ctrl+C to interrupt');
  };
  await aligned();
  await expect.soft(note).toHaveText('Ctrl+C to interrupt', { timeout: 750 });
  await expect(note.locator('kbd')).toHaveText('Ctrl+C', { timeout: 800 });
  await page.setViewportSize({ width: 320, height: 740 });
  await aligned();
  await page.setViewportSize({ width: 1280, height: 800 });
  await aligned();
  await term.click();
  await page.mouse.move(0, 0);
  await expect(note.locator('kbd')).toBeVisible();
  await page.keyboard.insertText('echo retained');
  await expect(note).toBeHidden();
  await page.keyboard.press('Control+u');
  await aligned();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// refresh\n');
  await expect(term).toContainText('hmr update', { timeout: 30000 });
  await aligned();
  const height = () => term.evaluate((el) => el.clientHeight);
  const initial = await height();
  await page.getByRole('button', { name: 'Maximize terminal' }).click();
  await expect.poll(height).toBeGreaterThan(initial * 2);
  await aligned();
  await page.getByRole('button', { name: 'Restore terminal layout' }).click();
  await expect.poll(height).toBe(initial);
  await aligned();
  await page.setViewportSize({ width: 800, height: 768 });
  await aligned();
  await openShellTerminal(page);
  await expect(note).toBeHidden();
  await runTerminalLineSettled(page, 'echo shell');
  await expect(note).toBeHidden();
  await page.getByRole('tab', { name: 'Project', exact: true }).click();
  await aligned();
  await term.click();
  await page.keyboard.press('Control+c');
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'stopped', {
    timeout: 30000,
  });
  await expect(note).toBeHidden();
});

test('terminal status follows the selected session until its foreground command exits', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  const status = page.getByRole('button', { name: 'Toggle terminal' });
  const check = async (running: boolean, visible: boolean) => {
    const description = running ? 'Command running' : 'Shell ready';
    const icon = status.locator('svg');
    await expect(icon).toBeVisible();
    await expect(status).toHaveAttribute('data-running', String(running));
    if (!visible && running) {
      const pulse = page
        .locator('.rf-terminal-tab[data-running="true"] .rf-terminal-tab__select svg path')
        .first();
      expect(await icon.locator('path').getAttribute('d')).toBe(await pulse.getAttribute('d'));
    }
    await expect(status).toHaveAccessibleName(`Toggle terminal · ${description}`);
    await expect(status).toHaveAttribute('title', `Toggle terminal · ${description}`);
    await expect.soft(status).toHaveText('Terminal', { useInnerText: true, timeout: 650 });
    if (!visible && running) await expect(icon).toHaveCSS('color', 'rgb(91, 215, 155)');
    await expect(status).toHaveAttribute('aria-pressed', String(visible));
    const arrow = await status.evaluate((el) => getComputedStyle(el, '::after').display);
    expect.soft(arrow).not.toBe('none');
  };
  await check(true, true);
  await openShellTerminal(page);
  await check(false, true);
  await status.click();
  await check(false, false);
  await status.click();
  await runTerminalLine(page, 'node -e "setInterval(() => {}, 1000)"');
  await check(true, true);
  const notice = page.getByTestId('terminal-busy-notice');
  await page.keyboard.press('a');
  await expect(notice).toBeVisible();
  await page.keyboard.press('Control+c');
  await check(false, true);
  await expect(notice).toBeHidden({ timeout: 500 });
  await page.getByRole('tab', { name: 'Project', exact: true }).click();
  await check(true, true);
  await status.click();
  await check(true, false);
  await status.click();
  await check(true, true);
});

test('Git aligns actions across short and long paths and keeps Discard separate', async ({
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
  const field = (await page.getByLabel('Commit message').boundingBox())!;
  expect.soft(field.x).toBe(12);
  expect.soft((await page.locator('.rf-scm__oid').first().boundingBox())!.x).toBe(field.x);
  const filename = (await long.getByText('project-summary.js', { exact: true }).boundingBox())!;
  expect.soft(filename.height).toBeLessThanOrEqual(18);
  const folder = (await long.getByText('src/', { exact: true }).boundingBox())!;
  const badge = (await page
    .locator('.rf-scm__row', { has: stage })
    .locator('.rf-scm__badge')
    .boundingBox())!;
  expect.soft(badge.x).toBe(field.x);
  expect.soft(badge.y + badge.height / 2).toBeCloseTo(filename.y + filename.height / 2, 0);
  expect.soft(folder.x - badge.x - badge.width).toBeGreaterThanOrEqual(6);
  expect.soft(folder.x + folder.width).toBeCloseTo(filename.x, 0);
  const section = page.locator('.rf-scm__group-title').first();
  await expect.soft(section).toHaveCSS('text-transform', 'uppercase', { timeout: 600 });
  await expect
    .soft(section.locator('.rf-scm__count'))
    .not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)', { timeout: 600 });
  await expect
    .soft(page.locator('.rf-scm__branch:visible,.rf-status__branch:visible'))
    .toHaveCount(1, { timeout: 600 });
  expect.soft(folder.y).toBe(filename.y);
  const primary = (await stage.boundingBox())!;
  const revert = (await discard.boundingBox())!;
  expect.soft(primary.x).toBe(folder.x);
  expect.soft(primary.y - filename.y - filename.height).toBeGreaterThanOrEqual(3);
  expect.soft(primary.width).toBeGreaterThanOrEqual(44);
  expect.soft(revert.width).toBeGreaterThanOrEqual(44);
  expect.soft(revert.x - primary.x - primary.width).toBeGreaterThanOrEqual(12);
  expect.soft(revert.y).toBe(primary.y);
  const border = (el: Element) => getComputedStyle(el).borderColor;
  const warningBorder = await discard.evaluate(border);
  expect.soft(warningBorder).not.toBe('rgba(0, 0, 0, 0)');
  expect.soft(warningBorder).not.toBe(await stage.evaluate(border));
  expect.soft(await unstage.evaluate(border)).toBe(await stage.evaluate(border));
  expect.soft(await stage.evaluate(border)).not.toBe('rgba(0, 0, 0, 0)');
  const space = [];
  for (const action of [stage, discard, unstage]) {
    const inset = await action.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return (el.getBoundingClientRect().width - range.getBoundingClientRect().width) / 2;
    });
    expect.soft(inset).toBeGreaterThanOrEqual(6);
    space.push(inset);
  }
  expect.soft(Math.max(...space) - Math.min(...space)).toBeLessThanOrEqual(1);
  expect.soft(revert.x + revert.width).toBeLessThanOrEqual(field.x + field.width);
  expect.soft(revert.height).toBeGreaterThanOrEqual(24);
  await expect.soft(discard.getByText('Discard')).toBeInViewport({ ratio: 0.99, timeout: 900 });
  await stage.focus();
  await page.keyboard.press('Tab');
  await expect.soft(discard).toBeFocused({ timeout: 700 });
  expect
    .soft(await stage.evaluate((node) => getComputedStyle(node).backgroundColor))
    .not.toBe('rgba(0, 0, 0, 0)');
  expect
    .soft(await discard.evaluate((node) => getComputedStyle(node).backgroundColor))
    .toBe('rgba(0, 0, 0, 0)');
  await discard.click({ trial: true });
  await expect(discard).toHaveAttribute('title', 'Discard src/project-summary.js');
  const reload = page.getByRole('button', { name: 'Reload preview' });
  await expect(reload).toBeVisible({ timeout: 60_000 });
  expect
    .soft(await discard.locator('svg path').first().getAttribute('d'))
    .not.toBe(await reload.locator('svg path').first().getAttribute('d'));
  const shortRow = page.locator('.rf-scm__row', { has: unstage });
  const longRow = page.locator('.rf-scm__row', { has: stage });
  expect.soft((await shortRow.boundingBox())!.height).toBeLessThanOrEqual(44);
  const wrapped = (await longRow.boundingBox())!;
  expect.soft(wrapped.height).toBeLessThanOrEqual(66);
  expect.soft(primary.y + primary.height).toBeLessThanOrEqual(wrapped.y + wrapped.height);
  expect.soft(primary.x).toBeGreaterThanOrEqual(field.x);
  const single = (await unstage.boundingBox())!;
  const labelWidth = await unstage.evaluate((button) => {
    const contents = document.createRange();
    contents.selectNodeContents(button);
    return contents.getBoundingClientRect().width;
  });
  expect.soft(single.width - labelWidth).toBeGreaterThanOrEqual(10);
  expect.soft(single.x + single.width).toBe(field.x + field.width);
  for (const action of [stage, discard, unstage]) {
    expect.soft(await action.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  const shortFile = (await short.boundingBox())!;
  const typeSize = (element: Element) => getComputedStyle(element).fontSize;
  expect.soft(await short.evaluate(typeSize)).toBe(await long.evaluate(typeSize));
  expect.soft(shortFile.height).toBeLessThanOrEqual(18);
  const parent = (await short.getByText('src/', { exact: true }).boundingBox())!;
  const entry = (await short.getByText('main.js', { exact: true }).boundingBox())!;
  expect.soft(parent.y).toBe(entry.y);
  expect.soft(parent.x + parent.width).toBeCloseTo(entry.x, 0);
  expect.soft(single.y + single.height / 2).toBeCloseTo(shortFile.y + shortFile.height / 2, 0);
  const sidebar = page.getByRole('separator', { name: 'Resize sidebar' });
  await sidebar.press('Shift+ArrowRight');
  await sidebar.press('ArrowRight');
  for (const narrow of [false, true]) {
    if (narrow) await page.getByRole('separator', { name: 'Resize sidebar' }).press('Home');
    const file = (await short.boundingBox())!;
    const undo = (await unstage.boundingBox())!;
    const first = (await stage.boundingBox())!;
    const last = (await discard.boundingBox())!;
    if (narrow) expect.soft(undo.y).toBeGreaterThan(file.y + file.height);
    else {
      expect.soft(undo.y + undo.height / 2).toEqual(file.y + file.height / 2);
      const path = (await long.boundingBox())!;
      expect.soft(last.y + last.height / 2).toEqual(path.y + path.height / 2);
      const name = long.getByText('project-summary.js', { exact: true });
      await expect(name).toBeVisible({ timeout: 1200 });
      await expect.soft(name).toHaveCSS('letter-spacing', 'normal', { timeout: 750 });
      const title = (await name.boundingBox())!;
      const folder = (await long.getByText('src/', { exact: true }).boundingBox())!;
      expect.soft(title.height).toBeLessThanOrEqual(18);
      expect.soft(title.y + title.height).toBeLessThanOrEqual(folder.y);
      expect.soft(title.x).toBe(folder.x);
      expect.soft(first.x - title.x - title.width).toBeGreaterThanOrEqual(18);
      expect.soft(folder.y - title.y - title.height).toBeGreaterThanOrEqual(2);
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
    expect.soft(undo.x).toBe(first.x);
    const message = (await page.getByLabel('Commit message').boundingBox())!;
    expect.soft(last.x + last.width).toBe(message.x + message.width);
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
  const first = (await stage.boundingBox())!;
  const last = (await discard.boundingBox())!;
  const row = (await page.locator('.rf-scm__row', { has: stage }).boundingBox())!;
  expect.soft(row.height).toBeLessThanOrEqual(66);
  expect.soft(first.height).toBeGreaterThanOrEqual(24);
  expect.soft(first.y - filename.y - filename.height).toBeGreaterThanOrEqual(3);
  expect.soft(first.x).toBe(filename.x);
  expect.soft(first.width).toBeGreaterThanOrEqual(44);
  expect.soft(await path.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect.soft(last.x - first.x - first.width).toBeGreaterThanOrEqual(12);
  expect.soft(last.y).toBe(first.y);
  const confirmation = page.waitForEvent('dialog');
  const discarding = discard.click();
  const dialog = await confirmation;
  expect(dialog.message()).toContain('src/main.js');
  await dialog.dismiss();
  await discarding;
  await expect(stage).toBeEnabled();
  const save = page.getByRole('button', { name: 'Save scratch project' });
  const paint = () =>
    save.evaluate((el) => {
      const css = getComputedStyle(el);
      return [css.color, css.backgroundColor, css.boxShadow];
    });
  await page.getByLabel('Commit message').fill('Document the entry');
  const scratch = await paint();
  expect
    .soft(await page.locator('.rf-chip').evaluate((el) => getComputedStyle(el, '::after').content))
    .toBe('none');
  await stage.click();
  await expect(page.locator('.rf-scm__commitbtn')).toBeEnabled();
  expect.soft(await paint()).toEqual(scratch);
  const undo = page.getByRole('button', { name: 'Unstage src/main.js' });
  await expect(undo).toBeVisible({ timeout: 30_000 });
  const commit = page.locator('.rf-scm__commitbtn');
  const [saveText, saveFill, saveOutline] = await paint();
  expect
    .soft(saveFill)
    .not.toBe(await commit.evaluate((el) => getComputedStyle(el).backgroundColor));
  expect.soft(saveOutline).not.toBe('none');
  expect.soft(saveText).not.toBe(saveFill);
  const position = (await undo.boundingBox())!;
  expect.soft(position.x + position.width).toBe(row.x + row.width);
  expect.soft(position.width).toBeGreaterThanOrEqual(44);
  expect.soft(position.y).toBeLessThan(first.y);
  const staged = (await path.boundingBox())!;
  expect.soft(position.y + position.height / 2).toBeCloseTo(staged.y + staged.height / 2, 0);
  await page.getByRole('tab', { name: 'project-summary.js' }).click();
  await edit();
  await expect(page.getByRole('button', { name: 'Stage src/project-summary.js' })).toBeVisible({
    timeout: 30_000,
  });
  expect.soft(await undo.boundingBox()).toEqual(position);
  expect.soft(await undo.innerText()).toBe('Unstage');
});

test('Git gives long paths the filename column and keeps file actions aligned', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await openShellTerminal(page);
  const file = 'preview-toolbar-controls.js';
  await runTerminalLineSettled(
    page,
    `node -e "require('fs').writeFileSync('src/${file}','export default 1')"`,
    60_000,
  );
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  const command = (verb: string) =>
    page.getByRole('button', { name: `${verb} src/${file}`, exact: true });
  const open = page.getByRole('button', { name: `src/${file}`, exact: true });
  await expect(open).toBeVisible({ timeout: 15_000 });
  const name = open.getByText(file, { exact: true });
  await page.evaluate(() => document.fonts.ready);
  for (const action of [command('Stage'), command('Unstage'), command('Stage')]) {
    await expect(action).toBeVisible({ timeout: 15_000 });
    const label = (await name.boundingBox())!;
    expect.soft(label.height).toBeLessThanOrEqual(18);
    const target = (await action.boundingBox())!;
    expect.soft(target.x - label.x - label.width).toBeGreaterThanOrEqual(12);
    const path = (await open.boundingBox())!;
    expect.soft(target.y + target.height / 2).toBeCloseTo(path.y + path.height / 2, 0);
    await action.click();
  }
  const message = page.getByRole('textbox', { name: 'Commit message' });
  await message.fill('Add preview controls');
  await expect(page.getByRole('button', { name: 'Commit', exact: true })).toBeEnabled({
    timeout: 15000,
  });
  await message.press('Control+Enter');
  await expect(page.locator('.rf-scm__history')).toContainText('Add preview controls');
  await runTerminalLineSettled(
    page,
    `node -e "for(const name of ['main.js','${file}'])require('fs').appendFileSync('src/'+name,' ')"`,
    60000,
  );
  await expect(command('Discard')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: 'Discard src/main.js' })).toBeVisible({
    timeout: 15000,
  });
  const label = (await name.boundingBox())!;
  expect.soft(label.height).toBeLessThanOrEqual(18);
  expect.soft(await name.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  const path = (await open.boundingBox())!;
  const shortRow = page.locator('.rf-scm__row', {
    has: page.getByRole('button', { name: 'Discard src/main.js', exact: true }),
  });
  expect
    .soft((await open.locator('..').boundingBox())!.height)
    .toBe((await shortRow.boundingBox())!.height);
  for (const action of ['Stage', 'Discard']) {
    const short = (await page
      .getByRole('button', { name: `${action} src/main.js`, exact: true })
      .boundingBox())!;
    const long = (await command(action).boundingBox())!;
    expect.soft(long.x).toBe(short.x);
    expect.soft(long.width).toBe(short.width);
    expect.soft(long.y - path.y - path.height).toBeGreaterThanOrEqual(3);
    expect.soft(long.x + long.width).toBeLessThanOrEqual(path.x + path.width);
  }
  await name.click();
  await expect(
    page.getByRole('tab', { name: /preview-toolbar-controls.js.*Working Tree/ }),
  ).toBeInViewport();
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
  const contrast = await commit.evaluate((node) => {
    const rgb = (css: string) => css.match(/[\d.]+/g)!.map(Number);
    const luminance = (values: number[]) =>
      values.reduce((sum, channel, i) => {
        const n = channel / 255;
        return (
          sum +
          [0.2126, 0.7152, 0.0722][i]! * (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
        );
      }, 0);
    const style = getComputedStyle(node);
    const panel = rgb(getComputedStyle(node.closest('.rf-sidebar')!).backgroundColor);
    const background = rgb(style.backgroundColor);
    const alpha = background[3] ?? 1;
    const surface = panel.slice(0, 3).map((n, i) => n * (1 - alpha) + background[i]! * alpha);
    return (luminance(rgb(style.color).slice(0, 3)) + 0.05) / (luminance(surface) + 0.05);
  });
  expect.soft(contrast).toBeGreaterThanOrEqual(6);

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
  expect.soft((await stage.boundingBox())!.x - label.x - label.width).toBeGreaterThanOrEqual(10);
  const hint = (await message.boundingBox())!;
  const action = (await discard.boundingBox())!;
  expect.soft(action.x + action.width).toBeLessThanOrEqual(hint.x + hint.width);
  expect(action.x - (await stage.boundingBox())!.x).toBeGreaterThanOrEqual(54);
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
  expect.soft(grip.width).toBe(479);
  expect.soft(grip.height).toBeGreaterThanOrEqual(4);
  const code = (await page.getByTestId('editor').boundingBox())!;
  const preview = (await page.getByTestId('preview').boundingBox())!;
  expect.soft(grip.x).toBe(code.x);
  expect.soft(grip.x + grip.width).toBe(preview.x - 1);
  expect.soft(grip.y).toBeGreaterThanOrEqual(code.y + code.height);
  expect.soft(grip.y).toBeLessThan(preview.y + preview.height);
  const terminal = (await page.getByTestId('terminal-panel').boundingBox())!;
  expect.soft(grip.y + grip.height).toBeLessThanOrEqual(terminal.y);
  const y = grip.y + grip.height / 2;
  const x = grip.x + grip.width / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 32);
  await page.mouse.up();
  await expect
    .poll(async () => (await page.getByTestId('terminal-panel').boundingBox())!.height)
    .toBe(terminal.height + 32);
  expect(await page.getByTestId('preview').boundingBox()).toEqual(preview);
  await handle.press('Enter');
  await expect
    .poll(async () => (await page.getByTestId('terminal-panel').boundingBox())!.height)
    .toBe(terminal.height);
});

test('manual Split keeps the page beside both source and terminal on a small screen', async ({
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
  const terminal = (await page.getByTestId('terminal-panel').boundingBox())!;
  expect(src!.y).toBe(result!.y);
  expect(src!.width).toBe(terminal.width);
  expect(result!.x).toBeGreaterThanOrEqual(terminal.x + terminal.width);
  expect(result!.y + result!.height).toBe(terminal.y + terminal.height);
  await expect(page.getByTestId('terminal')).toBeInViewport();
});

test('chat reserves space for source while keeping the file tree usable on a large display', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await bootProjectFiles(page);
  const tree = page.getByRole('tree', { name: 'Workspace files' });
  const editor = page.getByTestId('editor');
  const preview = page.getByTestId('preview');
  await expect(preview.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60000,
  });
  const original = (await tree.boundingBox())!;
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const field = page.getByLabel('Message', { exact: true });
  await expect(field).toBeInViewport({ timeout: 30000 });
  await expect(tree).toBeInViewport();
  expect.soft((await editor.boundingBox())!.width).toBeGreaterThanOrEqual(580);
  const widePage = (await preview.boundingBox())!.width;
  expect.soft(widePage).toBeGreaterThanOrEqual(360);
  for (const width of [1280, 1340, 1400, 1420, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const pane = (await preview.boundingBox())!;
    expect.soft(pane.width, String(width)).toBeGreaterThanOrEqual(360);
    expect.soft(pane.width, String(width)).toBeLessThanOrEqual(widePage);
    expect.soft((await editor.boundingBox())!.width).toBeGreaterThanOrEqual(580);
  }
  await expect(tree).toBeInViewport();
  const file = tree
    .getByRole('treeitem', { name: /^project-summary\.js/ })
    .locator('.rf-row__name');
  await expect(file).toBeVisible({ timeout: 3000 });
  expect.soft(await file.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page
    .getByTestId('ai-panel')
    .getByRole('button', { name: 'Close chat', exact: true })
    .click();
  await expect.poll(() => tree.boundingBox()).toEqual(original);
  await page.setViewportSize({ width: 1184, height: 800 });
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  await page.getByRole('button', { name: 'Split editor and preview', exact: true }).click();
  await expect(field).toBeInViewport();
  expect.soft((await editor.boundingBox())!.width).toBeGreaterThanOrEqual(525);
  await expect(preview).toBeInViewport();
  await page.getByRole('button', { name: 'Set up model' }).click();
  const settings = page.getByTestId('ai-panel');
  expect.soft(await settings.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('the project and run groups leave clear gaps on either side of workspace search', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const header = page.locator('header.rf-header');
  const state = header.locator('.rf-livepill');
  await expect(state).toContainText('LIVE', { timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  const stop = header.getByRole('button', { name: 'Stop project process' });
  const paint = (el: Element) => getComputedStyle(el).backgroundColor;
  expect.soft(await stop.evaluate(paint)).not.toBe('rgba(0, 0, 0, 0)');
  expect.soft(await stop.evaluate(paint)).not.toBe(await state.evaluate(paint));
  for (const width of [620, 720, 800, 1024, 1184, 1280, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    const button = (await stop.boundingBox())!;
    const live = (await state.boundingBox())!;
    const chat = (await header.getByRole('button', { name: '+chat' }).boundingBox())!;
    const search = (await header.locator('.rf-cmdbar').boundingBox())!;
    const brand = (await header.locator('.rf-brand').boundingBox())!;
    const project = (await header.locator('.rf-chip').boundingBox())!;
    expect.soft(project.x - brand.x - brand.width, String(width)).toBeGreaterThanOrEqual(10);
    const save = header.getByRole('button', { name: 'Save scratch project' });
    await expect(save).toBeVisible({ timeout: 1000 });
    const action = (await save.boundingBox())!;
    expect.soft(action.x).toBeCloseTo(project.x + project.width, 0);
    const process = (await header.locator('.rf-process').boundingBox())!;
    expect.soft(search.x - action.x - action.width, String(width)).toBeGreaterThanOrEqual(12);
    expect.soft(process.x - search.x - search.width, String(width)).toBeGreaterThanOrEqual(12);
    const link = header.locator('.rf-tab-action');
    expect.soft(await link.isVisible()).toBe(width < 800);
    const last = width < 800 ? (await link.boundingBox())! : live;
    expect.soft(last.x).toBeCloseTo(process.x, 0);
    expect.soft(button.x - last.x - last.width).toBeGreaterThanOrEqual(8);
    expect.soft(process.x + process.width).toBeCloseTo(button.x + button.width, 1);
    expect.soft(button.x - last.x - last.width).toBeLessThanOrEqual(10);
    expect.soft(await stop.innerText()).toBe('Stop project');
    const caption = (await stop.locator(':scope > span').boundingBox())!;
    expect
      .soft(button.x + button.width - caption.x - caption.width, String(width))
      .toBeGreaterThanOrEqual(8);
    expect.soft(chat.x - button.x - button.width).toBeGreaterThanOrEqual(16);
    const group = (await header.locator('.rf-header__actions').boundingBox())!;
    expect.soft(process.x - group.x).toBeLessThan(48);
    expect.soft(process.x).toBeGreaterThanOrEqual(group.x);
    expect.soft(chat.x + chat.width).toBeLessThanOrEqual(group.x + group.width);
  }
});

test('compact terminal controls keep separate hit areas for select and close', async ({ page }) => {
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  const project = page.getByRole('tab', { name: 'Project', exact: true });
  const close = project.locator('..').getByRole('button', { name: /^Close / });
  for (const width of [320, 360, 390, 420, 620, 720, 800, 1024, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    const first = (await page.getByTestId('problems-tab').boundingBox())!;
    const select = (await project.boundingBox())!;
    const end = (await close.boundingBox())!;
    expect.soft(select.x - first.x - first.width, String(width)).toBeGreaterThanOrEqual(0);
    expect.soft(end.x - select.x - select.width, String(width)).toBeGreaterThanOrEqual(0);
    expect.soft(Math.min(end.width, end.height)).toBeGreaterThanOrEqual(24);
  }
});
