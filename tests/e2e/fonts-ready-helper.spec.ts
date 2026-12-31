import { type Page, expect, test } from '@playwright/test';
import { fontsReady } from './helpers/playground.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'V8 inspector behavior');
test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

/** A page whose only font waits for the returned release; its `ready` settles into a run of GCs. */
async function openWithHeldFont(page: Page): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/fonts/inter.woff2', async (route) => {
    await held;
    await route.continue();
  });
  await page.route('**/held-font', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<style>@font-face { font-family: Held; src: url(/fonts/inter.woff2) }</style>
        <p style="font-family: Held">text</p>
        <script>
          let left = 5;
          const collect = () => { gc(); if (--left) queueMicrotask(collect); };
          document.fonts.ready.then(collect);
        </script>`,
    }),
  );
  const asked = page.waitForRequest('**/fonts/inter.woff2');
  await page.goto('/held-font', { waitUntil: 'domcontentloaded' });
  await asked;
  return release;
}

/** Two round trips: the helper has its handle and the wait itself is pending in the page. */
async function waitIsPending(page: Page): Promise<void> {
  await page.evaluate(() => 0);
  await page.evaluate(() => 0);
}

test('fontsReady survives a collection between ready and its reaction', async ({ page }) => {
  const release = await openWithHeldFont(page);
  const waiting = fontsReady(page);
  await Promise.all([waitIsPending(page).then(release), waiting]);
  expect(await page.evaluate(() => document.fonts.status)).toBe('loaded');
});

test('fontsReady fails when the page navigates while it waits', async ({ page }) => {
  const release = await openWithHeldFont(page);
  const refused = expect(fontsReady(page)).rejects.toThrow(
    'Execution context was destroyed, most likely because of a navigation',
  );
  await waitIsPending(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  release();
  await refused;
});
