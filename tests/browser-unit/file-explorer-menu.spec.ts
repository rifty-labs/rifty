import { type Page, expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

interface Held {
  started: number;
  finish(): void;
  fail(): void;
  readonly notes: [message: string, tone: string][];
}
type HeldWindow = Window & { held: Held };

const menu = (page: Page) => page.locator('.rf-rowmenu');
const row = (page: Page, name: string) =>
  page.locator('.rf-row[role="treeitem"]', { hasText: name });
const openMenu = async (page: Page) => {
  await row(page, 'main.ts').click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
};
const drop = async (page: Page, what: 'file' | 'row') => {
  const dataTransfer = await page.evaluateHandle((kind) => {
    const data = new DataTransfer();
    if (kind === 'file') data.items.add(new File(['x'], 'new.txt'));
    else data.setData('application/x-rifty-paths', JSON.stringify(['/workspace/main.ts']));
    return data;
  }, what);
  await row(page, 'src').dispatchEvent('drop', { dataTransfer });
};

/** Every operation that waits for the owner or the clipboard, each from a menu open before it. */
const OPERATIONS: readonly {
  readonly name: string;
  start(page: Page): Promise<void>;
}[] = [
  {
    name: 'Duplicate',
    start: (page) => page.getByRole('menuitem', { name: 'Duplicate' }).click(),
  },
  {
    name: 'Paste by key',
    start: async (page) => {
      await row(page, 'main.ts').focus();
      await page.keyboard.press('Control+c');
      await openMenu(page);
      await page.keyboard.press('Control+v');
    },
  },
  { name: 'an upload', start: (page) => drop(page, 'file') },
  { name: 'a drag to a folder', start: (page) => drop(page, 'row') },
  {
    name: 'Copy Path',
    start: (page) => page.getByRole('menuitem', { name: 'Copy Path' }).click(),
  },
];

/** The explorer with every operation held until the test settles it. */
async function mountHeld(page: Page): Promise<void> {
  await gotoHarness(page);
  await page.evaluate(async () => {
    const { mountFileExplorerInlineEditHarness } = await import(
      '/src/browser-unit/file-explorer-inline-edit-harness.tsx'
    );
    const held: Held = { started: 0, finish: () => {}, fail: () => {}, notes: [] };
    (window as unknown as HeldWindow).held = held;
    const hold = () =>
      new Promise<void>((resolve, reject) => {
        held.started++;
        held.finish = resolve;
        held.fail = () => reject(new Error('refused'));
      });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: hold } });
    document.execCommand = () => false; // the fallback of a refused clipboard
    const root = document.createElement('div');
    document.body.append(root);
    mountFileExplorerInlineEditHarness(root, {
      mutations: { renameMany: hold, copyTree: hold, writeFiles: hold },
      onNotify: (message, tone) => held.notes.push([message, tone]),
    });
  });
}

const read = <K extends 'started' | 'notes'>(page: Page, key: K): Promise<Held[K]> =>
  page.evaluate((name) => (window as unknown as HeldWindow).held[name], key);

async function settle(page: Page, how: 'finish' | 'fail', name: string): Promise<void> {
  await page.evaluate((end) => (window as unknown as HeldWindow).held[end](), how);
  // What an operation does last: its message or, the other ones, the tools enabled again.
  if (name === 'Copy Path') await expect.poll(() => read(page, 'notes')).toHaveLength(1);
  else await expect(page.getByRole('button', { name: 'New file', exact: true })).toBeEnabled();
}

test.describe('FileExplorer context menu beside an operation (#1808)', () => {
  for (const { name, start } of OPERATIONS) {
    for (const end of ['finish', 'fail'] as const) {
      test(`${name} closes its menu when it starts; its end (${end}) leaves a later one open`, async ({
        page,
      }) => {
        await mountHeld(page);
        await openMenu(page);
        await start(page);
        await expect.poll(() => read(page, 'started')).toBe(1);
        await expect(menu(page)).toHaveCount(0);

        await openMenu(page);
        await settle(page, end, name);
        expect(await menu(page).count()).toBe(1);
        if (end === 'fail')
          expect(await read(page, 'notes')).toEqual([
            [name === 'Copy Path' ? 'Could not copy path' : 'refused', 'error'],
          ]);
      });
    }
  }

  test('a cut file pasted where it is: the menu is closed, nothing is started', async ({
    page,
  }) => {
    await mountHeld(page);
    await row(page, 'main.ts').focus();
    await page.keyboard.press('Control+x');
    await openMenu(page);
    await page.keyboard.press('Control+v');
    await expect(menu(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'New file', exact: true })).toBeEnabled();
    expect([await read(page, 'started'), await read(page, 'notes')]).toEqual([0, []]);
  });

  test('a folder pasted into itself: says so, the menu is closed, nothing is started', async ({
    page,
  }) => {
    await mountHeld(page);
    await row(page, 'src').focus();
    await page.keyboard.press('Control+x');
    await openMenu(page);
    await row(page, 'src').focus();
    await page.keyboard.press('Control+v');
    await expect
      .poll(() => read(page, 'notes'))
      .toEqual([['cannot move "/workspace/src" into itself at "/workspace/src"', 'error']]);
    expect(await menu(page).count()).toBe(0);
    expect(await read(page, 'started')).toBe(0);
  });
});
