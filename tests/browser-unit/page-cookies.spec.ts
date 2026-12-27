import { expect, test } from '@playwright/test';
import { OUTPUT, PROGRAM, pageWithLogin } from '../fixtures/page-cookies.ts';
import { bootOwner, closeOwner, execLine, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-page-cookies.spec.ts.
test('a program neither sends the cookies of the page’s user nor sets any', async ({
  page,
  context,
  baseURL,
}) => {
  const site = await pageWithLogin(baseURL as string, context);
  try {
    await page.goto(`${site.origin}/unit-harness.html`);
    await expect(page.locator('#browser-unit-harness')).toHaveAttribute('data-status', 'ready');
    await bootOwner(page, {
      workspaceId: 'page-cookies',
      registryUrl: '/npm-registry',
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    await writeOwnerFile(page, '/scratch/program.mjs', PROGRAM);
    const run = await execLine(page, `node program.mjs ${site.args}`);
    expect(run.out.replaceAll('\r\n', '\n')).toBe(OUTPUT);
    expect(await site.names()).toEqual(['login', 'parent', 'seen']);
  } finally {
    await closeOwner(page);
    site.close();
  }
});
