/**
 * Chromium leaves a page without a service-worker controller beside an active worker after a hard
 * reload, and after an unregister while another client of the origin is alive. The playground opens.
 */
import { expect, test } from '@playwright/test';
import { openLauncher, resetSandboxThroughUi } from './helpers/playground.ts';

test('the playground opens after a hard reload', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated - chromium only');
  test.setTimeout(120_000);
  await page.goto('/');
  await openLauncher(page);
  const session = await page.context().newCDPSession(page);
  await Promise.all([
    page.waitForEvent('load'),
    session.send('Page.reload', { ignoreCache: true }),
  ]);
  await openLauncher(page);
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated');
});

test('the playground opens after Reset sandbox beside another tab of the origin', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated - chromium only');
  test.setTimeout(120_000);
  await page.goto('/');
  await openLauncher(page);
  const other = await page.context().newPage();
  await other.goto('/favicon.svg');
  expect(await other.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated');
  await resetSandboxThroughUi(page);
  await openLauncher(page);
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated');
});
