import { test } from '@playwright/test';
import { expressTable } from './fixtures/npm-express/scenario.ts';
import { inWorkbench } from './fixtures/npm-express/workbench.ts';

test('original npm installs express and serves a request in Workbench', async ({ page }) => {
  test.setTimeout(240_000);
  await expressTable(page, 'workbench', (input) =>
    inWorkbench(page, input, async (node) => {
      const command = await node('/tmp/npm/bin/npm-cli.js install express');
      const inspect = await node('../inspect.cjs');
      return { install: { command, inspect }, serve: await node('serve.cjs') };
    }),
  );
});
