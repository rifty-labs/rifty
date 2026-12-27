import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

export async function proveEmbed(url) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.on('pageerror', (error) => console.error(error));
    await page.goto(url);
    const preview = page.frameLocator('iframe[title="Live preview"]');
    await preview.getByText('Hello from rifty', { exact: true }).waitFor({ timeout: 90000 });
    assert.equal(await page.locator('iframe').count(), 1);
  } finally {
    await browser.close();
  }
}
