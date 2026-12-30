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
  createDir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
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
    const elsewhere = document.createElement('input');
    elsewhere.ariaLabel = 'elsewhere';
    document.body.append(root, elsewhere);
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
        writeFiles: hold,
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
      createDir: own.createDir,
      rename: own.renamePath,
      remove: own.deletePath,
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
  test('no second name is begun while the first is being saved', async ({ page }) => {
    await mount(page);
    await typeName(page, 'main.ts', 'renamed.ts');
    await page.keyboard.press('Enter');
    await row(page, 'src').focus();
    await page.keyboard.press('F2');
    await expect(input(page)).toHaveValue('renamed.ts');
    await expect(input(page)).toBeDisabled();

    await page.evaluate(() => window.held.finish());
    await expect(row(page, 'renamed.ts')).toBeVisible();
    await expect(input(page)).toHaveCount(0);

    await typeName(page, 'src', 'lib');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.held.finish());
    await expect(row(page, 'lib')).toBeVisible();
    expect(await renames(page)).toEqual([
      ['/workspace/main.ts', '/workspace/renamed.ts'],
      ['/workspace/src', '/workspace/lib'],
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
    await page.keyboard.press('Shift+ArrowLeft');

    await page.evaluate(() =>
      window.held.create('/workspace/a.ts', '/workspace/b.ts', '/workspace/x.ts'),
    );
    await expect(row(page, 'x.ts')).toBeVisible();
    await expect(input(page)).toBeFocused();
    // The selection grows from the end it was growing from.
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.type('+');
    await expect(input(page)).toHaveValue('h+f');
    expect(await renames(page)).toEqual([]);
  });

  test('and drops it with its entry: the entry that comes back has no field', async ({ page }) => {
    await mount(page);
    await typeName(page, 'main.ts', 'half');

    await page.evaluate(() => window.held.remove('/workspace/main.ts'));
    await expect(row(page, 'main.ts')).toHaveCount(0);
    await expect(input(page)).toHaveCount(0);
    await page.evaluate(() => window.held.create('/workspace/main.ts'));
    await expect(row(page, 'main.ts')).toBeVisible();
    await expect(input(page)).toHaveCount(0);
    expect(await renames(page)).toEqual([]);
    expect(await page.evaluate(() => window.held.notes)).toEqual([]);
  });

  test('and drops the name of a new entry with its folder', async ({ page }) => {
    await mount(page);
    await row(page, 'src').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'New File' }).click();
    await expect(input(page)).toBeFocused();

    await page.evaluate(() => window.held.remove('/workspace/src'));
    await expect(row(page, 'src')).toHaveCount(0);
    await page.evaluate(() => window.held.createDir('/workspace/src'));
    await expect(row(page, 'src')).toBeVisible();
    await expect(input(page)).toHaveCount(0);
  });

  test('when its folder is closed and opened after a refusal', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => window.held.create('/workspace/src/child.ts'));
    await row(page, 'src').click();
    await typeName(page, 'child.ts', 'taken');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.held.refuse());
    await expect(input(page)).toBeEnabled();

    await row(page, 'src').click();
    await expect(input(page)).toHaveCount(0);
    await row(page, 'src').click();
    await expect(input(page)).toHaveValue('taken');
  });

  test('in the field of a new entry, which is not redrawn: a selection stays as it was made', async ({
    page,
  }) => {
    await mount(page);
    await page.getByRole('button', { name: 'New file', exact: true }).click();
    await expect(input(page)).toBeFocused();
    await page.keyboard.type('half');
    await page.keyboard.press('Shift+ArrowLeft');
    const field = await input(page).elementHandle();

    await page.evaluate(() => window.held.create('/workspace/a.ts'));
    await expect(row(page, 'a.ts')).toBeVisible();
    await expect(input(page)).toBeFocused();
    expect(await field?.evaluate((el) => el.isConnected)).toBe(true);
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.type('+');
    await expect(input(page)).toHaveValue('ha+');
  });

  test('while an IME composition is open: Enter picks the candidate, not the name', async ({
    page,
  }) => {
    await mount(page);
    await row(page, 'main.ts').focus();
    await page.keyboard.press('F2');
    await expect(input(page)).toBeFocused();
    await page.keyboard.type('ab');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    // Chromium on macOS: the Enter that commits the candidate reaches the page as key=Enter.
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...enter });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });

    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue('abに');
    expect(await renames(page)).toEqual([]);

    await cdp.send('Input.insertText', { text: 'に' });
    await page.keyboard.type('.ts');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.held.finish());
    await expect(row(page, 'abに.ts')).toBeVisible();
    expect(await renames(page)).toEqual([['/workspace/main.ts', '/workspace/abに.ts']]);
  });

  test('while an IME composition is open: Escape drops the candidate, not the name', async ({
    page,
  }) => {
    await mount(page);
    await row(page, 'main.ts').focus();
    await page.keyboard.press('F2');
    await expect(input(page)).toBeFocused();
    await page.keyboard.type('ab');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...escape });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...escape });
    await expect(input(page)).toBeFocused();
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await expect(input(page)).toHaveValue('ab');

    await page.keyboard.press('Escape');
    await expect(input(page)).toHaveCount(0);
    await expect(row(page, 'main.ts')).toBeVisible();
    expect(await renames(page)).toEqual([]);
  });

  test('after an upload, without taking the focus from where the user went', async ({ page }) => {
    await mount(page);
    await typeName(page, 'main.ts', 'half');
    const dataTransfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'new.txt'));
      return data;
    });
    await row(page, 'src').dispatchEvent('drop', { dataTransfer });
    await expect(input(page)).toBeDisabled();
    const elsewhere = page.getByRole('textbox', { name: 'elsewhere' });
    await elsewhere.focus();

    await page.evaluate(() => window.held.finish());
    await expect(input(page)).toBeEnabled();
    await page.evaluate(() => window.held.create('/workspace/a.ts'));
    await expect(row(page, 'a.ts')).toBeVisible();
    await expect(elsewhere).toBeFocused();
    await expect(input(page)).toHaveValue('half');
    expect(await renames(page)).toEqual([]);
  });
});
