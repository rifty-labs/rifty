import { type Page, expect, test } from '@playwright/test';
import { holdPanelImport, pickStarter } from './helpers/playground.ts';

// H05: a file asked for before the editor loaded, whose read ends last, does not take the front
// from what the user asked for after the load. The owner's answer is held at the page↔owner
// boundary: the read-file request for one file waits until the test lets it go; the test then
// waits for that answer to reach the page (after the app's own listener has taken it).

interface HeldRead {
  name: string | null;
  release: (() => void) | null;
  answered: boolean;
}
type WithHeldRead = typeof globalThis & { __heldRead: HeldRead };

async function holdOwnerReads(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state: HeldRead = { name: null, release: null, answered: false };
    (globalThis as WithHeldRead).__heldRead = state;
    const frameOf = (
      data: unknown,
      type: string,
      depth = 0,
    ): Record<string, unknown> | undefined => {
      if (data === null || typeof data !== 'object' || ArrayBuffer.isView(data) || depth > 5) {
        return undefined;
      }
      const record = data as Record<string, unknown>;
      if (record.type === type) return record;
      for (const value of Object.values(record)) {
        const found = frameOf(value, type, depth + 1);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    for (const proto of [Worker.prototype, MessagePort.prototype]) {
      const post = proto.postMessage as (this: EventTarget, ...args: unknown[]) => void;
      proto.postMessage = function (this: EventTarget, ...args: unknown[]) {
        const frame =
          state.name === null ? undefined : frameOf(args[0], 'workbench:project-vfs-read-file');
        if (frame === undefined || !String(frame.path).endsWith(`/${state.name}`)) {
          post.apply(this, args);
          return;
        }
        state.name = null;
        const requestId = frame.requestId;
        // Added after the app's listener, so it runs once the app has the answer; the next task
        // starts after every promise that answer settles.
        this.addEventListener('message', (event) => {
          const result = frameOf(
            (event as MessageEvent).data,
            'workbench:project-vfs-read-file-result',
          );
          if (result?.requestId === requestId) {
            setTimeout(() => {
              state.answered = true;
            });
          }
        });
        state.release = () => post.apply(this, args);
      } as typeof proto.postMessage;
    }
  });
}

const tabs = (page: Page) =>
  page.locator('[role="tablist"][aria-label="Open editors"] [role="tab"]');
const activeTab = (page: Page) =>
  page
    .locator('[role="tablist"][aria-label="Open editors"] [role="tab"][aria-selected="true"]')
    .getAttribute('aria-label');
const row = (page: Page, name: string) =>
  page.locator('.rf-row[role="treeitem"]', { hasText: name }).first();

async function holdNextRead(page: Page, name: string): Promise<void> {
  await page.evaluate((file) => {
    const state = (globalThis as WithHeldRead).__heldRead;
    Object.assign(state, { name: file, release: null, answered: false });
  }, name);
}

async function expectReadHeld(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (globalThis as WithHeldRead).__heldRead.release !== null))
    .toBe(true);
}

async function releaseHeldRead(page: Page): Promise<void> {
  await page.evaluate(() => (globalThis as WithHeldRead).__heldRead.release?.());
  await expect
    .poll(() => page.evaluate(() => (globalThis as WithHeldRead).__heldRead.answered))
    .toBe(true);
}

const openers = {
  tree: async (page: Page, name: string) => row(page, name).click(),
  palette: async (page: Page, name: string) => {
    await page.keyboard.press('ControlOrMeta+KeyK');
    const palette = page.getByTestId('command-palette');
    await palette.getByRole('textbox').fill(name);
    await palette.locator('.rf-palette__item', { hasText: name }).first().click();
  },
} as const;

for (const after of ['nothing', 'tree', 'palette'] as const) {
  test(`a file asked for in the tree before the editor loads, read last; after the load: ${after}`, async ({
    page,
  }) => {
    await holdOwnerReads(page);
    const releaseEditor = await holdPanelImport(page, 'editor');
    await page.goto('/');
    await pickStarter(page, 'project-files');
    await expect(tabs(page).first()).toBeVisible();
    expect(await activeTab(page)).toBe('main.js');
    if ((await row(page, 'src').getAttribute('aria-expanded')) !== 'true') {
      await row(page, 'src').click();
    }

    await holdNextRead(page, 'workspace.css');
    await row(page, 'workspace.css').click();
    await expectReadHeld(page);

    releaseEditor();
    const editorLines = page.locator('[data-testid="editor"] .view-lines').first();
    await expect(editorLines).toContainText('import', { timeout: 60_000 });
    if (after !== 'nothing') {
      await openers[after](page, 'project.json');
      await expect(tabs(page).filter({ hasText: 'project.json' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    }
    const front = after === 'nothing' ? 'main.js' : 'project.json';
    expect(await activeTab(page)).toBe(front);

    await releaseHeldRead(page);
    // Read at once: the answer has been taken, whatever it opens is open by now.
    expect(await activeTab(page)).toBe(after === 'nothing' ? 'workspace.css' : 'project.json');
    await expect(editorLines).toContainText(after === 'nothing' ? '{' : '"name"');
  });
}
