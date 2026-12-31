import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

/**
 * Per-file OPFS keeps no link: npm-client writes a launcher file into `node_modules/.bin`, and a preload
 * that writes `Module.wrapper` sends the main through `Module._load`. Node 24.16 over npm's link:
 * `/node_modules/cli/main.cjs number`, `/node_modules/cli/main.mjs undefined`.
 */
test('a .bin launcher on per-file OPFS runs after a preload wrote Module.wrapper', async ({
  page,
}) => {
  await gotoHarness(page);
  const run = (bin: string, source: string) =>
    page.evaluate(
      async ({ url, ...program }) => {
        const module = await import(/* @vite-ignore */ url);
        const worker = new Worker(module.default, { type: 'module' });
        try {
          return await new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) =>
              data.error ? reject(new Error(data.error)) : resolve(data.result);
            worker.onerror = (event) => reject(new Error(event.message));
            worker.postMessage(program);
          });
        } finally {
          worker.terminate();
        }
      },
      {
        url: `/@fs${process.cwd()}/tests/browser-unit/fixtures/launcher-preload-worker.ts?worker&url`,
        bin,
        source,
        preload: "require('module').wrapper[0] += 'var marker = 1;';",
      },
    );
  const launcher = (bin: string) => `#!/usr/bin/env node\nimport('../cli/${bin}');\n`;
  expect(
    await run('main.cjs', "require('fs').writeFileSync('/ran', `${__filename} ${typeof marker}`);"),
  ).toEqual([launcher('main.cjs'), '/node_modules/cli/main.cjs number']);
  expect(
    await run(
      'main.mjs',
      "import fs from 'node:fs'; fs.writeFileSync('/ran', `${import.meta.filename} ${typeof marker}`);",
    ),
  ).toEqual([launcher('main.mjs'), '/node_modules/cli/main.mjs undefined']);
});
