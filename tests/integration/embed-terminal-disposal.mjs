import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

const frame = 'iframe[title="Live preview"]';
const button = (page, name) => page.getByRole('button', { name, exact: true });

// Split, then close the split view from the task that mounted it: a MutationObserver on its new
// shadow root clicks the toggle once xterm's screen exists. Resolves on a zero-delay timer queued
// after the close, so every zero-delay timer queued by the mount has already run.
function closeInOpeningTask(page) {
  return page.evaluate(() => {
    const toggle = [...document.querySelectorAll('button')].find(
      (node) => node.textContent === 'Split terminal',
    );
    const attach = Element.prototype.attachShadow;
    return new Promise((resolve) => {
      Element.prototype.attachShadow = function (init) {
        const root = attach.call(this, init);
        if (this.getAttribute('aria-label') !== 'Second terminal') return root;
        Element.prototype.attachShadow = attach;
        new MutationObserver((_, observer) => {
          if (!root.querySelector('.xterm-screen')) return;
          observer.disconnect();
          toggle.click();
          // React flushes the discrete update in a microtask queued by the click.
          queueMicrotask(() => {
            const closed = !root.querySelector('.xterm');
            setTimeout(() => resolve(closed));
          });
        }).observe(root, { childList: true, subtree: true });
        return root;
      };
      toggle.click();
    });
  });
}

// Closing a RiftyTerminal leaves the host window's listeners as they were, and closing it in the
// task that opened it raises no page error (xterm 5.5.0 faults, H08).
export async function terminalDisposal(browser, url) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await expect(page.frameLocator(frame).locator('#app')).toHaveText('Hello from rifty', {
    timeout: 120_000,
  });
  const terminal = page.getByRole('region', { name: 'Terminal', exact: true });
  await expect(terminal.locator('.xterm-rows')).toContainText(/ready in/iu);
  const cdp = await page.context().newCDPSession(page);
  async function resizeListeners() {
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'window' });
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', {
      objectId: result.objectId,
    });
    await cdp.send('Runtime.releaseObject', { objectId: result.objectId });
    return listeners.filter((listener) => listener.type === 'resize').length;
  }
  const before = await resizeListeners();
  const sibling = page.getByRole('region', { name: 'Second terminal' });
  for (let i = 0; i < 4; i++) {
    await button(page, 'Split terminal').click();
    await expect(sibling.locator('.xterm-rows')).toContainText(/ready in/iu);
    await button(page, 'Close split').click();
    await expect(page.locator('.xterm')).toHaveCount(1);
  }
  const closedInTask = [];
  for (let i = 0; i < 3; i++) closedInTask.push(await closeInOpeningTask(page));
  await expect(page.locator('.xterm')).toHaveCount(1);
  const leaked = (await resizeListeners()) - before;
  assert.deepEqual(
    { leaked, closedInTask, errors },
    { leaked: 0, closedInTask: [true, true, true], errors: [] },
  );
  await page.close();
}
