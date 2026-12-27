import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

test('palette keeps the current action across filtering and live replacements', async ({
  page,
}) => {
  await gotoHarness(page);
  const controls = await page.evaluateHandle(async () => {
    const { mountPalette } = await import('/src/browser-unit/command-palette-harness.tsx');
    const palette = mountPalette(document.body);
    const runs: string[] = [];
    let denied = false;
    const file = (path: string) => ({
      id: path,
      section: 'Files',
      label: 'index.ts',
      hint: path,
      run: () => runs.push(path),
    });
    const a = file('src/a/index.ts');
    const b = file('src/b/index.ts');
    const replacement = {
      ...a,
      disabled: () => palette.blocked() || denied,
      run: () => runs.push('replacement'),
    };
    palette.setItems([file('lib/index.ts'), a, b]);
    palette.setOpen(true);
    return {
      replace: () => palette.setItems([b, replacement]),
      shrink: () => palette.setItems([replacement]),
      block: palette.setBlocked,
      deny: (value: boolean) => {
        denied = value;
      },
      runs,
    };
  });
  const input = page.locator('input');
  const active = page.locator('button[data-active=true]');
  await input.fill(' SRC/ ');
  await expect(active).toContainText('src/a');
  await page.getByRole('button', { name: /src\/b/ }).hover();
  await expect(active).toContainText('src/b');
  await controls.evaluate((c) => {
    c.replace();
  });
  await expect(active).toContainText('src/a');
  await page.getByRole('button', { name: /src\/b/ }).hover();
  await expect(active).toContainText('src/b');
  await input.press('ArrowDown');
  await expect(active).toContainText('src/a');
  await controls.evaluate((c) => {
    c.shrink();
  });
  await expect(active).toContainText('src/a');
  await controls.evaluate((c) => {
    c.block(true);
  });
  await expect(active).toBeDisabled();
  await controls.evaluate((c) => {
    c.block(false);
  });
  await expect(active).toBeEnabled();
  // Admission changes without a reactive notification between paint and Enter.
  await controls.evaluate((c) => c.deny(true));
  await input.press('Enter');
  expect(await controls.evaluate((c) => c.runs)).toEqual([]);
  await expect(input).toBeFocused();
  await controls.evaluate((c) => c.deny(false));
  await input.press('Enter');
  expect(await controls.evaluate((c) => c.runs)).toEqual(['replacement']);
  await expect(input).toHaveCount(0);
});

test('arrows follow input order across groups without revisiting every row', async ({ page }) => {
  await gotoHarness(page);
  const reads = await page.evaluate(async () => {
    const { mountPalette } = await import('/src/browser-unit/command-palette-harness.tsx');
    const palette = mountPalette(document.body);
    let checks = 0;
    const files = Array.from({ length: 256 }, (_, i) => ({
      id: String(i),
      label: `file-${i}.ts`,
      section: i % 2 ? 'Odd' : 'Even',
      disabled() {
        checks++;
        return false;
      },
      run() {
        throw new Error('unexpected activation');
      },
    }));
    let count = 0;
    palette.setItems(
      new Proxy(files, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) count++;
          return Reflect.get(target, key, receiver);
        },
      }),
    );
    const closed = count;
    palette.setOpen(true);
    const opened = count;
    const input = document.querySelector('input');
    if (!input) throw new Error('missing palette input');
    const down = () => {
      checks = 0;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      return { checks, label: document.querySelector('button[data-active=true]')?.textContent };
    };
    const first = down();
    const moved = count - opened;
    const row = document.querySelector('button[data-active=true]');
    input.value = 'file-1';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const retained = row === document.querySelector('button[data-active=true]');
    return { closed, opened, moved, size: files.length, first, retained, filtered: down() };
  });
  expect(reads.closed).toBe(0);
  expect(reads.opened).toBeLessThanOrEqual(4 * reads.size);
  expect(reads.moved).toBeLessThan(reads.size);
  expect(reads.first.label).toBe('file-1.ts');
  expect(reads.retained).toBe(true);
  expect(reads.filtered.label).toBe('file-10.ts');
  expect(reads.first.checks).toBeLessThanOrEqual(2);
  expect(reads.filtered.checks).toBeLessThanOrEqual(2);
});

test('offscreen rows defer layout and a live append preserves manual scroll', async ({ page }) => {
  await gotoHarness(page);
  const controls = await page.evaluateHandle(async () => {
    const { mountPalette } = await import('/src/browser-unit/command-palette-harness.tsx');
    const palette = mountPalette(document.body);
    const runs: number[] = [];
    const file = (i: number) => ({
      id: String(i),
      label: `file-${i}.ts`,
      section: 'Files',
      run: () => runs.push(i),
    });
    const files = Array.from({ length: 256 }, (_, i) => file(i));
    palette.setItems(files);
    palette.setOpen(true);
    return { append: () => palette.setItems([...files, file(files.length)]), runs };
  });
  const last = page.locator('.rf-palette__item-label').last();
  const rendered = () => last.evaluate((el) => el.checkVisibility({ contentVisibilityAuto: true }));
  await expect.poll(rendered).toBe(false);
  const scroll = await controls.evaluate(async ({ append }) => {
    const list = document.querySelector('.rf-palette__list');
    if (!list) throw new Error('missing list');
    list.scrollTop = list.scrollHeight / 2;
    const before = list.scrollTop;
    append();
    await Promise.resolve();
    return { before, after: list.scrollTop };
  });
  expect(scroll.before).toBeGreaterThan(0);
  expect(scroll.after).toBe(scroll.before);
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('button').last()).toBeFocused();
  await expect.poll(rendered).toBe(true);
  await expect(last).toBeInViewport();
  await last.hover();
  await expect(page.locator('button[data-active=true]')).toHaveText('file-256.ts');
  await last.click();
  expect(await controls.evaluate((c) => c.runs)).toEqual([256]);
});
