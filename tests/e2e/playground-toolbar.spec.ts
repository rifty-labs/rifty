import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectWholeTabLabels,
  holdPanelImport,
  openShellTerminal,
  runTerminalLine,
} from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

test('shell help names the New terminal action and fits alongside the running page', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const help = page.getByTestId('terminal-mode-hint').first();
  const trigger = help.locator('summary');
  const action = page.getByRole('button', { name: 'New terminal', exact: true });
  for (const width of [1280, 1024, 800, 620]) {
    const label = width === 800 ? 'New' : 'New terminal';
    await page.setViewportSize({ width, height: 760 });
    await expect.soft(action).toHaveText(label, { useInnerText: true, timeout: 650 });
    const plus = (await action.locator('svg').boundingBox())!;
    const caption = (await action.locator(':scope > span').boundingBox())!;
    expect.soft(caption.x - plus.x - plus.width).toBeGreaterThanOrEqual(3);
    await trigger.click();
    const body = help.locator('.rf-terminal-modehint__body');
    const instruction = body.locator('.rf-terminal-modehint__named');
    await expect.soft(instruction.locator('strong')).toBeVisible({ timeout: 600 });
    await expect.soft(instruction.locator('strong svg')).toBeVisible({ timeout: 600 });
    await expect(body.locator('kbd')).toHaveText(['Enter', 'Ctrl+C']);
    await expect.soft(body).toContainText('Stop the app, keep its terminal', { timeout: 700 });
    await expect.soft(body).toContainText('Stop the command and close its tab', { timeout: 700 });
    const keys = body.locator('.rf-terminal-modehint__keys');
    await expect
      .soft(body)
      .toContainText('Stop other servers in their own terminals.', { timeout: 600 });
    const actionName = page.locator('.rf-terminal-tab__close').first();
    await expect.soft(keys.locator('strong').last()).toHaveText('Close tab', { timeout: 450 });
    const stop = page.locator('.rf-header .rf-stop');
    expect.soft(await keys.locator('strong').first().innerText()).toBe(await stop.innerText());
    expect.soft(await actionName.innerText()).toBe('');
    await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
    const icon = actionName.locator('svg path');
    await expect.soft(icon).toBeVisible({ timeout: 600 });
    expect
      .soft(await keys.locator('strong').last().locator('svg path').getAttribute('d'))
      .toBe(await icon.getAttribute('d'));
    for (const title of await keys.locator('strong').all()) {
      const offset = await title.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const copy = el.nextElementSibling!.getBoundingClientRect();
        return Math.abs(box.y + box.height / 2 - copy.y - copy.height / 2);
      });
      expect.soft(offset).toBeLessThan(1);
      expect
        .soft(
          await title.evaluate((el) => el.nextElementSibling!.getBoundingClientRect().height),
          String(width),
        )
        .toBeLessThanOrEqual(20);
    }
    const note = body.locator('small');
    expect
      .soft(
        await note.evaluate(
          (el) =>
            el.getBoundingClientRect().height - Number.parseFloat(getComputedStyle(el).paddingTop),
        ),
        String(width),
      )
      .toBeLessThanOrEqual(21);
    await expect.soft(body).toContainText(`Choose ${label}`, { useInnerText: true, timeout: 600 });
    const line = await instruction.evaluate((el) => {
      const word = document.createRange();
      word.selectNodeContents(el.firstChild!);
      const control = el.querySelector('strong')!.getBoundingClientRect();
      return control.top < word.getBoundingClientRect().bottom;
    });
    expect.soft(line).toBe(true);
    await expect(body).toBeInViewport({ ratio: 0.99 });
    expect.soft(await body.evaluate((n) => n.scrollHeight - n.clientHeight)).toBeLessThanOrEqual(1);
    await trigger.press('Escape');
    await expect(body).toBeHidden();
  }
});

test('each terminal names the visible new shell control in Help', async ({ page }) => {
  await bootProjectFiles(page);
  const action = page.getByRole('button', { name: 'New terminal', exact: true });
  await action.click();
  const hint = page.locator('.rf-terminal-slot[data-active=true] [data-testid=terminal-mode-hint]');
  await hint.locator('summary').click();
  for (const [width, label] of [
    [1280, 'New terminal'],
    [720, 'New terminal'],
    [800, 'New'],
    [390, ''],
    [1620, 'New terminal'],
  ] as const) {
    await page.setViewportSize({ width, height: 760 });
    await expect(action).toHaveText(label, {
      useInnerText: true,
      timeout: 1200,
    });
    await expect(hint.locator('kbd')).toHaveText(['Enter', 'Ctrl+C']);
    await expect(hint).toContainText(
      label ? `Choose ${label}` : 'Use + to open another shell while a program is running.',
      { useInnerText: true },
    );
    await expect(hint).toContainText('running programs own stdin', { useInnerText: true });
  }
  // The same tablet gives two sessions 479px in Split and 532px beside chat.
  const panel = page.getByTestId('terminal-panel');
  await page.setViewportSize({ width: 800, height: 760 });
  await expect(panel).toHaveCSS('width', '479px');
  await hint.locator('summary').press('Escape');
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  await expect(panel).toHaveCSS('width', '532px');
  const link = page.getByRole('button', { name: 'Open preview in new tab' });
  const port = (await link.locator('code').boundingBox())!;
  const glyph = (await link.locator('svg').boundingBox())!;
  expect.soft(glyph.x - port.x - port.width).toBeGreaterThanOrEqual(4);
  expect.soft(glyph.y + glyph.height / 2).toBeCloseTo(port.y + port.height / 2, 0);
  expect.soft((await link.boundingBox())!.height).toBe(32);
  await expect(page.getByRole('tab', { name: 'workspace.css' })).toBeInViewport({ ratio: 0.99 });
  await expect(action).toHaveText('New terminal', { useInnerText: true, timeout: 1000 });
  await hint.locator('summary').click();
  await expect(hint).toContainText('Choose New terminal', { useInnerText: true });
});

test.describe('touch tabs', () => {
  test.use({ hasTouch: true });
  test('touch can cancel a busy close before the command is stopped', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 760 });
    await bootProjectFiles(page);
    await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
    const close = page.getByRole('button', { name: 'Close Project and stop its running command' });
    const session = page.getByTestId('terminal');
    const original = await session.elementHandle();
    await expect(close).toHaveCSS('opacity', '1');
    const prompts: string[] = [];
    page.on('dialog', async (dialog) => {
      prompts.push(dialog.message());
      if (prompts.length === 1) await dialog.dismiss();
      else await dialog.accept();
    });
    await close.tap();
    expect(prompts).toEqual(['Close Project and stop its running command?']);
    await expect(page.locator('.rf-livepill')).toContainText('LIVE');
    expect(await original.evaluate((el) => el.isConnected)).toBe(true);
    await close.tap();
    expect(prompts).toHaveLength(2);
    await expect(close).toHaveCount(0);
    await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'stopped', {
      timeout: 30000,
    });
  });

  test('tapping an inactive extension selects the file and its visible Close button closes it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 768 });
    await bootProjectFiles(page);
    const tab = page.getByRole('tab', { name: 'workspace.css', exact: true });
    const extension = tab.locator('.rf-tab__extension');
    await expect(tab.getByRole('button', { name: 'Close workspace.css' })).toHaveCSS(
      'opacity',
      '1',
    );
    await expect(extension).toBeInViewport({ ratio: 0.99, timeout: 1200 });
    const box = (await extension.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 1200 });
    const close = tab.getByRole('button', { name: 'Close workspace.css' });
    await expect(close).toHaveCSS('opacity', '1');
    await close.tap({ timeout: 1500 });
    await expect(tab).toHaveCount(0, { timeout: 1200 });
  });
});

test('closing a file keeps the tree, first code line, page and preview actions in place', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  await page.evaluate(() => document.fonts.ready);
  const bounds = () =>
    page
      .locator(
        '.rf-sidebar__nav, .rf-editorslot .view-line:first-child, .rf-preview__frame, .rf-preview__chrome > button',
      )
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y, height } = node.getBoundingClientRect();
          return [x, y, height];
        }),
      );
  const before = await bounds();
  expect(before).toHaveLength(6);
  expect.soft(before[0]![2]).toBeLessThanOrEqual(50);
  await page.getByRole('button', { name: 'Close workspace.css', exact: true }).click();
  await expect(page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab')).toHaveCount(3);
  await expect.poll(bounds, { timeout: 1200 }).toEqual(before);
});

test('file and shell close marks stay legible and separated from the next file and preview', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await bootProjectFiles(page);
  await expect(page.getByRole('button', { name: 'Open preview in new tab' })).toBeEnabled({
    timeout: 60_000,
  });
  await page.evaluate(() => document.fonts.ready);
  for (const width of [620, 720, 1024, 1280]) {
    await page.setViewportSize({ width, height: 768 });
    if (width === 1280) await page.getByRole('button', { name: '+chat', exact: true }).click();
    const marks = await page
      .locator('.rf-tab__close svg, .rf-terminal-tab__close svg')
      .evaluateAll((icons) =>
        icons.map((icon) => {
          const scale = icon.getBoundingClientRect().width / 24;
          const path = icon.querySelector('path')!;
          const rect = path.getBoundingClientRect();
          const tab = icon.closest('.rf-tab');
          const next = tab?.nextElementSibling;
          const target = next
            ? next.querySelector('.rf-tab__label')!.getBoundingClientRect().left
            : tab
                ?.closest('.rf-tabsbar')
                ?.querySelector('.rf-tabs__actions')
                ?.getBoundingClientRect().left;
          return {
            width: rect.width,
            stroke: Number.parseFloat(getComputedStyle(path).strokeWidth) * scale,
            gap: target && target > rect.right ? target - rect.right : null,
          };
        }),
      );
    expect(marks).toHaveLength(5);
    for (const mark of marks) {
      expect.soft(mark.width).toBeGreaterThanOrEqual(8);
      expect.soft(mark.stroke).toBeGreaterThanOrEqual(1.35);
      if (mark.gap !== null) expect.soft(mark.gap, String(width)).toBeGreaterThanOrEqual(14);
    }
  }
});

test('widening the compact editor never sends a visible file to the picker', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const last = page.getByRole('tab', { name: 'workspace.css', exact: true });
  for (const width of [600, 605, 610, 615, 620, 689, 690, 720]) {
    await page.setViewportSize({ width, height: 760 });
    await expect.soft(last, String(width)).toBeInViewport({ ratio: 0.99, timeout: 750 });
  }
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  expect((await page.getByTestId('editor').boundingBox())!.height).toBeGreaterThanOrEqual(430);
});

test('a fifth file fits on the laptop without reserving space for a redundant list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Show files panel' }).click();
  await page.getByRole('treeitem', { name: /^README\.md/ }).click();
  await page.evaluate(() => document.fonts.ready);
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  await expect(tabs).toHaveCount(5);
  await expect
    .soft(page.getByRole('combobox', { name: 'Switch editor' }))
    .toBeHidden({ timeout: 1000 });
  for (const tab of await tabs.all())
    await expect.soft(tab).toBeInViewport({ ratio: 0.99, timeout: 600 });
  await page.setViewportSize({ width: 800, height: 768 });
  const picker = page.getByRole('combobox', { name: 'Switch editor' });
  await expect(picker).toBeVisible();
  await picker.selectOption({ label: 'main.js' });
  await expect(tabs.first()).toBeInViewport({ ratio: 0.99 });
});

test('the saved row marks the current project once and separates storage from the scope', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const launcher = page.getByTestId('launcher');
  await launcher.getByRole('button', { name: /^Projects/ }).click();
  await expect.soft(launcher.locator('.rf-scratch__sub')).toContainText('ACTIVE', { timeout: 750 });
  await launcher.getByRole('button', { name: 'Save as project' }).click();
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const current = launcher.locator('.rf-pcard[data-active=true]');
  await expect(current.getByText('Return to editor')).toBeVisible({ timeout: 60_000 });
  await expect.soft(current).toHaveAttribute('aria-current', 'true', { timeout: 750 });
  await expect.soft(current.getByTitle('Active project')).toBeVisible({ timeout: 750 });
  const state = current.getByText('ACTIVE', { exact: true });
  await expect.soft(state).toHaveCount(1, { timeout: 750 });
  await expect.soft(state).toBeInViewport({ ratio: 0.99, timeout: 750 });
  await expect.soft(current.locator('.rf-pcard__row1')).not.toContainText('ACTIVE');
  const location = current.locator('.rf-pcard__location');
  await expect(location).toContainText('This browser');
  const spacing = await location.evaluate((node) => {
    const box = (part: string) => {
      const words = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (words.nextNode()) {
        const text = words.currentNode;
        const offset = text.textContent!.indexOf(part);
        if (offset < 0) continue;
        const range = document.createRange();
        range.setStart(text, offset);
        range.setEnd(text, offset + part.length);
        return range.getBoundingClientRect();
      }
      throw new Error(`Missing ${part}`);
    };
    const mark = box('·');
    return [mark.left - box('OPFS').right, box('This browser').left - mark.right];
  });
  expect(spacing[0]).toBeGreaterThanOrEqual(4);
  expect(spacing[0]).toBeCloseTo(spacing[1]!, 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+KeyK');
  const palette = page.getByTestId('command-palette');
  await palette
    .getByRole('textbox')
    .fill((await page.locator('.rf-chip__name').innerText()).trim());
  await expect
    .soft(palette.locator('.rf-palette__item-hint').filter({ hasText: 'ACTIVE' }))
    .toHaveCount(1, { timeout: 1000 });
});

test('the shell list identifies its total and the active session at every pane width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  for (let index = 0; index < 4; index++) await add.click();
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  await picker.selectOption({ label: 'Terminal 1' });
  const caption = picker.locator('..').locator(':scope > span');
  await expect.soft(caption).toHaveText('All 5 terminals', { useInnerText: true, timeout: 750 });
  const sessions = page.getByRole('tablist', { name: 'Console tabs' });
  for (const width of [720, 600, 640, 679, 680, 760, 800, 1024, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(picker.getByRole('option').first()).toHaveAttribute('title', 'Running');
    for (const name of ['Project', 'Terminal 1']) {
      await picker.selectOption({ label: name });
      const tab = sessions.getByRole('tab', { name, exact: true });
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect.soft(tab, `${name} at ${width}`).toBeInViewport({ ratio: 0.99, timeout: 600 });
      const title = tab.locator('.rf-terminal-tab__label');
      expect.soft(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
    await expect.soft(picker).toBeInViewport({ ratio: 0.99, timeout: 800 });
  }
});

test('the terminal menu shows live and completed commands and selects by keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  await add.click();
  await page.keyboard.type('node -p 20+22');
  await page.keyboard.press('Enter');
  const first = page.getByRole('tab', { name: 'Terminal 1', exact: true });
  await expect(first).toHaveAccessibleDescription('Terminal 1 · node · Exit 0');
  for (let n = 0; n < 3; n++) await add.click();
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  await picker.selectOption({ label: 'Terminal 1' });
  const options = picker.getByRole('option');
  for (const width of [720, 1280, 390, 320]) {
    await page.setViewportSize({ width, height: 760 });
    await picker.click();
    await expect(options.first()).toHaveAccessibleDescription('Running', { timeout: 1000 });
    await expect(options.nth(1)).toHaveAccessibleDescription('node · Exit 0');
    await expect(options.last()).toHaveAccessibleDescription('Idle');
    const selected = options.nth(1);
    expect.soft(await selected.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('3px');
    expect
      .soft(await options.first().evaluate((el) => getComputedStyle(el).boxShadow))
      .toBe('none');
    const trigger = (await picker.boundingBox())!;
    for (const item of await options.all()) {
      const box = (await item.boundingBox())!;
      expect.soft(box.height).toBeGreaterThanOrEqual(32);
      expect.soft(box.x).toBeGreaterThanOrEqual(8);
      expect.soft(box.x + box.width).toBeLessThanOrEqual(width - 8);
      expect
        .soft(box.y + box.height <= trigger.y || box.y >= trigger.y + trigger.height)
        .toBe(true);
      expect.soft(await item.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { name: 'Terminal 2', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await picker.selectOption({ label: 'Terminal 1' });
    await expect(first).toHaveAttribute('aria-selected', 'true');
  }
  await page.getByRole('button', { name: 'Maximize terminal', exact: true }).click();
  await picker.click();
  const top = (await picker.boundingBox())!;
  expect.soft((await options.first().boundingBox())!.y).toBeGreaterThanOrEqual(top.y + top.height);
  await expect(options.last()).toBeInViewport({ ratio: 0.99, timeout: 700 });
  await page.keyboard.press('Escape');
  await expect(first).toHaveAttribute('aria-selected', 'true');
});

test('a real diagnostic leaves the shell result and terminal count readable in Split', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await page.goto('/?preset=typescript-ls');
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const problems = page.getByTestId('problems-tab');
  const before = (await problems.boundingBox())!;
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\nexport const price: number = "12";\n');
  await expect(page.getByTestId('problems-count')).toBeVisible({ timeout: 60000 });
  expect.soft((await problems.boundingBox())!.width).toBeCloseTo(before.width, 0);
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  await add.click();
  await runTerminalLine(page, 'node -p 2+2');
  const result = page
    .getByRole('tab', { name: 'Terminal 1', exact: true })
    .locator('.rf-terminal-result');
  await expect(result).toHaveText('Exit 0');
  await expect(
    page.getByRole('tab', { name: 'Terminal 1', exact: true }),
  ).toHaveAccessibleDescription('Terminal 1 · node · Exit 0');
  for (let i = 0; i < 3; i++) await add.click();
  const list = page.getByRole('combobox', { name: 'Switch terminal' });
  await list.selectOption({ label: 'Terminal 1' });
  await expect
    .soft(list.locator('..').locator(':scope > span'))
    .toHaveText('All 5', { useInnerText: true, timeout: 600 });
  await expect(result).toBeInViewport({ ratio: 0.99 });
  expect.soft(await result.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await problems.click();
  await expect(page.getByTestId('problem-row').first()).toContainText(/number|string/i);
});

test('a phone keeps the selected shell number visible beside its picker', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await bootProjectFiles(page);
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  for (let n = 0; n < 4; n++) await add.click();
  const choice = page.getByRole('combobox', { name: 'Switch terminal' });
  await choice.selectOption({ label: 'Terminal 1' });
  const tab = page.getByRole('tab', { name: 'Terminal 1', exact: true });
  const text = tab.locator('.rf-terminal-tab__label');
  // Workspace startup loads additional styles. Measure the selected tab with its final face.
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.waitForFunction(
    () => document.fonts.status === 'loaded' && document.fonts.check('12px Inter', 'Terminal 1'),
  );
  for (const width of [320, 325, 330, 360, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(tab).toBeInViewport({ ratio: 0.99 });
    expect
      .soft(await text.evaluate((el) => el.scrollWidth - el.clientWidth), String(width))
      .toBe(0);
    expect.soft(await text.innerText()).toBe('Terminal 1');
    await expect(choice).toBeInViewport({ ratio: 0.99 });
  }
});

test('the history leaves room between the revision and the commit subject', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  const row = page.locator('.rf-scm__commit').first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  const id = (await row.locator('.rf-scm__oid').boundingBox())!;
  const subject = (await row.locator('.rf-scm__subject').boundingBox())!;
  expect(subject.x - id.x - id.width).toBeGreaterThanOrEqual(12);
});

test('the initial split gives four files one line on a laptop and preserves explicit sizes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  const preview = page.getByTestId('preview');
  const host = preview.locator('.rf-preview__host');
  await expect(host).toContainText('5174', { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  const rows = () =>
    tabs.evaluateAll((nodes) => new Set(nodes.map((n) => n.getBoundingClientRect().top)).size);
  const paneWidth = () => preview.evaluate((n) => n.clientWidth);
  let automaticAt1280 = 0;
  for (const width of [1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(tabs.last()).toBeInViewport({ ratio: 0.99 });
    expect.soft(await rows(), String(width)).toBe(1);
    expect.soft(await paneWidth()).toBeGreaterThanOrEqual(360);
    if (width === 1280) automaticAt1280 = await paneWidth();
    if (width >= 1280) {
      await expect
        .soft(
          page
            .getByTestId('editor')
            .locator('.view-line')
            .filter({ hasText: 'describeProject, formatFileList' }),
        )
        .toContainText("from './project-summary.js';", { timeout: 1500 });
    }
    expect.soft(await host.evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
    await expect
      .soft(page.getByRole('button', { name: 'New terminal', exact: true }))
      .toHaveText('New terminal', { useInnerText: true, timeout: 700 });
  }
  expect(await paneWidth()).toBeGreaterThan(464);
  await page.setViewportSize({ width: 1280, height: 800 });
  const separator = page.getByRole('separator', { name: 'Resize preview' });
  // The protocol can return before resize runs. Sample the first frame at 1280.
  const initial = await preview.evaluate(
    (el) => new Promise<number>((resolve) => requestAnimationFrame(() => resolve(el.clientWidth))),
  );
  expect(initial).toBe(automaticAt1280);
  await separator.press('End');
  const manual = await paneWidth();
  expect(manual).toBeGreaterThan(initial);
  await page.reload();
  await expect(host).toContainText('5174', { timeout: 60_000 });
  expect(await paneWidth()).toBe(manual);
  await expect.poll(rows).toBe(1);
  await expect(tabs.last()).toBeInViewport({ ratio: 0.99 });
  await separator.press('Enter');
  await expect.poll(paneWidth).toBe(initial);
  await expect.poll(rows).toBe(1);
});

test('the external preview stays with the process and leaves four editor tabs with or without chat', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await bootProjectFiles(page);
  const open = page.getByRole('button', { name: 'Open preview in new tab' });
  await expect(open).toBeEnabled({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  for (const width of [620, 650, 720, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    if (width === 1280) {
      await page.getByRole('button', { name: '+chat', exact: true }).click();
      await page.getByRole('button', { name: 'Show editor', exact: true }).click();
    }
    const caption = open.locator('code');
    expect.soft(await caption.innerText()).toBe(':5174');
    await expect(open).toHaveAttribute('title', 'Open preview in new tab');
    await expect(open.locator('svg')).toBeInViewport({ ratio: 0.99 });
    await expect(page.locator('.rf-process .rf-tab-action')).toBeVisible();
    await expect.soft(caption).toBeInViewport({ ratio: 0.99, timeout: 700 });
    const lines = await caption.evaluate((node) => {
      const label = document.createRange();
      label.selectNodeContents(node);
      return label.getBoundingClientRect().height;
    });
    expect.soft(lines).toBeLessThanOrEqual(18);
    await expect(page.getByRole('tab', { name: 'workspace.css', exact: true })).toBeInViewport({
      ratio: 0.99,
    });
  }
});

test('narrow Split keeps the source readable after a change and exposes the whole function body on return', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  await editor.locator('.view-line').first().click({ timeout: 60_000 });
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// Project overview\n');
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const lines = editor.locator('.view-line');
  const left = await editor.evaluate((el) => {
    const ten = Array.from(el.querySelectorAll('.line-numbers')).find(
      (n) => n.textContent === '10',
    )!;
    const number = document.createRange();
    number.selectNodeContents(ten);
    return number.getBoundingClientRect().left - el.getBoundingClientRect().left;
  });
  expect.soft(left).toBeGreaterThanOrEqual(6);
  const wraps = editor.locator('.margin-view-overlays > div:not(:has(.line-numbers))');
  await expect(wraps.first()).toBeVisible({ timeout: 1500 });
  const marks = () =>
    wraps.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node, '::before').content));
  expect.soft((await marks()).every((mark) => mark.includes('↳'))).toBe(true);
  const continuation = lines.filter({ hasText: './project-summary.js' });
  await expect.soft(continuation).toHaveText(/^\s+'\.\/project-summary\.js';$/, { timeout: 1200 });
  const body = lines.filter({ hasText: '</code><span>' });
  await expect.soft(body).toHaveText(/^\s{6}'<\/code><span>'/, { timeout: 1200 });
  const wrapped = await lines.allTextContents();
  await expect
    .soft(body)
    .toHaveText("'</code><span>' + file.reason + '</span></li>')", { timeout: 1200 });
  expect.soft(wrapped.some((row) => row.trimEnd().endsWith("+ '"))).toBe(false);
  for (const text of [
    "const app = document.getElementById('app');",
    "throw new Error('Missing #app root');",
    'const fileItems = formatFileList(project.files)',
    "'</ul></section>'",
    'app.innerHTML = \'<main class="workspace-shell">\'',
  ]) {
    await expect.soft(lines.filter({ hasText: text })).toBeVisible({ timeout: 1000 });
  }
  const visibleLine = async (n: number) =>
    editor.locator('.line-numbers').evaluateAll((rows, number) => {
      const row = rows.find((item) => item.textContent === String(number));
      return (
        !!row &&
        row.getBoundingClientRect().bottom <=
          row.closest('.monaco-editor')!.getBoundingClientRect().bottom
      );
    }, n);
  await expect
    .configure({ soft: true })
    .poll(() => visibleLine(23), { timeout: 1000 })
    .toBe(true);
  const handle = page.getByRole('separator', { name: 'Resize console' });
  await handle.press('Shift+ArrowUp');
  await handle.press('Shift+ArrowUp');
  await expect
    .configure({ soft: true })
    .poll(() => visibleLine(16), { timeout: 1000 })
    .toBe(true);
  await handle.press('Enter');
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  for (const width of [720, 800, 1024, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(wraps.first()).toBeVisible();
    expect
      .soft(
        (await marks()).every((mark) => mark.includes('↳')),
        String(width),
      )
      .toBe(true);
    const end = await wraps.first().evaluate((el) => {
      const col = el.closest('.margin-view-overlays')!.querySelector('.line-numbers')!;
      return [
        col.getBoundingClientRect().width,
        Number.parseFloat(getComputedStyle(el, '::before').width),
      ];
    });
    expect.soft(end[1]).toEqual(end[0]);
  }
  await page.setViewportSize({ width: 720, height: 760 });
  await expect.poll(() => visibleLine(21)).toBe(true);
});

test('compact Split keeps the files, server and all preview actions on a single baseline', async ({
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
    if (width >= 1024) await page.getByRole('separator', { name: 'Resize preview' }).press('End');
    await tabs.first().focus();
    await page.evaluate(() => document.fonts.ready);
    // Slider input resizes the strip. Check the last tab after the resulting layout.
    await expect(tabs.last()).toBeInViewport({ ratio: 0.99 });
    const cells = await tabs.evaluateAll((items) =>
      items.map((item) => {
        const cell = item.getBoundingClientRect();
        const label = item.querySelector('.rf-tab__label')!;
        const text = label.getBoundingClientRect();
        const extension = item.querySelector('.rf-tab__extension')?.getBoundingClientRect();
        const close = item.querySelector('button')!.getBoundingClientRect();
        const mark = item.querySelector('button path')!.getBoundingClientRect();
        return {
          y: cell.top + cell.height / 2,
          height: cell.height,
          extension: extension?.width ?? 0,
          tracking: getComputedStyle(label).letterSpacing,
          font: getComputedStyle(label).fontFamily,
          stretch: getComputedStyle(label).fontStretch,
          clipped: label.scrollWidth - label.clientWidth,
          start: text.left - cell.left,
          nameCenter: text.top + text.height / 2,
          gap: close.left - text.right,
          markGap: mark.left - text.right,
          target: close.width,
          close: close.height,
        };
      }),
    );
    expect(cells).toHaveLength(4);
    const host = (await preview.locator('.rf-preview__host').boundingBox())!;
    const baseline = host.y + host.height / 2;
    for (const cell of cells) {
      expect.soft(cell.y).toBeCloseTo(baseline, 0);
      expect.soft(cell.height).toBeGreaterThanOrEqual(38);
      expect.soft(cell.extension).toBeGreaterThanOrEqual(11);
      expect.soft(cell.tracking).toBe('normal');
      expect.soft(cell.font).toMatch(/^"?Inter/);
      expect.soft(cell.stretch).toBe('100%');
      expect.soft(cell.clipped).toBe(0);
      expect.soft(cell.start).toBeGreaterThanOrEqual(6);
      expect.soft(cell.nameCenter).toBeCloseTo(baseline, 0);
      expect.soft(cell.gap).toBeGreaterThanOrEqual(4);
      expect.soft(cell.markGap).toBeGreaterThanOrEqual(10);
      expect.soft(cell.target).toBeGreaterThanOrEqual(24);
      expect.soft(cell.close).toBeGreaterThanOrEqual(24);
    }
    const strip = page.getByRole('tablist', { name: 'Open editors' });
    await expectWholeTabLabels(strip, width);
    if (width <= 800) {
      const share = page.getByRole('button', { name: 'Share', exact: true });
      expect.soft((await share.boundingBox())!.y).toBeGreaterThanOrEqual(4);
    }
    const server = preview.getByRole('combobox', { name: 'Preview server' });
    const hostName = preview.locator('.rf-preview__host');
    await page.getByTestId('editor').locator('textarea.inputarea').first().focus();
    const idleInk = await hostName.evaluate((el) => getComputedStyle(el).color);
    await server.focus();
    expect.soft(await hostName.evaluate((el) => getComputedStyle(el).color)).toBe(idleInk);
    await expect
      .soft(preview.locator('.rf-preview__chrome'))
      .toHaveCSS('border-bottom-color', 'rgb(52, 57, 68)', { timeout: 500 });
    await page.keyboard.press('Tab');
    await expect(preview.getByRole('button', { name: 'Reload preview' })).toBeFocused();
    const address = preview.locator('.rf-preview__address');
    expect.soft(await address.evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none');
    await page.keyboard.press('Shift+Tab');
    await expect(server).toBeFocused();
    await expect.soft(server).toHaveCSS('outline-color', 'rgb(164, 182, 210)', { timeout: 600 });
    await expect.soft(server).toHaveCSS('outline-width', '2px', { timeout: 600 });
    expect.soft(await address.evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none');
    await expect
      .soft(preview.locator('.rf-preview__address'))
      .toHaveCSS('background-color', 'rgba(0, 0, 0, 0)', { timeout: 400 });
    await expect
      .soft(preview.locator('.rf-preview__chrome'))
      .toHaveCSS('box-shadow', 'none', { timeout: 300 });
    let previous: number | undefined;
    for (const name of ['Reload preview', 'Copy preview URL', 'Open preview in new tab']) {
      const action = preview.getByRole('button', { name });
      const box = (await action.boundingBox())!;
      await expect(action).toHaveAttribute('title', name);
      await expect.soft(action.locator('svg')).toBeVisible({ timeout: 400 });
      expect.soft(await action.innerText()).toBe('');
      expect.soft(box.width).toBeGreaterThanOrEqual(26);
      if (previous !== undefined) expect.soft(box.x).toBeCloseTo(previous, 0);
      previous = box.x + box.width;
      const edge = await action.evaluate((el) => getComputedStyle(el).borderRightWidth);
      expect.soft(edge).toBe('1px');
      expect.soft(box.y + box.height / 2).toBeCloseTo(baseline, 0);
      expect.soft(box.height).toBeGreaterThanOrEqual(28);
    }
  }
});

test('manual Split uses the actual pane width and keeps the starter readable at full scale', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const preview = page.getByTestId('preview');
  const frame = preview.locator('iframe');
  const title = frame.contentFrame().getByRole('heading', { name: 'Workspace anatomy' });
  const split = page.getByRole('button', { name: 'Split editor and preview' });
  await split.click();
  await expect(title).toBeVisible({ timeout: 60_000 });
  const original = await title.elementHandle();
  const viewport = () => title.evaluate((el) => el.ownerDocument.defaultView!.innerWidth);
  for (const width of [720, 735, 749, 767, 768, 783, 784, 799]) {
    await page.setViewportSize({ width, height: 760 });
    const target = width - 480;
    await expect.poll(async () => (await frame.boundingBox())!.width).toBe(target);
    await expect.poll(viewport, { timeout: 1500 }).toBe(target);
    await expect(frame).toHaveCSS('zoom', '1');
    const address = (await preview.locator('.rf-switcher').boundingBox())!;
    const reload = (await preview.getByRole('button', { name: 'Reload preview' }).boundingBox())!;
    await expect(preview.locator('.rf-switcher > svg')).toBeVisible();
    await expect(preview.locator('.rf-switcher')).not.toHaveCSS('box-shadow', 'none');
    expect.soft(reload.x - address.x - address.width).toBeGreaterThanOrEqual(16);
    expect.soft(address.x - (await preview.boundingBox())!.x).toBeGreaterThanOrEqual(8);
    const guest = frame.contentFrame();
    await expect(guest.locator('.file-list li')).toHaveCount(4);
    const readout = await guest.locator('html').evaluate((el) => {
      const card = el.querySelector('.file-list li:last-child')!;
      const heading = el.querySelector('h1')!;
      return {
        width: el.scrollWidth,
        subtitle: Number.parseFloat(getComputedStyle(card.querySelector('span')!).fontSize),
        lines: heading.clientHeight / Number.parseFloat(getComputedStyle(heading).lineHeight),
        end: card.getBoundingClientRect().bottom,
      };
    });
    expect.soft(readout.width).toBe(target);
    expect.soft(readout.subtitle).toBeGreaterThanOrEqual(12);
    expect.soft(readout.lines).toBeCloseTo(1, 1);
    expect.soft(readout.end).toBeLessThanOrEqual((await frame.boundingBox())!.height);
  }
  await page.setViewportSize({ width: 720, height: 760 });
  await page.getByRole('button', { name: 'Show preview' }).click();
  await expect.poll(viewport).toBe(720);
  await expect(frame).toHaveCSS('zoom', '1');
  await split.click();
  await expect.poll(viewport).toBe(240);
  expect(await original.evaluate((el) => el.isConnected)).toBe(true);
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
  // Include the points where Copy gains its label and the buttons grow.
  for (const width of [720, 755, 799, 800, 981, 1006, 1007, 1008, 1110, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    await expect.soft(last).toBeInViewport({ ratio: 0.99, timeout: 1200 });
    expect.soft(await host.innerText()).toBe('localhost:30005');
    const reload = (await page.getByRole('button', { name: 'Reload preview' }).boundingBox())!;
    const address = (await servers.locator('..').boundingBox())!;
    expect.soft(reload.x - address.x - address.width).toBeGreaterThanOrEqual(12);
    expect
      .soft(await host.evaluate((el) => el.scrollWidth - el.clientWidth), String(width))
      .toBe(0);
    const file = (await last.boundingBox())!;
    const source = (await page.getByTestId('editor').boundingBox())!;
    expect.soft(file.x + file.width).toBeLessThanOrEqual(source.x + source.width);
    const chrome = (await page.locator('.rf-preview__chrome').boundingBox())!;
    expect.soft(chrome.x).toEqual(source.x + source.width + 1);
    expect.soft((await servers.boundingBox())!.x).toBeGreaterThanOrEqual(file.x + file.width);
    await servers.click({ trial: true });
    await page.getByRole('button', { name: 'Open preview in new tab' }).click({ trial: true });
  }
  await page.setViewportSize({ width: 720, height: 760 });
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  await expect(page.locator('.rf-tab-action__port')).toHaveText(':30005', { timeout: 1500 });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  await servers.selectOption('5174');
  await expect(
    page
      .frameLocator('iframe[title="Preview port 5174"]')
      .getByRole('heading', { name: 'Workspace anatomy' }),
  ).toBeVisible();
});

test('the tablet toolbar groups the live project controls without moving Stop on edit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 760 });
  await bootProjectFiles(page);
  const header = page.locator('header.rf-header');
  await expect(header.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const stop = header.getByRole('button', { name: 'Stop project process' });
  const chat = header.getByRole('button', { name: '+chat' });
  for (const width of [720, 760, 800, 860, 940]) {
    await page.setViewportSize({ width, height: 760 });
    const box = (await header.locator('.rf-cmdbar').boundingBox())!;
    const views = (await page.locator('.rf-statusbar .rf-views').boundingBox())!;
    expect.soft(Math.abs(views.x + views.width / 2 - width / 2)).toBeLessThan(2);
    expect.soft((await stop.boundingBox())!.x - box.x - box.width).toBeGreaterThanOrEqual(14);
    const share = (await header.getByRole('button', { name: 'Share', exact: true }).boundingBox())!;
    const openChat = (await chat.boundingBox())!;
    expect.soft(share.x - openChat.x - openChat.width).toBeGreaterThanOrEqual(8);
    if (width < 800)
      for (const item of [share, openChat]) expect.soft(item.width).toBeGreaterThan(40);
    else for (const item of [share, openChat]) expect.soft(item.width).toBeGreaterThan(60);
    expect.soft(openChat.x - box.x - box.width).toBeGreaterThanOrEqual(16);
    const baselines = await page.locator('.rf-cmdbar__hint,.rf-stop > span').evaluateAll((labels) =>
      labels.map((el) => {
        const range = document.createRange();
        range.selectNodeContents(el.firstChild!);
        return range.getBoundingClientRect().bottom;
      }),
    );
    expect.soft(Math.max(...baselines) - Math.min(...baselines)).toBeLessThanOrEqual(1);
    const project = (await header.locator('.rf-current-project').boundingBox())!;
    const process = (await header.locator('.rf-process').boundingBox())!;
    expect.soft(box.x - project.x - project.width).toBeGreaterThanOrEqual(12);
    expect.soft(process.x - box.x - box.width).toBeGreaterThanOrEqual(12);
    const name = header.locator('.rf-chip__name');
    const label = await name.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el.firstChild!);
      const { left, right, top } = range.getBoundingClientRect();
      return { left, right, top, overflow: el.scrollWidth - el.clientWidth };
    });
    const scratch = (await name.locator('.rf-chip__scratch').boundingBox())!;
    expect.soft(label.overflow).toBe(0);
    expect.soft(scratch.y - label.top).toBeGreaterThanOrEqual(12);
    expect.soft(scratch.x).toBeCloseTo(label.left, 0);
    const chevron = (await header.locator('.rf-chip__chev').boundingBox())!;
    expect.soft(chevron.x - label.right).toBeGreaterThanOrEqual(6);
    const save = header.getByRole('button', { name: 'Save scratch project' });
    await expect(save).toBeVisible({ timeout: 1000 });
    const action = (await save.boundingBox())!;
    expect.soft(action.x - chevron.x - chevron.width).toBeGreaterThanOrEqual(12);
    expect.soft(action.x - chevron.x - chevron.width).toBeLessThanOrEqual(20);
    expect.soft(action.x + action.width).toBeCloseTo(project.x + project.width, 0);
  }
  await page.setViewportSize({ width: 800, height: 760 });
  const before = (await stop.boundingBox())!;
  const saveBefore = (await header.locator('.rf-project-save').boundingBox())!;
  const search = (await header.locator('.rf-cmdbar').boundingBox())!;
  const view = (await page.locator('.rf-statusbar .rf-views').boundingBox())!;
  const terminal = (await page.getByRole('button', { name: /Toggle terminal/ }).boundingBox())!;
  const details = (await page.locator('[data-storage-badge]').boundingBox())!;
  expect.soft(view.x - terminal.x - terminal.width).toBeGreaterThanOrEqual(10);
  expect.soft(details.x - view.x - view.width).toBeGreaterThanOrEqual(10);
  expect.soft(await stop.innerText()).toBe('Stop project');
  const live = (await header.locator('.rf-livepill').boundingBox())!;
  expect.soft(before.x - live.x - live.width).toBeLessThanOrEqual(10);
  const group = (await header.locator('.rf-process').boundingBox())!;
  expect.soft(live.x).toBeCloseTo(group.x, 0);
  expect.soft(search.x - saveBefore.x - saveBefore.width).toBeGreaterThanOrEqual(12);
  expect.soft(group.x - search.x - search.width).toBeGreaterThanOrEqual(12);
  expect.soft((await chat.boundingBox())!.x - before.x - before.width).toBeGreaterThanOrEqual(24);
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// updated\n');
  await expect(header.getByRole('button', { name: 'Save scratch project' })).toBeVisible();
  expect(await stop.boundingBox()).toEqual(before);
  const save = (await header.locator('.rf-project-save').boundingBox())!;
  const edited = (await header.locator('.rf-chip').boundingBox())!;
  expect.soft(save).toEqual(saveBefore);
  expect.soft(save.x).toBeCloseTo(edited.x + edited.width, 0);
  const chevron = (await header.locator('.rf-chip__chev').boundingBox())!;
  const caption = (await header.locator('.rf-project-save span').boundingBox())!;
  expect.soft(caption.x - chevron.x - chevron.width).toBeGreaterThanOrEqual(12);
  const project = header.locator('.rf-chip__name');
  expect(await project.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await header.locator('.rf-cmdbar').boundingBox()).toEqual(search);
  await page.locator('.rf-statusbar').getByRole('button', { name: 'Maximize editor' }).click();
  await expect(page.locator('.rf-tab-action__port')).toBeInViewport({ ratio: 0.99, timeout: 1500 });
  await expect(header.locator('.rf-livepill__port')).toBeHidden();
  expect(await project.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await stop.boundingBox()).toEqual(before);
  expect(await stop.innerText()).toBe('Stop project');
  await expect(stop).toHaveAccessibleName('Stop project process');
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
  await page.getByRole('button', { name: 'Maximize editor' }).click();
  for (const width of [1024, 1081, 1161, 1185, 1200, 1280, 1341, 1440]) {
    await page.setViewportSize({ width, height: 768 });
    expect
      .soft(await title.evaluate((el) => el.scrollWidth - el.clientWidth), String(width))
      .toBe(0);
    expect
      .soft(
        await search.locator('.rf-cmdbar__hint').evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBe(0);
  }
});

test('the view switch keeps each label, adding pane icons when they fit', async ({ page }) => {
  await bootProjectFiles(page);
  const views = page.getByRole('group', { name: 'Workspace view' });
  const search = page.locator('.rf-cmdbar');
  await expect(views).toBeVisible();
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  for (const width of [620, 720, 799, 800, 877, 878, 940, 1024, 1184, 1280, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    const buttons = views.getByRole('button');
    await expect(buttons).toHaveCount(width < 720 ? 2 : 3);
    await expect(page.locator('.rf-header .rf-brand__mark')).toBeVisible();
    expect
      .soft(await page.locator('.rf-header .rf-wordmark').isVisible(), String(width))
      .toBe(width >= 800);
    expect
      .soft(await buttons.locator('span:visible').allTextContents())
      .toEqual(width < 720 ? ['Editor', 'Preview'] : ['Editor', 'Split', 'Preview']);
    expect
      .soft(await buttons.locator('svg:visible').count())
      .toBe(width < 660 ? 0 : await buttons.count());
    expect
      .soft(await search.locator('.rf-kbd').evaluate((el) => el.clientHeight))
      .toBeLessThanOrEqual(20);
    expect
      .soft(
        await search.locator('.rf-cmdbar__hint').evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBe(0);
    const box = (await search.boundingBox())!;
    const view = (await views.boundingBox())!;
    expect.soft(Math.abs(view.x + view.width / 2 - width / 2)).toBeLessThan(2);
    expect.soft(view.y).toBeGreaterThanOrEqual(716);
    expect.soft(view.y + view.height).toBeLessThan(760);
    expect.soft(view.height).toBe(box.height);
    const project = (await page.locator('.rf-chip').boundingBox())!;
    const share = (await page.getByRole('button', { name: 'Share', exact: true }).boundingBox())!;
    for (const selector of ['.rf-share', '.rf-chat-toggle']) {
      const tool = page.locator(`.rf-header ${selector}`);
      const button = (await tool.boundingBox())!;
      const label = tool.locator('span');
      expect.soft(await label.isVisible(), String(width)).toBe(width >= 720);
      const ink = await tool.locator(width >= 720 ? 'span' : 'svg').boundingBox();
      expect.soft(ink, String(width)).not.toBeNull();
      if (ink) {
        expect
          .soft(button.x + button.width - ink.x - ink.width, String(width))
          .toBeGreaterThanOrEqual(8);
        if (width < 800) expect.soft(ink.x - button.x, String(width)).toBeGreaterThanOrEqual(8);
      }
    }
    expect.soft(share.height).toBe(project.height);
    expect.soft((await page.locator('.rf-process').boundingBox())!.height).toBe(project.height);
    expect.soft(box.height).toBe(project.height);
    expect.soft(box.y).toBe(project.y);
  }
});

test('desktop search keeps its position and wording when Save gains emphasis', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const search = page.locator('[data-action=open-palette]');
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const stop = page.getByRole('button', { name: 'Stop project process' });
  const title = page.locator('.rf-chip__name');
  const before = await search.boundingBox();
  await expect.soft(stop).toHaveText('Stop project', { useInnerText: true, timeout: 700 });
  const processPosition = await stop.boundingBox();
  const namePosition = await title.boundingBox();
  const label = await search.innerText();
  expect.soft(label).toContain('Search commands, projects, files and starters');
  await expect(search).toHaveAccessibleName(/commands, projects, files and starters/);
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// first edit\n');
  await expect(page.getByRole('button', { name: 'Save scratch project' })).toBeVisible();
  expect.soft(await search.boundingBox()).toEqual(before);
  expect.soft(await search.innerText()).toEqual(label);
  expect.soft(await stop.boundingBox()).toEqual(processPosition);
  const save = page.getByRole('button', { name: 'Save scratch project' });
  await expect.soft(save).toHaveText('Save', { useInnerText: true, timeout: 750 });
  await expect.soft(save.locator('svg')).toBeVisible({ timeout: 600 });
  expect.soft(await title.boundingBox()).toEqual(namePosition);
  expect
    .soft((await save.boundingBox())!.height)
    .toBe((await page.locator('.rf-chip').boundingBox())!.height);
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
  await page.getByRole('separator', { name: 'Resize preview' }).press('End');
  const aligned = async () => {
    const edges = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll('.rf-tabsbar,.rf-preview__chrome,.rf-sidebar__nav,.rf-ai__head'),
      )
        .filter((node) => node.checkVisibility())
        .map((node) => node.getBoundingClientRect().bottom),
    );
    expect.soft(edges).toHaveLength((await page.getByTestId('ai-panel').isVisible()) ? 4 : 3);
    expect.soft(Math.min(...edges)).toBeGreaterThan(0);
    expect.soft(new Set(edges).size).toBe(1);
  };
  const close = page.getByRole('button', { name: 'Close main.js', exact: true });
  await expect(close).toBeInViewport({ ratio: 0.99 });
  await page.mouse.move(0, 0);
  expect
    .soft(await close.evaluate((el) => Number(getComputedStyle(el).opacity)))
    .toBeGreaterThanOrEqual(0.8);
  const first = page.getByRole('tab', { name: 'main.js', exact: true });
  const last = page.getByRole('tab', { name: 'workspace.css', exact: true });
  expect.soft((await last.boundingBox())!.y).toEqual((await first.boundingBox())!.y);
  await aligned();
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  await aligned();
  const chat = page.getByTestId('ai-panel');
  const release = await holdPanelImport(page, 'chat');
  try {
    await page.getByRole('button', { name: '+chat', exact: true }).click();
    await page.getByRole('button', { name: 'Split editor and preview', exact: true }).click();
    await expect(chat).toHaveAttribute('data-status', 'loading');
    await expect(chat).toBeVisible();
    await aligned();
    const frame = await chat.elementHandle();
    const loading = await frame.boundingBox();
    release();
    await expect(chat.getByLabel('Message', { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await frame.evaluate((el) => el.isConnected)).toBe(true);
    expect(await frame.boundingBox()).toEqual(loading);
    await expect(chat).toHaveAttribute('data-status', 'idle');
    await expect(chat).not.toHaveAttribute('aria-busy');
  } finally {
    release();
  }
  await aligned();
  await last.click();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await last.press('Home');
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await aligned();
});

test('the direct Export action leaves the storage menu in place', async ({ page }) => {
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60000 });
  const action = page.locator('footer').getByRole('button', { name: 'Export', exact: true });
  const badge = page.locator('[data-storage-badge]');
  const stored = await badge.boundingBox();
  await expect(action).toBeEnabled({ timeout: 1000 });
  const direct = (await action.boundingBox())!;
  await badge.click();
  const info = page.getByRole('region', { name: 'Browser details' });
  await expect(info.getByRole('button', { name: 'Export archive' })).toBeEnabled();
  await expect(action).toBeHidden();
  expect(await badge.boundingBox()).toEqual(stored);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Stop project process', exact: true }).click();
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'stopped', {
    timeout: 30000,
  });
  await expect(action).toBeEnabled();
  expect(await badge.boundingBox()).toEqual(stored);
  const edge = (await action.boundingBox())!;
  expect.soft(edge.x).toBe(direct.x);
  expect.soft(edge.width).toBe(direct.width);
  const terminal = (await page.getByRole('button', { name: /Toggle terminal/ }).boundingBox())!;
  const storage = (await badge.boundingBox())!;
  expect.soft(edge.x - terminal.x - terminal.width).toBeGreaterThan(120);
  expect.soft(storage.x).toBeCloseTo(edge.x + edge.width, 0);
  expect.soft(edge.height).toBe(storage.height);
  const icon = (await badge.locator('svg').boundingBox())!;
  const label = (await action.locator(':scope > span').boundingBox())!;
  expect.soft(icon.x - label.x - label.width).toBeGreaterThanOrEqual(14);
  const available = await action.evaluate((el) => [
    getComputedStyle(el).color,
    getComputedStyle(el).borderColor,
    getComputedStyle(el.querySelector('svg')!).color,
  ]);
  expect.soft(available[0]).toBe(available[2]);
  expect.soft(available[1]).not.toBe('rgb(199, 240, 90)');
});

for (const moveAway of [false, true]) {
  test(`a Split click before the editor loads ${moveAway ? 'respects later focus' : 'focuses the code'}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 720, height: 760 });
    const release = await holdPanelImport(page, 'editor');
    const editor = page.getByTestId('editor').locator('textarea.inputarea').first();
    const preview = page.getByRole('combobox', { name: 'Preview server' });
    try {
      await bootProjectFiles(page);
      await page.getByRole('button', { name: 'Split editor and preview' }).click();
      await expect(editor).not.toBeAttached();
      if (moveAway) {
        await expect(preview).toBeVisible({ timeout: 60_000 });
        await preview.focus();
      }
    } finally {
      release();
    }
    await expect(editor).toBeAttached({ timeout: 60_000 });
    await expect(moveAway ? preview : editor).toBeFocused({ timeout: 1500 });
  });
}
