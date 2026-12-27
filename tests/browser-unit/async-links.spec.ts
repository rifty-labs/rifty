import { test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';
import { checkAsyncLinks } from './fixtures/async-links.ts';

test('[fault: torn-state] async Vfs links survive reload at the last committed HEAD', async ({
  page,
}) => {
  await gotoHarness(page);
  await checkAsyncLinks(page);
});
