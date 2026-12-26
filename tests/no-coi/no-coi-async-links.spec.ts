import { checkAsyncLinks } from '../browser-unit/fixtures/async-links.ts';
import { test } from './fixtures/test.ts';

test('[fault: torn-state] no-COI async Vfs links survive reload at the last committed HEAD', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  await checkAsyncLinks(page);
});
