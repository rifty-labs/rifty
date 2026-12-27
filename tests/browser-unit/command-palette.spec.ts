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

test('opening reads the supplied list linearly and arrows do not scan it again', async ({
  page,
}) => {
  await gotoHarness(page);
  const reads = await page.evaluate(async () => {
    const { mountPalette } = await import('/src/browser-unit/command-palette-harness.tsx');
    const palette = mountPalette(document.body);
    const files = Array.from({ length: 256 }, (_, i) => ({
      id: String(i),
      label: `file-${i}.ts`,
      section: 'Files',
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
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    return { closed, opened, moved: count - opened, size: files.length };
  });
  await expect(page.locator('button[data-active=true]')).toHaveText('file-1.ts');
  expect(reads.closed).toBe(0);
  expect(reads.opened).toBeLessThanOrEqual(4 * reads.size);
  expect(reads.moved).toBeLessThan(reads.size);
});
