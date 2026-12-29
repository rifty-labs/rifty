import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

// An unmounted xterm has no viewport. Its scrollLines is a no-op in Node.
const update = '[dev] rebuilt /components/section/controls.tsx';

for (const action of ['follow', 'widen', 'read history'] as const) {
  test(`a narrow terminal keeps a wrapped update above the prompt, then can ${action}`, async ({
    page,
  }) => {
    await gotoHarness(page);
    await page.addStyleTag({ path: 'apps/playground/node_modules/@xterm/xterm/css/xterm.css' });
    const terminal = await page.evaluateHandle(
      async ({ root, update }) => {
        const { RiftyTerminal } = await import(`/@fs${root}/packages/terminal/src/index.ts`);
        const element = document.createElement('div');
        element.id = 'mount';
        element.style.cssText = 'width:720px;height:140px';
        document.body.append(element);
        const terminal = new RiftyTerminal({ onInput: () => {}, webgl: false });
        terminal.mount(element);
        terminal.write('\x1b[H');
        terminal.write('history\n'.repeat(20));
        terminal.write('\x1b[H');
        terminal.write('\x1b[J');
        terminal.write(`${update}\n`);
        await terminal.snapshotBufferSettled();
        return terminal;
      },
      { root: process.cwd().replaceAll('\\', '/'), update },
    );
    try {
      const host = page.locator('#mount');
      const width = (w: number) =>
        host.evaluate((el, w) => {
          el.style.width = `${w}px`;
        }, w);
      const rows = host.locator('.xterm-rows >div');
      const visible = async () => (await rows.allTextContents()).join('').trimEnd();
      const top = () => terminal.evaluate((t) => t.getViewportLine());
      await expect.poll(visible).toContain(update);
      expect(await top()).toBeGreaterThan(1);
      await width(160);
      await expect(rows.first()).not.toContainText('controls.tsx');
      await expect.poll(visible).toContain(update);
      expect(await visible()).toMatch(/>$/);
      if (action === 'widen') {
        await width(720);
        await expect(rows.first()).toContainText(update);
      }
      if (action === 'read history') {
        await host.hover();
        await page.mouse.wheel(0, -2000);
        await expect.poll(top).toBe(0);
        await width(150);
        await expect(rows.first()).toContainText('history');
      }
      await terminal.evaluate(async (t) => {
        t.write(`${'more output\n'.repeat(15)}last update\n`);
        await t.snapshotBufferSettled();
      });
      if (action === 'read history') {
        expect(await top()).toBe(0);
        await expect(rows.first()).toContainText('history');
      } else {
        await expect.poll(visible).toContain('last update');
        expect(await visible()).toMatch(/>$/);
      }
    } finally {
      await terminal.evaluate((t) => t.dispose());
    }
  });
}
