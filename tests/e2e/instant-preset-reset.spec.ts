import { type Page, expect, test } from '@playwright/test';
import {
  expectViteDevServerReady,
  resetSandboxThroughUi,
  terminalBuffer,
} from './helpers/playground.ts';

declare global {
  // eslint-disable-next-line no-var
  var __preparingStatusSeen: string | undefined;
}

/**
 * Records, from before the click, that the rendered role=status named `name` entered the DOM. It lives
 * from 250 ms (or the first persistence progress) until the project opens, often ~0.3 s: shorter than an
 * expect poll gap, so polling for it misses it (probe run 51655433627).
 */
async function watchPreparingStatus(page: Page, name: string): Promise<void> {
  await page.evaluate((name) => {
    globalThis.__preparingStatusSeen = undefined;
    // What getByRole(name) + toBeVisible see: in the a11y tree, named by aria-label, non-empty box.
    const shown = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        el.checkVisibility({ visibilityProperty: true }) &&
        el.closest('[aria-hidden="true"]') === null &&
        !el.hasAttribute('aria-labelledby')
      );
    };
    const check = (): boolean => {
      for (const el of document.querySelectorAll('[role="status"]')) {
        if (el.getAttribute('aria-label') === name && shown(el)) {
          globalThis.__preparingStatusSeen = name;
          return true;
        }
      }
      return false;
    };
    if (check()) return;
    const observer = new MutationObserver(() => {
      if (check()) observer.disconnect();
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true });
  }, name);
}

test('every instant preset identifies cold preparation and reaches its real Vite', async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');

  await resetSandboxThroughUi(page);
  const launcher = page.locator('[data-testid="launcher"]');
  await expect(launcher).toBeVisible({ timeout: 30_000 });
  await launcher.getByRole('button', { name: 'Starters', exact: true }).click();
  const instantPresets = await launcher
    .locator('[data-preset][data-setup="instant"]')
    .evaluateAll((cards) =>
      cards.map((card) => {
        const id = card.getAttribute('data-preset');
        const label = card.querySelector('.rf-starters__label')?.textContent?.trim();
        if (!id || !label) throw new TypeError('Instant preset card has no id or label');
        return { id, label };
      }),
    );
  expect(instantPresets.length).toBeGreaterThan(0);
  testInfo.setTimeout(240_000 * instantPresets.length);

  for (const [index, preset] of instantPresets.entries()) {
    await test.step(preset.label, async () => {
      if (index > 0) {
        await resetSandboxThroughUi(page);
        await expect(launcher).toBeVisible({ timeout: 30_000 });
        await launcher.getByRole('button', { name: 'Starters', exact: true }).click();
      }
      const preparing = `Preparing instant project ${preset.label}`;
      await watchPreparingStatus(page, preparing);
      await launcher.locator(`[data-preset="${preset.id}"]`).click();

      await expectViteDevServerReady(page, 5174, 180_000);
      expect(await page.evaluate(() => globalThis.__preparingStatusSeen)).toBe(preparing);
      await expect(launcher).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByRole('status', { name: preparing })).toHaveCount(0);
      await expect(page.locator('.rf-toast[data-tone="error"]')).toHaveCount(0);

      const viteVersion = preset.id === 'vite8' ? '8.4.1' : '7.3.6';
      const terminal = await terminalBuffer(page);
      expect(terminal).toMatch(new RegExp(`VITE v${viteVersion}\\s+ready`, 'u'));
      expect(terminal).not.toContain('npm: +');
    });
  }
});
