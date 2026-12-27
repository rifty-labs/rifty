import { type Page, expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

/** What the explorer sent and said, and the hand that ends the operation it waits for. */
interface Held {
  readonly renames: [string, string][];
  readonly notes: string[];
  readonly clipboard: Clipboard;
  finish(): void;
  refuse(): void;
  create(...paths: string[]): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

declare global {
  interface Window {
    held: Held;
  }
}

const row = (page: Page, name: string) =>
  page.locator('.rf-row[role="treeitem"]', { hasText: name });
const input = (page: Page) => page.getByLabel('File name');

async function mount(page: Page): Promise<void> {
  await gotoHarness(page);
  await page.evaluate(async () => {
    const { mountFileExplorerInlineEditHarness } = await import(
      '/src/browser-unit/file-explorer-inline-edit-harness.tsx'
    );
    const root = document.createElement('div');
    document.body.append(root);
    const hold = () =>
      new Promise<void>((resolve, reject) => {
        window.held.finish = resolve;
        window.held.refuse = () => reject(new Error('refused'));
      });
    const own = mountFileExplorerInlineEditHarness(root, {
      mutations: {
        renamePath: async (from, to) => {
          window.held.renames.push([from, to]);
          await hold();
          await own.renamePath(from, to);
        },
      },
      onNotify: (message) => window.held.notes.push(message),
    });
    window.held = {
      renames: [],
      notes: [],
      clipboard: navigator.clipboard,
      finish: () => {},
      refuse: () => {},
      create: async (...paths) => {
        for (const path of paths) await own.createFile(path);
      },
      rename: own.renamePath,
    };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: hold } });
  });
}

/** Leaves the caret before the last letter. */
async function typeName(page: Page, of: string, name: string): Promise<void> {
  await row(page, of).focus();
  await page.keyboard.press('F2');
  await expect(input(page)).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press('ArrowLeft');
}

async function expectStillTyped(page: Page, name: string): Promise<void> {
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue(name);
  await page.keyboard.type('+');
  await expect(input(page)).toHaveValue(`${name.slice(0, -1)}+${name.slice(-1)}`);
}

const renames = (page: Page) => page.evaluate(() => window.held.renames);

test.describe('FileExplorer keeps the name being typed', () => {
  test('when the rename before it ends', async ({ page }) => {
    await mount(page);
    await typeName(page, 'main.ts', 'renamed.ts');
    await page.keyboard.press('Enter');
    await expect(input(page)).toBeDisabled();
    await typeName(page, 'src', 'lib');

    await page.evaluate(() => window.held.finish());
    await expect(row(page, 'renamed.ts')).toBeVisible();
    await expectStillTyped(page, 'lib');

    await page.keyboard.press('Enter');
    await page.evaluate(() => window.held.finish());
    await expect(row(page, 'li+b')).toBeVisible();
    await expect(input(page)).toHaveCount(0);
    expect(await renames(page)).toEqual([
      ['/workspace/main.ts', '/workspace/renamed.ts'],
      ['/workspace/src', '/workspace/li+b'],
    ]);
  });

  test('when the clipboard refuses a path and it is copied the other way', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await mount(page);
    await row(page, 'src').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy Path' }).click();
    await typeName(page, 'main.ts', 'half');

    await page.evaluate(() => window.held.refuse());
    await expect.poll(() => page.evaluate(() => window.held.notes)).toEqual(['Path copied']);
    expect(await page.evaluate(() => window.held.clipboard.readText())).toBe('/workspace/src');
    await expectStillTyped(page, 'half');
    expect(await renames(page)).toEqual([]);
  });

  test('when another entry is renamed', async ({ page }) => {
    await mount(page);
    await typeName(page, 'src', 'half');

    await page.evaluate(() => window.held.rename('/workspace/main.ts', '/workspace/other.ts'));
    await expect(row(page, 'other.ts')).toBeVisible();
    await expectStillTyped(page, 'half');
    expect(await renames(page)).toEqual([]);
  });

  test('when files appear on both sides of it', async ({ page }) => {
    await mount(page);
    await typeName(page, 'main.ts', 'half');

    await page.evaluate(() =>
      window.held.create('/workspace/a.ts', '/workspace/b.ts', '/workspace/x.ts'),
    );
    await expect(row(page, 'x.ts')).toBeVisible();
    await expectStillTyped(page, 'half');
    expect(await renames(page)).toEqual([]);
  });
});
